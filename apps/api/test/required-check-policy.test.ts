import { boardJobs } from "@veltic/board";
import { schema } from "@veltic/db";
import { hydrateRepository, publishToMain, snapshotChanges } from "@veltic/gitsvc";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { candidateOf } from "../../../packages/board/src/diff.ts";
import { readBody } from "../../../packages/board/src/reviews.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
});
afterAll(() => ctx?.stop());

const mutate = (session: Session, name: string, input: object) =>
  trpc(ctx.app, session, "mutation", name, { ...input, idempotencyKey: key() });

async function review() {
  const [found] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, "lumen-web"));
  const repo = await hydrateRepository(ctx.db, found!);
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(
      and(eq(schema.agentWorkspaces.projectId, repo.projectId), eq(schema.agentWorkspaces.ownerUserId, "user_pawel")),
    );
  const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, repo.projectId));
  const id = randomUUID();
  const changes = [
    { repo: repo.slug, file: `policy-${id}.txt`, base: "", content: "check policy\n", baseSha: repo.sha },
  ];
  const snapshots = await snapshotChanges(ctx.db, workspace!, changes, id);
  const candidate = candidateOf(changes);
  const [row] = await ctx.db
    .insert(schema.sharedChanges)
    .values({
      id,
      accountId: repo.accountId,
      projectId: repo.projectId,
      taskId: task!.id,
      authorUserId: "user_pawel",
      sourceWorkspaceId: workspace!.id,
      body: readBody({ changes, candidate, gitSnapshots: snapshots }),
    })
    .returning();
  return { row: row!, repo, candidate, snapshots };
}
type SelectedReview = Awaited<ReturnType<typeof review>>;
async function setPolicy(r: SelectedReview, requiredChecks: string[] | null) {
  const setup = await trpc(ctx.app, pawel, "query", "repos.appSetup", { repoId: r.repo.id });
  expect(setup.code, setup.message).toBeUndefined();
  const result = await mutate(pawel, "repos.saveStartupCommands", {
    repoId: r.repo.id,
    expectedRevision: setup.data.revision,
    expectedRepositoryRevision: setup.data.repositoryRevision,
    requiredChecks,
  });
  expect(result.code, result.message).toBeUndefined();
}
async function recordChecks(r: SelectedReview, options: { omitLint?: boolean; staleLint?: boolean } = {}) {
  const body = readBody(r.row.body);
  const snapshotShas = Object.fromEntries(Object.entries(r.snapshots).map(([slug, snapshot]) => [slug, snapshot.sha]));
  body.checkRuns = [
    {
      name: "Typecheck",
      command: "pnpm typecheck",
      checkId: "pnpm typecheck",
      repoId: r.repo.id,
      status: "passed",
      result: "passed",
      output: "types passed",
      mode: "live",
      candidate: r.candidate,
      snapshotShas,
      required: false,
    },
    ...(options.omitLint
      ? []
      : [
          {
            name: "Lint",
            command: "pnpm lint",
            checkId: "pnpm lint",
            repoId: r.repo.id,
            status: "failed" as const,
            result: "failed" as const,
            output: "lint failed",
            mode: "live" as const,
            candidate: r.candidate,
            required: false,
            snapshotShas: options.staleLint ? { [r.repo.slug]: "c".repeat(40) } : snapshotShas,
          },
        ]),
  ];
  await ctx.db.update(schema.sharedChanges).set({ body }).where(eq(schema.sharedChanges.id, r.row.id));
}
const merge = (r: SelectedReview) =>
  mutate(pawel, "board.merge", { shareId: r.row.id, expectedRevision: r.row.revision });

describe("repository required-check policy", () => {
  it("shows a failed optional check while allowing a passed required check on the exact snapshot to merge", async () => {
    const r = await review();
    await setPolicy(r, ["pnpm typecheck"]);
    await recordChecks(r);
    const visible = await trpc(ctx.app, sarah, "query", "board.getReview", { shareId: r.row.id });
    expect(visible.code, visible.message).toBeUndefined();
    expect(visible.data.blocked).toBe("");
    expect(visible.data.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ command: "pnpm typecheck", status: "passed", required: true }),
        expect.objectContaining({ command: "pnpm lint", status: "failed", required: false }),
      ]),
    );
    const accepted = await merge(r);
    expect(accepted.status, accepted.message).toBe(200);
  });

  it("requires all checks by default and ignores a runner's claim that a failed check is optional", async () => {
    const r = await review();
    await setPolicy(r, null);
    await recordChecks(r);
    const denied = await merge(r);
    expect(denied.status).toBe(400);
    expect(denied.message).toContain("Required checks must pass");
  });

  it("blocks when an Admin's required command is absent from the recorded results", async () => {
    const r = await review();
    await setPolicy(r, ["pnpm typecheck", "pnpm lint"]);
    await recordChecks(r, { omitLint: true });
    const denied = await merge(r);
    expect(denied.status).toBe(400);
    expect(denied.message).toContain("required checks have not run");
  });

  it("rereads an Admin's policy after checks ran and after merge was queued", async () => {
    const r = await review();
    await setPolicy(r, ["pnpm typecheck"]);
    await recordChecks(r);
    expect((await merge(r)).status).toBe(200);
    await setPolicy(r, ["pnpm typecheck", "pnpm lint"]);
    const publish = vi.fn<typeof publishToMain>(publishToMain);
    const handler = boardJobs(publish)["board.merge"]!;
    await ctx.db.transaction((tx) => handler(tx, { accountId: r.row.accountId, payload: { shareId: r.row.id } }));
    expect(publish).not.toHaveBeenCalled();
    const [stored] = await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, r.row.id));
    const body = readBody(stored!.body);
    expect(body.merge).toBeNull();
    expect(body.mergeResults[r.repo.slug]?.error).toContain("Required checks must pass");
  });

  it("rejects stale snapshot hashes even when only an optional result is stale", async () => {
    const r = await review();
    await setPolicy(r, ["pnpm typecheck"]);
    await recordChecks(r, { staleLint: true });
    const denied = await merge(r);
    expect(denied.status).toBe(400);
    expect(denied.message).toContain("outdated");
  });
});

it("shows undeclared checks as setup needed and blocks merge even with an empty required policy", async () => {
  const r = await review();
  await setPolicy(r, []);
  const body = readBody(r.row.body);
  body.checkRuns = [
    {
      repoId: r.repo.id,
      declarationMissing: true,
      name: "No checks yet",
      status: "pending",
      result: "failed",
      candidate: r.candidate,
      output: "Add a check",
      mode: "live",
      snapshotShas: Object.fromEntries(Object.entries(r.snapshots).map(([slug, snapshot]) => [slug, snapshot.sha])),
    },
  ];
  await ctx.db.update(schema.sharedChanges).set({ body }).where(eq(schema.sharedChanges.id, r.row.id));
  const visible = await trpc(ctx.app, pawel, "query", "board.getReview", { shareId: r.row.id });
  expect(visible.data.checks).toEqual([]);
  expect(visible.data.missingChecks).toEqual([{ slug: r.repo.slug, repoId: r.repo.id }]);
  expect((await merge(r)).message).toContain("add a required check");
  await recordChecks(r, { omitLint: true });
  expect((await merge(r)).message).toContain("add a required check");
  await setPolicy(r, ["pnpm typecheck"]);
  expect((await merge(r)).status).toBe(200);
});
