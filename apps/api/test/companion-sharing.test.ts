import { runDueJobs, schema } from "@veltic/db";
import { gitCommand, hydrateRepository, privatePath, publishedPath, publishToMain } from "@veltic/gitsvc";
import { encodeBinaryFile, type Review, type ShareableChanges } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session;
let sarah: Session;
let olga: Session;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
});
afterAll(() => ctx?.stop());
const mutate = async <T>(session: Session, operation: string, input: object) => {
  const result = await trpc(ctx.app, session, "mutation", operation, { ...input, idempotencyKey: key() });
  expect(result.code, result.message).toBeUndefined();
  return result.data as T;
};
const query = async <T>(session: Session, operation: string, input: object) => {
  const result = await trpc(ctx.app, session, "query", operation, input);
  expect(result.code, result.message).toBeUndefined();
  return result.data as T;
};
const settle = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 60_000));
async function fixture(files: Record<string, string>) {
  const project = (await ctx.db.select().from(schema.projects).where(eq(schema.projects.slug, "lumen")))[0]!;
  const slug = `companion-${randomUUID().slice(0, 8)}`;
  const [created] = await ctx.db
    .insert(schema.repositories)
    .values({
      accountId: project.accountId,
      projectId: project.id,
      slug,
      name: slug,
      sha: "abc1234",
      files: { "base.txt": "base\n" },
    })
    .returning();
  const repo = await hydrateRepository(ctx.db, created!);
  const task = await mutate<{ id: string }>(pawel, "board.createTask", {
    projectId: project.id,
    title: "Companion slice",
    description: "",
    repos: [slug],
    status: "doing",
  });
  const [workspace] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({
      accountId: project.accountId,
      projectId: project.id,
      ownerUserId: "user_pawel",
      taskId: task.id,
      slug,
      name: "Companion slice",
      status: "done",
      model: "GPT-6 Astra",
      body: {
        repos: [slug],
        files: { [slug]: { ...(repo.files as Record<string, string>), ...files } },
        baseSha: { [slug]: repo.sha },
        terminals: [],
        usage: { model: 0, compute: 0, limit: 10 },
      },
    })
    .returning();
  return { repo, task, workspace: workspace! };
}
async function share(f: Awaited<ReturnType<typeof fixture>>, files: string[]) {
  return mutate<Review>(pawel, "board.shareChanges", {
    workspaceId: f.workspace.id,
    taskId: f.task.id,
    files: files.map((file) => ({ repo: f.repo.slug, file })),
  });
}

it("publishes binary blobs, retains private files, and advances only its source workspace after merge", async () => {
  const bytes = Buffer.from([137, 80, 78, 71, 0, 255, 13, 10]);
  const content = encodeBinaryFile(bytes.toString("base64"));
  const f = await fixture({ "icon.png": content, "data.bin": content, "private.txt": "next slice\n" });
  const selection = await query<ShareableChanges>(pawel, "board.shareableChanges", { workspaceId: f.workspace.id });
  expect(selection.files.find((file) => file.file === "icon.png")?.binary).toMatchObject({
    size: bytes.length,
    mime: "image/png",
  });
  const review = await share(f, ["icon.png", "data.bin"]);
  expect(review.files.find((file) => file.file === "icon.png")).toMatchObject({
    rows: [],
    added: 0,
    removed: 0,
    binary: { size: bytes.length, preview: `data:image/png;base64,${bytes.toString("base64")}` },
  });
  const published = await query<Review>(sarah, "board.getReview", { shareId: review.id });
  expect(published.source).toBeNull();
  expect(JSON.stringify(published)).not.toContain("private.txt");
  expect((await trpc(ctx.app, olga, "query", "board.getReview", { shareId: review.id })).code).toBe("NOT_FOUND");
  expect((await trpc(ctx.app, sarah, "query", "agents.changes", { workspaceId: f.workspace.id })).code).toBe(
    "NOT_FOUND",
  );
  await mutate(sarah, "board.merge", { shareId: review.id, expectedRevision: review.revision });
  await settle();
  const mergedRepo = (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, f.repo.id)))[0]!;
  expect(await gitCommand(["--git-dir", publishedPath(f.repo.id), "show", `${mergedRepo.sha}:icon.png`])).toEqual(
    bytes,
  );
  expect(
    await gitCommand(["--git-dir", privatePath(f.repo.id, f.workspace.id), "show", `${mergedRepo.sha}:data.bin`]),
  ).toEqual(bytes);
  const workspace = (
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, f.workspace.id))
  )[0]!;
  expect(workspace.body).toMatchObject({
    baseSha: { [f.repo.slug]: mergedRepo.sha },
    files: { [f.repo.slug]: { "private.txt": "next slice\n" } },
  });
  const next = await share(f, ["private.txt"]);
  expect(next).toMatchObject({ stale: false, blocked: "" });
  const body = structuredClone(workspace.body) as {
    files: Record<string, Record<string, string>>;
    deletedFiles?: Record<string, string[]>;
  };
  delete body.files[f.repo.slug]!["icon.png"];
  body.deletedFiles = { [f.repo.slug]: ["icon.png"] };
  await ctx.db.update(schema.agentWorkspaces).set({ body }).where(eq(schema.agentWorkspaces.id, f.workspace.id));
  const removal = await share(f, ["icon.png"]);
  await publishToMain(
    ctx.db,
    f.repo.accountId,
    f.repo.id,
    { "README.md": "Another slice reached main\n" },
    { expectedHead: mergedRepo.sha },
  );
  const removalPlan = await query<{
    items: Array<{ file: string; deleted?: boolean }>;
    expected: Record<string, string>;
  }>(pawel, "board.reconcilePlan", { shareId: removal.id });
  expect(removalPlan.items).toMatchObject([{ file: "icon.png", deleted: true }]);
  await mutate(pawel, "board.reconcile", {
    shareId: removal.id,
    expected: removalPlan.expected,
    resolutions: removalPlan.items.map(() => ({ choice: "incoming" })),
  });
  const rebasedRemoval = await share(f, ["icon.png"]);
  await mutate(sarah, "board.merge", {
    shareId: rebasedRemoval.id,
    expectedRevision: rebasedRemoval.revision,
    markTaskDone: false,
  });
  await settle();
  const removed = (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, f.repo.id)))[0]!;
  expect(removed.files).not.toHaveProperty("icon.png");
  await expect(
    gitCommand(["--git-dir", publishedPath(f.repo.id), "show", `${removed.sha}:icon.png`]),
  ).rejects.toThrow(/does not exist/);
});

it("automatically resolves identical selected files and advances the base when reconciling", async () => {
  const f = await fixture({ "same.txt": "same bytes\n", "conflict.txt": "our bytes\n" });
  const review = await share(f, ["same.txt", "conflict.txt"]);
  const moved = await publishToMain(
    ctx.db,
    f.repo.accountId,
    f.repo.id,
    { "same.txt": "same bytes\n", "conflict.txt": "their bytes\n" },
    { expectedHead: f.repo.sha },
  );
  const plan = await query<{ items: Array<{ file: string }>; expected: Record<string, string> }>(
    pawel,
    "board.reconcilePlan",
    { shareId: review.id },
  );
  expect(plan.items.map((item) => item.file)).toEqual(["conflict.txt"]);
  await mutate(pawel, "board.reconcile", {
    shareId: review.id,
    expected: plan.expected,
    resolutions: [{ choice: "incoming" }],
  });
  const workspace = (
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, f.workspace.id))
  )[0]!;
  expect(workspace.body).toMatchObject({
    baseSha: { [f.repo.slug]: moved.sha },
    files: { [f.repo.slug]: { "conflict.txt": "our bytes\n" } },
  });
  expect((workspace.body as { files: Record<string, Record<string, string>> }).files[f.repo.slug]).not.toHaveProperty(
    "same.txt",
  );
  const unchanged = await query<{ content: string }>(pawel, "agents.file", {
    workspaceId: f.workspace.id,
    repo: f.repo.slug,
    path: "same.txt",
  });
  expect(unchanged.content).toBe("same bytes\n");
  const revised = await share(f, ["conflict.txt"]);
  expect(revised).toMatchObject({ version: 2, stale: false, blocked: "" });
});

it("shows size-cap warnings and refuses to share stale cached versions of skipped files", async () => {
  const f = await fixture({ "large.bin": encodeBinaryFile("AA==") });
  const body = {
    ...(f.workspace.body as object),
    fileWarnings: [
      {
        repo: f.repo.slug,
        file: "large.bin",
        size: 10_000_001,
        limit: 10_000_000,
        reason: "File exceeds the binary review size limit and cannot be shared.",
      },
    ],
  };
  await ctx.db.update(schema.agentWorkspaces).set({ body }).where(eq(schema.agentWorkspaces.id, f.workspace.id));
  const selection = await query<ShareableChanges>(pawel, "board.shareableChanges", { workspaceId: f.workspace.id });
  expect(selection.files).toEqual([]);
  expect(selection.warnings?.[0]).toMatchObject({ file: "large.bin", size: 10_000_001 });
  const rejected = await trpc(ctx.app, pawel, "mutation", "board.shareChanges", {
    workspaceId: f.workspace.id,
    taskId: f.task.id,
    files: [{ repo: f.repo.slug, file: "large.bin" }],
    idempotencyKey: key(),
  });
  expect(rejected.code).toBe("BAD_REQUEST");
});

it.each([
  { name: "single review", anotherReview: false, markTaskDone: undefined, expected: "done" },
  { name: "explicitly keeping the task open", anotherReview: false, markTaskDone: false, expected: "review" },
  { name: "another open review", anotherReview: true, markTaskDone: undefined, expected: "review" },
])("honors merge task completion for $name", async ({ anotherReview, markTaskDone, expected }) => {
  const f = await fixture({ "slice-one.txt": "one\n", "slice-two.txt": "two\n" });
  const review = await share(f, ["slice-one.txt"]);
  if (anotherReview) await share(f, ["slice-two.txt"]);
  await mutate(sarah, "board.merge", {
    shareId: review.id,
    expectedRevision: review.revision,
    ...(markTaskDone === undefined ? {} : { markTaskDone }),
  });
  await settle();
  const task = (await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, f.task.id)))[0]!;
  expect(task.status).toBe(expected);
});
