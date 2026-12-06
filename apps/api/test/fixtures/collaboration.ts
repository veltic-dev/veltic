import { candidateOf } from "@veltic/board";
import { schema } from "@veltic/db";
import type { RunSummaryContent } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const collaborationFixtureContent: RunSummaryContent = {
  plan: ["Prepare the published files"],
  commands: [],
  checks: [],
  cost: { model: 0, compute: 0, total: 0 },
  decisions: ["Share only selected files"],
};

export const collaborationFixtures: Fixtures = async ({ db, ids }) => {
  const [workspace] = await db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelFerryman));
  const accountId = workspace!.accountId;
  const recipientUserId = "user_collaboration_fixture";
  await db
    .insert(schema.user)
    .values({ id: recipientUserId, name: "Collaboration fixture", email: "collaboration-fixture@example.com" });
  await db.insert(schema.accountMembers).values({ accountId, userId: recipientUserId, role: "member" });
  await db.insert(schema.projectMembers).values({ accountId, projectId: ids.ferryman, userId: recipientUserId });
  const [repo] = await db.select().from(schema.repositories).where(eq(schema.repositories.id, ids.ferrymanRepo));
  const changes = [
    { repo: repo!.slug, file: "published-fixture.txt", base: "", baseSha: repo!.sha, content: "Published fixture" },
  ];
  const candidate = candidateOf(changes);
  const [share] = await db
    .insert(schema.sharedChanges)
    .values({
      accountId,
      projectId: ids.ferryman,
      taskId: ids.fry12,
      authorUserId: "user_pawel",
      sourceWorkspaceId: workspace!.id,
      body: { changes, candidate },
    })
    .returning();
  const [draft] = await db
    .insert(schema.runSummaries)
    .values({
      accountId,
      projectId: ids.ferryman,
      ownerUserId: "user_pawel",
      workspaceId: workspace!.id,
      workspaceRevision: workspace!.revision,
      content: collaborationFixtureContent,
    })
    .returning();
  await db.insert(schema.runSummaries).values({
    accountId,
    projectId: ids.ferryman,
    ownerUserId: "user_pawel",
    workspaceId: workspace!.id,
    workspaceRevision: workspace!.revision,
    shareId: share!.id,
    candidate,
    content: collaborationFixtureContent,
    approvedAt: new Date(),
  });
  const [handoff] = await db
    .insert(schema.teammateHandoffs)
    .values({
      accountId,
      projectId: ids.ferryman,
      senderUserId: "user_pawel",
      recipientUserId,
      shareId: share!.id,
      candidate,
      changes,
      summary: collaborationFixtureContent,
    })
    .returning();
  return {
    "collaboration.draftSummary": {
      workspaceId: workspace!.id,
      expectedRevision: workspace!.revision,
      idempotencyKey: key(),
    },
    "collaboration.approveSummary": {
      summaryId: draft!.id,
      shareId: share!.id,
      content: collaborationFixtureContent,
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "collaboration.approvedSummary": { shareId: share!.id },
    "collaboration.createHandoff": {
      projectId: ids.ferryman,
      shareId: share!.id,
      recipientUserId,
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "collaboration.handoffs": { projectId: ids.ferryman },
    "collaboration.startHandoff": {
      handoffId: handoff!.id,
      expectedRevision: 0,
      idempotencyKey: key(),
      agent: {
        name: "Continue published change",
        prompt: "Continue the published work",
        source: "veltic",
        model: "GPT-6 Astra",
        limit: 5,
        target: "managed",
        workMode: "plan",
      },
    },
    "collaboration.cancelHandoff": { handoffId: handoff!.id, expectedRevision: 0, idempotencyKey: key() },
  };
};
