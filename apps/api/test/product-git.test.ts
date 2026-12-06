import { runDueJobs, schema } from "@veltic/db";
import { SEED_USERS } from "@veltic/db/seed";
import {
  git,
  head,
  hydrateRepository,
  privatePath,
  publishedPath,
  publishToMain,
  snapshotChanges,
} from "@veltic/gitsvc";
import { productAgentSettings } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { publishedRepositories, proposeJourneys } from "../src/domains/product/runners.ts";
import { jobHandlers } from "../src/jobs.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session;
let accountId: string;
const userId = SEED_USERS.pawel.id;
const mutate = (path: string, input: object, idempotencyKey = key()) =>
  trpc(ctx.app, pawel, "mutation", path, { ...input, idempotencyKey });
const drain = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 5000));

beforeAll(async () => {
  ctx = await startApp();
  pawel = await signIn(ctx.app, "pawel");
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.ownerUserId, userId));
  accountId = account!.id;
});
afterAll(() => ctx?.stop());

async function fixture(repoCount = 1) {
  const slug = `product-git-${randomUUID()}`;
  const [project] = await ctx.db
    .insert(schema.projects)
    .values({ accountId, slug, key: slug.slice(-8).toUpperCase(), name: "Published product" })
    .returning();
  await ctx.db.insert(schema.projectMembers).values({ accountId, projectId: project!.id, userId, role: "admin" });
  const repos = await ctx.db
    .insert(schema.repositories)
    .values(
      Array.from({ length: repoCount }, (_, index) => ({
        accountId,
        projectId: project!.id,
        slug: `${slug}-${index}`,
        name: `Published app ${index}`,
        sha: "abc1234",
        files: {
          "index.html": "<main>Published product</main>",
          "src/routes.tsx": 'export const route = { path: "/initial" };',
        },
      })),
    )
    .returning();
  return {
    project: project!,
    repos: await Promise.all(repos.map((repo) => hydrateRepository(ctx.db, repo))),
  };
}

it("reads current published Git for project agents despite stale database files and excludes private snapshots", async () => {
  const {
    project,
    repos: [repo],
  } = await fixture();
  const [workspace] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({
      accountId,
      projectId: project.id,
      ownerUserId: userId,
      slug: `private-${randomUUID()}`,
      name: "Private source",
      body: { files: { [repo!.slug]: { "private-only.txt": "private-code-context" } } },
    })
    .returning();
  const snapshots = await snapshotChanges(
    ctx.db,
    workspace!,
    [
      {
        repo: repo!.slug,
        file: "private-only.txt",
        baseSha: repo!.sha,
        base: "",
        content: "private-code-context",
      },
    ],
    randomUUID(),
  );
  const snapshot = snapshots[repo!.slug]!;
  expect(await git(privatePath(repo!.id, workspace!.id), "show", `${snapshot.sha}:private-only.txt`)).toBe(
    "private-code-context",
  );
  const published = await publishToMain(
    ctx.db,
    accountId,
    repo!.id,
    {
      "src/routes.tsx": 'export const route = { path: "/published" };',
      "current.txt": "current-published-code-context",
    },
    { expectedHead: repo!.sha },
  );
  // A crashed database transaction can leave the cache behind a successful Git CAS.
  await ctx.db
    .update(schema.repositories)
    .set({
      sha: repo!.sha,
      files: {
        "src/routes.tsx": 'export const route = { path: "/stale-cache" };',
        "cache-only.txt": "stale-code-context",
      },
    })
    .where(eq(schema.repositories.id, repo!.id));

  const current = await publishedRepositories({ db: ctx.db, accountId, projectId: project.id });
  expect(current).toEqual([
    expect.objectContaining({
      id: repo!.id,
      sha: published.sha,
      files: {
        "index.html": "<main>Published product</main>",
        "src/routes.tsx": 'export const route = { path: "/published" };',
        "current.txt": "current-published-code-context",
      },
    }),
  ]);
  expect(proposeJourneys(current).map((journey) => journey.path)).toEqual(["/", "/published"]);
  const agent = await mutate("product.create", {
    projectId: project.id,
    name: "Published routes",
    kind: "walkthrough",
    settings: productAgentSettings.parse({}),
  });
  const proposal = await mutate("product.proposeJourneys", {
    agentId: agent.data.id,
    expectedRevision: agent.data.revision,
  });
  expect(proposal.status, proposal.message).toBe(200);
  expect(proposal.data.journeys.map((journey: { path: string }) => journey.path)).toEqual(["/", "/published"]);
  expect(JSON.stringify(current)).not.toMatch(/private-code-context|stale-code-context/);
  await expect(git(publishedPath(repo!.id), "cat-file", "-t", snapshot.sha)).rejects.toThrow(
    /could not get object info/,
  );
  expect(await publishedRepositories({ db: ctx.db, accountId: randomUUID(), projectId: project.id })).toEqual([]);
});

it("schedules one product impact check only after every real review repository merges, including retries", async () => {
  const { project, repos } = await fixture(2);
  const created = await mutate("product.create", {
    projectId: project.id,
    name: "Published walkthrough",
    kind: "walkthrough",
    settings: productAgentSettings.parse({ perRun: 1, monthlyCap: 10 }),
  });
  expect(created.status, created.message).toBe(200);
  await drain();
  const suggested = await trpc(ctx.app, pawel, "query", "product.suggestions", { projectId: project.id });
  const suggestion = suggested.data[0];
  const accepted = await mutate("product.accept", {
    suggestionId: suggestion.id,
    expectedRevision: suggestion.revision,
  });
  expect(accepted.status, accepted.message).toBe(200);
  const taskId = accepted.data.taskId;
  const [workspace] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({
      accountId,
      projectId: project.id,
      ownerUserId: userId,
      taskId,
      slug: `fix-${randomUUID()}`,
      name: "Private fix",
      body: {
        repos: repos.map((repo) => repo.slug),
        baseSha: Object.fromEntries(repos.map((repo) => [repo.slug, repo.sha])),
        files: Object.fromEntries(
          repos.map((repo) => [
            repo.slug,
            {
              ...(repo.files as Record<string, string>),
              "fix.txt": `Selected fix for ${repo.slug}`,
              "unselected.txt": "private-unselected-context",
            },
          ]),
        ),
      },
    })
    .returning();
  const shared = await mutate("board.shareChanges", {
    workspaceId: workspace!.id,
    taskId,
    files: repos.map((repo) => ({ repo: repo.slug, file: "fix.txt" })),
  });
  expect(shared.status, shared.message).toBe(200);
  const interrupted = await mutate("board.interruptMerge", { shareId: shared.data.id });
  expect(interrupted.status, interrupted.message).toBe(200);
  const firstInput = { shareId: shared.data.id, expectedRevision: interrupted.data.revision };
  const firstKey = key();
  const first = await mutate("board.merge", firstInput, firstKey);
  expect(first.status, first.message).toBe(200);
  expect((await mutate("board.merge", firstInput, firstKey)).data).toEqual(first.data);
  await drain();
  const partial = await trpc(ctx.app, pawel, "query", "board.getReview", { shareId: shared.data.id });
  expect(partial.data).toMatchObject({ status: "review", partial: true });
  expect(partial.data.repos.map((repo: { merged: boolean }) => repo.merged)).toEqual([true, false]);
  const firstHead = await head(publishedPath(repos[0]!.id), "main");
  expect(firstHead).toBe(partial.data.repos[0].mergedSha);
  expect(await head(publishedPath(repos[1]!.id), "main")).toBe(repos[1]!.sha);
  expect(
    await ctx.db
      .select()
      .from(schema.productImpactChecks)
      .where(eq(schema.productImpactChecks.shareId, shared.data.id)),
  ).toEqual([]);
  expect(await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "product.merged"))).toEqual([]);

  const retryInput = { shareId: shared.data.id, expectedRevision: partial.data.revision };
  const retryKey = key();
  const retry = await mutate("board.merge", retryInput, retryKey);
  expect(retry.status, retry.message).toBe(200);
  expect((await mutate("board.merge", retryInput, retryKey)).data).toEqual(retry.data);
  await drain();
  expect((await mutate("board.merge", retryInput, retryKey)).data).toEqual(retry.data);
  await ctx.db.transaction(async (db) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      await jobHandlers["board.merge"]!(db, { accountId, payload: { shareId: shared.data.id } });
      await jobHandlers["product.merged"]!(db, { accountId, payload: { shareId: shared.data.id } });
    }
  });
  await drain();

  const complete = await trpc(ctx.app, pawel, "query", "board.getReview", { shareId: shared.data.id });
  expect(complete.data.status).toBe("merged");
  expect(await head(publishedPath(repos[0]!.id), "main")).toBe(firstHead);
  for (const repo of repos) {
    expect(await git(publishedPath(repo.id), "show", "main:fix.txt")).toBe(`Selected fix for ${repo.slug}`);
    await expect(git(publishedPath(repo.id), "show", "main:unselected.txt")).rejects.toThrow(/does not exist/);
  }
  const checks = await ctx.db
    .select()
    .from(schema.productImpactChecks)
    .where(eq(schema.productImpactChecks.shareId, shared.data.id));
  expect(checks).toEqual([
    expect.objectContaining({ suggestionId: suggestion.id, taskId, verdict: "still happening" }),
  ]);
  const events = await ctx.db
    .select()
    .from(schema.taskEvents)
    .where(and(eq(schema.taskEvents.taskId, taskId), eq(schema.taskEvents.kind, "suggestion-impact")));
  expect(events).toHaveLength(1);
  expect(events[0]!.data).toEqual({ suggestionId: suggestion.id, verdict: "still happening" });
  expect(
    await ctx.db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.agentId, created.data.id)),
  ).toHaveLength(2);
  expect((await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId)))[0]!.status).toBe("done");
});
