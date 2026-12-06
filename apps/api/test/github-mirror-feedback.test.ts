import { schema } from "@veltic/db";
import { GITHUB_APP_WEBHOOK_JOB, githubWebhookDedupeKey } from "@veltic/gitsvc";
import { eq, inArray } from "drizzle-orm";
import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  GITHUB_REVIEW_FEEDBACK_JOB,
  githubTriggerJobs,
  type GithubReviewLink,
} from "../src/domains/github-triggers.ts";
import { mapGithubCheckFeedback } from "../src/domains/github-review-feedback.ts";
import { startApp } from "./helpers.ts";

const secret = "github-mirror-feedback-test";
const repository = { id: 902, full_name: "fixture/mirrored", default_branch: "main" };
const sha = "a".repeat(40),
  olderSha = "b".repeat(40),
  privateSha = "c".repeat(40);
const branch = "veltic/review/LUM-42-1";
let ctx: Awaited<ReturnType<typeof startApp>>;
let accountId: string, projectId: string, repoId: string, oldId: string, currentId: string;

const checkPayload = (headSha = sha, check: Record<string, unknown> = {}) => ({
  action: "completed",
  check_run: {
    id: 920,
    name: "Typecheck",
    status: "completed",
    conclusion: "success",
    head_sha: headSha,
    details_url: "https://github.com/fixture/mirrored/actions/runs/920",
    completed_at: "2026-10-26T12:00:00Z",
    check_suite: { head_branch: branch },
    pull_requests: [{ number: 42 }],
    ...check,
  },
});

async function webhook(event: string, payload: object) {
  const deliveryId = randomUUID();
  const body = JSON.stringify({ installation: { id: 901 }, repository, ...payload });
  const response = await ctx.app.inject({
    method: "POST",
    url: "/github/webhook",
    payload: body,
    headers: {
      "content-type": "application/json",
      "x-github-event": event,
      "x-github-delivery": deliveryId,
      "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    },
  });
  expect(response.statusCode, response.body).toBe(200);
  const [delivery] = await ctx.db
    .select()
    .from(schema.githubWebhookDeliveries)
    .where(eq(schema.githubWebhookDeliveries.dedupeKey, githubWebhookDedupeKey(event, JSON.parse(body))));
  expect(delivery).toBeDefined();
  await ctx.db.transaction((db) =>
    githubTriggerJobs[GITHUB_APP_WEBHOOK_JOB]!(db, {
      accountId,
      payload: { deliveryId: delivery!.id },
    }),
  );
  return delivery!.deliveryId;
}
async function snapshot(id: string) {
  const [row] = await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, id));
  return {
    ...row!,
    body: row!.body as { checkRuns: Array<Record<string, unknown>>; comments: Array<Record<string, unknown>> },
  };
}

async function pendingMirror(headSha: string) {
  const [existing] = await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, currentId));
  const id = randomUUID(),
    mirrorBranch = `veltic/review/retry-${headSha.slice(0, 8)}`;
  await ctx.db.insert(schema.sharedChanges).values({
    id,
    accountId,
    projectId,
    taskId: existing!.taskId,
    authorUserId: existing!.authorUserId,
    status: "review",
    body: {
      candidate: id,
      githubMirrorBranch: mirrorBranch,
      gitSnapshots: { web: { repoId, sha: headSha } },
      checkRuns: [],
      comments: [],
    },
  });
  const [mirror] = await ctx.db
    .insert(schema.githubReviewMirrors)
    .values({
      accountId,
      projectId,
      repositoryId: repoId,
      shareId: id,
      branch: mirrorBranch,
      headSha,
      installationId: "901",
      githubRepositoryId: "902",
      remote: repository.full_name,
    })
    .returning();
  return { id, mirror: mirror!, mirrorBranch };
}
async function retryRow(headSha: string) {
  const rows = await ctx.db.select().from(schema.githubReviewFeedbackRetries);
  return rows.find((row) => row.repositoryId === repoId && row.headSha === headSha)!;
}

beforeAll(async () => {
  for (const [name, value] of Object.entries({
    GITHUB_APP_ID: "fake",
    GITHUB_APP_SLUG: "fixture",
    GITHUB_APP_CLIENT_ID: "fake",
    GITHUB_APP_CLIENT_SECRET: "fake",
    GITHUB_APP_PRIVATE_KEY: "fake",
    GITHUB_APP_WEBHOOK_SECRET: secret,
  }))
    vi.stubEnv(name, value);
  ctx = await startApp();
  const [existing] = await ctx.db.select().from(schema.sharedChanges).limit(1);
  accountId = existing!.accountId;
  projectId = existing!.projectId;
  const [repo] = await ctx.db
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.projectId, projectId))
    .limit(1);
  repoId = repo!.id;
  await ctx.db
    .update(schema.repositories)
    .set({
      github: repository.full_name,
      settings: { githubApp: { installationId: "901", repositoryId: "902" }, reviewMirror: true },
    })
    .where(eq(schema.repositories.id, repoId));
  const [installation] = await ctx.db
    .insert(schema.githubInstallations)
    .values({
      accountId,
      installationId: "901",
      githubAccount: "fixture",
      accountType: "Organization",
      repositorySelection: "selected",
      installedByUserId: existing!.authorUserId,
    })
    .returning();
  await ctx.db.insert(schema.githubInstallationRepositories).values({
    accountId,
    installationId: installation!.id,
    githubRepositoryId: "902",
    fullName: repository.full_name,
    name: "mirrored",
    owner: "fixture",
    private: true,
    defaultBranch: "main",
  });
  [oldId, currentId] = [randomUUID(), randomUUID()];
  for (const [id, headSha] of [
    [oldId, olderSha],
    [currentId, sha],
  ]) {
    await ctx.db.insert(schema.sharedChanges).values({
      id,
      accountId,
      projectId,
      taskId: existing!.taskId,
      authorUserId: existing!.authorUserId,
      status: id === oldId ? "superseded" : "review",
      body: {
        candidate: `candidate-${id}`,
        githubMirrorBranch: branch,
        gitSnapshots: { web: { repoId, sha: headSha }, other: { repoId: randomUUID(), sha: privateSha } },
        comments: [],
        checkRuns: [],
      },
    });
    await ctx.db.insert(schema.githubReviewMirrors).values({
      accountId,
      projectId,
      repositoryId: repoId,
      shareId: id!,
      branch,
      headSha: headSha!,
      installationId: "901",
      githubRepositoryId: "902",
      remote: repository.full_name,
      prNumber: 42,
      url: "https://github.com/fixture/mirrored/pull/42",
      state: "draft",
    });
  }
});
afterAll(async () => {
  await ctx?.stop();
  vi.unstubAllEnvs();
});

describe("mirrored GitHub feedback", () => {
  it("binds checks to exact trusted repository, SHA and pull request", () => {
    const link: GithubReviewLink = {
      repositoryId: "902",
      velticRepositoryId: "internal",
      snapshotId: "snapshot",
      pullRequestNumber: 42,
      branch,
      commitSha: sha,
    };
    const payload = { repository, ...checkPayload() };
    expect(mapGithubCheckFeedback("check_run", payload, [link])[0]?.check).toMatchObject({
      name: "GitHub · Typecheck",
      status: "passed",
      required: false,
      detailsUrl: "https://github.com/fixture/mirrored/actions/runs/920",
    });
    expect(mapGithubCheckFeedback("check_run", payload, [{ ...link, commitSha: olderSha }])).toEqual([]);
    expect(mapGithubCheckFeedback("check_run", payload, [{ ...link, repositoryId: "other" }])).toEqual([]);
    expect(mapGithubCheckFeedback("check_run", payload, [{ ...link, pullRequestNumber: 43 }])).toEqual([]);
    for (const conclusion of ["neutral", "skipped"])
      expect(
        mapGithubCheckFeedback("check_run", { repository, ...checkPayload(sha, { conclusion }) }, [link])[0]?.check,
      ).toMatchObject({ status: "neutral", required: false });
    expect(
      mapGithubCheckFeedback("check_run", { repository, ...checkPayload(sha, { pull_requests: [] }) }, [link]),
    ).toHaveLength(0);
    expect(
      mapGithubCheckFeedback(
        "check_run",
        { repository, ...checkPayload(sha, { details_url: "javascript:alert(1)" }) },
        [link],
      )[0]?.check.detailsUrl,
    ).toBe(`https://github.com/fixture/mirrored/commit/${sha}/checks`);
  });

  it("imports a check onto the older snapshot and keeps duplicate and stale deliveries harmless", async () => {
    await webhook("check_run", checkPayload(olderSha, { conclusion: "failure" }));
    const old = await snapshot(oldId);
    expect(old.body.checkRuns).toHaveLength(1);
    expect(old.body.checkRuns[0]).toMatchObject({
      checkId: "github:check_run:920",
      name: "GitHub · Typecheck",
      status: "failed",
      required: false,
      candidate: `candidate-${oldId}`,
      snapshotShas: { web: olderSha, other: privateSha },
    });
    expect((await snapshot(currentId)).body.checkRuns).toEqual([]);
    await webhook("check_run", checkPayload(olderSha, { conclusion: "failure" }));
    expect((await snapshot(oldId)).revision).toBe(old.revision);
    await webhook("check_run", checkPayload(olderSha, { completed_at: "2026-10-26T11:58:00Z" }));
    expect((await snapshot(oldId)).body.checkRuns[0]?.status).toBe("failed");
    await webhook("check_run", {
      ...checkPayload(olderSha, {
        status: "in_progress",
        conclusion: null,
        completed_at: null,
        started_at: "2026-10-26T11:59:00Z",
      }),
      action: "created",
    });
    expect((await snapshot(oldId)).body.checkRuns[0]?.status).toBe("failed");
    expect((await snapshot(oldId)).revision).toBe(old.revision);
  });

  it("imports check suites on the replacement snapshot without moving the old results", async () => {
    await webhook("check_suite", {
      action: "completed",
      check_suite: {
        id: 921,
        head_sha: sha,
        head_branch: branch,
        status: "completed",
        conclusion: "success",
        app: { name: "GitHub Actions" },
        pull_requests: [{ number: 42 }],
        updated_at: "2026-10-26T12:01:00Z",
      },
    });
    expect((await snapshot(currentId)).body.checkRuns).toMatchObject([
      {
        name: "GitHub · GitHub Actions",
        status: "passed",
        snapshotShas: { web: sha, other: privateSha },
      },
    ]);
    expect((await snapshot(oldId)).body.checkRuns).toHaveLength(1);
    const current = await snapshot(currentId);
    await webhook("check_run", checkPayload(privateSha, { id: 922 }));
    const unrelatedPr = await webhook("check_run", checkPayload(sha, { id: 923, pull_requests: [{ number: 99 }] }));
    expect((await snapshot(currentId)).revision).toBe(current.revision);
    expect(
      (await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, GITHUB_REVIEW_FEEDBACK_JOB))).some(
        (job) => (job.payload as Record<string, unknown>).deliveryId === unrelatedPr,
      ),
    ).toBe(false);
  });

  it("replays checks for a distinct PR with the same SHA before its mirror transaction commits", async () => {
    const raceId = randomUUID(),
      raceSha = sha,
      raceBranch = "veltic/review/LUM-42-2";
    const [existing] = await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, currentId));
    await ctx.db.insert(schema.sharedChanges).values({
      id: raceId,
      accountId,
      projectId,
      taskId: existing!.taskId,
      authorUserId: existing!.authorUserId,
      body: {
        candidate: "candidate-race",
        githubMirrorBranch: raceBranch,
        gitSnapshots: { web: { repoId, sha: raceSha } },
        comments: [],
        checkRuns: [],
      },
    });
    let ready!: () => void, release!: () => void;
    const inserted = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const commit = new Promise<void>((resolve) => {
      release = resolve;
    });
    const publishing = ctx.db.transaction(async (db) => {
      await db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, raceId)).for("update");
      await db.select().from(schema.repositories).where(eq(schema.repositories.id, repoId)).for("update");
      const [mirror] = await db
        .insert(schema.githubReviewMirrors)
        .values({
          accountId,
          projectId,
          repositoryId: repoId,
          shareId: raceId,
          branch: raceBranch,
          headSha: raceSha,
          installationId: "901",
          githubRepositoryId: "902",
          remote: repository.full_name,
        })
        .returning();
      ready();
      await commit;
      await db
        .update(schema.githubReviewMirrors)
        .set({
          prNumber: 43,
          url: "https://github.com/fixture/mirrored/pull/43",
        })
        .where(eq(schema.githubReviewMirrors.id, mirror!.id));
    });
    await inserted;
    let deliveryId = "";
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      deliveryId = await Promise.race([
        webhook(
          "check_run",
          checkPayload(raceSha, {
            id: 924,
            check_suite: { head_branch: raceBranch },
            pull_requests: [{ number: 43 }],
          }),
        ),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Webhook waited on the mirror's repository lock.")), 3000);
        }),
      ]);
      expect((await snapshot(raceId)).body.checkRuns).toEqual([]);
    } finally {
      clearTimeout(timeout);
      release();
      await publishing;
    }
    const retry = (
      await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, GITHUB_REVIEW_FEEDBACK_JOB))
    ).find((job) => (job.payload as Record<string, unknown>).deliveryId === deliveryId);
    expect(retry).toBeDefined();
    await ctx.db.transaction((db) =>
      githubTriggerJobs[GITHUB_REVIEW_FEEDBACK_JOB]!(db, {
        accountId,
        payload: retry!.payload as Record<string, unknown>,
      }),
    );
    expect((await snapshot(raceId)).body.checkRuns).toMatchObject([
      {
        checkId: "github:check_run:924",
        status: "passed",
        snapshotShas: { web: raceSha },
      },
    ]);
    const unrelated = await webhook("check_run", checkPayload("e".repeat(40), { id: 925 }));
    expect(
      (await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, GITHUB_REVIEW_FEEDBACK_JOB))).some(
        (job) => (job.payload as Record<string, unknown>).deliveryId === unrelated,
      ),
    ).toBe(false);
  });

  it("keeps feedback pending for unresolved PR mappings after the review closes or merges", async () => {
    const [existing] = await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, currentId));
    for (const [index, status] of ["closed", "merged"].entries()) {
      const shareId = randomUUID(),
        headSha = (index ? "f" : "e").repeat(40),
        prNumber = 44 + index;
      const mirrorBranch = `veltic/review/LUM-42-${3 + index}`;
      await ctx.db.insert(schema.sharedChanges).values({
        id: shareId,
        accountId,
        projectId,
        taskId: existing!.taskId,
        authorUserId: existing!.authorUserId,
        status,
        body: {
          candidate: `candidate-${status}`,
          gitSnapshots: { web: { repoId, sha: headSha } },
          checkRuns: [],
          comments: [],
        },
      });
      const [mirror] = await ctx.db
        .insert(schema.githubReviewMirrors)
        .values({
          accountId,
          projectId,
          repositoryId: repoId,
          shareId,
          branch: mirrorBranch,
          headSha,
          installationId: "901",
          githubRepositoryId: "902",
          remote: repository.full_name,
          state: "draft",
        })
        .returning();
      const deliveryId = await webhook(
        "check_run",
        checkPayload(headSha, {
          id: 926 + index,
          check_suite: { head_branch: mirrorBranch },
          pull_requests: [{ number: prNumber }],
        }),
      );
      const retry = (
        await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, GITHUB_REVIEW_FEEDBACK_JOB))
      ).find((job) => (job.payload as Record<string, unknown>).deliveryId === deliveryId);
      expect(retry, status).toBeDefined();
      await ctx.db
        .update(schema.githubReviewMirrors)
        .set({
          prNumber,
          url: `https://github.com/fixture/mirrored/pull/${prNumber}`,
        })
        .where(eq(schema.githubReviewMirrors.id, mirror!.id));
      await ctx.db.transaction((db) =>
        githubTriggerJobs[GITHUB_REVIEW_FEEDBACK_JOB]!(db, {
          accountId,
          payload: retry!.payload as Record<string, unknown>,
        }),
      );
      expect((await snapshot(shareId)).body.checkRuns).toMatchObject([
        {
          checkId: `github:check_run:${926 + index}`,
          status: "passed",
          snapshotShas: { web: headSha },
        },
      ]);
    }
  });

  it("stops replay after cleanup closes a branch that never obtained a pull request", async () => {
    const [existing] = await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, currentId));
    const id = randomUUID(),
      headSha = "0".repeat(40),
      closedBranch = "veltic/review/LUM-42-9";
    await ctx.db.insert(schema.sharedChanges).values({
      id,
      accountId,
      projectId,
      taskId: existing!.taskId,
      authorUserId: existing!.authorUserId,
      status: "closed",
      body: {
        candidate: "candidate-no-pr",
        gitSnapshots: { web: { repoId, sha: headSha } },
        checkRuns: [],
        comments: [],
      },
    });
    await ctx.db.insert(schema.githubReviewMirrors).values({
      accountId,
      projectId,
      repositoryId: repoId,
      shareId: id,
      branch: closedBranch,
      headSha,
      installationId: "901",
      githubRepositoryId: "902",
      remote: repository.full_name,
      state: "closed",
    });
    const deliveryId = await webhook(
      "check_run",
      checkPayload(headSha, { id: 931, check_suite: { head_branch: closedBranch } }),
    );
    expect(
      (await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, GITHUB_REVIEW_FEEDBACK_JOB))).some(
        (job) => (job.payload as Record<string, unknown>).deliveryId === deliveryId,
      ),
    ).toBe(false);
  });

  it("coalesces receipts for one repository and SHA without losing either check", async () => {
    const headSha = "12345678".repeat(5),
      pending = await pendingMirror(headSha);
    for (const id of [940, 941])
      await webhook(
        "check_run",
        checkPayload(headSha, {
          id,
          conclusion: "failure",
          check_suite: { head_branch: pending.mirrorBranch },
          pull_requests: [{ number: 60 }],
        }),
      );
    const retry = await retryRow(headSha);
    expect(retry.deliveryIds).toHaveLength(2);
    const jobs = await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, GITHUB_REVIEW_FEEDBACK_JOB));
    expect(jobs.filter((job) => (job.payload as Record<string, unknown>).retryId === retry.id)).toHaveLength(1);
    await ctx.db
      .update(schema.githubReviewMirrors)
      .set({ prNumber: 60 })
      .where(eq(schema.githubReviewMirrors.id, pending.mirror.id));
    const dispatch = vi.spyOn(await import("../src/domains/automation-scheduler.ts"), "fireTrigger");
    try {
      await ctx.db.transaction((db) =>
        githubTriggerJobs[GITHUB_REVIEW_FEEDBACK_JOB]!(db, { accountId, payload: { retryId: retry.id, attempt: 1 } }),
      );
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      dispatch.mockRestore();
    }
    expect((await snapshot(pending.id)).body.checkRuns.map((check) => check.checkId)).toEqual(
      expect.arrayContaining(["github:check_run:940", "github:check_run:941"]),
    );
    expect((await retryRow(headSha)).status).toBe("complete");
  });

  it("ends unlinked mirror feedback after eight attempts and does not restart for new receipts", async () => {
    const headSha = "23456789".repeat(5),
      pending = await pendingMirror(headSha);
    await webhook("check_run", checkPayload(headSha, { id: 942, check_suite: { head_branch: pending.mirrorBranch } }));
    const retry = await retryRow(headSha);
    for (let attempt = 1; attempt <= 9; attempt++)
      await ctx.db.transaction((db) =>
        githubTriggerJobs[GITHUB_REVIEW_FEEDBACK_JOB]!(db, { accountId, payload: { retryId: retry.id, attempt } }),
      );
    expect(await retryRow(headSha)).toMatchObject({ attempts: 8, status: "exhausted" });
    const before = (await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, GITHUB_REVIEW_FEEDBACK_JOB)))
      .length;
    await webhook("check_run", checkPayload(headSha, { id: 943, check_suite: { head_branch: pending.mirrorBranch } }));
    expect(
      (await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, GITHUB_REVIEW_FEEDBACK_JOB))).length,
    ).toBe(before);
  });

  it("ends unlinked feedback after twenty-four hours even before eight attempts", async () => {
    const headSha = "34567890".repeat(5),
      pending = await pendingMirror(headSha);
    await webhook("check_run", checkPayload(headSha, { id: 944, check_suite: { head_branch: pending.mirrorBranch } }));
    const retry = await retryRow(headSha);
    await ctx.db
      .update(schema.githubReviewFeedbackRetries)
      .set({ firstReceivedAt: new Date(Date.now() - 24 * 60 * 60_000 - 1) })
      .where(eq(schema.githubReviewFeedbackRetries.id, retry.id));
    await ctx.db.transaction((db) =>
      githubTriggerJobs[GITHUB_REVIEW_FEEDBACK_JOB]!(db, { accountId, payload: { retryId: retry.id, attempt: 1 } }),
    );
    expect(await retryRow(headSha)).toMatchObject({ attempts: 0, status: "exhausted" });
  });

  it("links configured bot comments to the matching historical snapshot", async () => {
    const [project] = await ctx.db.select().from(schema.projects).where(eq(schema.projects.id, projectId));
    await ctx.db
      .update(schema.projects)
      .set({
        settings: { ...(project!.settings as object), reviewBots: ["project-checker[bot]"] },
      })
      .where(eq(schema.projects.id, projectId));
    const payload = {
      action: "created",
      pull_request: { number: 42, head: { sha } },
      comment: {
        id: 930,
        body: "Check the empty state.",
        user: { login: "project-checker[bot]", type: "Bot" },
        original_commit_id: olderSha,
        commit_id: sha,
        path: "index.ts",
        html_url: "https://github.com/fixture/mirrored/pull/42#discussion_r930",
      },
    };
    await webhook("pull_request_review_comment", payload);
    await webhook("pull_request_review_comment", payload);
    expect((await snapshot(oldId)).body.comments).toMatchObject([
      {
        id: "github:pull_request_review_comment:930",
        external: { commitSha: olderSha, authorLogin: "project-checker[bot]" },
      },
    ]);
    expect((await snapshot(oldId)).body.comments).toHaveLength(1);
    expect((await snapshot(currentId)).body.comments).toEqual([]);
  });

  it("rejects feedback when the mirror installation binding is no longer current", async () => {
    await ctx.db
      .update(schema.githubReviewMirrors)
      .set({ installationId: "999" })
      .where(eq(schema.githubReviewMirrors.shareId, currentId));
    const current = await snapshot(currentId);
    await webhook("check_run", checkPayload(sha, { id: 940 }));
    expect((await snapshot(currentId)).revision).toBe(current.revision);
    await ctx.db
      .update(schema.githubReviewMirrors)
      .set({ installationId: "901" })
      .where(eq(schema.githubReviewMirrors.shareId, currentId));
  });

  it("updates historical PR states together and ignores older lifecycle deliveries", async () => {
    const lifecycle = (state: string, updatedAt: string, headSha = sha, extra = {}) => ({
      action: state === "closed" ? "closed" : "opened",
      pull_request: { number: 42, head: { sha: headSha }, state, draft: false, updated_at: updatedAt, ...extra },
    });
    await webhook("pull_request", lifecycle("closed", "2026-10-26T12:02:00Z", privateSha));
    let mirrors = await ctx.db
      .select()
      .from(schema.githubReviewMirrors)
      .where(inArray(schema.githubReviewMirrors.shareId, [oldId, currentId]));
    expect(mirrors.map((mirror) => mirror.state)).toEqual(["draft", "draft"]);
    await webhook("pull_request", lifecycle("closed", "2026-10-26T12:02:00Z"));
    await webhook("pull_request", lifecycle("open", "2026-10-26T12:01:00Z"));
    mirrors = await ctx.db
      .select()
      .from(schema.githubReviewMirrors)
      .where(inArray(schema.githubReviewMirrors.shareId, [oldId, currentId]));
    expect(mirrors.every((mirror) => mirror.state === "closed")).toBe(true);
    await webhook("pull_request", lifecycle("closed", "2026-10-26T12:03:00Z", sha, { merged: true }));
    mirrors = await ctx.db
      .select()
      .from(schema.githubReviewMirrors)
      .where(inArray(schema.githubReviewMirrors.shareId, [oldId, currentId]));
    expect(mirrors.every((mirror) => mirror.state === "merged")).toBe(true);
  });
});
