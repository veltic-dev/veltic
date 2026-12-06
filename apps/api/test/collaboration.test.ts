import { runDueJobs, schema } from "@veltic/db";
import type {
  ApprovedRunSummary,
  Review,
  RunSummaryContent,
  RunSummaryDraft,
  TeammateHandoff,
  Workspace,
} from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session, viewer: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
const q = async <T>(session: Session, name: string, input: object) => {
  const res = await trpc(ctx.app, session, "query", name, input);
  expect(res.code, `${name}: ${res.message}`).toBeUndefined();
  return res.data as T;
};
const m = (session: Session, name: string, input: object) =>
  trpc(ctx.app, session, "mutation", name, { ...input, idempotencyKey: key() });
const ownWorkspace = async () =>
  (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen)))[0]!;
const content: RunSummaryContent = {
  plan: ["Ship the selected login change"],
  commands: ["pnpm typecheck"],
  checks: [{ name: "Typecheck", status: "passed" }],
  cost: { model: 0.5, compute: 0.1, total: 0.6 },
  decisions: ["Keep the existing login route"],
};
const agent = {
  name: "My continuation",
  prompt: "Continue this published change",
  source: "veltic",
  model: "GPT-6 Astra",
  limit: 3,
  target: "managed",
  workMode: "plan",
};

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga, viewer] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
    signIn(ctx.app, "viewer"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

async function publish() {
  const source = await ownWorkspace();
  const body = source.body as { files: Record<string, Record<string, string>> };
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      body: {
        ...body,
        files: {
          ...body.files,
          "lumen-web": {
            ...body.files["lumen-web"],
            "published-collaboration.txt": "Only this published file",
            "private-collaboration.txt": "DO NOT TRANSFER PRIVATE FILE",
          },
        },
      },
    })
    .where(eq(schema.agentWorkspaces.id, source.id));
  const shared = await m(pawel, "board.shareChanges", {
    workspaceId: source.id,
    taskId: ids.lum24,
    files: [{ repo: "lumen-web", file: "published-collaboration.txt" }],
  });
  expect(shared.code, shared.message).toBeUndefined();
  return shared.data as Review;
}

async function approve(share: Review, summaryContent: RunSummaryContent = content) {
  const source = await ownWorkspace();
  const drafted = await m(pawel, "collaboration.draftSummary", {
    workspaceId: source.id,
    expectedRevision: source.revision,
  });
  expect(drafted.code, drafted.message).toBeUndefined();
  const draft = drafted.data as RunSummaryDraft;
  const result = await m(pawel, "collaboration.approveSummary", {
    summaryId: draft.id,
    shareId: share.id,
    content: summaryContent,
    expectedRevision: draft.revision,
  });
  expect(result.code, result.message).toBeUndefined();
  return { draft, approved: result.data as ApprovedRunSummary };
}

describe("owner-approved run summaries", () => {
  it("includes the actual mock run's structured plan, simulated commands and checks", async () => {
    const repos = await q<Array<{ id: string }>>(pawel, "repos.list", { projectId: ids.lumen });
    const started = await m(pawel, "agents.start", {
      ...agent,
      projectId: ids.lumen,
      repoIds: repos.map((repo) => repo.id),
      workMode: "build",
      prompt: "Add email sign-in. PRIVATE PROMPT SENTINEL.",
    });
    expect(started.code, started.message).toBeUndefined();
    let workspace = started.data as Workspace;
    const settle = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 60_000), 200);
    await settle();
    const events = await q<Array<{ kind: string; seq: number }>>(pawel, "agents.events", {
      workspaceId: workspace.id,
      after: 0,
    });
    const question = events.find((event) => event.kind === "question")!;
    const answer = await m(pawel, "agents.answer", {
      workspaceId: workspace.id,
      seq: question.seq,
      answer: "Email link",
    });
    expect(answer.code, answer.message).toBeUndefined();
    await settle();
    workspace = await q<Workspace>(pawel, "agents.get", { workspaceId: workspace.id });
    const fixed = await m(pawel, "agents.fix", { workspaceId: workspace.id, expectedRevision: workspace.revision });
    expect(fixed.code, fixed.message).toBeUndefined();
    workspace = fixed.data as Workspace;
    const drafted = await m(pawel, "collaboration.draftSummary", {
      workspaceId: workspace.id,
      expectedRevision: workspace.revision,
    });
    expect(drafted.code, drafted.message).toBeUndefined();
    const summary = (drafted.data as RunSummaryDraft).content;
    expect(summary.plan).toEqual([
      "Update the sign-in form",
      "Connect the authentication API",
      "Check invalid and successful sign-ins",
    ]);
    expect(summary.commands).toContain("tsc --noEmit (simulated)");
    expect(summary.checks).toContainEqual({ name: "Typecheck", status: "passed" });
    expect(summary.checks).toContainEqual({ name: "Sign-in validation", status: "failed" });
    expect(summary.checks).toContainEqual({ name: "Sign-in validation", status: "passed" });
    expect(JSON.stringify(summary)).not.toContain("PRIVATE PROMPT SENTINEL");
  });

  it("drafts deterministically from structured facts and never copies prompts or arbitrary event text", async () => {
    const source = await ownWorkspace();
    const [last] = await ctx.db
      .select({ seq: sql<number>`coalesce(max(${schema.agentEvents.seq}), 0)` })
      .from(schema.agentEvents)
      .where(eq(schema.agentEvents.workspaceId, source.id));
    const base = { accountId: source.accountId, workspaceId: source.id, ownerUserId: source.ownerUserId };
    await ctx.db.insert(schema.agentEvents).values([
      {
        ...base,
        seq: Number(last!.seq) + 1,
        kind: "user",
        text: "PRIVATE RAW PROMPT",
        data: { plan: ["HIDDEN USER PLAN"] },
      },
      {
        ...base,
        seq: Number(last!.seq) + 2,
        kind: "agent",
        text: "PRIVATE AGENT TEXT",
        data: { command: "HIDDEN AGENT COMMAND" },
      },
      {
        ...base,
        seq: Number(last!.seq) + 3,
        kind: "system",
        text: "PRIVATE SYSTEM TEXT",
        data: { plan: [{ text: "Structured plan step", status: "done" }] },
      },
      {
        ...base,
        seq: Number(last!.seq) + 4,
        kind: "command",
        text: "PRIVATE COMMAND OUTPUT",
        data: { command: "pnpm typecheck" },
      },
      {
        ...base,
        seq: Number(last!.seq) + 5,
        kind: "check",
        text: "PRIVATE CHECK OUTPUT",
        data: { checkName: "Typecheck", checkStatus: "passed" },
      },
      {
        ...base,
        seq: Number(last!.seq) + 6,
        kind: "decision",
        text: "PRIVATE DECISION CONTEXT",
        data: { decision: "Preserve route compatibility" },
      },
    ]);
    const input = { workspaceId: source.id, expectedRevision: source.revision };
    const first = await m(pawel, "collaboration.draftSummary", input);
    const second = await m(pawel, "collaboration.draftSummary", input);
    expect(first.code, first.message).toBeUndefined();
    expect(second.code, second.message).toBeUndefined();
    const draft = first.data as RunSummaryDraft;
    expect((second.data as RunSummaryDraft).content).toEqual(draft.content);
    expect(draft.content).toMatchObject({
      plan: ["Structured plan step"],
      commands: ["pnpm typecheck"],
      decisions: ["Preserve route compatibility"],
    });
    expect(draft.content.checks).toContainEqual({ name: "Typecheck", status: "passed" });
    expect(JSON.stringify(draft)).not.toContain("PRIVATE");
    expect(JSON.stringify(draft)).not.toContain("HIDDEN");
    expect((await m(sarah, "collaboration.draftSummary", input)).code).toBe("NOT_FOUND");
    expect((await m(olga, "collaboration.draftSummary", input)).code).toBe("NOT_FOUND");
    expect(
      (await m(pawel, "collaboration.draftSummary", { ...input, expectedRevision: source.revision + 1 })).code,
    ).toBe("PRECONDITION_FAILED");
  });

  it("shares only the edited approval bound to a published candidate", async () => {
    const share = await publish();
    expect(await q(sarah, "collaboration.approvedSummary", { shareId: share.id })).toBeNull();
    const { draft, approved } = await approve(share);
    expect(approved).toMatchObject({ shareId: share.id, candidate: share.candidate, content });
    const shared = await q<ApprovedRunSummary>(sarah, "collaboration.approvedSummary", { shareId: share.id });
    expect(shared).toEqual({ ...approved, content: { ...approved.content, cost: null } });
    expect(shared).not.toHaveProperty("workspaceId");
    expect(JSON.stringify(shared)).not.toContain("PRIVATE");
    expect(
      (
        await m(sarah, "collaboration.approveSummary", {
          summaryId: draft.id,
          shareId: share.id,
          content,
          expectedRevision: 0,
        })
      ).code,
    ).toBe("NOT_FOUND");
    expect(
      (
        await m(pawel, "collaboration.approveSummary", {
          summaryId: draft.id,
          shareId: share.id,
          content,
          expectedRevision: 0,
        })
      ).code,
    ).toBe("PRECONDITION_FAILED");
    const foreign = await trpc(ctx.app, olga, "query", "collaboration.approvedSummary", { shareId: share.id });
    expect(foreign.code).toBe("NOT_FOUND");
    const viaV1 = await v1(ctx.app, sarah, "GET", `/v1/shared-changes/${share.id}/run-summary`);
    expect(viaV1.status).toBe(200);
    expect(viaV1.body).toEqual(shared);
  });
  it("shares repository-relative summaries and keeps spend private unless its owner includes it", async () => {
    const share = await publish();
    const { approved } = await approve(share, {
      ...content,
      plan: ["Update /Users/builder/workspaces/lumen-web/src/App.tsx"],
      commands: ["cd /Users/builder/workspaces/lumen-web && pnpm test"],
    });
    expect(approved.content.plan).toEqual(["Update src/App.tsx"]);
    expect(approved.content.commands).toEqual(["cd . && pnpm test"]);
    expect(approved.content.cost).toEqual(content.cost);
    const visible = await q<ApprovedRunSummary>(sarah, "collaboration.approvedSummary", { shareId: share.id });
    expect(visible.content.cost).toBeNull();
    expect(JSON.stringify(visible)).not.toContain("/Users/");

    const included = await publish();
    await approve(included, { ...content, includeCost: true });
    const shared = await q<ApprovedRunSummary>(sarah, "collaboration.approvedSummary", { shareId: included.id });
    expect(shared.content.cost).toEqual(content.cost);
  });
});

describe("published teammate handoffs", () => {
  it("requires an approval and another project member, then starts only the recipient's own workspace", async () => {
    const share = await publish();
    const input = {
      projectId: ids.lumen,
      shareId: share.id,
      recipientUserId: "user_sarah",
      expectedRevision: share.revision,
    };
    expect((await m(pawel, "collaboration.createHandoff", input)).code).toBe("BAD_REQUEST");
    await approve(share);
    expect((await m(pawel, "collaboration.createHandoff", { ...input, recipientUserId: "user_olga" })).code).toBe(
      "NOT_FOUND",
    );
    expect((await m(sarah, "collaboration.createHandoff", { ...input, recipientUserId: "user_pawel" })).code).toBe(
      "NOT_FOUND",
    );
    const createKey = key();
    const created = await trpc(ctx.app, pawel, "mutation", "collaboration.createHandoff", {
      ...input,
      idempotencyKey: createKey,
    });
    expect(created.code, created.message).toBeUndefined();
    expect(
      (await trpc(ctx.app, pawel, "mutation", "collaboration.createHandoff", { ...input, idempotencyKey: createKey }))
        .data,
    ).toEqual(created.data);
    const handoff = created.data as TeammateHandoff;
    expect(handoff.changes).toHaveLength(1);
    expect(JSON.stringify(handoff)).not.toContain("PRIVATE");
    expect(handoff).not.toHaveProperty("workspaceId");
    expect(await q<TeammateHandoff[]>(sarah, "collaboration.handoffs", { projectId: ids.lumen })).toContainEqual({
      ...handoff,
      summary: { ...handoff.summary, cost: null },
    });
    expect(await q<TeammateHandoff[]>(viewer, "collaboration.handoffs", { projectId: ids.lumen })).toEqual([]);
    expect(await q<ApprovedRunSummary>(viewer, "collaboration.approvedSummary", { shareId: share.id })).toMatchObject({
      content: { ...content, cost: null },
    });
    expect((await m(viewer, "collaboration.cancelHandoff", { handoffId: handoff.id, expectedRevision: 0 })).code).toBe(
      "NOT_FOUND",
    );
    const ownBefore = await ownWorkspace();
    expect(
      (await m(pawel, "collaboration.startHandoff", { handoffId: handoff.id, expectedRevision: 0, agent })).code,
    ).toBe("NOT_FOUND");
    const startKey = key();
    const started = await trpc(ctx.app, sarah, "mutation", "collaboration.startHandoff", {
      handoffId: handoff.id,
      expectedRevision: 0,
      agent,
      idempotencyKey: startKey,
    });
    expect(started.code, started.message).toBeUndefined();
    const workspace = started.data as Workspace;
    const [stored] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, workspace.id));
    expect(stored!.ownerUserId).toBe("user_sarah");
    expect(workspace.body.usage).toMatchObject({ model: 0, compute: 0, limit: 3 });
    expect(workspace.body.aiAccess).toMatchObject({ source: "veltic" });
    expect(workspace.body.collaborators).toEqual([]);
    expect(workspace.body.files).toEqual({});
    const publishedFile = await q<{ content?: string }>(sarah, "agents.file", {
      workspaceId: workspace.id,
      repo: "lumen-web",
      path: "published-collaboration.txt",
    });
    expect(publishedFile.content).toBe("Only this published file");
    expect(JSON.stringify(workspace.body)).not.toContain("Only this published file");
    expect(JSON.stringify(workspace.body)).not.toContain("DO NOT TRANSFER");
    expect(JSON.stringify(workspace.body)).not.toContain("PRIVATE RAW PROMPT");
    expect((await ownWorkspace()).body).toEqual(ownBefore.body);
    expect(
      (
        await trpc(ctx.app, sarah, "mutation", "collaboration.startHandoff", {
          handoffId: handoff.id,
          expectedRevision: 0,
          agent,
          idempotencyKey: startKey,
        })
      ).data,
    ).toEqual(workspace);
    expect((await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: workspace.id })).code).toBe("NOT_FOUND");
    const [job] = await ctx.db
      .select()
      .from(schema.jobs)
      .where(sql`${schema.jobs.payload}->>'workspaceId' = ${workspace.id}`);
    expect(job!.kind).toBe("agents.step");
  });

  it("can publish a new file selection and approved summary atomically, and cancel under a revision", async () => {
    const source = await ownWorkspace();
    const created = await m(pawel, "collaboration.createHandoff", {
      projectId: ids.lumen,
      recipientUserId: "user_sarah",
      workspaceId: source.id,
      taskId: ids.lum24,
      files: [{ repo: "lumen-web", file: "published-collaboration.txt" }],
      summary: content,
      expectedRevision: source.revision,
    });
    expect(created.code, created.message).toBeUndefined();
    const handoff = created.data as TeammateHandoff;
    expect(
      await q<ApprovedRunSummary>(sarah, "collaboration.approvedSummary", { shareId: handoff.shareId }),
    ).toMatchObject({ content: { ...content, cost: null } });
    expect((await m(sarah, "collaboration.cancelHandoff", { handoffId: handoff.id, expectedRevision: 1 })).code).toBe(
      "PRECONDITION_FAILED",
    );
    const cancelled = await m(sarah, "collaboration.cancelHandoff", { handoffId: handoff.id, expectedRevision: 0 });
    expect(cancelled.data).toMatchObject({ status: "cancelled", revision: 1 });
    expect(
      (await m(sarah, "collaboration.startHandoff", { handoffId: handoff.id, expectedRevision: 1, agent })).code,
    ).toBe("BAD_REQUEST");
  });

  it("denies starting after membership revocation or a Viewer role change", async () => {
    const share = await publish();
    await approve(share);
    const created = await m(pawel, "collaboration.createHandoff", {
      projectId: ids.lumen,
      shareId: share.id,
      recipientUserId: "user_sarah",
      expectedRevision: share.revision,
    });
    expect(created.code, created.message).toBeUndefined();
    const handoff = created.data as TeammateHandoff;
    const member = and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, "user_sarah"));
    const accountId = (await ownWorkspace()).accountId;
    const orgMember = and(
      eq(schema.accountMembers.accountId, accountId),
      eq(schema.accountMembers.userId, "user_sarah"),
    );
    const teams = and(eq(schema.teamMembers.accountId, accountId), eq(schema.teamMembers.userId, "user_sarah"));
    const originalTeams = await ctx.db.select().from(schema.teamMembers).where(teams);
    await ctx.db.update(schema.accountMembers).set({ role: "viewer" }).where(orgMember);
    try {
      expect(
        (await m(sarah, "collaboration.startHandoff", { handoffId: handoff.id, expectedRevision: 0, agent })).code,
      ).toBe("NOT_FOUND");
      expect(await q<TeammateHandoff[]>(sarah, "collaboration.handoffs", { projectId: ids.lumen })).toContainEqual({
        ...handoff,
        summary: { ...handoff.summary, cost: null },
      });
      expect((await m(sarah, "collaboration.cancelHandoff", { handoffId: handoff.id, expectedRevision: 0 })).code).toBe(
        "NOT_FOUND",
      );
      await ctx.db.update(schema.accountMembers).set({ role: "member" }).where(orgMember);
      await ctx.db.update(schema.projectMembers).set({ role: "viewer" }).where(member);
      await ctx.db.delete(schema.teamMembers).where(teams);
      expect(
        (await m(sarah, "collaboration.startHandoff", { handoffId: handoff.id, expectedRevision: 0, agent })).code,
      ).toBe("NOT_FOUND");
      expect((await m(sarah, "collaboration.cancelHandoff", { handoffId: handoff.id, expectedRevision: 0 })).code).toBe(
        "NOT_FOUND",
      );
      expect(await q<TeammateHandoff[]>(sarah, "collaboration.handoffs", { projectId: ids.lumen })).toContainEqual({
        ...handoff,
        summary: { ...handoff.summary, cost: null },
      });
      await ctx.db.delete(schema.projectMembers).where(member);
      await ctx.db.delete(schema.teamMembers).where(teams);
      expect(
        (await m(sarah, "collaboration.startHandoff", { handoffId: handoff.id, expectedRevision: 0, agent })).code,
      ).toBe("NOT_FOUND");
      expect((await trpc(ctx.app, sarah, "query", "collaboration.handoffs", { projectId: ids.lumen })).code).toBe(
        "NOT_FOUND",
      );
    } finally {
      await ctx.db.update(schema.accountMembers).set({ role: "member" }).where(orgMember);
      await ctx.db
        .insert(schema.projectMembers)
        .values({
          accountId,
          projectId: ids.lumen,
          userId: "user_sarah",
          role: "member",
        })
        .onConflictDoUpdate({
          target: [schema.projectMembers.projectId, schema.projectMembers.userId],
          set: { role: "member" },
        });
      if (originalTeams.length) await ctx.db.insert(schema.teamMembers).values(originalTeams).onConflictDoNothing();
    }
    expect((await trpc(ctx.app, olga, "query", "collaboration.handoffs", { projectId: ids.lumen })).code).toBe(
      "NOT_FOUND",
    );
  });
});
