import { applyAppSetup } from "@veltic/agents";
import { jsonText, runDueJobs, schema } from "@veltic/db";
import { eq, sql } from "drizzle-orm";
import type { WorkspaceBody } from "@veltic/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type net from "node:net";
import { once } from "node:events";
import { jobHandlers } from "../src/jobs.ts";
/* cleanup area */
import { liveSecret } from "../src/live.ts";
import { startPreviewServer } from "../src/preview-server.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

/* The agents area: the simulated engine, lifecycle operations that stay distinct, limits,
   questions, cooperation between one owner's agents, and app links. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;

interface Ws {
  id: string;
  status: string;
  revision: number;
  model: string;
  taskId: string | null;
  body: WorkspaceBody;
}
interface Ev {
  seq: number;
  kind: string;
  text: string;
  data: Record<string, unknown>;
}

let preview: http.Server;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
  ids = await loadIds(ctx.app, pawel, sarah);
  /* cleanup area: previews are served by the preview server on their own origin. */
  preview = startPreviewServer(ctx.db, liveSecret(), 0);
  await once(preview, "listening");
});
afterAll(async () => {
  preview?.closeAllConnections();
  await new Promise<void>((resolve) => preview?.close(() => resolve()));
  await ctx?.stop();
});

/* cleanup area: one request to the preview origin of a workspace. */
const previewReq = (
  workspaceId: string,
  path: string,
  opts: { method?: string; cookie?: string; body?: unknown } = {},
) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; json: () => never; text: string }>(
    (resolve, reject) => {
      const port = (preview.address() as net.AddressInfo).port;
      const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
      const req = http.request(
        `http://127.0.0.1:${port}${path}`,
        {
          method: opts.method ?? "GET",
          headers: {
            host: `${workspaceId}.preview.localhost`,
            ...(opts.cookie ? { cookie: opts.cookie } : {}),
            ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}),
          },
        },
        (res) => {
          let text = "";
          res.on("data", (c: Buffer) => (text += c.toString()));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              json: () => JSON.parse(text) as never,
              text,
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(payload);
    },
  );
/* The ticket the API bounce mints for a signed-in viewer of a preview path. */
const bounceTicket = async (path: string, who: Session) => {
  const res = await ctx.app.inject({ method: "GET", url: path, headers: { cookie: who.cookie } });
  expect(res.statusCode).toBe(302);
  const location = new URL(String(res.headers.location));
  expect(location.hostname).toMatch(/\.preview\.localhost$/);
  return location.searchParams.get("__vt")!;
};

const q = async <T>(path: string, input: object, who = pawel) => {
  const res = await trpc(ctx.app, who, "query", path, input);
  if (res.code) throw new Error(`${path}: ${res.code}`);
  return res.data as T;
};
const m = (path: string, input: object, who = pawel) =>
  trpc(ctx.app, who, "mutation", path, { idempotencyKey: key(), ...input });
const get = (workspaceId: string) => q<Ws>("agents.get", { workspaceId });
const events = (workspaceId: string) => q<Ev[]>("agents.events", { workspaceId, after: 0 });
/* Runs every engine step due within the next minute, as the worker would over time. */
const settle = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 60_000), 200);
async function act(path: string, workspaceId: string, extra: object = {}) {
  const w = await get(workspaceId);
  const res = await m(path, { workspaceId, expectedRevision: w.revision, ...extra });
  if (res.code) throw new Error(`${path}: ${res.code}`);
  return res.data as Ws;
}

async function startAgent(extra: object = {}) {
  const repos = await q<Array<{ id: string; slug: string }>>("repos.list", { projectId: ids.lumen });
  const res = await m("agents.start", {
    projectId: ids.lumen,
    name: "Billing page",
    prompt: "Build the billing page with invoices.",
    source: "veltic",
    model: "GPT-6 Astra",
    repoIds: repos.map((r) => r.id),
    workMode: "build",
    limit: 10,
    target: "managed",
    ...extra,
  });
  expect(res.code).toBeUndefined();
  return res.data as Ws;
}

describe("starting an agent", () => {
  it("prepares a private workspace, reads, plans with a question, builds after the answer and fixes on request", async () => {
    const started = await startAgent();
    expect(started).toMatchObject({ status: "starting", model: "GPT-6 Astra" });
    expect(started.body.terminals.map((t) => t.name)).toEqual(["Agent", "Web", "API"]);
    expect((await events(started.id)).map((e) => e.kind)).toEqual(["user"]);

    await settle();
    let w = await get(started.id);
    expect(w.status).toBe("waiting");
    expect(w.body.question).toBe("Should this ship behind a feature flag?");
    expect(w.body.product).toMatchObject({ scenario: "feature", phase: "plan" });
    const timeline = await events(started.id);
    expect(timeline.map((e) => e.kind)).toEqual(["user", "system", "agent", "question"]);
    const question = timeline.at(-1)!;
    expect(question.data.options).toEqual(["Behind a flag", "On for everyone"]);

    w = await act("agents.answer", w.id, { seq: question.seq, answer: "Behind a flag" });
    expect(w).toMatchObject({ status: "running" });
    expect(w.body.product?.phase).toBe("building");
    expect(w.body.question).toBeUndefined();

    await settle();
    w = await get(w.id);
    expect(w.body.product).toMatchObject({ phase: "failed", revision: 1, choice: "flag" });
    const { changes } = await q<{ changes: Array<{ repo: string; file: string; base: string; content: string }> }>(
      "agents.changes",
      { workspaceId: w.id },
    );
    expect(changes.map((c) => `${c.repo}/${c.file}`).sort()).toEqual([
      "lumen-api/src/routes/billing-page-invoices.ts",
      "lumen-web/src/pages/billing-page-invoices.tsx",
    ]);
    expect(changes.every((c) => c.base === "")).toBe(true);
    const failed = (await events(w.id)).filter((e) => e.kind === "check");
    expect(failed.at(-1)!.data).toMatchObject({ checkStatus: "failed", revision: 1 });

    w = await act("agents.fix", w.id);
    expect(w.body.product).toMatchObject({ phase: "ready", revision: 2 });
    expect(w.body.progress).toBe("Checks passed · ready for your review");
    expect((await events(w.id)).at(-1)!.text).toMatch(/^2 checks passed/);
    expect(w.body.usage.model).toBeGreaterThan(0.3);
  });

  it("keeps a large request at its plan until the owner approves, including across worker steps", async () => {
    const started = await startAgent({ prompt: "Make a large change across several repositories." });
    await settle();
    let w = await get(started.id);
    expect(w.status).toBe("waiting");
    expect(w.body.product).toMatchObject({ scenario: "large", phase: "plan" });
    expect(w.body.question).toBe("Ready to go ahead?");
    let timeline = await events(w.id);
    expect(timeline.at(-2)!.data.plan).toHaveLength(5);
    expect(timeline.at(-1)!.data.options).toEqual(["Go ahead", "Change the plan"]);
    await settle();
    expect((await q<{ changes: unknown[] }>("agents.changes", { workspaceId: w.id })).changes).toEqual([]);
    w = await act("agents.answer", w.id, { seq: timeline.at(-1)!.seq, answer: "Change the plan" });
    expect(w.body.question).toBe("What would you like to change in the plan?");
    w = (await m("agents.send", { workspaceId: w.id, message: "Keep the existing API response compatible." }))
      .data as Ws;
    expect(w.body.question).toBe("Ready to go ahead?");
    await settle();
    expect((await q<{ changes: unknown[] }>("agents.changes", { workspaceId: w.id })).changes).toEqual([]);
    timeline = await events(w.id);
    w = await act("agents.answer", w.id, { seq: timeline.at(-1)!.seq, answer: "Go ahead" });
    expect(w.body.product?.phase).toBe("building");
    await settle();
    expect((await q<{ changes: unknown[] }>("agents.changes", { workspaceId: w.id })).changes.length).toBeGreaterThan(
      0,
    );
  });

  it("follows the chosen interactive example and keeps the workspace private", async () => {
    const started = await startAgent({ workflow: "csv", name: "Import" });
    await settle();
    const w = await get(started.id);
    expect(w.body.product?.scenario).toBe("csv");
    expect(w.body.question).toBe("What should happen to columns we do not recognise?");
    expect((await trpc(ctx.app, sarah, "query", "agents.get", { workspaceId: started.id })).code).toBe("NOT_FOUND");
    expect((await trpc(ctx.app, sarah, "query", "agents.events", { workspaceId: started.id, after: 0 })).code).toBe(
      "NOT_FOUND",
    );
  });

  it("moves a task in To do to In progress, and refuses unconnected subscriptions and unhosted plans", async () => {
    const tasks = await q<Array<{ id: string; key: string; status: string }>>("board.listTasks", {
      projectId: ids.lumen,
    });
    const lum24 = tasks.find((t) => t.key === "LUM-25")!;
    const w = await startAgent({ taskId: lum24.id, name: "Empty state" });
    expect(w.taskId).toBe(lum24.id);
    const after = await q<Array<{ id: string; status: string }>>("board.listTasks", { projectId: ids.lumen });
    expect(after.find((t) => t.id === lum24.id)!.status).toBe("doing");

    const repos = await q<Array<{ id: string }>>("repos.list", { projectId: ids.lumen });
    const base = {
      projectId: ids.lumen,
      name: "x",
      prompt: "y",
      repoIds: [repos[0]!.id],
      workMode: "build",
      limit: 10,
      target: "managed",
    };
    expect((await m("agents.start", { ...base, source: "codex", model: "GPT-6 Astra" })).code).toBe("BAD_REQUEST");
    expect((await m("agents.start", { ...base, source: "veltic", model: "Not a model" })).code).toBe("BAD_REQUEST");
    expect((await m("agents.start", { ...base, source: "claude", model: "Claude Sonnet 5.5" })).code).toBeUndefined();
    expect((await m("agents.start", { ...base, source: "grok", model: "Grok 4.7" })).code).toBe("BAD_REQUEST");
  });

  it("retries a start with the same key without creating a second workspace", async () => {
    const repos = await q<Array<{ id: string }>>("repos.list", { projectId: ids.ferryman });
    const input = {
      projectId: ids.ferryman,
      name: "Retry",
      prompt: "Check the import.",
      source: "veltic",
      model: "GPT-6 Luna",
      repoIds: [repos[0]!.id],
      workMode: "build",
      limit: 5,
      target: "managed",
      idempotencyKey: key(),
    };
    const before = (await q<Ws[]>("agents.listMine", {})).length;
    const first = await trpc(ctx.app, pawel, "mutation", "agents.start", input);
    const retry = await trpc(ctx.app, pawel, "mutation", "agents.start", input);
    expect(retry.data).toEqual(first.data);
    expect((await q<Ws[]>("agents.listMine", {})).length).toBe(before + 1);
  });
});

describe("lifecycle", () => {
  it("keeps pause, process stop, stopping compute, discarding and deleting distinct", async () => {
    const w0 = await startAgent({ name: "Lifecycle" });
    await settle();
    let w = await act("agents.pause", w0.id);
    expect(w.status).toBe("paused");
    expect(w.body.terminals.filter((t) => t.port).every((t) => t.status === "running")).toBe(true);
    w = await act("agents.resume", w.id);
    expect(w.status).toBe("waiting");

    w = await act("agents.process", w.id, { terminalId: "web-lumen-web", action: "stop" });
    expect(w.status).toBe("waiting");
    expect(w.body.terminals.find((t) => t.id === "web-lumen-web")?.status).toBe("stopped");
    expect(w.body.terminals.find((t) => t.id === "api-lumen-api")?.status).toBe("running");

    w = await act("agents.stop", w.id);
    expect(w.status).toBe("stopped");
    expect(w.body.terminals.every((t) => t.status === "stopped")).toBe(true);
    expect(
      (
        await m("agents.process", {
          workspaceId: w.id,
          expectedRevision: w.revision,
          terminalId: "web-lumen-web",
          action: "start",
        })
      ).code,
    ).toBe("BAD_REQUEST");
    w = await act("agents.startWorkspace", w.id);
    expect(w.status).toBe("starting");
    await settle();
    w = await get(w.id);
    expect(w.status).toBe("running");
    expect((await events(w.id)).at(-1)!.text).toMatch(/^Workspace restored/);
  });

  it("discards working changes into a checkpoint and deletes a workspace with its app links", async () => {
    const w0 = await startAgent({ name: "Discard", workflow: "signin" });
    await settle();
    let w = await get(w0.id);
    w = await act("agents.answer", w.id, { seq: (await events(w.id)).at(-1)!.seq, answer: "Email link" });
    await settle();
    expect((await q<{ changes: unknown[] }>("agents.changes", { workspaceId: w.id })).changes.length).toBeGreaterThan(
      0,
    );
    w = await act("agents.discard", w.id);
    expect((await q<{ changes: unknown[] }>("agents.changes", { workspaceId: w.id })).changes).toEqual([]);
    expect(w.body.checkpoints?.at(-1)?.label).toBe("Before discarding working changes");
    expect(w.body.product).toBeUndefined();

    const grant = (await m("agents.shareApp", { workspaceId: w.id, audience: "public", hours: 24, mode: "live" }))
      .data as {
      link: string;
    };
    const page = await previewReq(w.id, `/preview-app/api/state?s=${grant.link.split("/").pop()}`);
    expect(page.json()).toMatchObject({ owner: false, pinned: false });
    const deleted = await m("agents.delete", { workspaceId: w.id, expectedRevision: (await get(w.id)).revision });
    expect(deleted.data).toEqual({ id: w.id, projectId: ids.lumen });
    expect((await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: w.id })).code).toBe("NOT_FOUND");
    const gone = await previewReq(w.id, `/preview-app/api/state?s=${grant.link.split("/").pop()}`);
    expect(gone.status).toBe(404);
    expect(gone.headers["cache-control"]).toBe("no-store");
    expect(gone.text).toContain("Preview not found");
  });

  it("refuses a stale revision instead of applying a decision made on old state", async () => {
    const w = await get(ids.pawelLumen);
    const stale = await m("agents.stop", { workspaceId: w.id, expectedRevision: w.revision + 5 });
    expect(stale.code).toBe("PRECONDITION_FAILED");
    expect((await get(w.id)).status).toBe("running");
  });

  it("saves text that ends in half an emoji instead of failing the write", async () => {
    const half = "Filing it now 👍".slice(0, -1);
    const [row] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
    const messages = { format: "pi", entries: [{ text: half }] };
    await ctx.db
      .insert(schema.agentTranscripts)
      .values({ workspaceId: row!.id, accountId: row!.accountId, ownerUserId: row!.ownerUserId, messages })
      .onConflictDoUpdate({ target: schema.agentTranscripts.workspaceId, set: { messages } });
    const [saved] = await ctx.db
      .select()
      .from(schema.agentTranscripts)
      .where(eq(schema.agentTranscripts.workspaceId, row!.id));
    expect(JSON.stringify(saved?.messages)).toContain("Filing it now \ufffd");
    await expect(
      ctx.db
        .update(schema.agentWorkspaces)
        .set({ body: sql`${schema.agentWorkspaces.body} || ${jsonText({ progress: half })}::jsonb` })
        .where(eq(schema.agentWorkspaces.id, row!.id)),
    ).resolves.toBeDefined();
  });

  it("sends images with a message, shown to the owner only", async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const sent = await m("agents.send", {
      workspaceId: ids.pawelLumen,
      message: "",
      images: [{ name: "logo.png", type: "image/png", data: png }],
      idempotencyKey: key(),
    });
    expect(sent.code).toBeUndefined();
    const mine = (await events(ids.pawelLumen)).filter((e) => e.kind === "user").at(-1)!;
    const [uploadId] = mine.data.images as string[];
    expect(uploadId).toBeTruthy();
    const input = { workspaceId: ids.pawelLumen, uploadId };
    expect((await trpc(ctx.app, pawel, "query", "agents.upload", input)).data).toEqual({
      name: "logo.png",
      src: `data:image/png;base64,${png}`,
    });
    expect((await trpc(ctx.app, sarah, "query", "agents.upload", input)).code).toBe("NOT_FOUND");
    const empty = await m("agents.send", { workspaceId: ids.pawelLumen, message: " ", idempotencyKey: key() });
    expect(empty.code).toBe("BAD_REQUEST");
  });

  it("shows a live agent's screenshots to its owner only", async () => {
    const [w] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
    const [shot] = await ctx.db
      .insert(schema.agentShots)
      .values({
        accountId: w!.accountId,
        workspaceId: w!.id,
        ownerUserId: w!.ownerUserId,
        path: "/feed.html",
        viewport: "mobile",
        mimeType: "image/jpeg",
        data: "/9j/4AAQ",
      })
      .returning();
    const input = { workspaceId: w!.id, shotId: shot!.id };
    const mine = await trpc(ctx.app, pawel, "query", "agents.liveShot", input);
    expect(mine.data).toMatchObject({ path: "/feed.html", viewport: "mobile", src: "data:image/jpeg;base64,/9j/4AAQ" });
    expect((await trpc(ctx.app, sarah, "query", "agents.liveShot", input)).code).toBe("NOT_FOUND");
  });
});

describe("spending limits", () => {
  it("pauses at the limit with app processes running, and resumes only after raising it", async () => {
    const w0 = await startAgent({ name: "Limits", limit: 2 });
    await settle();
    let w = await act("agents.setLimit", w0.id, { limit: 0.01 });
    expect(w).toMatchObject({ status: "paused", body: { pauseReason: "limit" } });
    expect(w.body.terminals.find((t) => t.id === "web-lumen-web")?.status).toBe("running");
    expect((await m("agents.resume", { workspaceId: w.id, expectedRevision: w.revision })).code).toBe("BAD_REQUEST");
    w = await act("agents.setLimit", w.id, { limit: 20 });
    expect(w.status).toBe("waiting");
    expect((await events(w.id)).at(-1)!.text).toBe("Limit raised to $20.00. Agent resumed.");
  });

  it.each(["pending", "idle"] as const)("raising a live agent limit follows resume for a %s turn", async (turn) => {
    const started = await startAgent({ name: `Live limit ${turn}`, limit: 2 });
    const current = await get(started.id);
    const body = { ...current.body, engine: "live", pauseReason: "limit", live: { turn, steps: 0 } };
    delete body.question;
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ status: "paused", body })
      .where(eq(schema.agentWorkspaces.id, started.id));
    const resumed = await act("agents.setLimit", started.id, { limit: 20 });
    expect(resumed.status).toBe(turn === "pending" ? "running" : "done");
    expect(resumed.body.terminals.find((t) => t.id === "agent")?.status).toBe(resumed.status);
    expect(resumed.body.live?.turn).toBe(turn);
  });

  it("pauses when engine spend reaches the limit", async () => {
    const w0 = await startAgent({ name: "Tight", limit: 0.05 });
    await settle();
    const w = await get(w0.id);
    expect(w.status).toBe("paused");
    expect(w.body.pauseReason).toBe("limit");
    expect(w.body.usage.model + w.body.usage.compute).toBeLessThanOrEqual(0.05);
  });
});

describe("questions and messages", () => {
  it("answers a seeded question once, and refuses an answer to an answered question", async () => {
    let w = await get(ids.pawelFerryman);
    expect(w.status).toBe("waiting");
    /* Background progress moves the workspace revision; an open question still takes an answer. */
    const answered = await m("agents.answer", { workspaceId: w.id, seq: 3, answer: "Ignore unknown columns" });
    expect(answered.code).toBeUndefined();
    w = answered.data as Ws;
    expect(w).toMatchObject({ status: "running", body: { progress: "Continuing after your answer" } });
    expect(w.body.question).toBeUndefined();
    const again = await m("agents.answer", { workspaceId: w.id, seq: 3, answer: "Reject" });
    expect(again.code).toBe("PRECONDITION_FAILED");
    const shell = (await q<Ws[]>("agents.listMine", {})).find((x) => x.id === w.id)!;
    expect(shell.status).toBe("running");
  });

  it("queues instructions while paused, discusses without changing files and runs the queue on demand", async () => {
    const w0 = await startAgent({ name: "Queue" });
    await settle();
    let w = await act("agents.pause", w0.id);
    w = (await m("agents.send", { workspaceId: w.id, message: "Add a dark mode toggle" })).data as Ws;
    expect(w.body.instructionQueue).toHaveLength(1);
    w = await act("agents.resume", w.id);
    w = (await m("agents.send", { workspaceId: w.id, message: "What are the options?", mode: "discuss" })).data as Ws;
    expect((await events(w.id)).at(-1)!.text).toMatch(/No files have changed\.$/);
    w = await act("agents.runQueued", w.id, { instructionId: w.body.instructionQueue?.[0]?.id });
    expect(w.body.instructionQueue).toEqual([]);
    expect(w.status).toBe("waiting");
  });
});

describe("app setup", () => {
  it("starts app terminals with your private startup commands", async () => {
    const repos = await q<Array<{ id: string; slug: string }>>("repos.list", { projectId: ids.lumen });
    const web = repos.find((r) => r.slug === "lumen-web")!;
    expect(
      (await m("repos.chooseSetupExample", { repoId: web.id, profile: "static", expectedRevision: 0 })).code,
    ).toBeUndefined();
    expect(
      (
        await m("repos.saveStartupCommands", {
          repoId: web.id,
          web: "pnpm web",
          api: "pnpm api:dev",
          expectedRevision: 1,
        })
      ).code,
    ).toBeUndefined();
    const w = await startAgent({ name: "Setup", repoIds: [web.id] });
    const terminals = w.body.terminals.map((t) => [t.name, t.command, t.port ?? null]);
    expect(terminals).toEqual([
      ["Agent", "agent run", null],
      ["Web", "pnpm web", 3000],
      ["API", "pnpm api:dev", 4000],
    ]);
  });
});

describe("app setup checks", () => {
  it("move your running workspaces on that repository to the configured services", async () => {
    const repos = await q<Array<{ id: string; slug: string }>>("repos.list", { projectId: ids.ferryman });
    const core = repos.find((r) => r.slug === "ferryman-core")!;
    const w0 = await startAgent({ projectId: ids.ferryman, name: "Setup later", repoIds: [core.id] });
    await settle();
    expect(
      (await m("repos.chooseSetupExample", { repoId: core.id, profile: "static", expectedRevision: 0 })).code,
    ).toBeUndefined();
    expect((await m("repos.runSetupChecks", { repoId: core.id, expectedRevision: 1 })).code).toBeUndefined();
    await settle();
    const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
    const updated = await applyAppSetup(ctx.db, {
      accountId: account!.id,
      ownerUserId: "user_pawel",
      repositoryId: core.id,
    });
    expect(updated).toBeGreaterThan(0);
    const w = await get(w0.id);
    expect(w.body.terminals.find((t) => t.service === "web")).toMatchObject({ command: "pnpm dev", status: "running" });
    expect((await events(w.id)).at(-1)!.text).toBe(
      "App setup passed. Configured services are running with sample app data.",
    );
  });
});

describe("cooperation", () => {
  it("accepts a handoff between one owner's agents and cancels pending ones on disconnect", async () => {
    const list = await q<Array<{ id: string; handoffs?: unknown; status: string }>>("agents.handoffs", {
      workspaceId: ids.pawelLumen,
    });
    expect(list).toHaveLength(1);
    const accepted = await m("agents.acceptHandoff", { workspaceId: ids.pawelLumen, handoffId: list[0]!.id });
    expect(accepted.data).toMatchObject({ status: "accepted" });
    const mine = await q<Array<{ id: string; slug: string }>>("agents.listMine", {});
    const authApi = mine.find((w) => w.slug === "auth-api")!.id;
    const sent = await m("agents.sendHandoff", {
      workspaceId: ids.pawelLumen,
      peerId: authApi,
      summary: "Return 429 after five attempts.",
      repos: ["lumen-api"],
      patches: [],
    });
    expect(sent.data).toMatchObject({ status: "pending", repos: ["lumen-api"] });
    await m("agents.disconnect", { workspaceId: ids.pawelLumen, peerId: authApi });
    const after = await q<Array<{ status: string }>>("agents.handoffs", { workspaceId: authApi });
    expect(after.at(-1)!.status).toBe("cancelled");
    expect((await get(ids.pawelLumen)).body.collaborators).toEqual([]);
  });
});

describe("app links", () => {
  it("routes a declared live app on its repository's arbitrary port", async () => {
    const started = await startAgent({ name: "Custom port" });
    const current = await get(started.id);
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({
        body: {
          ...current.body,
          engine: "live",
          live: { turn: "idle", steps: 0, processes: [{ name: "dashboard", port: 12001 }] },
          terminals: [
            {
              id: "app-dashboard",
              name: "Dashboard",
              port: 12001,
              status: "running",
              repo: "lumen-web",
              command: "pnpm dev",
              lines: [],
            },
          ],
        },
      })
      .where(eq(schema.agentWorkspaces.id, started.id));
    const link = await q<{ url: string | null }>("agents.livePreview", { workspaceId: started.id });
    expect(link.url).toBeTruthy();
    const token = new URL(link.url!).searchParams.get("__vt")!;
    expect(JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString()).p).toBe(12001);
    const bounced = await ctx.app.inject({
      method: "GET",
      url: `/preview-app/w/${started.id}?service=app-dashboard`,
      headers: { cookie: pawel.cookie },
    });
    expect(bounced.statusCode).toBe(302);
    const selected = new URL(String(bounced.headers.location)).searchParams.get("__vt")!;
    expect(JSON.parse(Buffer.from(selected.split(".")[0]!, "base64url").toString()).p).toBe(12001);
    const foreign = await ctx.app.inject({
      method: "GET",
      url: `/preview-app/w/${started.id}?service=app-dashboard`,
      headers: { cookie: sarah.cookie },
    });
    expect(foreign.statusCode).toBe(404);
  });

  /* cleanup area */
  it("serves the owner's mock preview from its own origin behind the ticket cookie", async () => {
    const link = await q<{ url: string | null }>("agents.livePreview", { workspaceId: ids.pawelLumen });
    /* Refetching the link returns the same URL, so an open iframe is never reloaded. */
    expect((await q<{ url: string | null }>("agents.livePreview", { workspaceId: ids.pawelLumen })).url).toBe(link.url);
    const url = new URL(link.url!);
    expect(url.hostname).toBe(`${ids.pawelLumen}.preview.localhost`);
    const ticket = url.searchParams.get("__vt")!;
    const traded = await previewReq(ids.pawelLumen, `/?__vt=${ticket}`);
    expect(traded.status).toBe(302);
    expect(String(traded.headers.location)).not.toContain("__vt");
    expect(String(traded.headers["set-cookie"])).toContain("SameSite=None");
    expect(String(traded.headers["set-cookie"])).toContain("Secure");
    expect(String(traded.headers["set-cookie"])).toContain("Partitioned");
    const cookie = String(traded.headers["set-cookie"]).split(";")[0]!;
    const state = await previewReq(ids.pawelLumen, "/preview-app/api/state", { cookie });
    expect(state.json()).toMatchObject({ owner: true });
    const anonymous = await previewReq(ids.pawelLumen, "/preview-app/api/state");
    expect(anonymous.json()).toMatchObject({ error: "This preview is private" });
    /* The API origin itself no longer serves the sample app. */
    const sameOrigin = await ctx.app.inject({ method: "GET", url: "/preview-app/api/state" });
    expect(sameOrigin.statusCode).toBe(404);
  });

  it("confines preview reads, writes and feedback to the workspace in its origin", async () => {
    const other = (await q<Ws[]>("agents.listMine", {})).find(
      (w) => w.id !== ids.pawelLumen && w.body.terminals.some((t) => t.port === 3000),
    )!;
    const cookie = `__Host-veltic_pv=${await bounceTicket(`/preview-app/w/${ids.pawelLumen}`, pawel)}`;
    const before = await get(other.id);
    const shared = await m("agents.shareApp", { workspaceId: other.id, audience: "public", hours: 24, mode: "live" });
    expect(shared.status, shared.message).toBe(200);
    const token = (shared.data as { link: string }).link.split("/").pop()!;
    const afterShare = await get(other.id);
    const selectors: Record<string, string>[] = [{ w: other.id }, { s: token }];
    for (const selector of selectors) {
      const state = await previewReq(ids.pawelLumen, `/preview-app/api/state?${new URLSearchParams(selector)}`, {
        cookie,
      });
      expect(state.status).toBe(404);
      for (const [path, data] of [
        ["data", { note: "Cross-workspace note" }],
        ["feedback", { body: "Cross-workspace feedback", destination: "agent" }],
      ] as const) {
        const response = await previewReq(ids.pawelLumen, `/preview-app/api/${path}`, {
          method: "POST",
          cookie,
          body: { ...selector, ...data },
        });
        expect(response.status).toBe(404);
      }
    }
    expect((await previewReq(other.id, `/preview-app/api/state?s=${token}`)).status).toBe(200);
    expect((await get(other.id)).body).toEqual(afterShare.body);
    expect(afterShare.body.appData).toEqual(before.body.appData);
  });
  it("grant only the chosen audience, follow live work, and stop on revocation", async () => {
    const created = await m("agents.shareApp", {
      workspaceId: ids.pawelLumen,
      audience: "project",
      hours: 168,
      mode: "live",
    });
    const grant = created.data as { id: string; link: string };
    const token = grant.link.split("/").pop();
    /* cleanup area: a signed-in viewer reaches the preview origin through the API
       bounce, which mints the ticket the preview server trades for its cookie. */
    const state = async (who: Session | null) =>
      previewReq(ids.pawelLumen, `/preview-app/api/state?s=${token}`, {
        ...(who ? { cookie: `__Host-veltic_pv=${await bounceTicket(`/preview-app/s/${token}`, who)}` } : {}),
      });
    expect((await state(sarah)).json()).toMatchObject({ owner: false, project: { name: "Lumen" } });
    expect((await state(null)).json()).toMatchObject({ error: "This preview is private" });
    const own = await previewReq(ids.pawelLumen, `/preview-app/api/state?w=${ids.pawelLumen}`, {
      cookie: `__Host-veltic_pv=${await bounceTicket(`/preview-app/w/${ids.pawelLumen}`, sarah)}`,
    });
    expect(own.json()).toMatchObject({ error: "This preview is private" });
    await m("agents.revokeAppLink", { grantId: grant.id });
    expect((await state(sarah)).json()).toMatchObject({ error: "This preview is private" });
    const page = await previewReq(ids.pawelLumen, `/preview-app/s/${token}`);
    expect(page.headers["content-type"]).toMatch(/text\/html/);
  });

  it("keeps a pinned tester version's data separate from the workspace", async () => {
    const created = await m("agents.shareApp", {
      workspaceId: ids.pawelLumen,
      audience: "public",
      hours: 24,
      mode: "pinned",
    });
    const token = (created.data as { link: string }).link.split("/").pop();
    const write = await previewReq(ids.pawelLumen, "/preview-app/api/data", {
      method: "POST",
      body: { s: token, note: "From a tester" },
    });
    expect(write.json()).toMatchObject({ notes: ["From a tester"] });
    expect((await get(ids.pawelLumen)).body.appData?.notes).toBeUndefined();
    const feedback = await previewReq(ids.pawelLumen, "/preview-app/api/feedback", {
      method: "POST",
      body: { s: token, body: "The button is hard to find." },
    });
    expect(feedback.json()).toMatchObject({ sent: false });
    expect((await get(ids.pawelLumen)).body.previewReports?.at(-1)).toMatchObject({ author: "tester", revision: 1 });
  });
});
