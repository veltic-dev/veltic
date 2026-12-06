import { schema } from "@veltic/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { installTeamsData } from "../../../packages/db/src/teams-install.ts";
import { loadIds } from "./fixtures/env.ts";
import { signIn, startApp } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let ids: Awaited<ReturnType<typeof loadIds>>;
beforeAll(async () => {
  ctx = await startApp();
  const [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

it("backfills a project Admin without changing organization roles or losing memberships", async () => {
  const before = await ctx.db.select().from(schema.accountMembers);
  await ctx.db
    .update(schema.projectMembers)
    .set({ role: "member" })
    .where(eq(schema.projectMembers.projectId, ids.lumen));
  await installTeamsData(ctx.db);
  await installTeamsData(ctx.db);
  const members = await ctx.db
    .select()
    .from(schema.projectMembers)
    .where(eq(schema.projectMembers.projectId, ids.lumen));
  expect(members.find((m) => m.userId === "user_pawel")?.role).toBe("admin");
  expect(members.find((m) => m.userId === "user_sarah")?.role).toBe("member");
  expect(members).toHaveLength(4);
  expect(await ctx.db.select().from(schema.accountMembers)).toEqual(before);
});

it("dates historical baselines, appends only spend increments and is idempotent", async () => {
  const { agentWorkspaces, memberSpend } = schema;
  const [row] = await ctx.db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, ids.pawelLumen));
  const createdAt = new Date(Date.UTC(2025, 0, 1));
  await ctx.db.update(agentWorkspaces).set({ createdAt }).where(eq(agentWorkspaces.id, row!.id));
  await ctx.db.delete(memberSpend).where(eq(memberSpend.workspaceId, row!.id));
  await installTeamsData(ctx.db);
  await installTeamsData(ctx.db);
  let entries = await ctx.db.select().from(memberSpend).where(eq(memberSpend.workspaceId, row!.id));
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ source: "baseline", createdAt });
  const amount = entries[0]!.amount;
  await ctx.db
    .update(agentWorkspaces)
    .set({
      body: sql`jsonb_set(${agentWorkspaces.body}, '{usage,model}', to_jsonb((${agentWorkspaces.body}->'usage'->>'model')::numeric + 3))`,
    })
    .where(eq(agentWorkspaces.id, row!.id));
  entries = await ctx.db
    .select()
    .from(memberSpend)
    .where(and(eq(memberSpend.workspaceId, row!.id), eq(memberSpend.source, "metered")));
  expect(entries).toHaveLength(1);
  expect(entries[0]!.amount).toBeCloseTo(3);
  expect(entries[0]!.createdAt.getTime()).toBeGreaterThan(createdAt.getTime());
  const [total] = await ctx.db
    .select({ total: sql<number>`sum(${memberSpend.amount})` })
    .from(memberSpend)
    .where(eq(memberSpend.workspaceId, row!.id));
  expect(Number(total!.total)).toBeCloseTo(amount + 3);
});
