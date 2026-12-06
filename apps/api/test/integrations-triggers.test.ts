import { runDueJobs, schema } from "@veltic/db";
import type { WorkspaceBody } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { signDelivery } from "../src/domains/integrations/sim/sim.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
const m = (name: string, input: object) => trpc(ctx.app, pawel, "mutation", name, { idempotencyKey: key(), ...input });
beforeAll(async () => {
  ctx = await startApp();
  pawel = await signIn(ctx.app, "pawel");
  sarah = await signIn(ctx.app, "sarah");
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

async function automate(
  baseId: string,
  who = pawel,
  event: "linear.labelled" | "linear.delegated" = "linear.labelled",
) {
  const [base] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, baseId));
  const body = structuredClone(base!.body) as WorkspaceBody;
  delete body.product;
  delete body.question;
  body.usage = { model: 0, compute: 0, limit: 10 };
  const [workspace] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({
      accountId: base!.accountId,
      projectId: base!.projectId,
      ownerUserId: base!.ownerUserId,
      slug: randomUUID(),
      name: "Integration automation",
      status: "done",
      body,
    })
    .returning();
  const saved = await trpc(ctx.app, who, "mutation", "settings.saveAutomation", {
    idempotencyKey: key(),
    workspaceId: workspace!.id,
    expectedRevision: 0,
    when: { kind: "trigger", event, repo: "", label: "", hook: "" },
    prompt: "Investigate {{integration.provider}} in {{integration.installId}}.",
    perRun: 0.25,
    cap: 2,
    report: "attention",
  });
  expect(saved.status, saved.message).toBe(200);
  return saved.data.id as string;
}

it("fires real project-scoped automations once per verified delivery and suppresses echoes", async () => {
  const automationId = await automate(ids.pawelLumen);
  const otherAutomation = await automate(ids.pawelFerryman);
  const connected = await m("integrations.connect", { projectId: ids.lumen, provider: "linear" });
  const installId = connected.data.id as string;
  const send = async (deliveryId: string, creator = "unlinked-external-user") => {
    const payload = {
      type: "Issue",
      action: "update",
      webhookTimestamp: Date.now(),
      data: { creator: { id: creator }, issue: { labels: "bug", identifier: "ENG-1042" } },
    };
    const signed = signDelivery("linear", payload, deliveryId);
    const reply = await ctx.app.inject({
      method: "POST",
      url: `/hooks/linear/${installId}`,
      headers: signed.headers,
      payload: signed.rawBody,
    });
    expect(reply.statusCode).toBe(200);
    return reply.json();
  };
  const deliveryId = key();
  await send(deliveryId);
  expect(await send(deliveryId)).toMatchObject({ duplicate: true });
  for (let i = 0; i < 3; i++) await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 500), 100);
  const runs = await ctx.db
    .select()
    .from(schema.automationRuns)
    .where(eq(schema.automationRuns.automationId, automationId));
  expect(runs).toHaveLength(1);
  expect(runs[0]!.renderedPrompt).toContain(`Investigate linear in ${installId}`);
  expect(
    await ctx.db.select().from(schema.automationRuns).where(eq(schema.automationRuns.automationId, otherAutomation)),
  ).toEqual([]);
  const [inbound] = await ctx.db
    .select()
    .from(schema.integrationInboundEvents)
    .where(eq(schema.integrationInboundEvents.deliveryId, deliveryId));
  expect(runs[0]!.sourceEventId).toBe(inbound!.id);
  await send(key(), "VELTIC");
  for (let i = 0; i < 2; i++) await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 500), 100);
  expect(
    await ctx.db.select().from(schema.automationRuns).where(eq(schema.automationRuns.automationId, automationId)),
  ).toHaveLength(1);
});

it("skips revoked automation owners without blocking a valid member's integration intake", async () => {
  const staleId = await automate(ids.sarahLumen, sarah, "linear.delegated");
  const validId = await automate(ids.pawelLumen, pawel, "linear.delegated");
  const connected = await m("integrations.connect", { projectId: ids.lumen, provider: "linear" });
  expect((await m("integrations.linkAccount", { installId: connected.data.id })).status).toBe(200);
  const [member] = await ctx.db
    .select()
    .from(schema.accountMembers)
    .where(eq(schema.accountMembers.userId, "user_sarah"));
  await ctx.db
    .delete(schema.accountMembers)
    .where(
      and(eq(schema.accountMembers.accountId, member!.accountId), eq(schema.accountMembers.userId, member!.userId)),
    );
  try {
    const result = await m("integrations.simulate", {
      installId: connected.data.id,
      scenario: "linear_issue_delegated",
    });
    expect(result.status).toBe(200);
    for (let i = 0; i < 3; i++) await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 500), 100);
    const [event] = await ctx.db
      .select()
      .from(schema.integrationInboundEvents)
      .where(eq(schema.integrationInboundEvents.deliveryId, result.data.deliveryId));
    expect(event).toMatchObject({ status: "processed", result: { action: "task_and_agent_started" } });
    expect(
      await ctx.db.select().from(schema.automationRuns).where(eq(schema.automationRuns.automationId, validId)),
    ).toHaveLength(1);
    expect(
      await ctx.db.select().from(schema.automationRuns).where(eq(schema.automationRuns.automationId, staleId)),
    ).toEqual([]);
  } finally {
    await ctx.db.insert(schema.accountMembers).values(member!);
  }
});
