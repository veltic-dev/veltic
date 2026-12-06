import { schema } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
});
afterAll(() => ctx?.stop());

it("bills shared desks by name, keeps personal desks in their owner's total and filters project membership", async () => {
  const projects = (await trpc(ctx.app, pawel, "query", "projects.list", {})).data as Array<{
    id: string;
    key: string;
  }>;
  const lumen = projects.find((project) => project.key === "LUM")!.id;
  const ferryman = projects.find((project) => project.key === "FRY")!.id;
  const before = (await trpc(ctx.app, pawel, "query", "teams.spend", {})).data;
  const create = async (name: string, scope: string, projectId?: string, session = pawel) => {
    const response = await trpc(ctx.app, session, "mutation", "desks.create", {
      scope,
      name,
      ...(projectId ? { projectId } : {}),
      templateId: scope === "personal" ? "overnight" : "market",
      idempotencyKey: key(),
    });
    expect(response.status, response.message).toBe(200);
    return (await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, response.data.id)))[0]!;
  };
  const organization = await create("Billing market desk", "organization");
  const project = await create("Billing project desk", "project", lumen);
  const hidden = await create("Ferryman confidential desk", "project", ferryman);
  const personal = await create("Sarah private desk name", "personal", undefined, sarah);
  for (const [desk, costUsd] of [
    [organization, 1.25],
    [project, 1.5],
    [hidden, 3.75],
    [personal, 2.5],
  ] as const) {
    await ctx.db.insert(schema.productAgentRuns).values({
      accountId: desk.accountId,
      projectId: desk.projectId,
      agentId: desk.id,
      versionId: desk.activeVersionId,
      scheduledFor: new Date(),
      status: "succeeded",
      settings: desk.settings,
      costUsd,
      completedAt: new Date(),
    });
  }
  const owner = (await trpc(ctx.app, pawel, "query", "teams.spend", {})).data;
  expect(owner.desks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: organization.id, name: organization.name, scopeName: "Larkspur", total: 1.25 }),
      expect.objectContaining({ id: project.id, name: project.name, scopeName: "Lumen", total: 1.5 }),
      expect.objectContaining({ id: hidden.id, total: 3.75 }),
    ]),
  );
  expect(JSON.stringify(owner)).not.toContain(personal.name);
  expect(
    owner.members.find((member: { id: string }) => member.id === "user_sarah").total -
      before.members.find((member: { id: string }) => member.id === "user_sarah").total,
  ).toBeCloseTo(2.5);
  expect(owner.total - before.total).toBeCloseTo(9);
  await ctx.db
    .update(schema.accountMembers)
    .set({ role: "billing" })
    .where(
      and(eq(schema.accountMembers.accountId, organization.accountId), eq(schema.accountMembers.userId, "user_sarah")),
    );
  const billing = await trpc(ctx.app, sarah, "query", "teams.spend", {});
  expect(billing.status, billing.message).toBe(200);
  expect(billing.data.desks.map((desk: { id: string }) => desk.id)).toContain(organization.id);
  expect(billing.data.desks.map((desk: { id: string }) => desk.id)).toContain(project.id);
  expect(JSON.stringify(billing.data)).not.toMatch(/Ferryman confidential desk|Sarah private desk name/);
  const otherAccount = await trpc(ctx.app, olga, "query", "teams.spend", {});
  expect(JSON.stringify(otherAccount.data)).not.toContain(organization.name);
  expect((await trpc(ctx.app, null, "query", "teams.spend", {})).status).toBe(401);
});
