import { schema } from "@veltic/db";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { installWorkspaceBudget, WORKSPACE_BODY_MAX_BYTES } from "../../../packages/db/src/workspace-budget-install.ts";
import { cloneDatabase } from "./database.ts";

let ctx: Awaited<ReturnType<typeof cloneDatabase>>;
beforeAll(async () => {
  ctx = await cloneDatabase();
});
afterAll(async () => {
  await ctx?.drop();
});

it("refuses oversized bodies for direct inserts and updates before emitting realtime changes", async () => {
  const [workspace] = await ctx.db.select().from(schema.agentWorkspaces).limit(1);
  if (!workspace) throw new Error("Seed workspace missing");
  const body = { unbounded: "x".repeat(WORKSPACE_BODY_MAX_BYTES) };
  const failure = {
    cause: {
      code: "23514",
      constraint: "agent_workspaces_body_budget",
      message: expect.stringContaining("4 MiB budget"),
    },
  };
  await expect(
    ctx.db.update(schema.agentWorkspaces).set({ body }).where(eq(schema.agentWorkspaces.id, workspace.id)),
  ).rejects.toMatchObject(failure);
  await expect(
    ctx.db
      .insert(schema.agentWorkspaces)
      .values({ ...workspace, id: randomUUID(), slug: `oversized-${randomUUID()}`, body }),
  ).rejects.toMatchObject(failure);
  const [unchanged] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  expect(unchanged?.body).toEqual(workspace.body);
});

it("installs idempotently over legacy oversized rows and permits their compaction", async () => {
  const [workspace] = await ctx.db.select().from(schema.agentWorkspaces).limit(1);
  if (!workspace) throw new Error("Seed workspace missing");
  await ctx.db.execute(sql`drop trigger agent_workspaces_body_budget on agent_workspaces`);
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: { legacy: "x".repeat(WORKSPACE_BODY_MAX_BYTES) } })
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  await installWorkspaceBudget(ctx.db);
  await installWorkspaceBudget(ctx.db);
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ revision: workspace.revision + 1 })
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: workspace.body })
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  const [compacted] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  expect(compacted?.body).toEqual(workspace.body);
});

it("projects workspace realtime wakeups from scalar columns only", async () => {
  const [workspace] = await ctx.db.select().from(schema.agentWorkspaces).limit(1);
  if (!workspace) throw new Error("Seed workspace missing");
  await ctx.db.delete(schema.realtimePending);
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ revision: workspace.revision + 1 })
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  const pending = await ctx.db
    .select()
    .from(schema.realtimePending)
    .where(eq(schema.realtimePending.topic, "agent_workspaces"));
  expect(pending.map((event) => event.scopeKey).sort()).toEqual(
    [
      `${workspace.accountId}:account:${workspace.ownerUserId}`,
      `${workspace.accountId}:workspace:${workspace.id}`,
    ].sort(),
  );
  const result = await ctx.db.execute<{ definition: string }>(
    sql`select pg_get_functiondef('realtime_change()'::regprocedure) as definition`,
  );
  const workspaceBranch = result.rows[0]?.definition.split("elsif TG_OP = 'DELETE'")[0] ?? "";
  expect(workspaceBranch).toContain("TG_TABLE_NAME = 'agent_workspaces'");
  expect(workspaceBranch).not.toMatch(/to_jsonb\((NEW|OLD)\)|\.body/);
});
