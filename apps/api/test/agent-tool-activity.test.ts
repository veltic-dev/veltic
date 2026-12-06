import { schema } from "@veltic/db";
import { eq } from "drizzle-orm";
import type { ToolActivity } from "@veltic/shared";
import type { Agentd } from "@veltic/sandbox";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PiRun } from "../../../packages/agents/src/live/pi-run.ts";
import { interruptToolActivities } from "../../../packages/agents/src/live/tool-activity.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
const value = "private-tool-output-value-123456789";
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
    name: "ACTIVITY_KEY",
    value,
    mode: "app",
    hosts: [],
    idempotencyKey: key(),
  });
  if (saved.status !== 200) throw new Error("Could not create the tool redaction fixture");
});
afterAll(() => ctx?.stop());

it("persists one redacted row per pi tool, updates its sequence and keeps model messages separate", async () => {
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const run = new PiRun({ db: ctx.db, secret: "test", gatewayUrl: "http://unused", log: () => {} }, row!, {
    changes: async () => ({ changed: {}, deleted: [], skipped: [] }),
  } as unknown as Agentd);
  const handle = (run as unknown as { handle: (event: unknown) => Promise<void> }).handle.bind(run);
  const read = async () =>
    (await trpc(ctx.app, pawel, "query", "agents.events", { workspaceId: row!.id })).data as Array<{
      seq: number;
      kind: string;
      text: string;
      data: { tool?: ToolActivity };
    }>;
  const baseline = (await read()).length;
  for (const [id, name, args] of [
    ["command-1", "bash", { command: `echo ${value}` }],
    ["read-1", "read", { path: "/workspace/lumen-api/package.json" }],
    ["edit-1", "edit", { path: "/workspace/lumen-api/config.ts", oldText: value, newText: "configured" }],
  ] as const) {
    await handle({ type: "tool_execution_start", toolCallId: id, toolName: name, args });
    let events = await read();
    const start = events.find((event) => event.data.tool?.id === id)!;
    expect(start.kind).toBe("tool");
    expect(start.data.tool!.status).toBe("running");
    expect(JSON.stringify(start)).not.toContain(value);
    await handle({
      type: "tool_execution_update",
      toolCallId: id,
      toolName: name,
      partialResult: { content: [{ type: "text", text: `Partial ${value}` }] },
    });
    events = await read();
    expect(events.find((event) => event.seq === start.seq)?.data.tool?.output).toBe("Partial [secret:ACTIVITY_KEY]");
    await handle({
      type: "tool_execution_end",
      toolCallId: id,
      toolName: name,
      result: {
        content: [{ type: "text", text: `Final ${value}` }],
        structuredContent: { exit_code: name === "bash" ? 2 : undefined },
      },
      isError: name === "bash",
      durationMs: 1200,
    });
    events = await read();
    expect(events.filter((event) => event.data.tool?.id === id)).toHaveLength(1);
    expect(events.find((event) => event.seq === start.seq)?.data.tool).toMatchObject({
      status: name === "bash" ? "failed" : "completed",
      durationMs: 1200,
      output: "Final [secret:ACTIVITY_KEY]",
    });
  }
  await handle({ type: "message_end", message: { role: "assistant", content: [] } });
  await handle({ type: "turn_end" });
  let added = (await read()).slice(baseline);
  expect(added).toHaveLength(3);
  expect(added.every((event) => event.kind === "tool")).toBe(true);
  await handle({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "The app is ready." }] },
  });
  added = (await read()).slice(baseline);
  expect(added.filter((event) => event.kind === "agent").map((event) => event.text)).toEqual(["The app is ready."]);
  expect(JSON.stringify(added)).not.toContain(value);
  expect(JSON.stringify(added)).not.toContain("Started a shell command.");
  for (const who of [sarah, olga])
    expect((await trpc(ctx.app, who, "query", "agents.events", { workspaceId: row!.id })).status).toBe(404);
});

it("marks unfinished activities interrupted after a stop or restart without adding another event", async () => {
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const run = new PiRun({ db: ctx.db, secret: "test", gatewayUrl: "http://unused", log: () => {} }, row!, {} as Agentd);
  const handle = (run as unknown as { handle: (event: unknown) => Promise<void> }).handle.bind(run);
  await handle({
    type: "tool_execution_start",
    toolCallId: "interrupted-command",
    toolName: "bash",
    args: { command: "pnpm test" },
  });
  await interruptToolActivities(ctx.db, row!);
  await interruptToolActivities(ctx.db, row!);
  const events = await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, row!.id));
  const matches = events.filter(
    (event) => (event.data as { tool?: { id: string } }).tool?.id === "interrupted-command",
  );
  expect(matches).toHaveLength(1);
  expect(matches[0]!.data).toMatchObject({ tool: { status: "interrupted" } });
});

it("keeps browser screenshots with their tool when another command finishes first", async () => {
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const release = Promise.withResolvers<void>();
  const run = new PiRun({ db: ctx.db, secret: "test", gatewayUrl: "http://unused", log: () => {} }, row!, {
    browse: async () => {
      await release.promise;
      return {
        url: "/setup",
        viewport: { width: 1440, height: 900 },
        page: { top: 0, height: 900 },
        steps: [],
        console: [],
        text: "Setup complete",
        image: "dGVzdA==",
        mimeType: "image/png",
      };
    },
  } as unknown as Agentd);
  type Tool = { name: string; execute: () => Promise<unknown> };
  const internals = run as unknown as {
    handle: (event: unknown) => Promise<void>;
    withShots: (tools: Tool[]) => Array<{ execute: (id: string) => Promise<unknown> }>;
    host: () => { browse: (input: { port: number; path: string }) => Promise<unknown> };
  };
  await internals.handle({
    type: "tool_execution_start",
    toolCallId: "browser-shot",
    toolName: "browser",
    args: { path: "/setup" },
  });
  const browser = internals.withShots([
    { name: "browser", execute: () => internals.host().browse({ port: 3000, path: "/setup" }) },
  ])[0]!;
  const browsing = browser.execute("browser-shot");
  await internals.handle({
    type: "tool_execution_start",
    toolCallId: "other-command",
    toolName: "bash",
    args: { command: "pwd" },
  });
  await internals.handle({
    type: "tool_execution_end",
    toolCallId: "other-command",
    toolName: "bash",
    result: { content: [] },
    isError: false,
  });
  release.resolve();
  await browsing;
  await internals.handle({
    type: "tool_execution_end",
    toolCallId: "browser-shot",
    toolName: "browser",
    result: { content: [] },
    isError: false,
  });
  const events = await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, row!.id));
  const tools = events.map((event) => (event.data as { tool?: ToolActivity }).tool);
  expect(tools.find((tool) => tool?.id === "other-command")?.shots).toBeUndefined();
  const shots = tools.find((tool) => tool?.id === "browser-shot")?.shots;
  expect(shots).toHaveLength(1);
  const [shot] = await ctx.db.select().from(schema.agentShots).where(eq(schema.agentShots.id, shots![0]!));
  expect(shot?.path).toBe("/setup");
});
