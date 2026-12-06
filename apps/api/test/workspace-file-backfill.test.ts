import { backfillWorkspaceFiles, changes, compactWorkspaceFiles, restoreCheckpoint } from "@veltic/agents";
import { schema } from "@veltic/db";
import { checkpointWorkspaceFiles, hydrateRepository, privateWorkspaceFile } from "@veltic/gitsvc";
import { git, privatePath } from "../../../packages/gitsvc/src/storage.ts";
import { fileMetadata } from "../../../packages/agents/src/file-store.ts";
import { encodeBinaryFile, type WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startApp } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(() => ctx?.stop());

async function fixture() {
  const [template] = await ctx.db.select().from(schema.agentWorkspaces);
  const [repository] = await ctx.db
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.projectId, template!.projectId));
  const slug = `backfill-${crypto.randomUUID()}`;
  const publishedFiles = {
    "same.txt": "published\n",
    "edit.txt": "old\n",
    "same.png": encodeBinaryFile(Buffer.alloc(300_000, 2).toString("base64")),
  };
  const [created] = await ctx.db
    .insert(schema.repositories)
    .values({ ...repository!, id: crypto.randomUUID(), slug, files: publishedFiles, settings: {} })
    .returning();
  const repo = await hydrateRepository(ctx.db, created!);
  const body: WorkspaceBody = {
    ...(template!.body as WorkspaceBody),
    repos: [slug],
    files: {
      [slug]: {
        ...publishedFiles,
        "edit.txt": "uncommitted\n",
        "new.bin": encodeBinaryFile(Buffer.alloc(300_000, 3).toString("base64")),
        "large.txt": "x".repeat(300_000),
      },
    },
    baseSha: { [slug]: repo.sha },
    fileManifest: undefined,
    fileStorageVersion: undefined,
    checkpoints: [
      {
        id: "old-attempt",
        label: "Old attempt",
        time: new Date().toISOString(),
        files: {
          [slug]: {
            ...publishedFiles,
            "edit.txt": "older attempt\n",
            "new.bin": encodeBinaryFile(Buffer.alloc(300_000, 4).toString("base64")),
          },
        },
        baseSha: { [slug]: repo.sha },
        product: null,
        appData: {},
      },
    ],
  };
  const [workspace] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({ ...template!, id: crypto.randomUUID(), slug, body, revision: 0 })
    .returning();
  return { workspace: workspace!, repo, slug, body };
}

it("migrates legacy contents in chunks, keeps uncommitted text, checkpoints blobs and is idempotent", async () => {
  const { workspace, repo, slug, body } = await fixture();
  expect((await backfillWorkspaceFiles(ctx.db, 1)).updated).toBe(1);
  const [saved] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id));
  const compact = saved!.body as WorkspaceBody;
  expect(compact.files[slug]).toEqual({ "edit.txt": "uncommitted\n" });
  expect(compact.fileManifest?.[slug]?.["same.png"]).toMatchObject({ changed: false, size: 300_000 });
  expect(compact.fileManifest?.[slug]?.["new.bin"]).toMatchObject({ changed: true, storage: "git" });
  expect(
    await privateWorkspaceFile(repo, workspace.id, "new.bin", compact.fileManifest![slug]!["new.bin"]!.gitSha),
  ).toBe(body.files[slug]!["new.bin"]);
  expect(
    await privateWorkspaceFile(repo, workspace.id, "large.txt", compact.fileManifest![slug]!["large.txt"]!.gitSha),
  ).toBe("x".repeat(300_000));
  expect(JSON.stringify(compact).length).toBeLessThan(20_000);
  expect(compact.checkpoints?.[0]?.files[slug]).toEqual({});
  const diff = await changes(
    { db: ctx.db, accountId: workspace.accountId, userId: workspace.ownerUserId },
    { workspaceId: workspace.id },
  );
  expect(diff.changes.find((file) => file.file === "large.txt")).toMatchObject({
    content: "",
    message: expect.stringContaining("too large"),
  });
  const events = await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, workspace.id));
  expect(events.some((event) => event.text.includes(`${slug}/new.bin`))).toBe(true);
  expect((await backfillWorkspaceFiles(ctx.db, 1)).updated).toBe(0);
  const [again] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id));
  expect(again!.body).toEqual(saved!.body);
  await ctx.db.transaction((tx) =>
    restoreCheckpoint(
      { db: tx, accountId: workspace.accountId, userId: workspace.ownerUserId },
      { workspaceId: workspace.id, expectedRevision: 0, checkpointId: "old-attempt", keep: false, data: false },
    ),
  );
  const [restored] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  const restoredBody = restored!.body as WorkspaceBody;
  expect(restoredBody.files[slug]?.["edit.txt"]).toBe("older attempt\n");
  expect(
    await privateWorkspaceFile(repo, workspace.id, "new.bin", restoredBody.fileManifest![slug]!["new.bin"]!.gitSha),
  ).toBe(encodeBinaryFile(Buffer.alloc(300_000, 4).toString("base64")));
});

it("enforces the aggregate inline cap by retaining overflow in Git", async () => {
  const { workspace, body, repo, slug } = await fixture();
  body.checkpoints = [];
  body.files = {
    [slug]: Object.fromEntries(Array.from({ length: 10 }, (_, n) => [`${n}.txt`, String(n).repeat(250_000)])),
  };
  await compactWorkspaceFiles(ctx.db, workspace, body);
  const bytes = Object.values(body.files[slug]!).reduce((size, content) => size + Buffer.byteLength(content), 0);
  expect(bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
  expect(
    Object.values(body.fileManifest![slug]!).filter((file) => file.changed && file.storage === "git"),
  ).toHaveLength(2);
  const last = body.fileManifest![slug]!["9.txt"]!;
  expect(await privateWorkspaceFile(repo, workspace.id, "9.txt", last.gitSha)).toBe("9".repeat(250_000));
});

it("names every omitted file when the repository and sandbox cannot be reached", async () => {
  const { workspace, body } = await fixture();
  body.repos = ["missing-repository"];
  body.files = {
    "missing-repository": {
      "small.txt": "keep me",
      "large.bin": encodeBinaryFile(Buffer.alloc(300_000).toString("base64")),
    },
  };
  body.checkpoints = [];
  const events: string[] = [];
  await compactWorkspaceFiles(ctx.db, workspace, body, { migration: true, event: (text) => events.push(text) });
  expect(body.files["missing-repository"]).toEqual({ "small.txt": "keep me" });
  expect(events.join("\n")).toContain("large.bin");
  expect(events.join("\n")).toContain("too large to keep inline");
  expect(body.fileWarnings?.some((warning) => warning.file === "large.bin")).toBe(true);
});

it("retains an exact pushed blob using metadata even when it exceeds the agentd content limit", async () => {
  const { workspace, repo, slug, body } = await fixture();
  const content = encodeBinaryFile(Buffer.alloc(11 * 1024 * 1024, 255).toString("base64"));
  const checkpoint = await checkpointWorkspaceFiles(repo, workspace.id, { "large.bin": content });
  await git(privatePath(repo.id, workspace.id), "update-ref", "refs/heads/work/main", checkpoint.sha);
  body.checkpoints = [];
  body.files = { [slug]: {} };
  body.fileManifest = { [slug]: { "large.bin": { ...fileMetadata(content, "large.bin"), storage: "sandbox" } } };
  await compactWorkspaceFiles(ctx.db, workspace, body);
  expect(body.files[slug]).toEqual({});
  expect(body.fileManifest![slug]!["large.bin"]).toMatchObject({ storage: "git", gitSha: checkpoint.sha });
  expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(20_000);
  expect(body.fileWarnings?.some((warning) => warning.file === "large.bin")).toBe(false);
});
