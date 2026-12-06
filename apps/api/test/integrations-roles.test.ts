import { runDueJobs, schema } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { buildSimPayload, signDelivery } from "../src/domains/integrations/sim/sim.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, viewer: Session, guest: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let accountId: string, installId: string;
const m = (who: Session, name: string, input: object) =>
  trpc(ctx.app, who, "mutation", name, { idempotencyKey: key(), ...input });
const q = (who: Session, name: string, input: object) => trpc(ctx.app, who, "query", name, input);

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, viewer, guest] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "viewer"),
    signIn(ctx.app, "guest"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  accountId = (await q(pawel, "account.me", {})).data.accountId;
  const install = await m(pawel, "integrations.connect", { projectId: ids.lumen, provider: "linear" });
  if (install.status !== 200) throw new Error(install.message);
  installId = install.data.id;
});
afterAll(() => ctx?.stop());

it("lets Viewers and Guests read project integration data while denying mutations", async () => {
  for (const who of [viewer, guest]) {
    for (const name of ["integrations.listEvents", "integrations.listMappings"])
      expect((await q(who, name, { installId })).status, name).toBe(200);
    expect((await q(who, "integrations.listInstalls", { projectId: ids.lumen })).status).toBe(200);
    for (const [name, input] of [
      ["integrations.connect", { projectId: ids.lumen, provider: "notion" }],
      ["integrations.disconnect", { installId, expectedRevision: 0 }],
      ["integrations.mapChannel", { installId, externalChannelId: "denied", externalChannelName: "Denied" }],
      ["integrations.linkAccount", { installId }],
      ["integrations.simulate", { installId, scenario: "linear_issue_delegated" }],
      ["integrations.importNotionPage", { installId, externalPageId: "anything" }],
    ] as const)
      expect((await m(who, name, input)).code, name).toBe("NOT_FOUND");
  }
});

it("uses a team-only Admin grant and rechecks permissions on idempotent retries", async () => {
  const [team] = await ctx.db.insert(schema.teams).values({ accountId, name: "Integration admins" }).returning();
  await ctx.db.insert(schema.teamMembers).values({ accountId, teamId: team!.id, userId: "user_sarah" });
  await ctx.db
    .insert(schema.teamProjects)
    .values({ accountId, teamId: team!.id, projectId: ids.ferryman, role: "admin" });
  const input = { projectId: ids.ferryman, provider: "teams", idempotencyKey: key() };
  try {
    expect((await m(sarah, "integrations.connect", input)).status).toBe(200);
    await ctx.db.update(schema.teamProjects).set({ role: "viewer" }).where(eq(schema.teamProjects.teamId, team!.id));
    expect((await q(sarah, "integrations.listInstalls", { projectId: ids.ferryman })).status).toBe(200);
    expect((await m(sarah, "integrations.connect", input)).code).toBe("NOT_FOUND");
  } finally {
    await ctx.db.delete(schema.teams).where(eq(schema.teams.id, team!.id));
  }
});

it("refuses a signed external assignment after the linked member becomes a Viewer", async () => {
  const linked = await m(sarah, "integrations.linkAccount", { installId });
  expect(linked.status).toBe(200);
  const before = await ctx.db.select().from(schema.agentWorkspaces);
  const tasksBefore = await ctx.db.select().from(schema.tasks);
  await ctx.db
    .update(schema.accountMembers)
    .set({ role: "viewer" })
    .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
  try {
    const deliveryId = key();
    const payload = buildSimPayload("linear_issue_delegated", {
      externalUserId: linked.data.externalUserId,
      externalUserName: "Sarah",
      deliveryId,
      channelId: "",
      channelName: "",
      sessionId: "",
      taskId: "",
      taskRevision: 0,
      shareId: "",
      shareRevision: 0,
      pendingActionId: "",
      now: new Date(),
    });
    const signed = signDelivery("linear", payload, deliveryId);
    expect(
      (
        await ctx.app.inject({
          method: "POST",
          url: `/hooks/linear/${installId}`,
          headers: signed.headers,
          payload: signed.rawBody,
        })
      ).statusCode,
    ).toBe(200);
    await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 500), 100);
    const [event] = await ctx.db
      .select()
      .from(schema.integrationInboundEvents)
      .where(eq(schema.integrationInboundEvents.deliveryId, deliveryId));
    expect(event?.result).toMatchObject({ action: "auth_required" });
    expect(await ctx.db.select().from(schema.agentWorkspaces)).toEqual(before);
    expect(await ctx.db.select().from(schema.tasks)).toEqual(tasksBefore);
  } finally {
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "member" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
  }
});
