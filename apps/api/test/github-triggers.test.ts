import { schema, type Executor } from "@veltic/db";
import { GITHUB_APP_WEBHOOK_JOB } from "@veltic/gitsvc";
import { and, eq } from "drizzle-orm";
import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { githubTriggerJobs, mapGithubTrigger, type GithubReviewLink } from "../src/domains/github-triggers.ts";
import type { TriggerEvent } from "../src/domains/automation-scheduler.ts";
import { importGithubReviewFeedback, mapGithubReviewFeedback } from "../src/domains/github-review-feedback.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

const secret = "github-trigger-test-secret";
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let accountId: string, automationId: string, repoId: string;
const repository = { id: 702, full_name: "fixture/web", default_branch: "main" };
const sha = "a".repeat(40),
  olderSha = "b".repeat(40);
const hook = (event: string, payload: object, deliveryId = randomUUID(), signature?: string) => {
  const body = JSON.stringify({ installation: { id: 701 }, repository, ...payload });
  return ctx.app.inject({
    method: "POST",
    url: "/github/webhook",
    payload: body,
    headers: {
      "content-type": "application/json",
      "x-github-event": event,
      "x-github-delivery": deliveryId,
      "x-hub-signature-256": signature ?? `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    },
  });
};
const receipt = async (deliveryId: string) => {
  const [delivery] = await ctx.db
    .select()
    .from(schema.githubWebhookDeliveries)
    .where(eq(schema.githubWebhookDeliveries.deliveryId, deliveryId));
  expect(delivery).toBeDefined();
  await ctx.db.transaction((tx) =>
    githubTriggerJobs[GITHUB_APP_WEBHOOK_JOB]!(tx, {
      accountId: delivery!.accountId,
      payload: { deliveryId: delivery!.id },
    }),
  );
};
const jobs = async (deliveryId: string) =>
  (await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "settings.automationEvent"))).filter(
    (job) => (job.payload as Record<string, unknown>).sourceEventId === `github:${deliveryId}:${repoId}`,
  );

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
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  accountId = workspace!.accountId;
  const [repo] = await ctx.db
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.projectId, ids.lumen))
    .limit(1);
  repoId = repo!.id;
  await ctx.db
    .update(schema.repositories)
    .set({ github: repository.full_name, settings: { githubApp: { installationId: "701", repositoryId: "702" } } })
    .where(eq(schema.repositories.id, repoId));
  const [installation] = await ctx.db
    .insert(schema.githubInstallations)
    .values({
      accountId,
      installationId: "701",
      githubAccount: "fixture",
      accountType: "Organization",
      repositorySelection: "selected",
      installedByUserId: workspace!.ownerUserId,
    })
    .returning();
  await ctx.db.insert(schema.githubInstallationRepositories).values({
    accountId,
    installationId: installation!.id,
    githubRepositoryId: "702",
    fullName: repository.full_name,
    name: "web",
    owner: "fixture",
    private: true,
    defaultBranch: "main",
  });
  const [automation] = await ctx.db
    .insert(schema.automations)
    .values({ accountId, workspaceId: workspace!.id, ownerUserId: workspace!.ownerUserId, body: {} })
    .returning();
  automationId = automation!.id;
});
afterAll(async () => {
  await ctx?.stop();
  vi.unstubAllEnvs();
});

const cases = [
  {
    event: "push",
    kind: "github.push",
    payload: { ref: "refs/heads/main", after: sha },
    variables: { repo: "fixture/web", branch: "main", sha, "repo.default_branch": "main" },
  },
  ...["opened", "synchronize", "ready_for_review"].map((action) => ({
    event: "pull_request",
    kind: "github.pull_request",
    payload: {
      action,
      number: 12,
      pull_request: {
        number: 12,
        author_association: "MEMBER",
        head: { sha, ref: "feature", repo: { full_name: repository.full_name } },
        base: { ref: "main" },
        html_url: "https://github.com/fixture/web/pull/12",
        labels: [{ name: "fix" }],
      },
    },
    variables: {
      pr_number: "12",
      branch: "main",
      sha,
      pr_url: "https://github.com/fixture/web/pull/12",
      labels: "fix",
    },
  })),
  {
    event: "check_suite",
    kind: "github.check_failed",
    payload: {
      action: "completed",
      check_suite: { conclusion: "failure", head_sha: sha, head_branch: "main", app: { name: "GitHub Actions" } },
    },
    variables: { check_name: "GitHub Actions", sha, branch: "main" },
  },
  {
    event: "check_run",
    kind: "github.check_failed",
    payload: {
      action: "completed",
      check_run: {
        name: "Typecheck",
        conclusion: "failure",
        head_sha: sha,
        check_suite: { head_branch: "main" },
        pull_requests: [{ number: 12 }],
      },
    },
    variables: {
      check_name: "Typecheck",
      sha,
      branch: "main",
      pr_number: "12",
      pr_url: "https://github.com/fixture/web/pull/12",
    },
  },
  ...["opened", "labeled"].map((action) => ({
    event: "issues",
    kind: "github.issue",
    payload: {
      action,
      label: { name: "veltic" },
      issue: {
        number: 14,
        author_association: "MEMBER",
        title: "Fix sign in",
        html_url: "https://github.com/fixture/web/issues/14",
        labels: [{ name: "bug" }, { name: "veltic" }],
      },
    },
    variables: {
      issue_title: "Fix sign in",
      issue_url: "https://github.com/fixture/web/issues/14",
      "issue.number": "14",
      labels: "bug, veltic",
    },
  })),
];

describe("verified GitHub automation deliveries", () => {
  it.each(cases)(
    "maps $event to $kind with event context and deduplicates delivery",
    async ({ event, kind, payload, variables }) => {
      await ctx.db
        .update(schema.automations)
        .set({
          body: {
            status: "active",
            when: { kind: "trigger", event: kind, repo: repoId, label: kind === "github.issue" ? "veltic" : "" },
          },
        })
        .where(eq(schema.automations.id, automationId));
      const deliveryId = randomUUID();
      expect((await hook(event, payload, deliveryId)).statusCode).toBe(200);
      expect((await hook(event, payload, deliveryId)).json()).toMatchObject({ duplicate: true });
      await receipt(deliveryId);
      await receipt(deliveryId);
      const fired = await jobs(deliveryId);
      expect(fired).toHaveLength(1);
      expect(fired[0]!.payload).toMatchObject({ automationId, kind, variables });
      const [stored] = await ctx.db
        .select()
        .from(schema.githubWebhookDeliveries)
        .where(eq(schema.githubWebhookDeliveries.deliveryId, deliveryId));
      expect(stored!.processedAt).toBeInstanceOf(Date);
    },
  );

  it("deduplicates a signed payload when its unsigned delivery header changes", async () => {
    const payload = {
      action: "opened",
      issue: {
        id: 4001,
        number: 44,
        updated_at: "2026-10-26T13:00:00Z",
        author_association: "MEMBER",
        title: "Replay proof",
      },
    };
    const first = await hook("issues", payload);
    expect(first.json()).toMatchObject({ duplicate: false });
    expect((await hook("issues", payload)).json()).toMatchObject({ duplicate: true });
    expect(
      (await hook("issues", { ...payload, issue: { ...payload.issue, updated_at: "2026-10-26T13:01:00Z" } })).json(),
    ).toMatchObject({ duplicate: false });
  });

  it("rejects bad or absent HMAC signatures before recording", async () => {
    for (const signature of ["", "sha256=bad"]) {
      const deliveryId = randomUUID();
      expect((await hook("push", { ref: "refs/heads/main", after: sha }, deliveryId, signature)).statusCode).toBe(401);
      expect(
        await ctx.db
          .select()
          .from(schema.githubWebhookDeliveries)
          .where(eq(schema.githubWebhookDeliveries.deliveryId, deliveryId)),
      ).toEqual([]);
    }
  });

  it("ignores unlinked repositories and repositories belonging to another installation account", async () => {
    await ctx.db
      .update(schema.automations)
      .set({ body: { status: "active", when: { kind: "trigger", event: "github.push" } } })
      .where(eq(schema.automations.id, automationId));
    for (const unlinked of [
      { ...repository, id: 999 },
      { ...repository, full_name: "fixture/unknown" },
    ]) {
      const deliveryId = randomUUID();
      await hook("push", { repository: unlinked, ref: "refs/heads/main", after: sha }, deliveryId);
      await receipt(deliveryId);
      expect(await jobs(deliveryId)).toHaveLength(0);
    }
    const [other] = await ctx.db
      .select()
      .from(schema.repositories)
      .where(eq(schema.repositories.projectId, ids.ferryman))
      .limit(1);
    await ctx.db
      .update(schema.repositories)
      .set({ github: "fixture/unlinked" })
      .where(eq(schema.repositories.id, repoId));
    await ctx.db
      .update(schema.repositories)
      .set({ github: "fixture/another" })
      .where(eq(schema.repositories.id, other!.id));
    const deliveryId = randomUUID();
    await hook("push", { ref: "refs/heads/main", after: "d".repeat(40) }, deliveryId);
    await receipt(deliveryId);
    expect(await jobs(deliveryId)).toEqual([]);
    await ctx.db
      .update(schema.repositories)
      .set({ github: repository.full_name })
      .where(eq(schema.repositories.id, repoId));
    const foreignProject = (await trpc(ctx.app, olga, "query", "projects.list", {})).data[0];
    const [foreignWorkspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.projectId, foreignProject.id));
    const [foreign] = await ctx.db
      .insert(schema.repositories)
      .values({
        accountId: foreignWorkspace!.accountId,
        projectId: foreignProject.id,
        slug: "foreign-mirror",
        name: "Foreign mirror",
        branch: "main",
        sha,
      })
      .returning();
    await ctx.db
      .update(schema.repositories)
      .set({ github: repository.full_name, settings: { githubApp: { installationId: "701", repositoryId: "702" } } })
      .where(eq(schema.repositories.id, foreign!.id));
    const captured: TriggerEvent[] = [];
    const record = vi
      .spyOn(await import("../src/domains/automation-scheduler.ts"), "fireTrigger")
      .mockImplementation(async (_db: Executor, event) => {
        captured.push(event);
        return { enqueued: 0 };
      });
    try {
      const id = randomUUID();
      await hook("push", { ref: "refs/heads/main", after: "e".repeat(40) }, id);
      await receipt(id);
      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({ accountId, projectId: ids.lumen, repoId });
    } finally {
      record.mockRestore();
    }
  });

  it("ignores unrelated branches, check success, deleted refs and unrelated PR actions", () => {
    expect(mapGithubTrigger("push", { ref: "refs/heads/feature" }, "main")).toBeNull();
    expect(mapGithubTrigger("push", { ref: "refs/heads/main", deleted: true }, "main")).toBeNull();
    expect(mapGithubTrigger("pull_request", { action: "closed" }, "main")).toBeNull();
    expect(
      mapGithubTrigger(
        "check_run",
        { action: "completed", check_run: { conclusion: "success", check_suite: { head_branch: "main" } } },
        "main",
      ),
    ).toBeNull();
    const payload = {
      repository,
      action: "completed",
      check_suite: { conclusion: "failure", head_branch: "feature", head_sha: sha },
    };
    expect(mapGithubTrigger("check_suite", payload, "main")).toBeNull();
    const link: GithubReviewLink = {
      repositoryId: "702",
      velticRepositoryId: "internal",
      pullRequestNumber: 12,
      branch: "feature",
      snapshotId: "snapshot",
      commitSha: sha,
    };
    expect(mapGithubTrigger("check_suite", payload, "main", [link])?.kind).toBe("github.check_failed");
    expect(mapGithubTrigger("check_suite", payload, "main", [{ ...link, commitSha: olderSha }])).toBeNull();
    expect(mapGithubTrigger("check_suite", payload, "main", [{ ...link, repositoryId: "other" }])).toBeNull();
  });
});

const botPayload = (commitSha = sha, login = "coderabbitai[bot]", type = "Bot") => ({
  action: "created",
  repository,
  pull_request: { number: 12, head: { sha } },
  comment: {
    id: 902,
    body: "Handle the empty state.",
    user: { login, type },
    commit_id: commitSha,
    original_commit_id: commitSha,
    html_url: "https://github.com/fixture/web/pull/12#discussion_r902",
    path: "src/app.ts",
  },
});

describe("GitHub review feedback mapping without speculative PR links", () => {
  it("maps bot comments and reviews to exact linked SHAs, including older snapshots", () => {
    const links: GithubReviewLink[] = [sha, olderSha].map((commitSha, index) => ({
      repositoryId: "702",
      velticRepositoryId: "internal",
      pullRequestNumber: 12,
      branch: "feature",
      snapshotId: `snapshot-${index}`,
      commitSha,
    }));
    expect(mapGithubReviewFeedback("pull_request_review_comment", botPayload(), [])).toEqual({ state: "not_linked" });
    expect(mapGithubReviewFeedback("pull_request_review_comment", botPayload(), links)).toMatchObject({
      state: "mapped",
      snapshotId: "snapshot-0",
      comment: { external: { bot: true, authorLogin: "coderabbitai[bot]", commitSha: sha } },
    });
    expect(mapGithubReviewFeedback("pull_request_review_comment", botPayload(olderSha), links)).toMatchObject({
      state: "mapped",
      snapshotId: "snapshot-1",
      comment: { external: { commitSha: olderSha } },
    });
    expect(mapGithubReviewFeedback("pull_request_review_comment", botPayload("c".repeat(40)), links)).toEqual({
      state: "unknown_snapshot",
    });
    for (const payload of [
      botPayload(sha, "human", "User"),
      botPayload(sha, "unknown[bot]"),
      botPayload(sha, "coderabbitai[bot]", "User"),
    ])
      expect(mapGithubReviewFeedback("pull_request_review_comment", payload, links)).toEqual({ state: "ignored" });
    expect(
      mapGithubReviewFeedback("pull_request_review_comment", botPayload(sha, "other[bot]"), links, ["other[bot]"]),
    ).toMatchObject({ state: "mapped" });
    const comment = botPayload(olderSha).comment;
    expect(
      mapGithubReviewFeedback("pull_request_review", { ...botPayload(), action: "submitted", review: comment }, links),
    ).toMatchObject({ state: "mapped", snapshotId: "snapshot-1" });
  });

  it("persists and deduplicates feedback on the old snapshot while protecting account/project/SHA bindings", async () => {
    const [existing] = await ctx.db
      .select()
      .from(schema.sharedChanges)
      .where(eq(schema.sharedChanges.projectId, ids.lumen))
      .limit(1);
    const oldId = randomUUID(),
      currentId = randomUUID();
    for (const [id, commitSha] of [
      [oldId, olderSha],
      [currentId, sha],
    ])
      await ctx.db.insert(schema.sharedChanges).values({
        accountId,
        projectId: ids.lumen,
        taskId: existing!.taskId,
        authorUserId: existing!.authorUserId,
        status: id === oldId ? "superseded" : "review",
        id,
        body: { gitSnapshots: { web: { repoId, sha: commitSha } }, comments: [] },
      });
    const links: GithubReviewLink[] = [
      {
        repositoryId: "702",
        velticRepositoryId: repoId,
        pullRequestNumber: 12,
        branch: "feature",
        snapshotId: oldId,
        commitSha: olderSha,
      },
    ];
    const input = {
      accountId,
      projectId: ids.lumen,
      event: "pull_request_review_comment",
      payload: botPayload(olderSha),
      links,
    };
    expect(
      await ctx.db.transaction((tx) => importGithubReviewFeedback(tx, { ...input, projectId: ids.ferryman })),
    ).toMatchObject({ state: "unknown_snapshot" });
    expect(
      await ctx.db.transaction((tx) => importGithubReviewFeedback(tx, { ...input, accountId: randomUUID() })),
    ).toMatchObject({ state: "unknown_snapshot" });
    expect(
      await ctx.db.transaction((tx) =>
        importGithubReviewFeedback(tx, { ...input, links: [{ ...links[0]!, velticRepositoryId: randomUUID() }] }),
      ),
    ).toMatchObject({ state: "unknown_snapshot" });
    expect(await ctx.db.transaction((tx) => importGithubReviewFeedback(tx, input))).toMatchObject({
      state: "mapped",
      snapshotId: oldId,
    });
    expect(await ctx.db.transaction((tx) => importGithubReviewFeedback(tx, input))).toMatchObject({
      state: "duplicate",
    });
    const rows = await ctx.db
      .select()
      .from(schema.sharedChanges)
      .where(eq(schema.sharedChanges.taskId, existing!.taskId));
    expect((rows.find((row) => row.id === oldId)!.body as { comments: unknown[] }).comments).toHaveLength(1);
    expect((rows.find((row) => row.id === currentId)!.body as { comments: unknown[] }).comments).toEqual([]);
    const [project] = await ctx.db.select().from(schema.projects).where(eq(schema.projects.id, ids.lumen));
    await ctx.db
      .update(schema.projects)
      .set({
        settings: {
          ...(project!.settings as Record<string, unknown>),
          reviewBots: ["project-checker[bot]"],
        },
      })
      .where(eq(schema.projects.id, ids.lumen));
    try {
      const custom = botPayload(olderSha, "project-checker[bot]");
      custom.comment.id = 903;
      expect(
        await ctx.db.transaction((tx) => importGithubReviewFeedback(tx, { ...input, payload: custom })),
      ).toMatchObject({ state: "mapped" });
      const disabled = botPayload(olderSha);
      disabled.comment.id = 904;
      const overrideAttempt = { ...input, payload: disabled, bots: ["coderabbitai[bot]"] };
      expect(await ctx.db.transaction((tx) => importGithubReviewFeedback(tx, overrideAttempt))).toMatchObject({
        state: "ignored",
      });
      const [updated] = await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, oldId));
      expect((updated!.body as { comments: unknown[] }).comments).toHaveLength(2);
    } finally {
      await ctx.db
        .update(schema.projects)
        .set({ settings: project!.settings })
        .where(eq(schema.projects.id, ids.lumen));
    }
  });
});

describe("project review bots settings", () => {
  it("has an explicit not-linked state and saves only through revision-checked admin requests", async () => {
    const query = () => trpc(ctx.app, pawel, "query", "reviewBots.get", { projectId: ids.lumen });
    const initial = (await query()).data;
    expect(initial).toMatchObject({ bots: ["coderabbitai[bot]"], linkState: "not_linked", canManage: true });
    const input = {
      projectId: ids.lumen,
      bots: ["coderabbitai[bot]", "Example[bot]"],
      expectedRevision: initial.revision,
      idempotencyKey: key(),
    };
    const changed = await trpc(ctx.app, pawel, "mutation", "reviewBots.set", input);
    expect(changed.data).toMatchObject({ bots: ["coderabbitai[bot]", "example[bot]"], revision: initial.revision + 1 });
    expect((await trpc(ctx.app, pawel, "mutation", "reviewBots.set", input)).data).toEqual(changed.data);
    expect((await trpc(ctx.app, pawel, "mutation", "reviewBots.set", { ...input, idempotencyKey: key() })).code).toBe(
      "PRECONDITION_FAILED",
    );
    for (const session of [null, sarah, olga]) {
      const projectId = session === sarah ? ids.ferryman : ids.lumen;
      expect((await trpc(ctx.app, session, "query", "reviewBots.get", { projectId })).status).toBe(session ? 404 : 401);
      expect((await trpc(ctx.app, session, "mutation", "reviewBots.set", { ...input, projectId })).status).toBe(
        session ? 404 : 401,
      );
    }
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "member" })
      .where(
        and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, workspace!.ownerUserId)),
      );
    await ctx.db
      .update(schema.projectMembers)
      .set({ role: "member" })
      .where(
        and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, workspace!.ownerUserId)),
      );
    try {
      expect((await trpc(ctx.app, pawel, "mutation", "reviewBots.set", input)).code).toBe("NOT_FOUND");
    } finally {
      await ctx.db
        .update(schema.accountMembers)
        .set({ role: "owner" })
        .where(
          and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, workspace!.ownerUserId)),
        );
    }
  });
});
