import { runDueJobs, schema } from "@veltic/db";
import { ensurePrivate, git, hydrateRepository, privatePath, publishedPath } from "@veltic/gitsvc";
import type { Review } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readBody } from "../../../packages/board/src/reviews.ts";
import { commitFiles } from "../../../packages/gitsvc/src/storage.ts";
import { jobHandlers } from "../src/jobs.ts";
import { loadIds } from "./fixtures/index.ts";
import { createGithubMirrorFake } from "./github-mirror-fake.ts";
import { key, signIn, startApp, trpc, WEB, type Session } from "./helpers.ts";

const webhookSecret = "review-mirror-webhook-test";
const installationToken = "review-mirror-installation-test";
const repository = { id: 702, full_name: "fixture/web", default_branch: "main" };
let ctx: Awaited<ReturnType<typeof startApp>>;
let fake: Awaited<ReturnType<typeof createGithubMirrorFake>>;
let server: ReturnType<typeof createServer>;
let pawel: Session, sarah: Session, guest: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let repoId: string, accountId: string, origin: string;
let privateSha: string;

const query = (session: Session | null, name: string, input: object) => trpc(ctx.app, session, "query", name, input);
const mutation = (session: Session | null, name: string, input: object) =>
  trpc(ctx.app, session, "mutation", name, { ...input, idempotencyKey: key() });
const storedRepo = async () =>
  (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, repoId)))[0]!;
const storedReview = async (shareId: string) =>
  (await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, shareId)))[0]!;
const mirror = async (shareId: string) =>
  (await ctx.db.select().from(schema.githubReviewMirrors).where(eq(schema.githubReviewMirrors.shareId, shareId)))[0]!;
const settle = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 60_000));
const execute = async (kind: string, shareId: string) => {
  expect(jobHandlers[kind]).toBeDefined();
  await ctx.db.transaction((tx) => jobHandlers[kind]!(tx, { accountId, payload: { shareId } }, ctx.db));
};
const toggle = async (enabled: boolean) => {
  const repo = await storedRepo();
  const result = await mutation(pawel, "repos.setReviewMirror", { repoId, enabled, expectedRevision: repo.revision });
  expect(result.status, result.message).toBe(200);
  return result;
};
const hook = async (event: string, payload: object) => {
  const raw = JSON.stringify({ installation: { id: 701 }, repository, ...payload });
  const result = await ctx.app.inject({
    method: "POST",
    url: "/github/webhook",
    payload: raw,
    headers: {
      "content-type": "application/json",
      "x-github-event": event,
      "x-github-delivery": randomUUID(),
      "x-hub-signature-256": `sha256=${createHmac("sha256", webhookSecret).update(raw).digest("hex")}`,
    },
  });
  expect(result.statusCode, result.body).toBe(200);
  await settle();
};

async function publish(previous?: Review, taskId?: string) {
  const repo = await hydrateRepository(ctx.db, await storedRepo());
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const file = `review-mirror-${randomUUID()}.txt`;
  const body = workspace!.body as { files?: Record<string, Record<string, string>>; baseSha?: Record<string, string> };
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      body: {
        ...body,
        files: { ...body.files, [repo.slug]: { ...body.files?.[repo.slug], [file]: "Published selection only\n" } },
        baseSha: { ...body.baseSha, [repo.slug]: repo.sha },
        ...(previous ? { rvReplaces: previous.id } : {}),
      },
    })
    .where(eq(schema.agentWorkspaces.id, workspace!.id));
  if (!taskId) {
    const created = await mutation(pawel, "board.createTask", {
      projectId: ids.lumen,
      title: "Review the shared snapshot",
      description: "Publish the selected change for review.",
      repos: [repo.slug],
      status: "doing",
    });
    if (created.status !== 200) throw new Error(created.message);
    taskId = created.data.id;
  }
  const input = { workspaceId: workspace!.id, taskId, files: [{ repo: repo.slug, file }], idempotencyKey: key() };
  const result = await trpc(ctx.app, pawel, "mutation", "board.shareChanges", input);
  expect(result.status, result.message).toBe(200);
  return { review: result.data as Review, taskId: taskId!, input };
}

beforeAll(async () => {
  fake = await createGithubMirrorFake();
  server = createServer(async (request, response) => {
    const url = new URL(request.url!, origin);
    if (await fake.handle(request, response, url)) return;
    response.setHeader("content-type", "application/json");
    if (url.pathname === "/app/installations/701/access_tokens")
      return response.end(
        JSON.stringify({ token: installationToken, expires_at: new Date(Date.now() + 3600_000).toISOString() }),
      );
    if (url.pathname === "/installation/repositories")
      return response.end(
        JSON.stringify({
          total_count: 1,
          repositories: [{ ...repository, name: "web", owner: { login: "fixture" }, private: true }],
        }),
      );
    response.statusCode = 404;
    response.end(JSON.stringify({ message: "Unknown fake GitHub route" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fake GitHub did not start");
  origin = `http://127.0.0.1:${address.port}`;
  const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
  for (const [name, value] of Object.entries({
    GITHUB_API_ORIGIN: origin,
    GITHUB_WEB_ORIGIN: origin,
    WEB_ORIGIN: WEB,
    GITHUB_APP_ID: "701",
    GITHUB_APP_SLUG: "mirror-test",
    GITHUB_APP_CLIENT_ID: "test-client",
    GITHUB_APP_CLIENT_SECRET: "test-secret",
    GITHUB_APP_PRIVATE_KEY: privateKey,
    GITHUB_APP_WEBHOOK_SECRET: webhookSecret,
  }))
    vi.stubEnv(name, value);
  ctx = await startApp();
  [pawel, sarah, guest, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "guest"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  const [repo] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, "lumen-web"));
  repoId = repo!.id;
  accountId = repo!.accountId;
  await ctx.db
    .update(schema.repositories)
    .set({
      github: repository.full_name,
      sync: "synced",
      settings: { ...(repo!.settings as object), githubApp: { installationId: "701", repositoryId: "702" } },
    })
    .where(eq(schema.repositories.id, repoId));
  const [installation] = await ctx.db
    .insert(schema.githubInstallations)
    .values({
      accountId,
      installationId: "701",
      githubAccount: "fixture",
      accountType: "Organization",
      repositorySelection: "selected",
      installedByUserId: "user_pawel",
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
});
afterAll(async () => {
  await ctx?.stop();
  if (server)
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  await fake?.close();
  vi.unstubAllEnvs();
});

describe("opt-in GitHub review mirrors", () => {
  it("publishes nothing when the repository switch is off", async () => {
    const published = await publish();
    await settle();
    await execute("repos.mirrorReview", published.review.id);
    expect(await mirror(published.review.id)).toBeUndefined();
    expect(fake.requests).toEqual([]);
    expect(fake.pulls).toEqual([]);
  });

  it("requires current project Admin permission, revision checks and safe operation replay", async () => {
    const repo = await storedRepo();
    const input = { repoId, enabled: true, expectedRevision: repo.revision, idempotencyKey: key() };
    for (const session of [null, sarah, guest, olga]) {
      const response = await trpc(ctx.app, session, "mutation", "repos.setReviewMirror", input);
      expect(response.status).toBe(session ? 404 : 401);
    }
    const changed = await trpc(ctx.app, pawel, "mutation", "repos.setReviewMirror", input);
    expect(changed.status, changed.message).toBe(200);
    expect((await trpc(ctx.app, pawel, "mutation", "repos.setReviewMirror", input)).data).toEqual(changed.data);
    expect((await mutation(pawel, "repos.setReviewMirror", input)).code).toBe("PRECONDITION_FAILED");
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "member" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_pawel")));
    await ctx.db
      .update(schema.projectMembers)
      .set({ role: "member" })
      .where(and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, "user_pawel")));
    try {
      expect((await trpc(ctx.app, pawel, "mutation", "repos.setReviewMirror", input)).code).toBe("NOT_FOUND");
    } finally {
      await ctx.db
        .update(schema.accountMembers)
        .set({ role: "owner" })
        .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_pawel")));
      await ctx.db
        .update(schema.projectMembers)
        .set({ role: "admin" })
        .where(and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, "user_pawel")));
    }
  });

  it("pushes only selected snapshot objects, creates a draft PR and safely republishes", async () => {
    const repo = await hydrateRepository(ctx.db, await storedRepo());
    await ensurePrivate(repoId, ids.pawelLumen, repo.branch);
    const privateCommit = await commitFiles(
      privatePath(repoId, ids.pawelLumen),
      repo.sha,
      { "private-do-not-publish.txt": "private workspace material\n" },
      "Private workspace commit",
    );
    privateSha = privateCommit;
    await git(privatePath(repoId, ids.pawelLumen), "update-ref", "refs/heads/work/private-only", privateCommit);
    const published = await publish();
    await settle();
    const binding = await mirror(published.review.id);
    expect(binding).toMatchObject({ repositoryId: repoId, state: "draft", prNumber: 42 });
    const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, published.taskId));
    expect(binding.branch).toBe(`veltic/review/${task!.key}-1`);
    expect(await fake.readRef(repository.full_name, binding.branch)).toBe(binding.headSha);
    expect(await fake.hasObject(repository.full_name, binding.headSha)).toBe(true);
    expect(await fake.hasObject(repository.full_name, privateCommit)).toBe(false);
    const remote = await fake.repoPath(repository.full_name);
    expect(await git(remote, "for-each-ref", "--format=%(refname)")).toBe(`refs/heads/${binding.branch}`);
    expect(fake.pulls[0]).toMatchObject({
      title: `${task!.key}: ${task!.title}`,
      draft: true,
      base: { ref: "main" },
      head: { sha: binding.headSha },
    });
    expect(fake.pulls[0]!.body).toContain("Merging happens in Veltic.");
    expect(fake.pulls[0]!.body).toContain(WEB);
    expect(fake.pulls[0]!.body).toContain(published.review.id);
    expect(
      fake.requests.filter((request) => request.method === "POST" && request.path.endsWith("/pulls")),
    ).toHaveLength(1);
    expect(fake.requests.every((request) => request.authorization === `Bearer ${installationToken}`)).toBe(true);
    expect(fake.gitRequests.length).toBeGreaterThan(0);
    expect(
      fake.gitRequests.every(
        (request) =>
          request.authorization === `basic ${Buffer.from(`x-access-token:${installationToken}`).toString("base64")}`,
      ),
    ).toBe(true);
    expect((await trpc(ctx.app, pawel, "mutation", "board.shareChanges", published.input)).data.id).toBe(
      published.review.id,
    );
    await execute("repos.mirrorReview", published.review.id);
    expect(fake.pulls).toHaveLength(1);
    expect(await mirror(published.review.id)).toMatchObject({ prNumber: 42, headSha: binding.headSha });
    const teammate = await query(sarah, "board.getReview", { shareId: published.review.id });
    expect(teammate.data.source).toBeNull();
    expect(JSON.stringify(teammate.data)).not.toContain(privateCommit);
    expect(JSON.stringify(teammate.data)).not.toContain(ids.pawelLumen);
  });

  it("publishes only approved summary content bound to the exact snapshot candidate", async () => {
    const published = await publish();
    await settle();
    const binding = await mirror(published.review.id);
    const [summary] = await ctx.db
      .insert(schema.runSummaries)
      .values({
        accountId,
        projectId: ids.lumen,
        ownerUserId: "user_pawel",
        workspaceId: ids.pawelLumen,
        workspaceRevision: 0,
        shareId: published.review.id,
        candidate: published.review.candidate,
        content: {
          plan: ["PRIVATE DRAFT PLAN MUST NOT LEAVE VELTIC"],
          decisions: [],
          commands: ["PRIVATE DRAFT COMMAND"],
          checks: [],
          cost: null,
        },
      })
      .returning();
    await execute("repos.mirrorReview", published.review.id);
    const pull = fake.pulls.find((item) => item.number === binding.prNumber)!;
    expect(pull.body).not.toContain("PRIVATE DRAFT");
    const approved = {
      plan: ["Approved public implementation plan"],
      decisions: ["Approved public design decision"],
      checks: [{ name: "Approved snapshot check", status: "passed" }],
      commands: ["RAW COMMAND OMITTED FROM PR SUMMARY"],
      includeCost: true,
      cost: { model: 12345, compute: 1, total: 12346 },
    };
    await ctx.db
      .update(schema.runSummaries)
      .set({ content: approved, approvedAt: new Date(), candidate: "other-candidate" })
      .where(eq(schema.runSummaries.id, summary!.id));
    await execute("repos.mirrorReview", published.review.id);
    expect(pull.body).not.toContain("Approved public implementation plan");
    await ctx.db
      .update(schema.runSummaries)
      .set({ candidate: published.review.candidate })
      .where(eq(schema.runSummaries.id, summary!.id));
    await execute("repos.mirrorReview", published.review.id);
    expect(pull.body).toContain("Approved public implementation plan");
    expect(pull.body).toContain("Approved public design decision");
    expect(pull.body).toContain("Approved snapshot check: passed");
    expect(pull.body).not.toContain("PRIVATE DRAFT");
    expect(pull.body).not.toContain("RAW COMMAND");
    expect(pull.body).not.toContain("12345");
    expect(pull.body).toContain("Merging happens in Veltic.");
    expect(await mirror(published.review.id)).toMatchObject({
      prNumber: binding.prNumber,
      headSha: binding.headSha,
      error: null,
    });
  });

  it("replaces only its own review branch and routes checks and bots to exact current and older snapshots", async () => {
    const original = await publish();
    await settle();
    const old = await mirror(original.review.id);
    const revised = await publish(original.review, original.taskId);
    await settle();
    const current = await mirror(revised.review.id);
    expect(current.branch).toBe(old.branch);
    expect(current.prNumber).toBe(old.prNumber);
    expect(current.headSha).not.toBe(old.headSha);
    expect(await fake.readRef(repository.full_name, current.branch)).toBe(current.headSha);
    expect((await mirror(original.review.id)).headSha).toBe(old.headSha);
    const check = async (sha: string, id: number, name: string, conclusion: string) =>
      hook("check_run", {
        action: "completed",
        check_run: {
          id,
          name,
          head_sha: sha,
          status: "completed",
          conclusion,
          details_url: `https://github.com/fixture/web/actions/runs/${id}`,
          completed_at: "2026-10-26T11:00:00Z",
          pull_requests: [{ number: current.prNumber }],
          check_suite: { head_branch: current.branch },
        },
      });
    await check(old.headSha, 41, "Old typecheck", "failure");
    await check(current.headSha, 42, "Current typecheck", "success");
    await hook("check_suite", {
      action: "completed",
      check_suite: {
        id: 43,
        head_sha: current.headSha,
        status: "completed",
        conclusion: "success",
        app: { name: "GitHub Actions" },
        html_url: "https://github.com/fixture/web/actions/runs/43",
        pull_requests: [{ number: current.prNumber }],
      },
    });
    const olderChecks = readBody((await storedReview(original.review.id)).body).checkRuns;
    const currentChecks = readBody((await storedReview(revised.review.id)).body).checkRuns;
    expect(olderChecks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "GitHub · Old typecheck",
          status: "failed",
          snapshotShas: { "lumen-web": old.headSha },
        }),
      ]),
    );
    expect(currentChecks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "GitHub · Current typecheck",
          status: "passed",
          snapshotShas: { "lumen-web": current.headSha },
        }),
        expect.objectContaining({ name: "GitHub · GitHub Actions", status: "passed" }),
      ]),
    );
    expect(JSON.stringify(currentChecks)).not.toContain("Old typecheck");
    expect(JSON.stringify(olderChecks)).not.toContain("Current typecheck");
    for (const [sha, id] of [
      [old.headSha, 801],
      [current.headSha, 802],
    ] as const)
      await hook("pull_request_review_comment", {
        action: "created",
        pull_request: { number: current.prNumber, head: { sha: current.headSha } },
        comment: {
          id,
          body: `Feedback for ${sha}`,
          user: { login: "coderabbitai[bot]", type: "Bot" },
          commit_id: sha,
          original_commit_id: sha,
          html_url: `https://github.com/fixture/web/pull/${current.prNumber}#discussion_r${id}`,
          path: "selected.txt",
        },
      });
    expect(readBody((await storedReview(original.review.id)).body).comments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ external: expect.objectContaining({ commitSha: old.headSha }) }),
      ]),
    );
    expect(readBody((await storedReview(revised.review.id)).body).comments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ external: expect.objectContaining({ commitSha: current.headSha }) }),
      ]),
    );
    const visible = await query(sarah, "board.getReview", { shareId: revised.review.id });
    expect(JSON.stringify(visible.data.checks)).toContain("https://github.com/fixture/web/actions/runs/42");
    const [project] = await ctx.db.select().from(schema.projects).where(eq(schema.projects.id, ids.lumen));
    await ctx.db
      .update(schema.projects)
      .set({ settings: { ...(project!.settings as object), reviewBots: ["project-reviewer[bot]"] } })
      .where(eq(schema.projects.id, ids.lumen));
    await hook("pull_request_review", {
      action: "submitted",
      pull_request: { number: current.prNumber, head: { sha: current.headSha } },
      review: {
        id: 803,
        body: "Project reviewer feedback",
        user: { login: "project-reviewer[bot]", type: "Bot" },
        commit_id: current.headSha,
        html_url: `https://github.com/fixture/web/pull/${current.prNumber}#pullrequestreview-803`,
      },
    });
    expect(readBody((await storedReview(revised.review.id)).body).comments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          external: expect.objectContaining({ authorLogin: "project-reviewer[bot]", commitSha: current.headSha }),
        }),
      ]),
    );
    await ctx.db.update(schema.projects).set({ settings: project!.settings }).where(eq(schema.projects.id, ids.lumen));
  });

  it("keeps independent reviews on separate branches and preserves replacement bindings through board saves", async () => {
    const first = await publish();
    const commented = await mutation(sarah, "board.commentOnReview", {
      shareId: first.review.id,
      text: "The first independent review.",
      file: "",
      request: false,
    });
    expect(commented.status, commented.message).toBe(200);
    const second = await publish(undefined, first.taskId);
    await settle();
    const firstBinding = await mirror(first.review.id);
    const secondBinding = await mirror(second.review.id);
    const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, first.taskId));
    expect(firstBinding.branch).toBe(`veltic/review/${task!.key}-1`);
    expect(secondBinding.branch).toBe(`veltic/review/${task!.key}-2`);
    expect(firstBinding.prNumber).not.toBe(secondBinding.prNumber);
    const revised = await publish(first.review, first.taskId);
    const saved = await mutation(sarah, "board.commentOnReview", {
      shareId: revised.review.id,
      text: "The replacement keeps the first review's PR.",
      file: "",
      request: false,
    });
    expect(saved.status, saved.message).toBe(200);
    const savedBody = readBody((await storedReview(revised.review.id)).body);
    expect(savedBody.githubMirrorBranch).toBe(firstBinding.branch);
    expect(savedBody.replaces).toBe(first.review.id);
    await settle();
    expect(await mirror(revised.review.id)).toMatchObject({
      branch: firstBinding.branch,
      prNumber: firstBinding.prNumber,
      error: null,
    });
    expect(await fake.readRef(repository.full_name, secondBinding.branch)).toBe(secondBinding.headSha);
    expect((await storedReview(first.review.id)).status).toBe("superseded");
    expect((await storedReview(second.review.id)).status).toBe("review");
  });

  it("keeps GitHub checks optional and preserves their metadata when mock local checks rerun", async () => {
    const published = await publish();
    await settle();
    const binding = await mirror(published.review.id);
    await hook("check_run", {
      action: "completed",
      check_run: {
        id: 901,
        name: "Optional review bot",
        head_sha: binding.headSha,
        status: "completed",
        conclusion: "failure",
        details_url: "https://github.com/fixture/web/actions/runs/901",
        completed_at: "2026-10-26T12:00:00Z",
        pull_requests: [{ number: binding.prNumber }],
        check_suite: { head_branch: binding.branch },
      },
    });
    const visible = await query(pawel, "board.getReview", { shareId: published.review.id });
    expect(visible.status, visible.message).toBe(200);
    expect(visible.data.blocked).toBe("");
    expect(visible.data.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "GitHub · Optional review bot",
          status: "failed",
          required: false,
          outdated: false,
        }),
        expect.objectContaining({ name: "Typecheck", status: "passed", outdated: false }),
      ]),
    );
    const externalBefore = readBody((await storedReview(published.review.id)).body).checkRuns.find(
      (check) => check.github,
    )!;
    const rerun = await mutation(pawel, "board.runChecks", {
      shareId: published.review.id,
      expectedRevision: visible.data.revision,
    });
    expect(rerun.status, rerun.message).toBe(200);
    await settle();
    const body = readBody((await storedReview(published.review.id)).body);
    expect(body.checkRuns.find((check) => check.github)).toEqual(externalBefore);
    expect(
      body.checkRuns
        .filter((check) => !check.github)
        .map((check) => ({ name: check.name, status: check.status, mode: check.mode })),
    ).toEqual([
      { name: "Typecheck", status: "passed", mode: undefined },
      { name: "App smoke test", status: "passed", mode: undefined },
    ]);
    const refreshed = await query(pawel, "board.getReview", { shareId: published.review.id });
    expect(refreshed.data.blocked).toBe("");
    expect(refreshed.data.checksRunning).toBe(false);
    expect(refreshed.data.checks.every((check: { outdated: boolean }) => !check.outdated)).toBe(true);
  });

  it("shows credential failures before a mirror mapping exists and clears the error after recovery", async () => {
    const [installation] = await ctx.db
      .select()
      .from(schema.githubInstallations)
      .where(eq(schema.githubInstallations.installationId, "701"));
    await ctx.db
      .update(schema.githubInstallations)
      .set({ status: "suspended" })
      .where(eq(schema.githubInstallations.id, installation!.id));
    let shareId = "";
    try {
      const published = await publish();
      shareId = published.review.id;
      expect(published.review.githubMirrorPending).toBe(true);
      await execute("repos.mirrorReview", shareId);
      expect(await mirror(shareId)).toBeUndefined();
      const failed = await query(sarah, "board.getReview", { shareId });
      expect(failed.status, failed.message).toBe(200);
      expect(failed.data.githubMirrorPending).toBe(false);
      expect(failed.data.githubMirrorError).toEqual(expect.any(String));
      expect(failed.data.githubMirrorError.length).toBeGreaterThan(0);
      expect(failed.data.githubPullRequests).toEqual([]);
      const retries = await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "repos.mirrorReview"));
      expect(
        retries.some(
          (job) =>
            (job.payload as { shareId?: string; attempt?: number }).shareId === shareId &&
            (job.payload as { attempt?: number }).attempt === 1,
        ),
      ).toBe(true);
    } finally {
      await ctx.db
        .update(schema.githubInstallations)
        .set({ status: installation!.status })
        .where(eq(schema.githubInstallations.id, installation!.id));
    }
    await execute("repos.mirrorReview", shareId);
    const recovered = await query(sarah, "board.getReview", { shareId });
    expect(recovered.status, recovered.message).toBe(200);
    expect(recovered.data.githubMirrorPending).toBe(false);
    expect(recovered.data.githubMirrorError).toBeNull();
    expect(recovered.data.githubPullRequests).toHaveLength(1);
    expect(await mirror(shareId)).toMatchObject({ state: "draft", error: null });
    await settle();
  });

  it("recovers an ambiguous PR creation without opening another PR", async () => {
    const pullCount = fake.pulls.length;
    const published = await publish();
    fake.failures.afterCreate = 1;
    await execute("repos.mirrorReview", published.review.id);
    expect(fake.pulls).toHaveLength(pullCount + 1);
    expect((await mirror(published.review.id)).error).toContain("will retry");
    const retries = await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "repos.mirrorReview"));
    expect(
      retries.some(
        (job) =>
          (job.payload as { shareId?: string; attempt?: number }).shareId === published.review.id &&
          (job.payload as { attempt?: number }).attempt === 1,
      ),
    ).toBe(true);
    await execute("repos.mirrorReview", published.review.id);
    expect(fake.pulls).toHaveLength(pullCount + 1);
    expect(await mirror(published.review.id)).toMatchObject({ prNumber: fake.pulls[pullCount]!.number, error: null });
    await settle();
  });

  it("preserves a review branch changed outside Veltic until its known head is restored", async () => {
    const original = await publish();
    await settle();
    const binding = await mirror(original.review.id);
    const repo = await storedRepo();
    const remote = await fake.repoPath(repository.full_name);
    await git(remote, "update-ref", `refs/heads/${binding.branch}`, repo.sha);
    const revised = await publish(original.review, original.taskId);
    await settle();
    expect(await fake.readRef(repository.full_name, binding.branch)).toBe(repo.sha);
    expect((await mirror(revised.review.id)).error).toContain("will retry");
    await git(remote, "update-ref", `refs/heads/${binding.branch}`, binding.headSha);
    await execute("repos.mirrorReview", revised.review.id);
    const current = await mirror(revised.review.id);
    expect(current.error).toBeNull();
    expect(await fake.readRef(repository.full_name, binding.branch)).toBe(current.headSha);
  });

  it("closes abandoned reviews and deletes only their own branch", async () => {
    const published = await publish();
    await settle();
    const binding = await mirror(published.review.id);
    const review = await query(pawel, "board.getReview", { shareId: published.review.id });
    const closed = await mutation(pawel, "board.closeReview", {
      shareId: published.review.id,
      expectedRevision: review.data.revision,
    });
    expect(closed.status, closed.message).toBe(200);
    await settle();
    expect((await mirror(published.review.id)).state).toBe("closed");
    expect(fake.pulls.find((pull) => pull.number === binding.prNumber)!.state).toBe("closed");
    await expect(fake.readRef(repository.full_name, binding.branch)).rejects.toThrow("unknown revision");
    const commentsBefore = fake.comments.length;
    await execute("repos.finishReviewMirror", published.review.id);
    expect(fake.comments).toHaveLength(commentsBefore);
    expect(fake.requests.some((request) => request.method === "PUT" && request.path.endsWith("/merge"))).toBe(false);
  });

  it("syncs a Veltic merge and closes a PR with its merge link without the GitHub merge API", async () => {
    const published = await publish();
    await settle();
    const binding = await mirror(published.review.id);
    const row = await storedReview(published.review.id);
    const body = readBody(row.body);
    const snapshotShas = Object.fromEntries(
      Object.entries(body.gitSnapshots!).map(([slug, snapshot]) => [slug, snapshot.sha]),
    );
    body.checkRuns = [
      {
        name: "Snapshot check",
        checkId: "mirror-test",
        repoId,
        status: "passed",
        result: "passed",
        output: "Passed",
        candidate: body.candidate,
        snapshotShas,
      },
    ];
    await ctx.db.update(schema.sharedChanges).set({ body }).where(eq(schema.sharedChanges.id, row.id));
    const repo = await storedRepo();
    await ctx.db
      .update(schema.repositories)
      .set({ settings: { ...(repo.settings as object), requiredChecks: ["mirror-test"] } })
      .where(eq(schema.repositories.id, repoId));
    const merged = await mutation(pawel, "board.merge", { shareId: row.id, expectedRevision: row.revision });
    expect(merged.status, merged.message).toBe(200);
    await settle();
    expect((await storedReview(row.id)).status).toBe("merged");
    await execute("repos.finishReviewMirror", row.id);
    const final = await mirror(row.id);
    expect(final.state).toBe("closed");
    expect(fake.comments.some((comment) => comment.number === binding.prNumber && comment.body.includes(WEB))).toBe(
      true,
    );
    expect(fake.pulls.find((pull) => pull.number === binding.prNumber)!.state).toBe("closed");
    expect(fake.requests.some((request) => request.method === "PUT" && request.path.endsWith("/merge"))).toBe(false);
    expect(await git(publishedPath(repoId), "rev-parse", "refs/heads/main")).toBe((await storedRepo()).sha);
    expect(await fake.readRef(repository.full_name, "main")).toBe((await storedRepo()).sha);
    expect((await storedRepo()).sync).toBe("synced");
    expect(await fake.hasObject(repository.full_name, privateSha)).toBe(false);
  });

  it("keeps a GitHub-detected merge marked merged", async () => {
    const published = await publish();
    await settle();
    const binding = await mirror(published.review.id);
    const pull = fake.pulls.find((item) => item.number === binding.prNumber)!;
    pull.merged = true;
    pull.state = "closed";
    await ctx.db
      .update(schema.sharedChanges)
      .set({ status: "merged" })
      .where(eq(schema.sharedChanges.id, published.review.id));
    const commentsBefore = fake.comments.length;
    await execute("repos.finishReviewMirror", published.review.id);
    expect((await mirror(published.review.id)).state).toBe("merged");
    expect(fake.comments).toHaveLength(commentsBefore);
  });

  it("cleans up a created PR when the review closes before an ambiguous publish retries", async () => {
    const pullCount = fake.pulls.length;
    const published = await publish();
    fake.failures.afterCreate = 1;
    await execute("repos.mirrorReview", published.review.id);
    const binding = await mirror(published.review.id);
    expect(binding.prNumber).toBeNull();
    expect(binding.error).toContain("will retry");
    expect(fake.pulls).toHaveLength(pullCount + 1);
    const review = await query(pawel, "board.getReview", { shareId: published.review.id });
    const closed = await mutation(pawel, "board.closeReview", {
      shareId: published.review.id,
      expectedRevision: review.data.revision,
    });
    expect(closed.status, closed.message).toBe(200);
    await settle();
    expect(fake.pulls[pullCount]!.state).toBe("closed");
    expect(await mirror(published.review.id)).toMatchObject({ state: "closed", error: null });
    await expect(fake.readRef(repository.full_name, binding.branch)).rejects.toThrow("unknown revision");
    const commentsBefore = fake.comments.length;
    await execute("repos.finishReviewMirror", published.review.id);
    expect(fake.comments).toHaveLength(commentsBefore);
  });

  it("cleans up an opted-out replacement's old mirror while preserving main and unrelated review branches", async () => {
    const original = await publish();
    const unrelated = await publish();
    await settle();
    const originalBinding = await mirror(original.review.id);
    const unrelatedBinding = await mirror(unrelated.review.id);
    const mainBefore = await fake.readRef(repository.full_name, "main");
    await toggle(false);
    const replacement = await publish(original.review, original.taskId);
    await settle();
    expect(await mirror(replacement.review.id)).toBeUndefined();
    const review = await query(pawel, "board.getReview", { shareId: replacement.review.id });
    const closed = await mutation(pawel, "board.closeReview", {
      shareId: replacement.review.id,
      expectedRevision: review.data.revision,
    });
    expect(closed.status, closed.message).toBe(200);
    await settle();
    expect(fake.pulls.find((pull) => pull.number === originalBinding.prNumber)!.state).toBe("closed");
    expect((await mirror(original.review.id)).state).toBe("closed");
    await expect(fake.readRef(repository.full_name, originalBinding.branch)).rejects.toThrow("unknown revision");
    expect(fake.pulls.find((pull) => pull.number === unrelatedBinding.prNumber)!.state).toBe("open");
    expect(await fake.readRef(repository.full_name, unrelatedBinding.branch)).toBe(unrelatedBinding.headSha);
    expect(await fake.readRef(repository.full_name, "main")).toBe(mainBefore);
  });

  it("does not mirror subsequent snapshots after the switch is disabled", async () => {
    await toggle(false);
    const requestsBefore = fake.requests.length;
    const published = await publish();
    await settle();
    expect(await mirror(published.review.id)).toBeUndefined();
    expect(fake.requests).toHaveLength(requestsBefore);
  });
});
