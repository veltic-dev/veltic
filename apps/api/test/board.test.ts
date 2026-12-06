import { runDueJobs, schema } from "@veltic/db";
import type { Review, TaskDetail } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

/* The shared board, membership and review snapshots against real Postgres. Simulated
   work (checks, merges) runs by advancing the job clock. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

const q = async <T>(s: Session, name: string, input: object) => {
  const res = await trpc(ctx.app, s, "query", name, input);
  if (res.code) throw new Error(`${name}: ${res.code}`);
  return res.data as T;
};
const m = (s: Session, name: string, input: object) =>
  trpc(ctx.app, s, "mutation", name, { ...input, idempotencyKey: key() });
const settle = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 60_000));
const taskByKey = async (s: Session, projectId: string, k: string) =>
  (
    await q<Array<{ id: string; key: string; revision: number; status: string }>>(s, "board.listTasks", { projectId })
  ).find((t) => t.key === k)!;
const detail = (s: Session, taskId: string) => q<TaskDetail>(s, "board.getTask", { taskId });
const repo = async (slug: string) =>
  (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, slug)))[0]!;
const workspace = async (id: string) =>
  (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, id)))[0]!;
const fileContent = async (s: Session, workspaceId: string, repoSlug: string, path: string) =>
  (await q<{ content?: string }>(s, "agents.file", { workspaceId, repo: repoSlug, path })).content;
const share = async (s: Session, workspaceId: string, taskId: string) => {
  const files = (
    await q<{ files: Array<{ repo: string; file: string; selected: boolean }> }>(s, "board.shareableChanges", {
      workspaceId,
    })
  ).files.filter((f) => f.selected);
  const res = await m(s, "board.shareChanges", { workspaceId, taskId, files });
  expect(res.code, JSON.stringify(res)).toBeUndefined();
  return res.data as Review;
};

describe("tasks", () => {
  it("creates the next task key, assigned to you and shared with members", async () => {
    const created = await m(pawel, "board.createTask", {
      projectId: ids.lumen,
      title: "  Show export progress ",
      description: "A small progress bar",
      repos: ["lumen-web", "not-a-repo"],
      status: "doing",
    });
    expect(created.data).toMatchObject({
      key: "LUM-26",
      title: "Show export progress",
      status: "doing",
      assigneeUserId: "user_pawel",
      repos: ["lumen-web"],
    });
    expect((await taskByKey(sarah, ids.lumen, "LUM-26")).status).toBe("doing");
    const empty = await m(pawel, "board.createTask", { projectId: ids.lumen, title: "   ", repos: [] });
    expect(empty.code).toBe("BAD_REQUEST");
  });

  it("edits details under a revision, keeps assignees to members and refuses dependency cycles", async () => {
    const lum25 = await taskByKey(pawel, ids.lumen, "LUM-25");
    const lum24 = await taskByKey(pawel, ids.lumen, "LUM-24");
    const base = {
      title: "Empty state for a new workspace",
      description: "Help a new workspace connect its first event source.",
      status: "doing",
      assigneeUserId: "user_sarah",
      priority: "high",
      repos: ["lumen-web"],
      blockedBy: lum24.id,
    };
    const saved = await m(pawel, "board.updateTask", { ...base, taskId: lum25.id, expectedRevision: lum25.revision });
    expect(saved.data).toMatchObject({
      status: "doing",
      priority: "high",
      blockedBy: [lum24.id],
      revision: lum25.revision + 2,
    });
    const stale = await m(sarah, "board.updateTask", { ...base, taskId: lum25.id, expectedRevision: lum25.revision });
    expect(stale.code).toBe("PRECONDITION_FAILED");
    const outsider = await m(pawel, "board.updateTask", {
      ...base,
      assigneeUserId: "user_olga",
      taskId: lum24.id,
      blockedBy: null,
      expectedRevision: lum24.revision,
    });
    expect(outsider.code).toBe("BAD_REQUEST");
    const cycle = await m(pawel, "board.updateTask", {
      ...base,
      title: lum24.key,
      taskId: lum24.id,
      blockedBy: lum25.id,
      assigneeUserId: "user_pawel",
      expectedRevision: lum24.revision,
    });
    expect(cycle.code).toBe("BAD_REQUEST");
    const events = await ctx.db.select().from(schema.taskEvents).where(eq(schema.taskEvents.taskId, lum25.id));
    expect(events.map((e) => e.kind)).toEqual(["updated", "moved"]);
    expect(JSON.stringify(events.map((e) => e.data))).not.toMatch(/Help a new workspace|prompt/);
  });

  it("shares discussion and small attachments with members only", async () => {
    const lum24 = await taskByKey(pawel, ids.lumen, "LUM-24");
    const data = `data:text/plain;base64,${Buffer.from("date,event\n2026-09-19,signup").toString("base64")}`;
    const posted = await m(pawel, "board.commentOnTask", {
      taskId: lum24.id,
      text: "The report must include the selected date range.",
      attachment: { name: "example.txt", type: "text/plain", data },
    });
    expect(posted.code).toBeUndefined();
    const seen = await detail(sarah, lum24.id);
    expect(seen.comments).toMatchObject([
      {
        authorUserId: "user_pawel",
        text: "The report must include the selected date range.",
        attachment: { name: "example.txt" },
      },
    ]);
    const tooBig = await m(pawel, "board.commentOnTask", {
      taskId: lum24.id,
      text: "",
      attachment: { name: "big.txt", type: "text/plain", data: `data:text/plain;base64,${"A".repeat(700_000)}` },
    });
    expect(tooBig.code).toBe("BAD_REQUEST");
    const blank = await m(pawel, "board.commentOnTask", { taskId: lum24.id, text: "  " });
    expect(blank.code).toBe("BAD_REQUEST");
  });
});

describe("reviews", () => {
  it("shows a teammate's snapshot without their workspace, and merges it after checking the exact head", async () => {
    const waiting = await q<Array<{ taskKey: string; authorName: string; files: number }>>(
      pawel,
      "board.reviewsWaiting",
      {
        projectId: ids.lumen,
      },
    );
    expect(waiting).toEqual([expect.objectContaining({ taskKey: "LUM-19", authorName: "Sarah", files: 2 })]);
    expect(await q(sarah, "board.reviewsWaiting", {})).toEqual([]);
    const lum19 = await taskByKey(pawel, ids.lumen, "LUM-19");
    const [review] = (await detail(pawel, lum19.id)).reviews;
    expect(review).toMatchObject({ label: "Ready to merge", blocked: "", source: null, version: 1 });
    expect(review!.candidate).toMatch(/^s[0-9a-f]{8}$/);
    expect(review!.files.map((f) => [f.file, f.added, f.removed])).toEqual([
      ["src/pages/dashboard.tsx", 15, 0],
      ["src/app.tsx", 4, 1],
    ]);
    const before = await repo("lumen-web");
    const merging = await m(pawel, "board.merge", { shareId: review!.id, expectedRevision: review!.revision });
    expect(merging.data).toMatchObject({ merging: true, label: "Merging…" });
    expect((await repo("lumen-web")).sha).toBe(before.sha);
    await settle();
    const after = await repo("lumen-web");
    expect(after.sha).not.toBe(before.sha);
    expect((after.files as Record<string, string>)["src/pages/dashboard.tsx"]).toContain("useDashboardFilters");
    expect(after.sync).toBe("ahead");
    const done = await detail(sarah, lum19.id);
    expect(done.task.status).toBe("done");
    expect(done.reviews[0]).toMatchObject({ status: "merged", label: "Merged into main" });
    expect(await q(pawel, "board.reviewsWaiting", {})).toEqual([]);
  });

  it("publishes only selected files, binds checks to the candidate and blocks a stale base", async () => {
    const lum21 = await taskByKey(pawel, ids.lumen, "LUM-21");
    const published = await share(pawel, ids.pawelLumen, lum21.id);
    expect(published.files.map((f) => `${f.repo}/${f.file}`)).toEqual([
      "lumen-web/src/pages/login.tsx",
      "lumen-web/src/lib/auth.ts",
      "lumen-api/src/routes/auth.ts",
    ]);
    expect(published.source).toEqual({ workspaceId: ids.pawelLumen, name: "Email sign-in" });
    expect(published.checks.every((c) => c.candidate === published.candidate && c.status === "passed")).toBe(true);
    expect((await taskByKey(sarah, ids.lumen, "LUM-21")).status).toBe("review");
    const hers = (await detail(sarah, lum21.id)).reviews[0]!;
    expect(hers.source).toBeNull();
    expect(JSON.stringify(hers)).not.toContain(ids.pawelLumen);
    // LUM-19 merged into lumen-web in the previous test, after this workspace's base.
    expect(hers).toMatchObject({ stale: true, label: "Base moved" });
    expect(hers.blocked).toMatch(/Project main changed/);
    const refused = await m(sarah, "board.merge", { shareId: hers.id, expectedRevision: hers.revision });
    expect(refused.code).toBe("BAD_REQUEST");
  });

  it("reconciles a stale snapshot privately, then a revised version replaces it", async () => {
    const lum21 = await taskByKey(pawel, ids.lumen, "LUM-21");
    const stale = (await detail(pawel, lum21.id)).reviews[0]!;
    const mainBefore = (await repo("lumen-web")).files;
    const plan = await q<{ items: Array<{ kind: string; file: string }>; expected: Record<string, string> }>(
      pawel,
      "board.reconcilePlan",
      { shareId: stale.id },
    );
    expect(plan.items.filter((i) => i.kind === "selected").map((i) => i.file)).toHaveLength(3);
    const applied = await m(pawel, "board.reconcile", {
      shareId: stale.id,
      resolutions: plan.items.map(() => ({ choice: "incoming" })),
      expected: plan.expected,
    });
    expect(applied.data).toEqual({ workspaceId: ids.pawelLumen });
    expect((await repo("lumen-web")).files).toEqual(mainBefore);
    expect(await fileContent(pawel, ids.pawelLumen, "lumen-web", "src/pages/dashboard.tsx")).toContain(
      "useDashboardFilters",
    );
    expect(
      ((await workspace(ids.pawelLumen)).body as { files: Record<string, Record<string, string>> }).files[
        "lumen-web"
      ]?.["src/pages/dashboard.tsx"],
    ).toBeUndefined();
    const revised = await share(pawel, ids.pawelLumen, lum21.id);
    expect(revised).toMatchObject({ version: 2, stale: false, label: "Ready to merge" });
    const all = (await detail(sarah, lum21.id)).reviews;
    expect(all.map((r) => [r.version, r.status])).toEqual([
      [2, "review"],
      [1, "superseded"],
    ]);
  });

  it("requested changes block merge until the reviewer resolves the addressed thread", async () => {
    const lum21 = await taskByKey(pawel, ids.lumen, "LUM-21");
    let current = (await detail(sarah, lum21.id)).reviews[0]!;
    const requested = await m(sarah, "board.commentOnReview", {
      shareId: current.id,
      text: "Trim whitespace in the email address before submitting.",
      file: "lumen-web / src/pages/login.tsx",
      request: true,
    });
    expect((requested.data as Review).blocked).toMatch(/Changes requested/);
    const thread = (requested.data as Review).comments[0]!;
    expect((await m(pawel, "board.resolveThread", { shareId: current.id, commentId: thread.id })).code).toBe(
      "BAD_REQUEST",
    );
    const sent = await m(pawel, "board.sendFeedback", { shareId: current.id, commentIds: [thread.id], checks: [] });
    expect(sent.data).toMatchObject({ workspaceId: ids.pawelLumen, comments: 1, checks: 0 });
    expect(
      (await m(sarah, "board.sendFeedback", { shareId: current.id, commentIds: [thread.id], checks: [] })).code,
    ).toBe("NOT_FOUND");
    const applied = await m(pawel, "board.applyFeedback", { workspaceId: ids.pawelLumen });
    expect(applied.data).toEqual({ outcome: "applied" });
    const [snapshot] = await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, current.id));
    const previousBody = snapshot!.body as Record<string, unknown>;
    const previousComments = previousBody.comments as Review["comments"];
    await ctx.db
      .update(schema.sharedChanges)
      .set({
        body: {
          ...previousBody,
          comments: [
            ...previousComments,
            {
              id: "github:old-sha",
              authorUserId: "github:coderabbitai[bot]",
              text: "Comment on the original commit.",
              file: "",
              request: false,
              resolved: false,
              addressed: false,
              response: null,
              external: {
                provider: "github",
                authorLogin: "coderabbitai[bot]",
                bot: true,
                commitSha: "a".repeat(40),
                url: "https://github.com/fixture/web/pull/1#discussion_r1",
              },
            },
          ],
        },
      })
      .where(eq(schema.sharedChanges.id, current.id));
    const revised = await share(pawel, ids.pawelLumen, lum21.id);
    expect(revised.version).toBe(3);
    expect(revised.comments.some((comment) => comment.id === "github:old-sha")).toBe(false);
    expect((await detail(pawel, lum21.id)).reviews.find((review) => review.id === current.id)!.comments).toContainEqual(
      expect.objectContaining({ id: "github:old-sha" }),
    );
    expect(revised.comments[0]).toMatchObject({ id: thread.id, resolved: false, addressed: true });
    expect(revised.blocked).toMatch(/awaiting reviewer confirmation/);
    current = (await m(sarah, "board.resolveThread", { shareId: revised.id, commentId: thread.id })).data as Review;
    expect(current).toMatchObject({ blocked: "", label: "Ready to merge" });
  });

  it("reruns checks against the candidate; a failing check keeps blocking", async () => {
    const lum22 = await taskByKey(sarah, ids.lumen, "LUM-22");
    const published = await share(sarah, ids.sarahLumen, lum22.id);
    await ctx.db
      .update(schema.sharedChanges)
      .set({
        body: {
          ...((await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, published.id)))[0]!
            .body as object),
          checkRuns: published.checks.map((c, i) => ({
            ...c,
            candidate: i ? published.candidate : "s-old",
            result: i ? "failed" : "passed",
          })),
        },
      })
      .where(eq(schema.sharedChanges.id, published.id));
    let current = await q<Review>(pawel, "board.getReview", { shareId: published.id });
    expect(current.blocked).toBe("Checks are outdated. Run checks for this candidate.");
    current = (await m(pawel, "board.runChecks", { shareId: current.id, expectedRevision: current.revision }))
      .data as Review;
    expect(current.checksRunning).toBe(true);
    await settle();
    current = await q<Review>(pawel, "board.getReview", { shareId: published.id });
    expect(current.checks.map((c) => c.status)).toEqual(["passed", "failed"]);
    expect(current.blocked).toBe("Required checks must pass for this candidate before merge.");
  });
  it("partial merges keep the remaining repositories, and retry finishes only those", async () => {
    const lum21 = await taskByKey(pawel, ids.lumen, "LUM-21");
    let current = (await detail(sarah, lum21.id)).reviews[0]!;
    current = (await m(sarah, "board.interruptMerge", { shareId: current.id })).data as Review;
    expect(current.interruptArmed).toBe(true);
    await m(sarah, "board.merge", { shareId: current.id, expectedRevision: current.revision });
    await settle();
    current = (await detail(sarah, lum21.id)).reviews[0]!;
    expect(current).toMatchObject({ status: "review", partial: true, label: "Partially merged" });
    const [web, api] = current.repos;
    expect(web).toMatchObject({ slug: "lumen-web", merged: true });
    expect(api).toMatchObject({ slug: "lumen-api", merged: false, error: expect.stringMatching(/interrupted/) });
    expect((await taskByKey(sarah, ids.lumen, "LUM-21")).status).toBe("review");
    await m(sarah, "board.merge", { shareId: current.id, expectedRevision: current.revision });
    await settle();
    current = (await detail(sarah, lum21.id)).reviews[0]!;
    expect(current.status).toBe("merged");
    expect(current.repos[0]!.mergedSha).toBe(web!.mergedSha);
    expect(((await repo("lumen-api")).files as Record<string, string>)["src/routes/auth.ts"]).toContain("email");
  });
});

describe("membership", () => {
  it("removing a member revokes access; an invitation brings them back only when they accept", async () => {
    expect((await m(pawel, "board.removeMember", { projectId: ids.lumen, userId: "user_pawel" })).code).toBe(
      "BAD_REQUEST",
    );
    await ctx.db.delete(schema.teamMembers).where(eq(schema.teamMembers.userId, "user_sarah"));
    const removed = await m(pawel, "board.removeMember", { projectId: ids.lumen, userId: "user_sarah" });
    expect((removed.data as { members: Array<{ userId: string }> }).members.map((u) => u.userId)).toEqual([
      "user_guest",
      "user_pawel",
      "user_viewer",
    ]);
    expect((await trpc(ctx.app, sarah, "query", "board.listTasks", { projectId: ids.lumen })).code).toBe("NOT_FOUND");
    expect((await trpc(ctx.app, sarah, "query", "agents.listMine", {})).data).toEqual([]);
    const invited = await m(pawel, "board.inviteMember", { projectId: ids.lumen, email: " Sarah@Example.com " });
    expect((invited.data as { invitations: Array<{ email: string }> }).invitations).toMatchObject([
      { email: "sarah@example.com" },
    ]);
    expect((await m(pawel, "board.inviteMember", { projectId: ids.lumen, email: "sarah@example.com" })).code).toBe(
      "BAD_REQUEST",
    );
    const mine = await q<Array<{ id: string; projectName: string }>>(sarah, "board.myInvitations", {});
    expect(mine).toMatchObject([{ projectName: "Lumen" }]);
    expect((await m(pawel, "board.respondToInvitation", { invitationId: mine[0]!.id, accept: true })).code).toBe(
      "NOT_FOUND",
    );
    const accepted = await m(sarah, "board.respondToInvitation", { invitationId: mine[0]!.id, accept: true });
    expect(accepted.data).toMatchObject({ projectName: "Lumen", accepted: true });
    expect(await q(sarah, "board.myInvitations", {})).toEqual([]);
    expect((await q<unknown[]>(sarah, "board.listTasks", { projectId: ids.lumen })).length).toBeGreaterThan(0);
    expect((await trpc(ctx.app, sarah, "query", "agents.get", { workspaceId: ids.pawelLumen })).code).toBe("NOT_FOUND");
  });

  it("revokes a pending invitation", async () => {
    const invited = await m(pawel, "board.inviteMember", { projectId: ids.ferryman, email: "maya@example.com" });
    const id = (invited.data as { invitations: Array<{ id: string }> }).invitations[0]!.id;
    const revoked = await m(pawel, "board.revokeInvitation", { invitationId: id });
    expect((revoked.data as { invitations: unknown[] }).invitations).toEqual([]);
  });
});

describe("GitHub divergence", () => {
  it("resolves incoming changes in a private workspace without changing published main", async () => {
    const web = await repo("lumen-web");
    const pushed = await m(pawel, "repos.simulateGithubPush", { repoId: web.id, expectedRevision: web.revision });
    expect(pushed.code).toBeUndefined();
    expect((await repo("lumen-web")).sync).toBe("conflict");
    const plan = await q<{ items: Array<{ kind: string; file: string }>; expected: Record<string, string> }>(
      pawel,
      "board.reconcilePlan",
      { repoId: web.id },
    );
    expect(plan.items[0]).toMatchObject({ kind: "github", file: "README.md" });
    const applied = await m(pawel, "board.reconcile", {
      repoId: web.id,
      resolutions: plan.items.map(() => ({ choice: "incoming" })),
      expected: plan.expected,
    });
    const workspaceId = (applied.data as { workspaceId: string }).workspaceId;
    expect(((await repo("lumen-web")).files as Record<string, string>)["README.md"]).not.toContain("Use Node 22");
    const w = await workspace(workspaceId);
    expect(await fileContent(pawel, workspaceId, "lumen-web", "README.md")).toContain("Use Node 22");
    const shareable = await q<{ files: Array<{ file: string; selected: boolean }> }>(pawel, "board.shareableChanges", {
      workspaceId,
    });
    expect(shareable.files.filter((f) => f.selected).map((f) => f.file)).toEqual(["README.md"]);
    const published = await share(pawel, workspaceId, w.taskId!);
    await m(pawel, "board.merge", { shareId: published.id, expectedRevision: published.revision });
    await settle();
    const merged = await repo("lumen-web");
    expect((merged.files as Record<string, string>)["README.md"]).toContain("Use Node 22");
    expect(merged.sync).toBe("ahead");
    expect((merged.settings as Record<string, unknown>).remote).toBeUndefined();
  });
});

it("rejects changed workspaces before publishing a staged file selection", async () => {
  const source = await workspace(ids.pawelLumen);
  const input = {
    workspaceId: source.id,
    taskId: ids.lum24,
    files: [{ repo: "lumen-web", file: "src/app.tsx" }],
    expectedRevision: source.revision,
    expectedUpdatedAt: source.updatedAt.toISOString(),
  };
  expect((await m(pawel, "board.shareChanges", { ...input, expectedRevision: source.revision + 1 })).code).toBe(
    "PRECONDITION_FAILED",
  );
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ updatedAt: new Date(source.updatedAt.getTime() + 1) })
    .where(eq(schema.agentWorkspaces.id, source.id));
  expect((await m(pawel, "board.shareChanges", input)).code).toBe("PRECONDITION_FAILED");
});
