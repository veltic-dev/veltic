import { runDueJobs, schema } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { jobHandlers } from "../../src/jobs.ts";
import { key, trpc } from "../helpers.ts";
import { randomUUID } from "node:crypto";
import { DESK_TEMPLATES, deskDefinition, productFinding } from "@veltic/shared";
import type { Fixtures } from "./env.ts";
export const deskFixtures: Fixtures = async ({ app, db, pawel, ids }) => {
  const created = await trpc(app, pawel, "mutation", "desks.create", {
    scope: "personal",
    name: "Private overnight desk",
    templateId: "overnight",
    idempotencyKey: key(),
  });
  if (!created.data) throw new Error(`Desk fixture creation failed: ${created.message}`);
  const deskId = created.data.id as string,
    versionId = created.data.activeVersionId as string;
  const queued = await trpc(app, pawel, "mutation", "desks.run", {
    deskId,
    expectedRevision: 0,
    idempotencyKey: key(),
  });
  if (!queued.data) throw new Error(`Desk fixture run failed: ${queued.message}`);
  await runDueJobs(db, jobHandlers, new Date(Date.now() + 1000));
  const [version] = await db.select().from(schema.deskVersions).where(eq(schema.deskVersions.id, versionId));
  const [memory] = await db
    .insert(schema.productAgentMemory)
    .values({ accountId: version!.accountId, agentId: deskId, key: "fixture", value: { reason: "private" } })
    .returning();
  let [desk] = await db
    .select()
    .from(schema.productAgents)
    .where(and(eq(schema.productAgents.id, deskId), eq(schema.productAgents.accountId, version!.accountId)));
  // Desk improvements
  const improvement = await trpc(app, pawel, "mutation", "desks.improve", {
    deskId,
    expectedRevision: desk!.revision,
    idempotencyKey: key(),
  });
  if (!improvement.data) throw new Error(`Desk improvement fixture failed: ${improvement.message}`);
  await runDueJobs(db, jobHandlers, new Date(Date.now() + 1000));
  const [proposal] = await db
    .select()
    .from(schema.deskImprovements)
    .where(eq(schema.deskImprovements.id, improvement.data.id));
  [desk] = await db.select().from(schema.productAgents).where(eq(schema.productAgents.id, deskId));
  const edit = { deskId, expectedRevision: desk!.revision, idempotencyKey: key() };
  const proposalEdit = { ...edit, proposalId: proposal!.id, proposalRevision: proposal!.proposalRevision };
  const publishDefinition = deskDefinition.parse({
    ...DESK_TEMPLATES.find((template) => template.id === "market")!.definition,
    tools: [],
    triggers: [],
    coverage: { projectIds: [ids.ferryman] },
    routing: { to: "brief" },
  });
  const publishing = await trpc(app, pawel, "mutation", "desks.create", {
    scope: "personal",
    name: "Private publishing fixture",
    templateId: "market",
    definition: publishDefinition,
    idempotencyKey: key(),
  });
  if (!publishing.data) throw new Error("Publishing fixture creation failed.");
  const publishingRunId = randomUUID(),
    itemId = randomUUID();
  await db.insert(schema.productAgentRuns).values({
    id: publishingRunId,
    accountId: version!.accountId,
    agentId: publishing.data.id,
    versionId: publishing.data.activeVersionId,
    settings: publishDefinition.settings,
    scheduledFor: new Date(),
    status: "succeeded",
    completedAt: new Date(),
    brief: {
      runId: publishingRunId,
      deskId: publishing.data.id,
      deskName: publishing.data.name,
      versionId: publishing.data.activeVersionId,
      draft: false,
      label: "Brief",
      headline: "One private finding.",
      items: [
        {
          id: itemId,
          product: { projectId: ids.ferryman, name: "Ferryman" },
          destination: "brief",
          change: "new",
          finding: productFinding.parse({
            fingerprint: "privacy-publishing",
            title: "A private finding",
            problem: "Published flow needs review.",
            evidence: [{ kind: "code", path: "README.md", note: "Verified published code" }],
            severity: "p2",
            confidence: 1,
            proposedChange: "Review the flow.",
            predictedMetric: "More finished flows",
          }),
        },
      ],
      omitted: 0,
      checked: [],
      costUsd: 0,
      sourcesCount: 0,
      createdAt: new Date().toISOString(),
    },
  });
  return {
    // Desk improvements
    "desks.improve": edit,
    "desks.improvements": { deskId },
    "desks.tryImprovement": proposalEdit,
    "desks.approveImprovement": proposalEdit,
    "desks.dismissImprovement": { ...proposalEdit, reason: "Keep the current definition." },
    "desks.improvementSchedule": { ...edit, enabled: true },
    "desks.templates": {},
    "desks.list": { scope: "personal" },
    "desks.create": { scope: "personal", name: "Fixture desk", templateId: "overnight", idempotencyKey: key() },
    "desks.update": { ...edit, definition: version!.definition },
    "desks.versions": { deskId },
    "desks.diffVersions": { deskId, fromVersionId: versionId, toVersionId: versionId },
    "desks.draftRun": { ...edit, versionId },
    "desks.promote": { ...edit, versionId },
    "desks.rollback": { ...edit, versionId },
    "desks.pause": edit,
    "desks.resume": edit,
    "desks.run": edit,
    "desks.delete": edit,
    "desks.runs": { deskId },
    "desks.brief": { deskId, runId: queued.data.id },
    "desks.publishBriefItem": {
      deskId: publishing.data.id,
      expectedRevision: 0,
      runId: publishingRunId,
      itemId,
      to: "tasks",
      idempotencyKey: key(),
    },
    "desks.morning": {},
    "desks.readMorning": { through: new Date().toISOString(), expectedRevision: 0, idempotencyKey: key() },
    "desks.memory": { deskId },
    "desks.forget": { ...edit, memoryId: memory!.id },
    "desks.scorecard": { deskId },
    "desks.deliveryRules": { ...edit, delivery: version!.definition.delivery },
  };
};
