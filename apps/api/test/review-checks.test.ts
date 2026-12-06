import { boardJobs } from "@veltic/board";
import { schema } from "@veltic/db";
import { hydrateRepository, publishToMain, snapshotChanges } from "@veltic/gitsvc";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { candidateOf } from "../../../packages/board/src/diff.ts";
import { readBody } from "../../../packages/board/src/reviews.ts";
import { reviewCheckEgress } from "../../../packages/gitsvc/src/review-checks.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(() => ctx?.stop());

const mutation = (session: Session, name: string, input: object) =>
  trpc(ctx.app, session, "mutation", name, { ...input, idempotencyKey: key() });
async function review() {
  const found = (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, "lumen-web")))[0]!;
  const repo = await hydrateRepository(ctx.db, found);
  const workspace = (
    await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(
        and(eq(schema.agentWorkspaces.projectId, repo.projectId), eq(schema.agentWorkspaces.ownerUserId, "user_pawel")),
      )
  )[0]!;
  const task = (await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, repo.projectId)))[0]!;
  const id = randomUUID();
  const changes = [
    { repo: repo.slug, file: `selected-${id}.txt`, base: "", content: "review check\n", baseSha: repo.sha },
  ];
  const candidate = candidateOf(changes);
  const snapshots = await snapshotChanges(ctx.db, workspace, changes, id);
  const body = readBody({ changes, candidate, gitSnapshots: snapshots });
  const [row] = await ctx.db
    .insert(schema.sharedChanges)
    .values({
      id,
      accountId: repo.accountId,
      projectId: repo.projectId,
      taskId: task.id,
      authorUserId: "user_pawel",
      sourceWorkspaceId: workspace.id,
      body,
    })
    .returning();
  return { row: row!, repo, snapshots, candidate };
}
const stored = async (id: string) =>
  (await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, id)))[0]!;
type RunChecks = NonNullable<Parameters<typeof boardJobs>[1]>;
const passingRunner = () =>
  vi.fn<RunChecks>(async (_db, input) => [
    {
      name: "repo: test",
      status: "passed",
      result: "passed",
      output: "Snapshot test passed.",
      mode: "live",
      candidate: input.candidate,
      snapshotShas: Object.fromEntries(Object.entries(input.snapshots).map(([slug, s]) => [slug, s.sha])),
    },
  ]);

it("queues live snapshot checks idempotently, rejects stale requests and ignores a superseded check run", async () => {
  const r = await review();
  vi.stubEnv("MODEL_MODE", "live");
  const request = { shareId: r.row.id, expectedRevision: r.row.revision, idempotencyKey: key() };
  const first = await trpc(ctx.app, pawel, "mutation", "board.runChecks", request);
  expect(first.status, first.message).toBe(200);
  expect(first.data.checksRunning).toBe(true);
  expect((await trpc(ctx.app, pawel, "mutation", "board.runChecks", request)).data).toEqual(first.data);
  expect((await mutation(pawel, "board.runChecks", { ...request, idempotencyKey: key() })).status).toBe(412);
  const previous = readBody((await stored(r.row.id)).body);
  const second = await mutation(pawel, "board.runChecks", { shareId: r.row.id, expectedRevision: first.data.revision });
  expect(second.status, second.message).toBe(200);
  const runner = passingRunner();
  const job = boardJobs(publishToMain, runner)["board.checks"]!;
  await ctx.db.transaction((tx) =>
    job(tx, {
      accountId: r.row.accountId,
      payload: {
        shareId: r.row.id,
        candidate: r.candidate,
        runId: previous.checksRunId,
      },
    }),
  );
  expect(runner).not.toHaveBeenCalled();
  const current = readBody((await stored(r.row.id)).body);
  await ctx.db.transaction((tx) =>
    job(tx, {
      accountId: r.row.accountId,
      payload: {
        shareId: r.row.id,
        candidate: r.candidate,
        runId: current.checksRunId,
      },
    }),
  );
  expect(runner).toHaveBeenCalledOnce();
  expect(runner.mock.calls[0]?.[1]).toMatchObject({
    accountId: r.row.accountId,
    projectId: r.row.projectId,
    ownerUserId: "user_pawel",
    snapshots: r.snapshots,
  });
  const publicReview = await trpc(ctx.app, sarah, "query", "board.getReview", { shareId: r.row.id });
  expect(publicReview.status).toBe(200);
  expect(publicReview.data.source).toBeNull();
  expect(publicReview.data.checks[0]).toMatchObject({ status: "passed", outdated: false });
  expect(publicReview.data.checks[0].snapshotShas).toEqual(
    Object.fromEntries(Object.entries(r.snapshots).map(([slug, s]) => [slug, s.sha])),
  );
  expect(JSON.stringify(publicReview.data)).not.toContain(r.row.sourceWorkspaceId);
});

it("rechecks exact snapshot SHAs in the merge job after approval", async () => {
  const r = await review();
  const snapshotShas = Object.fromEntries(Object.entries(r.snapshots).map(([slug, s]) => [slug, s.sha]));
  const body = readBody(r.row.body);
  body.checkRuns = [
    {
      name: "test",
      status: "passed",
      result: "passed",
      output: "passed",
      mode: "live",
      candidate: r.candidate,
      snapshotShas,
    },
  ];
  await ctx.db.update(schema.sharedChanges).set({ body }).where(eq(schema.sharedChanges.id, r.row.id));
  const merged = await mutation(pawel, "board.merge", { shareId: r.row.id, expectedRevision: r.row.revision });
  expect(merged.status, merged.message).toBe(200);
  const changed = await stored(r.row.id);
  const stale = readBody(changed.body);
  stale.checkRuns[0]!.snapshotShas = { [r.repo.slug]: "c".repeat(40) };
  await ctx.db.update(schema.sharedChanges).set({ body: stale }).where(eq(schema.sharedChanges.id, changed.id));
  const publish = vi.fn<typeof publishToMain>(publishToMain);
  const handler = boardJobs(publish)["board.merge"]!;
  await ctx.db.transaction((tx) => handler(tx, { accountId: r.row.accountId, payload: { shareId: r.row.id } }));
  expect(publish).not.toHaveBeenCalled();
  const final = readBody((await stored(r.row.id)).body);
  expect(final.merge).toBeNull();
  expect(final.mergeResults[r.repo.slug]?.error).toContain("outdated");
});

it("never completes a queued live check as a scripted success after a mode change", async () => {
  const r = await review();
  vi.stubEnv("MODEL_MODE", "live");
  const queued = await mutation(pawel, "board.runChecks", { shareId: r.row.id, expectedRevision: r.row.revision });
  expect(queued.status, queued.message).toBe(200);
  const body = readBody((await stored(r.row.id)).body);
  vi.stubEnv("MODEL_MODE", "mock");
  const runner = passingRunner();
  const handler = boardJobs(publishToMain, runner)["board.checks"]!;
  await ctx.db.transaction((tx) =>
    handler(tx, {
      accountId: r.row.accountId,
      payload: { shareId: r.row.id, candidate: r.candidate, runId: body.checksRunId },
    }),
  );
  expect(runner).not.toHaveBeenCalled();
  expect(readBody((await stored(r.row.id)).body).checkRuns[0]?.status).toBe("failed");
});

it("validates and privately stores declared app setup review commands", async () => {
  const repo = (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, "lumen-web")))[0]!;
  const own = await trpc(ctx.app, pawel, "query", "repos.appSetup", { repoId: repo.id });
  const request = {
    repoId: repo.id,
    web: "pnpm dev",
    api: "",
    checks: ["cargo test --locked"],
    expectedRevision: own.data.revision,
  };
  const saved = await mutation(pawel, "repos.saveStartupCommands", request);
  expect(saved.status, saved.message).toBe(200);
  expect(saved.data.checks).toEqual(request.checks);
  const other = await trpc(ctx.app, sarah, "query", "repos.appSetup", { repoId: repo.id });
  expect(other.data.checks).not.toEqual(request.checks);
  expect(
    (
      await mutation(pawel, "repos.saveStartupCommands", {
        ...request,
        expectedRevision: saved.data.revision,
        checks: [""],
      })
    ).status,
  ).toBe(400);
});

it("applies organization egress policy and only the review author's source-workspace extensions", async () => {
  const r = await review();
  const source = r.row.sourceWorkspaceId!;
  await ctx.db.insert(schema.sandboxPolicies).values({
    accountId: r.row.accountId,
    policy: { allowedHosts: ["org.example.com"], allowWorkspaceExtensions: true },
  });
  await ctx.db.insert(schema.sandboxWorkspaceSettings).values({
    accountId: r.row.accountId,
    ownerUserId: r.row.authorUserId,
    workspaceId: source,
    allowances: ["owner.example.com"],
  });
  const request = {
    accountId: r.row.accountId,
    projectId: r.row.projectId,
    ownerUserId: r.row.authorUserId,
    candidate: r.candidate,
    snapshots: r.snapshots,
  };
  expect((await reviewCheckEgress(ctx.db, request)).allowedHosts).toEqual(["org.example.com", "owner.example.com"]);
  expect((await reviewCheckEgress(ctx.db, { ...request, ownerUserId: "user_sarah" })).allowedHosts).toEqual([
    "org.example.com",
  ]);
  await ctx.db
    .update(schema.sandboxPolicies)
    .set({ policy: { allowedHosts: ["org.example.com"], allowWorkspaceExtensions: false } })
    .where(eq(schema.sandboxPolicies.accountId, r.row.accountId));
  expect((await reviewCheckEgress(ctx.db, request)).allowedHosts).toEqual(["org.example.com"]);
});
