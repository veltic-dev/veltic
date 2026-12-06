import { runDueJobs, schema } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import type { GettingStarted, Project, Task, TaskProposal } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PiRun } from "../../../packages/agents/src/live/pi-run.ts";
import { velticTools, type VelticToolHost } from "../../../packages/agents/src/live/pi-tools.ts";
import { appendRunningNow } from "../../../packages/agents/src/live/running-now.ts";
import { jobHandlers } from "../src/jobs.ts";
import { loadIds } from "./fixtures/env.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

/* The live first run without a model: the real suggest_tasks tool and its host write the
   proposal, only the owner's accept reaches the board, and the checklist reads real state. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
const value = "proposal-secret-value-123456789";

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  const saved = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
    scope: "personal",
    name: "PROPOSAL_KEY",
    value,
    mode: "app",
    hosts: [],
    idempotencyKey: key(),
  });
  if (saved.status !== 200) throw new Error("Could not create the redaction fixture");
});
afterAll(() => ctx?.stop());

const mutate = (s: Session, name: string, input: object) =>
  trpc(ctx.app, s, "mutation", name, { ...input, idempotencyKey: key() });
const query = async <T>(s: Session, name: string, input: object) => {
  const res = await trpc(ctx.app, s, "query", name, input);
  expect(res.code, `${name} ${JSON.stringify(res)}`).toBeUndefined();
  return res.data as T;
};
const events = (s: Session, workspaceId: string) =>
  query<Array<{ seq: number; kind: string; text: string; data: Record<string, unknown> }>>(s, "agents.events", {
    workspaceId,
    after: 0,
  });
const workspaceRow = async (id: string) =>
  (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, id)))[0]!;
const suggestTool = async (workspaceId: string) => {
  const pi = new PiRun(
    { db: ctx.db, secret: "test", gatewayUrl: "http://gateway", log: () => {} },
    await workspaceRow(workspaceId),
    {} as Agentd,
  );
  const host = (pi as unknown as { host(): VelticToolHost }).host();
  const tool = velticTools(host).find((entry) => entry.name === "suggest_tasks")!;
  return (params: unknown) => tool.execute("suggest", params, undefined, undefined, {} as never);
};
const boardKeys = async (projectId: string) =>
  (await query<Task[]>(pawel, "board.listTasks", { projectId })).map((t) => t.key);

describe("suggest_tasks", () => {
  it("proposes tasks that reach the board only when the owner accepts them", async () => {
    const suggest = await suggestTool(ids.pawelLumen);
    const before = await boardKeys(ids.lumen);
    await expect(suggest({ tasks: [] })).rejects.toThrow(/expected array to have >=1/);
    await expect(suggest({ tasks: Array.from({ length: 6 }, (_, i) => ({ title: `Task ${i}` })) })).rejects.toThrow(
      /expected array to have <=5/,
    );

    const result = await suggest({
      tasks: [
        { title: "Add a weekly digest", detail: "Email members a summary every Monday." },
        { title: "Rate-limit sign-in", detail: `Use ${value} only on the server.` },
        { title: "Write a smoke test" },
      ],
    });
    expect(result.content).toMatchObject([{ type: "text", text: expect.stringContaining("Nothing is added") }]);
    expect(await boardKeys(ids.lumen)).toEqual(before);

    const proposal = (await events(pawel, ids.pawelLumen)).findLast((e) => e.kind === "suggestions")!;
    expect(proposal.data).toMatchObject({ proposal: true, tasks: [{ title: "Add a weekly digest" }, {}, {}] });
    expect(JSON.stringify(proposal)).not.toContain(value);
    expect(JSON.stringify(proposal)).toContain("[secret:PROPOSAL_KEY]");

    const input = { workspaceId: ids.pawelLumen, seq: proposal.seq, selected: [0, 2] };
    for (const who of [sarah, olga])
      expect((await mutate(who, "projects.acceptProposedTasks", input)).code).toBe("NOT_FOUND");
    const notAProposal = await mutate(pawel, "projects.acceptProposedTasks", { ...input, seq: 1 });
    expect(notAProposal.code).toBe("NOT_FOUND");

    const accepted = await mutate(pawel, "projects.acceptProposedTasks", input);
    expect(accepted.code, JSON.stringify(accepted)).toBeUndefined();
    const decision = accepted.data as TaskProposal & { seq: number };
    expect(decision).toMatchObject({ state: "added", seq: proposal.seq });
    expect(decision.added).toHaveLength(2);
    const board = await query<Task[]>(pawel, "board.listTasks", { projectId: ids.lumen });
    const added = board.filter((t) => decision.added.includes(t.key));
    expect(added.map((t) => [t.title, t.status, t.assigneeUserId])).toEqual([
      ["Add a weekly digest", "todo", "user_pawel"],
      ["Write a smoke test", "todo", "user_pawel"],
    ]);
    const createdEvents = await ctx.db
      .select()
      .from(schema.taskEvents)
      .where(and(eq(schema.taskEvents.projectId, ids.lumen), eq(schema.taskEvents.kind, "created")));
    expect(createdEvents.map((e) => e.taskId)).toEqual(expect.arrayContaining(added.map((t) => t.id)));
    const body = (await query<{ body: Record<string, unknown> }>(pawel, "agents.get", { workspaceId: ids.pawelLumen }))
      .body;
    expect(body.taskProposals).toMatchObject({ [proposal.seq]: { state: "added", added: decision.added } });

    expect((await mutate(pawel, "projects.acceptProposedTasks", input)).code).toBe("BAD_REQUEST");
    expect((await mutate(pawel, "projects.dismissProposedTasks", { ...input, selected: undefined })).code).toBe(
      "BAD_REQUEST",
    );
  });

  it("puts a proposal away without touching the board", async () => {
    const suggest = await suggestTool(ids.pawelLumen);
    await suggest({ tasks: [{ title: "Dark mode" }] });
    const proposal = (await events(pawel, ids.pawelLumen)).findLast((e) => e.kind === "suggestions")!;
    const before = await boardKeys(ids.lumen);
    const dismissed = await mutate(pawel, "projects.dismissProposedTasks", {
      workspaceId: ids.pawelLumen,
      seq: proposal.seq,
    });
    expect(dismissed.data).toEqual({ state: "dismissed", added: [], seq: proposal.seq });
    expect(await boardKeys(ids.lumen)).toEqual(before);
  });
});

describe("live first run", () => {
  it("marks the first agent, asks Veltic's harness to suggest tasks and leaves CLIs out of it", async () => {
    vi.stubEnv("MODEL_MODE", "live");
    /* Veltic AI needs the operator's Fireworks key in live mode; no request is made here. */
    vi.stubEnv("FIREWORKS_API_KEY", "test-only-key");
    try {
      for (const [source, model, asks] of [
        ["veltic", "DeepSeek V4.1 Flash", true],
        ["claude", "Claude Code", false],
      ] as const) {
        const res = await mutate(pawel, "projects.create", {
          name: `Live ${source}`,
          prompt: "A tiny page that lists my reading",
          preset: "custom",
          source,
          model,
        });
        expect(res.code, JSON.stringify(res)).toBeUndefined();
        const { workspaceId } = res.data as { workspaceId: string };
        const row = await workspaceRow(workspaceId);
        const body = row.body as Record<string, unknown>;
        expect(body.setup).toBeUndefined();
        expect(body.liveFirstRun).toMatchObject({ t0: expect.any(String) });
        const [opening] = await ctx.db
          .select()
          .from(schema.agentEvents)
          .where(eq(schema.agentEvents.workspaceId, workspaceId));
        expect(String((opening!.data as { instructions?: string }).instructions).includes("suggest_tasks")).toBe(asks);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("adds Next steps once, after the first agent's first finished turn", async () => {
    const row = await workspaceRow(ids.pawelFerryman);
    const withMarker = { ...(row.body as object), liveFirstRun: { t0: new Date().toISOString() } };
    await ctx.db.update(schema.agentWorkspaces).set({ body: withMarker }).where(eq(schema.agentWorkspaces.id, row.id));
    const stored = await events(pawel, row.id);
    await ctx.db.insert(schema.agentEvents).values({
      accountId: row.accountId,
      workspaceId: row.id,
      ownerUserId: row.ownerUserId,
      seq: (stored.at(-1)?.seq ?? 0) + 1,
      kind: "agent",
      text: "The first version runs.",
      data: {},
    });
    const agentd = { processes: async () => [] } as unknown as Agentd;
    await appendRunningNow(ctx.db, row, agentd);
    await appendRunningNow(ctx.db, row, agentd);
    const after = await events(pawel, row.id);
    expect(after.filter((e) => e.kind === "next")).toHaveLength(1);
    expect(after.at(-1)!.kind).toBe("next");
    expect(after.at(-2)!.text).toContain("The first version runs.");

    const other = await workspaceRow(ids.pawelLumen);
    await appendRunningNow(ctx.db, other, agentd);
    expect((await events(pawel, other.id)).some((e) => e.kind === "next")).toBe(false);
  });
});

describe("getting started", () => {
  it("ticks repository, agent, preview and merge from real state, for you only", async () => {
    const created = await mutate(pawel, "projects.create", {
      name: "Checklist",
      prompt: "A booking page for a climbing gym",
      preset: "fullstack",
      source: "veltic",
      model: "GPT-6 Astra",
    });
    const { project, taskId } = created.data as { project: Project; taskId: string };
    const read = () => query<GettingStarted>(pawel, "projects.gettingStarted", { projectId: project.id });
    const done = (g: GettingStarted) => Object.fromEntries(g.items.map((item) => [item.id, item.done]));

    expect(done(await read())).toEqual({ repository: true, agent: false, preview: false, merged: false });
    expect((await read()).items[0]!.detail).toBe("checklist · Veltic-hosted Git");
    for (const who of [sarah, olga])
      expect((await trpc(ctx.app, who, "query", "projects.gettingStarted", { projectId: project.id })).code).toBe(
        "NOT_FOUND",
      );

    await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 3_600_000), 60);
    const ready = await read();
    expect(done(ready)).toEqual({ repository: true, agent: true, preview: true, merged: false });
    expect(ready.items.find((item) => item.id === "preview")!.detail).toMatch(/on port \d+/);
    expect(ready.complete).toBe(false);

    const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
    await ctx.db.insert(schema.sharedChanges).values({
      accountId: task!.accountId,
      projectId: project.id,
      taskId,
      authorUserId: "user_pawel",
      status: "merged",
    });
    const merged = await read();
    expect(merged.complete).toBe(true);
    expect(merged.items.at(-1)!.detail).toBe(`${task!.key} merged into main`);
  });
});
