import { schema } from "@veltic/db";
import { git, hydrateRepository, publishedPath, publishToMain, snapshotChanges } from "@veltic/gitsvc";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startApp } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(() => ctx?.stop());

it("keeps the reviewed snapshot's author, identifies its merging reviewer and preserves retry identity", async () => {
  const [found] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, "lumen-web"));
  const repo = await hydrateRepository(ctx.db, found!);
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.slug, "email-signin"));
  const [author] = await ctx.db.select().from(schema.user).where(eq(schema.user.id, workspace!.ownerUserId));
  const [reviewer] = await ctx.db.select().from(schema.user).where(eq(schema.user.id, "user_sarah"));
  const reviewId = randomUUID();
  const changes = { "reviewed.txt": "only selected reviewed content\n" };
  const snapshots = await snapshotChanges(
    ctx.db,
    workspace!,
    [
      {
        repo: repo.slug,
        file: "reviewed.txt",
        baseSha: repo.sha,
        base: "",
        content: changes["reviewed.txt"],
      },
    ],
    reviewId,
  );
  const options = {
    expectedHead: repo.sha,
    snapshot: snapshots[repo.slug],
    metadata: {
      reviewerUserId: reviewer!.id,
      authorUserId: reviewer!.id,
      taskKey: "LUM-42",
      taskTitle: "Fix issues table overflow",
      reviewId,
      frozenAuthor: { name: author!.name, email: author!.email },
      frozenCommitter: { name: reviewer!.name, email: reviewer!.email },
      committedAt: "2026-10-19T00:00:00Z",
    },
  };
  const merged = await ctx.db.transaction((db) => publishToMain(db, repo.accountId, repo.id, changes, options));
  expect(await git(publishedPath(repo.id), "show", "-s", "--format=%an%n%ae%n%cn%n%ce%n%s", merged.sha)).toBe(
    [
      author!.name,
      author!.email,
      reviewer!.name,
      reviewer!.email,
      `LUM-42: Fix issues table overflow (#review ${reviewId})`,
    ].join("\n"),
  );
  expect(await git(publishedPath(repo.id), "rev-parse", `${merged.sha}^{tree}`)).toBe(
    await git(publishedPath(repo.id), "rev-parse", `${options.snapshot!.sha}^{tree}`),
  );
  expect(new Date(await git(publishedPath(repo.id), "show", "-s", "--format=%cI", merged.sha)).toISOString()).toBe(
    "2026-10-19T00:00:00.000Z",
  );
  await ctx.db
    .update(schema.user)
    .set({ name: "Renamed reviewer", email: "renamed@example.com" })
    .where(eq(schema.user.id, reviewer!.id));
  // Approval freezes identity even when a profile changes before crash recovery.
  await ctx.db
    .update(schema.repositories)
    .set({ sha: repo.sha, files: repo.files })
    .where(eq(schema.repositories.id, repo.id));
  await hydrateRepository(ctx.db, repo);
  const retried = await ctx.db.transaction((db) => publishToMain(db, repo.accountId, repo.id, changes, options));
  expect(retried.sha).toBe(merged.sha);
});
