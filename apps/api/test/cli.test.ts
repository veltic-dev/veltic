import { CliRun, pollSignIn } from "@veltic/agents";
import { schema } from "@veltic/db";
import type { Agentd, ProcessInfo } from "@veltic/sandbox";
import { classifyKnownHost, json, runningNow, toolActivity, type CodingCli, type WorkspaceBody } from "@veltic/shared";
import { asc, eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CLIS } from "../../../packages/agents/src/live/cli/specs.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

/* An official coding CLI as a live agent, against a stand-in sandbox that replays a real
   Codex run (packages/agents/src/live/cli/fixtures): what reaches the conversation, the
   workspace and the CLI, without a model or a sign-in. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
const CODEX = readFileSync(
  new URL("../../../packages/agents/src/live/cli/fixtures/codex.jsonl", import.meta.url),
  "utf8",
);
const MUSE = readFileSync(
  new URL("../../../packages/agents/src/live/cli/fixtures/muse.jsonl", import.meta.url),
  "utf8",
);
const DEVICE_LOGIN = [
  "Follow these steps to sign in with ChatGPT using device code authorization:",
  "1. Open this link in your browser and sign in to your account",
  "   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m",
  "2. Enter this one-time code (expires in 15 minutes)",
  "   \x1b[94mRYK6-KGIB7\x1b[0m",
];
const MUSE_DEVICE_LOGIN = [
  "Open this page in your browser to sign in to Muse Code:",
  "https://auth.meta.com/device",
  "Enter this one-time code: ABCD-EFGH",
];

beforeAll(async () => {
  ctx = await startApp();
  pawel = await signIn(ctx.app, "pawel");
  ids = await loadIds(ctx.app, pawel, await signIn(ctx.app, "sarah"));
});
afterAll(() => ctx?.stop());

/* A seeded workspace made into a live coding CLI agent with one unread message. */
async function codexAgent(message: string, source: CodingCli = "codex") {
  const { agentWorkspaces, agentTranscripts, agentEvents } = schema;
  const [w] = await ctx.db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, ids.pawelLumen));
  const body = w!.body as WorkspaceBody;
  const live: WorkspaceBody = {
    ...body,
    engine: "live",
    aiAccess: { source, session: 1 },
    live: { turn: "idle", steps: 0, cli: {} },
    terminals: body.terminals.filter((t) => t.id === "agent"),
  };
  await ctx.db
    .update(agentWorkspaces)
    .set({ body: live, status: "done", model: source === "muse" ? "muse-wonder-full-1.0" : "GPT-6 Astra" })
    .where(eq(agentWorkspaces.id, w!.id));
  const seen = await ctx.db
    .select({ seq: agentEvents.seq })
    .from(agentEvents)
    .where(eq(agentEvents.workspaceId, w!.id))
    .orderBy(asc(agentEvents.seq));
  await ctx.db
    .insert(agentTranscripts)
    .values({
      workspaceId: w!.id,
      accountId: w!.accountId,
      ownerUserId: w!.ownerUserId,
      base: body.files,
      consumedSeq: seen.at(-1)?.seq ?? 0,
    })
    .onConflictDoUpdate({ target: agentTranscripts.workspaceId, set: { consumedSeq: seen.at(-1)?.seq ?? 0 } });
  const sent = await trpc(ctx.app, pawel, "mutation", "agents.send", {
    workspaceId: w!.id,
    message,
    idempotencyKey: key(),
  });
  expect(sent.code).toBeUndefined();
  return row();
}
const row = async () =>
  (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen)))[0]!;
const events = async () =>
  (
    await ctx.db
      .select()
      .from(schema.agentEvents)
      .where(eq(schema.agentEvents.workspaceId, ids.pawelLumen))
      .orderBy(asc(schema.agentEvents.seq))
  ).map((event) => ({ ...event, data: json.parse(event.data) }));

/* The sandbox, as far as a CLI run uses it. */
function sandbox(options: {
  signedIn: boolean;
  fixture?: string;
  login?: string[];
  changed?: Record<string, string>;
  sidecar?: Array<Record<string, unknown>>;
}) {
  const fixture = options.fixture ?? CODEX;
  const state = {
    signedIn: options.signedIn,
    started: [] as Array<{ name: string; command: string; env?: Record<string, string> }>,
    written: {} as Record<string, string>,
    running: new Set<string>(),
    apps: new Map<string, ProcessInfo>(),
    outRead: false,
  };
  const agentd = {
    workspaceHealth: async () => ({
      ok: true,
      root: "/workspace",
      agentdDir: "/opt/veltic",
      os: "linux",
      arch: "x64",
      host: false,
      apple: null,
    }),
    egressPolicy: async () => ({ ok: true }),
    egressEvents: async () => ({ events: [], uses: [], cursor: 0, generation: "cli-test" }),
    egressSecrets: async () => ({ ok: true, intercepting: true, rejected: [] }),
    exec: async (command: string) => ({
      code: command.startsWith("command -v") || state.signedIn ? 0 : 1,
      stdout: "",
      stderr: "",
      timedOut: false,
    }),
    writeFiles: async (files: Record<string, string>) => {
      Object.assign(state.written, files);
      return { ok: true };
    },
    deleteFiles: async () => ({ ok: true }),
    startProcess: async (input: { name: string; command: string; env?: Record<string, string> }) => {
      state.started.push(input);
      state.running.add(input.name);
      return { name: input.name };
    },
    stopProcess: async (name: string) => {
      state.running.delete(name);
      return { ok: true };
    },
    processes: async () => [
      ...state.started.map((p) => ({
        name: p.name,
        command: p.command,
        cwd: "/workspace/lumen-web",
        status: state.running.has(p.name) ? "running" : "exited",
        exitCode: 0,
        startedAt: 0,
        lastSeq: 0,
      })),
      ...state.apps.values(),
    ],
    logs: async () => ({
      lines: (options.login ?? DEVICE_LOGIN).map((text, i) => ({ seq: i + 1, text })),
      status: "running",
    }),
    tail: async (path: string, offset: number) => {
      if (/run-\d+\.jsonl$/.test(path) && offset === 0) {
        state.outRead = true;
        state.running.delete("agent-cli");
        return { text: fixture, offset: Buffer.byteLength(fixture), size: Buffer.byteLength(fixture) };
      }
      if (path.endsWith("events.jsonl") && offset === 0 && state.outRead) {
        const app = {
          name: "web",
          command: "npm run dev",
          cwd: "lumen-web",
          repo: "lumen-web",
          port: 5173,
          recommended: true,
          status: "running" as const,
        };
        state.apps.set(app.name, { ...app, exitCode: null, startedAt: 0, lastSeq: 0 });
        const text =
          [{ type: "app", ...app, service: "web" }, ...(options.sidecar ?? [])]
            .map((event) => JSON.stringify(event))
            .join("\n") + "\n";
        return { text, offset: text.length, size: text.length };
      }
      return { text: "", offset, size: offset };
    },
    changes: async () => ({ changed: options.changed ?? { "hello.txt": "hi\n" }, deleted: [], skipped: [] }),
    readFile: async () => ({ content: null }),
  };
  return { agentd: agentd as unknown as Agentd, state };
}

describe("a coding CLI as a live agent", () => {
  it("runs the owner's message and shows the CLI's replies, steps, files and apps", async () => {
    const w = await codexAgent("Add hello.txt and check it");
    expect(w).toMatchObject({ status: "running", body: { live: { turn: "pending" } } });
    const { agentd, state } = sandbox({ signedIn: true });
    const run = new CliRun(
      { db: ctx.db, secret: "cli-integration-test", log: () => undefined },
      w,
      agentd,
      "codex",
    ).start();
    await run.done;

    const [launched] = state.started;
    expect(launched?.name).toBe("agent-cli");
    expect(launched?.command).toMatch(/^codex exec --json --skip-git-repo-check --dangerously-bypass/);
    expect(launched?.command).toContain("-m 'gpt-6-astra'");
    expect(launched?.env).toEqual({ HOME: "/workspace/.veltic/home" });
    expect(state.written[".veltic/cli/prompt-1.md"]).toContain("Add hello.txt and check it");
    expect(state.written[".veltic/cli/prompt-1.md"]).toContain("[Veltic: the workspace as it starts.");
    expect(state.written[".veltic/home/.codex/AGENTS.md"]).toContain("start_app");

    const all = await events();
    const after = all.slice(all.findIndex((e) => e.text === "Add hello.txt and check it"));
    expect(after.map((event) => event.kind)).toEqual(["user", "agent", "tool", "tool", "agent"]);
    expect(after[1]).toMatchObject({ text: "I’ll create hello.txt and run `cat hello.txt`.", data: { stepId: null } });
    const activities = after
      .filter((event) => event.kind === "tool")
      .map((event) => toolActivity.parse(event.data.tool));
    expect(activities).toMatchObject([
      { id: "item_1", kind: "command", status: "completed", stepId: null },
      { id: "item_2", kind: "command", status: "completed", stepId: null },
    ]);
    for (const activity of activities) {
      expect(activity.description.length).toBeGreaterThan(0);
      expect(activity.description.length).toBeLessThanOrEqual(80);
      expect(activity.durationMs).toBeGreaterThanOrEqual(0);
    }
    const final = after.at(-1)!;
    expect(final.data.reportBaseText).toBe(
      "I created hello.txt containing “hi” and ran `cat hello.txt`, which printed “hi”.",
    );
    expect(final.text).toContain("**Running now**");
    const report = runningNow.parse(final.data.runningNow);
    expect(report.services).toEqual([
      {
        repo: "lumen-web",
        name: "web",
        port: 5173,
        status: "running",
        recommended: true,
        previewUrl: `/preview-app/w/${w.id}?service=app-web`,
      },
      { repo: "lumen-api", name: null, port: null, status: "nothing running", recommended: false, previewUrl: null },
    ]);
    expect(report.missingKeys).toEqual([]);

    const done = await row();
    const body = done.body as WorkspaceBody;
    expect(done.status).toBe("done");
    expect(body.live?.turn).toBe("idle");
    expect(body.live?.cli).toMatchObject({
      session: "01a12e19-6836-7c62-9dd4-fce74aedae15",
      runs: 1,
      tokens: { output: 109, cacheRead: 26496 },
    });
    expect(body.live?.cli?.run).toBeUndefined();
    expect(body.files["lumen-web"]?.["hello.txt"]).toBe("hi\n");
    expect(body.terminals.find((t) => t.id === "app-web")).toMatchObject({
      port: 5173,
      service: "web",
      repo: "lumen-web",
      recommended: true,
      status: "running",
    });
  });

  it("attributes same-poll tools and messages to an MCP plan before its sidecar is consumed", async () => {
    const message = "Map the repositories, create the file and check it";
    const w = await codexAgent(message);
    const priorTools = (await events())
      .filter((event) => event.kind === "tool")
      .map((event) => ({ seq: event.seq, tool: event.data.tool }));
    const items = [{ id: "map-and-check", text: "Map repositories and check the file", status: "in_progress" }];
    const planCall = JSON.stringify({
      type: "item.completed",
      item: {
        id: "plan-before-output",
        type: "mcp_tool_call",
        server: "veltic",
        tool: "plan",
        arguments: { items },
        status: "completed",
      },
    });
    const { agentd } = sandbox({
      signedIn: true,
      fixture: `${planCall}\n${CODEX}`,
      sidecar: [{ type: "plan", items }],
    });
    await new CliRun(
      { db: ctx.db, secret: "cli-plan-attribution-test", log: () => undefined },
      w,
      agentd,
      "codex",
    ).start().done;
    const all = await events();
    expect(
      all
        .filter((event) => priorTools.some((prior) => prior.seq === event.seq))
        .map((event) => ({ seq: event.seq, tool: event.data.tool })),
    ).toEqual(priorTools);
    const after = all.slice(all.findIndex((event) => event.kind === "user" && event.text === message));
    const activities = after
      .filter((event) => event.kind === "tool")
      .map((event) => toolActivity.parse(event.data.tool));
    expect(activities).toHaveLength(2);
    expect(activities.every((activity) => activity.stepId === "map-and-check")).toBe(true);
    expect(activities.every((activity) => activity.kind === "command" && activity.status === "completed")).toBe(true);
    expect(activities.some((activity) => activity.name.includes("plan"))).toBe(false);
    const replies = after.filter((event) => event.kind === "agent");
    expect(replies).toHaveLength(2);
    expect(replies.every((event) => event.data.stepId === "map-and-check")).toBe(true);
    expect(((await row()).body as WorkspaceBody).live?.plan).toEqual(items);
  });

  it("syncs files changed by the MCP run_command tool", async () => {
    const message = "Generate command-only.txt with the command tool";
    const w = await codexAgent(message);
    const fixture =
      [
        { type: "thread.started", thread_id: "command-only-session" },
        { type: "turn.started" },
        {
          type: "item.completed",
          item: {
            id: "generate-command-file",
            type: "mcp_tool_call",
            server: "veltic",
            tool: "run_command",
            arguments: {
              command: "printf generated > command-only.txt",
              cwd: "lumen-web",
              description: "Generate the command output file",
            },
            status: "completed",
          },
        },
        {
          type: "item.completed",
          item: { id: "command-file-reply", type: "agent_message", text: "Created command-only.txt." },
        },
        { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
      ]
        .map((event) => JSON.stringify(event))
        .join("\n") + "\n";
    const { agentd } = sandbox({ signedIn: true, fixture, changed: { "command-only.txt": "generated" } });
    await new CliRun({ db: ctx.db, secret: "cli-command-sync-test", log: () => undefined }, w, agentd, "codex").start()
      .done;
    const done = await row();
    expect(done.status).toBe("done");
    expect((done.body as WorkspaceBody).files["lumen-web"]?.["command-only.txt"]).toBe("generated");
    const all = await events();
    const after = all.slice(all.findIndex((event) => event.kind === "user" && event.text === message));
    const activities = after
      .filter((event) => event.kind === "tool")
      .map((event) => toolActivity.parse(event.data.tool));
    expect(activities).toMatchObject([
      {
        name: "run_command",
        kind: "command",
        description: "Generate the command output file",
        repo: "lumen-web",
        status: "completed",
      },
    ]);
  });

  it("asks the owner to sign in with the CLI's own code, then carries on", async () => {
    const w = await codexAgent("Next step");
    const { agentd, state } = sandbox({ signedIn: false });
    await new CliRun({ db: ctx.db, secret: "cli-integration-test", log: () => undefined }, w, agentd, "codex").start()
      .done;
    expect(state.started.map((p) => [p.name, p.command])).toEqual([["cli-signin", "codex login --device-auth"]]);
    const waiting = await row();
    expect(waiting.status).toBe("waiting");
    expect((waiting.body as WorkspaceBody).live?.cli?.signin).toMatchObject({
      url: "https://auth.openai.com/codex/device",
      code: "RYK6-KGIB7",
      paste: false,
    });
    const card = (await events()).at(-1)!;
    expect(card.data).toMatchObject({ signin: { tool: "codex", code: "RYK6-KGIB7" } });
    expect(card.text).toContain("Veltic never sees it");
    await new CliRun(
      { db: ctx.db, secret: "cli-integration-test", log: () => undefined },
      waiting,
      agentd,
      "codex",
    ).start().done;
    expect(
      (await events()).filter((event) => (event.data as { signin?: unknown }).signin && event.seq >= card.seq),
    ).toHaveLength(1);
    expect(state.started).toHaveLength(1);

    /* The owner approves on OpenAI's page; the CLI's sign-in ends. */
    state.signedIn = true;
    state.running.delete("cli-signin");
    await pollSignIn({ db: ctx.db, secret: "cli-integration-test", log: () => undefined }, waiting, agentd, "codex");
    const signed = await row();
    expect(signed.status).toBe("running");
    expect((signed.body as WorkspaceBody).live).toMatchObject({ turn: "pending" });
    expect((signed.body as WorkspaceBody).live?.cli?.signin).toBeUndefined();
    expect((await events()).at(-1)?.text).toBe("Veltic: signed in to Codex. It's starting on your message.");
  });

  it("explains that Claude Code's pasted sign-in code passes through Veltic without being kept", async () => {
    const w = await codexAgent("Next Claude step", "claude");
    const { agentd } = sandbox({
      signedIn: false,
      login: ["https://claude.ai/oauth/authorize?client_id=example"],
    });
    await new CliRun({ db: ctx.db, secret: "cli-integration-test", log: () => undefined }, w, agentd, "claude").start()
      .done;
    const card = (await events()).at(-1)!;
    expect(card.data).toMatchObject({ signin: { tool: "claude", paste: true } });
    expect(card.text).toContain("The code you paste goes to Claude Code in this workspace; Veltic doesn't keep it.");
    expect(card.text).not.toContain("Veltic never sees");
  });

  it("runs Muse with persistent config, syncs its files and resumes without inventing usage", async () => {
    const w = await codexAgent("Write hello.txt, read it and print ok", "muse");
    const { agentd, state } = sandbox({ signedIn: true, fixture: MUSE, changed: { "hello.txt": "ok" } });
    await new CliRun({ db: ctx.db, secret: "cli-integration-test", log: () => undefined }, w, agentd, "muse").start()
      .done;

    const launched = state.started[0]!;
    expect(launched.name).toBe("agent-cli");
    expect(launched.command).toMatch(/^muse exec /);
    expect(launched.command).toContain("--json");
    expect(launched.command).toContain("--approval-mode never");
    expect(launched.command).toContain("--model 'muse-wonder-full-1.0'");
    expect(launched.env).toMatchObject({
      HOME: "/workspace/.veltic/home",
      XDG_CONFIG_HOME: "/workspace/.veltic/home/.config",
      XDG_DATA_HOME: "/workspace/.veltic/home/.local/share",
      XDG_CACHE_HOME: "/workspace/.veltic/home/.cache",
      MUSE_AUTH_PATH: "/workspace/.veltic/home/.config/muse/auth.json",
      MUSE_LOGIN: "0",
    });
    const settings = JSON.parse(state.written[".veltic/home/.config/muse/settings.json"]!);
    expect(settings).toMatchObject({
      mcpServers: { veltic: { command: "node", args: ["/opt/veltic/mcp.mjs"] } },
    });
    expect(state.written[".veltic/cli/prompt-1.md"]).toContain("Write hello.txt, read it and print ok");

    const done = await row();
    const body = done.body as WorkspaceBody;
    expect(done.status).toBe("done");
    expect(body.live?.cli?.session).toEqual(expect.any(String));
    expect(body.live?.cli?.telemetry).toMatchObject({
      status: "unmetered",
      note: expect.stringMatching(/usage|token/i),
    });
    expect(body.live?.cli?.tokens?.input ?? 0).toBe(0);
    expect(body.live?.cli?.tokens?.output ?? 0).toBe(0);
    expect(body.usage.model).toBe((w.body as WorkspaceBody).usage.model);
    expect(body.files["lumen-web"]?.["hello.txt"]).toBe("ok");
    const all = await events();
    const after = all.slice(all.findIndex((e) => e.text === "Write hello.txt, read it and print ok"));
    expect(after).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "agent", data: expect.objectContaining({ reportBaseText: "ok" }) }),
      ]),
    );
    const edit = after.find((event) => event.kind === "tool" && toolActivity.parse(event.data.tool).kind === "edit");
    expect(edit).toBeDefined();
    expect(toolActivity.parse(edit!.data.tool)).toMatchObject({
      description: "Wrote hello.txt",
      status: "completed",
      stepId: null,
    });
    const final = after.findLast((event) => event.kind === "agent")!;
    expect(final.text).toMatch(/^ok\n\n\*\*Running now\*\*/);
    expect(runningNow.parse(final.data.runningNow).services).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ repo: "lumen-web", status: "running", port: 5173 }),
        expect.objectContaining({ repo: "lumen-api", status: "nothing running", previewUrl: null }),
      ]),
    );
    expect(after.some((e) => e.kind === "system" && /unmetered/i.test(e.text))).toBe(true);

    const sent = await trpc(ctx.app, pawel, "mutation", "agents.send", {
      workspaceId: w.id,
      message: "Confirm the file once more",
      idempotencyKey: key(),
    });
    expect(sent.code).toBeUndefined();
    await new CliRun(
      { db: ctx.db, secret: "cli-integration-test", log: () => undefined },
      await row(),
      agentd,
      "muse",
    ).start().done;
    expect(state.started[1]?.command).toContain(`--session-id '${body.live!.cli!.session}'`);
    expect(state.written[".veltic/cli/prompt-2.md"]).toContain("Confirm the file once more");
    expect(((await row()).body as WorkspaceBody).live?.cli?.runs).toBe(2);
  });

  it("syncs Muse edits made through an opaque execution tool", async () => {
    const w = await codexAgent("Make the file through code execution", "muse");
    expect((w.body as WorkspaceBody).files["lumen-web"]?.["opaque.txt"]).toBeUndefined();
    const { agentd } = sandbox({
      signedIn: true,
      fixture: MUSE.replaceAll('"write_file"', '"code_exec"'),
      changed: { "opaque.txt": "opaque execution" },
    });
    await new CliRun({ db: ctx.db, secret: "cli-integration-test", log: () => undefined }, w, agentd, "muse").start()
      .done;
    expect(((await row()).body as WorkspaceBody).files["lumen-web"]?.["opaque.txt"]).toBe("opaque execution");
  });

  it("shows Muse's device code and continues when its own sign-in completes", async () => {
    const w = await codexAgent("Continue in Muse", "muse");
    const login = [...MUSE_DEVICE_LOGIN];
    const { agentd, state } = sandbox({ signedIn: false, login });
    await new CliRun({ db: ctx.db, secret: "cli-integration-test", log: () => undefined }, w, agentd, "muse").start()
      .done;
    expect(state.started.map((p) => [p.name, p.command])).toEqual([["cli-signin", CLIS.muse.login]]);
    expect(state.started[0]?.env).toMatchObject({
      HOME: "/workspace/.veltic/home",
      XDG_CONFIG_HOME: "/workspace/.veltic/home/.config",
      XDG_DATA_HOME: "/workspace/.veltic/home/.local/share",
      XDG_CACHE_HOME: "/workspace/.veltic/home/.cache",
      MUSE_AUTH_PATH: "/workspace/.veltic/home/.config/muse/auth.json",
    });
    const waiting = await row();
    expect(waiting.status).toBe("waiting");
    expect((waiting.body as WorkspaceBody).live?.cli?.signin).toMatchObject({
      url: "https://auth.meta.com/device",
      code: "ABCD-EFGH",
      paste: false,
    });
    const card = (await events()).at(-1)!;
    expect(card.data).toMatchObject({ signin: { tool: "muse", name: "Muse Code", code: "ABCD-EFGH" } });
    expect(card.text).toContain("Meta's sign-in page");

    login.push(
      "The launcher download is ready. Sign in to Muse Code to continue:",
      "https://auth.meta.com/device?flow=login",
      "Enter this one-time code: IJKL-MNOP",
    );
    await pollSignIn({ db: ctx.db, secret: "cli-integration-test", log: () => undefined }, waiting, agentd, "muse");
    const renewed = await row();
    expect(renewed.status).toBe("waiting");
    expect((renewed.body as WorkspaceBody).live?.cli?.signin).toMatchObject({
      url: "https://auth.meta.com/device?flow=login",
      code: "IJKL-MNOP",
      paste: false,
    });
    expect((await events()).at(-1)?.data).toMatchObject({
      signin: { tool: "muse", url: "https://auth.meta.com/device?flow=login", code: "IJKL-MNOP" },
    });
    expect((await events()).at(-1)?.text).toContain("new code IJKL-MNOP");

    state.signedIn = true;
    state.running.delete("cli-signin");
    await pollSignIn({ db: ctx.db, secret: "cli-integration-test", log: () => undefined }, renewed, agentd, "muse");
    const signed = await row();
    expect(signed.status).toBe("running");
    expect((signed.body as WorkspaceBody).live).toMatchObject({ turn: "pending" });
    expect((signed.body as WorkspaceBody).live?.cli?.signin).toBeUndefined();
    expect((await events()).at(-1)?.text).toBe("Veltic: signed in to Muse Code. It's starting on your message.");
  });

  /* `veltic update`, 2026-11-14: the instance runner restarted and stopped the sandbox under a
     working CLI; the owner read the raw "The device disconnected" as the CLI's own error. */
  it("says plainly that the server restarted when the runner goes away mid-run", async () => {
    const w = await codexAgent("Add hello.txt and check it");
    const { agentd } = sandbox({ signedIn: true });
    const gone = {
      ...agentd,
      workspaceHealth: async () => {
        throw new Error("The device disconnected.");
      },
    } as unknown as Agentd;
    await new CliRun(
      { db: ctx.db, secret: "cli-integration-test", log: () => undefined, driver: { connected: () => false } },
      w,
      gone,
      "codex",
    ).start().done;
    const after = await row();
    expect(after.status).toBe("done");
    expect((after.body as WorkspaceBody).progress).toBe("Stopped: this server restarted · send a message to continue");
    const texts = (await events()).map((event) => event.text);
    expect(texts.at(-1)).toBe(
      "This server restarted while Codex was working, so its run stopped. Your files and changes are kept. Send a message to continue once the server is back.",
    );
    expect(texts).not.toContainEqual(expect.stringMatching(/device disconnected/));
  });

  it("types a pasted sign-in code only for the workspace's owner", async () => {
    const res = await trpc(ctx.app, pawel, "mutation", "agents.cliSignIn", {
      workspaceId: ids.pawelLumen,
      code: "abcd-1234",
      idempotencyKey: key(),
    });
    expect(res.code).toBe("BAD_REQUEST");
  });

  it("forwards required app denials while leaving optional telemetry blocked", async () => {
    const message = "Verify the app's community feed";
    const workspace = await codexAgent(message);
    const seq = (await events()).at(-1)!.seq;
    const hosts = ["telemetry.nextjs.org", "public.api.bsky.app", "telemetry.astro.build"];
    await ctx.db.insert(schema.agentEvents).values(
      hosts.map((host, index) => ({
        accountId: workspace.accountId,
        workspaceId: workspace.id,
        ownerUserId: workspace.ownerUserId,
        seq: seq + index + 1,
        kind: "system",
        text: `blocked: ${host}`,
        data: {
          egress: true,
          host,
          reason: "Host is not allowed",
          ...(classifyKnownHost(host) ? { knownHost: classifyKnownHost(host) } : {}),
        },
      })),
    );
    const { agentd, state } = sandbox({ signedIn: true });
    await new CliRun(
      { db: ctx.db, secret: "cli-optional-network-test", log: () => undefined },
      workspace,
      agentd,
      "codex",
    ).start().done;
    const input = state.written[".veltic/cli/prompt-1.md"]!;
    expect(input).toContain(message);
    expect(input).toContain("An app request to public.api.bsky.app was blocked");
    expect(input).toContain("request_secrets with secrets: [] and network:");
    expect(input).not.toContain("telemetry.nextjs.org");
    expect(input).not.toContain("telemetry.astro.build");
    expect(state.started.filter((process) => process.name === "agent-cli")).toHaveLength(1);
    expect((await row()).status).toBe("done");
  });
});
