import { backupWorkspace } from "@veltic/agents";
import { schema } from "@veltic/db";
import { localBackupStore, type Agentd } from "@veltic/sandbox";
import { desc, eq } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startApp } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let directory: string;
let workspace: typeof schema.agentWorkspaces.$inferSelect;
beforeAll(async () => {
  ctx = await startApp();
  directory = await mkdtemp(path.join(tmpdir(), "veltic-backup-checkpoint-"));
  workspace = (
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.slug, "email-signin"))
  )[0]!;
});
afterAll(async () => {
  await ctx?.stop();
  if (directory) await rm(directory, { recursive: true, force: true });
});
const result = (stdout: string) => ({ code: 0, stdout, stderr: "", timedOut: false });

it("does not report a legacy seeded repository's local HEAD as a durable code backup", async () => {
  const syncGit = vi.fn<Agentd["syncGit"]>(async () => ({ ok: true }));
  const exec = vi.fn<Agentd["exec"]>(async () => result(""));
  await expect(
    backupWorkspace(ctx.db, workspace, { exec, syncGit } as unknown as Agentd, "manual", {
      store: localBackupStore(directory),
    }),
  ).rejects.toThrow("connect the workspace to Veltic Git");
  expect(syncGit).not.toHaveBeenCalled();
  const [backup] = await ctx.db
    .select()
    .from(schema.sandboxBackups)
    .where(eq(schema.sandboxBackups.workspaceId, workspace.id))
    .orderBy(desc(schema.sandboxBackups.createdAt));
  expect(backup).toMatchObject({ status: "failed", manifest: { databases: [] } });
  expect(backup?.manifest.code).toBeUndefined();
});

it("records the hosted checkpoint only after a successful private Git push", async () => {
  const sha = "a".repeat(40);
  const syncGit = vi.fn<Agentd["syncGit"]>(async () => ({ ok: true }));
  const exec = vi.fn<Agentd["exec"]>(async (command) => result(command.includes("veltic.hosted") ? "true" : sha));
  const backup = await backupWorkspace(ctx.db, workspace, { exec, syncGit } as unknown as Agentd, "manual", {
    store: localBackupStore(directory),
  });
  expect(backup.status).toBe("succeeded");
  expect(Object.values(backup.manifest.code ?? {})).toEqual([sha, sha]);
  syncGit.mockRejectedValueOnce(new Error("Git push failed"));
  await expect(
    backupWorkspace(ctx.db, workspace, { exec, syncGit } as unknown as Agentd, "manual", {
      store: localBackupStore(directory),
    }),
  ).rejects.toThrow("Git push failed");
});
