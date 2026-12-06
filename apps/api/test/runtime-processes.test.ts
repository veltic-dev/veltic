import { schema } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import type { WorkspaceBody } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { syncLogs } from "../../../packages/agents/src/live/runner.ts";
import { startApp } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(async () => {
  await ctx?.stop();
});

it("stores the OOM process reason and emits one private event across repeated polling", async () => {
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.slug, "email-signin"));
  const body = workspace!.body as WorkspaceBody;
  body.live = {
    turn: "idle",
    steps: 0,
    processes: [{ name: "web", command: "pnpm dev", cwd: "lumen-web", port: 12000 }],
  };
  body.terminals.push({
    id: "app-web",
    name: "Web",
    repo: "lumen-web",
    command: "pnpm dev",
    port: 12000,
    status: "running",
    lines: [],
  });
  await ctx.db.update(schema.agentWorkspaces).set({ body }).where(eq(schema.agentWorkspaces.id, workspace!.id));
  const killedAt = Date.now();
  let logs = {
    lines: [] as Array<{ seq: number; text: string }>,
    status: "exited",
    exitCode: 137,
    stopReason: "Stopped: out of memory",
    lastOomAt: killedAt,
  };
  const fake = { logs: async () => logs } as unknown as Agentd;
  const poll = async () => {
    const [row] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, workspace!.id));
    await syncLogs({ db: ctx.db } as Parameters<typeof syncLogs>[0], row!, fake);
  };
  await poll();
  await poll();
  const [updated] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, workspace!.id));
  expect((updated!.body as WorkspaceBody).terminals.find((t) => t.id === "app-web")?.status).toBe(
    "Stopped: out of memory",
  );
  expect((updated!.body as WorkspaceBody).live?.processes?.[0]).toMatchObject({
    stopReason: "Stopped: out of memory",
    lastOomAt: killedAt,
  });
  const events = await ctx.db
    .select()
    .from(schema.agentEvents)
    .where(
      and(
        eq(schema.agentEvents.workspaceId, workspace!.id),
        eq(schema.agentEvents.text, "web: Stopped: out of memory"),
      ),
    );
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    ownerUserId: workspace!.ownerUserId,
    accountId: workspace!.accountId,
    data: { process: "web", reason: "out-of-memory" },
  });
  logs = { ...logs, status: "running", exitCode: 0, stopReason: "", lastOomAt: killedAt + 1 };
  await poll();
  await poll();
  const restarted = await ctx.db
    .select()
    .from(schema.agentEvents)
    .where(
      and(
        eq(schema.agentEvents.workspaceId, workspace!.id),
        eq(schema.agentEvents.text, "web: Stopped: out of memory"),
      ),
    );
  expect(restarted).toHaveLength(2);
});
