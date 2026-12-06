import { schema, type Db, type Executor } from "@veltic/db";
import { localBackupStore, type Agentd, type BackupScope, type BackupStore } from "@veltic/sandbox";
import {
  hostIdOf,
  sandboxDatabases,
  type SandboxBackupManifest,
  type SandboxDataDeclaration,
  type WorkspaceBody,
} from "@veltic/shared";
import { and, desc, eq } from "drizzle-orm";
import { redactWorkspaceData } from "../redaction.ts";
import { failureText } from "./failure-text.ts";
import { forEngine } from "../store.ts";

type WorkspaceRow = typeof schema.agentWorkspaces.$inferSelect;
type BackupRow = typeof schema.sandboxBackups.$inferSelect;
type DatabaseAgent = Pick<Agentd, "backupDatabase" | "restoreDatabase" | "exec">;
export class PermanentBackupError extends Error {}
export const permanentBackupFailure = (error: unknown) =>
  error instanceof PermanentBackupError ||
  (typeof error === "string" && error.includes("connect the workspace to Veltic Git before checkpointing code"));
const ownBackup = (workspace: WorkspaceRow, backupId?: string) =>
  and(
    eq(schema.sandboxBackups.accountId, workspace.accountId),
    eq(schema.sandboxBackups.ownerUserId, workspace.ownerUserId),
    eq(schema.sandboxBackups.workspaceId, workspace.id),
    ...(backupId ? [eq(schema.sandboxBackups.id, backupId)] : []),
  );
const scopeOf = (workspace: WorkspaceRow, backupId: string): BackupScope => ({
  accountId: workspace.accountId,
  workspaceId: workspace.id,
  backupId,
});

export async function hasAppData(db: Executor, workspace: WorkspaceRow) {
  const [settings] = await db
    .select({ databases: schema.sandboxWorkspaceSettings.databases })
    .from(schema.sandboxWorkspaceSettings)
    .where(
      and(
        eq(schema.sandboxWorkspaceSettings.workspaceId, workspace.id),
        eq(schema.sandboxWorkspaceSettings.accountId, workspace.accountId),
        eq(schema.sandboxWorkspaceSettings.ownerUserId, workspace.ownerUserId),
      ),
    );
  return Boolean(settings?.databases.length);
}

export async function recordBackupFailure(db: Db, workspace: WorkspaceRow, error: unknown) {
  const detail = failureText(
    "backup",
    await redactWorkspaceData(db, workspace, error instanceof Error ? error.message : "App backup failed"),
  );
  await db.transaction(async (tx) => {
    const draft = await forEngine(tx, workspace.accountId, workspace.id);
    if (!draft) return;
    const previous = draft.stored.findLast((event) => event.data.backupAlert === true && event.data.reason === detail);
    if (previous) {
      await tx
        .update(schema.agentEvents)
        .set({ data: { ...previous.data, count: Number(previous.data.count ?? 1) + 1 } })
        .where(
          and(
            eq(schema.agentEvents.workspaceId, workspace.id),
            eq(schema.agentEvents.accountId, workspace.accountId),
            eq(schema.agentEvents.ownerUserId, workspace.ownerUserId),
            eq(schema.agentEvents.seq, previous.seq),
          ),
        );
    } else {
      draft.event("App data backup failed. Your retained sandbox has not been deleted.", "system", {
        backupAlert: true,
        reason: detail,
        count: 1,
      });
    }
    await draft.commit(tx, { bump: false });
  });
}

export async function backupDatabases(
  agentd: DatabaseAgent,
  declarations: SandboxDataDeclaration[],
  store: BackupStore,
  scope: BackupScope,
): Promise<SandboxBackupManifest["databases"]> {
  const databases: SandboxBackupManifest["databases"] = [];
  for (const declaration of sandboxDatabases.parse(declarations)) {
    const result = await agentd.backupDatabase(declaration);
    const object = await store.put(scope, declaration.name, Buffer.from(result.base64, "base64"));
    databases.push({ declaration, object });
  }
  return databases;
}

export async function restoreDatabases(
  agentd: DatabaseAgent,
  manifest: SandboxBackupManifest,
  store: BackupStore,
  scope: BackupScope,
) {
  if (manifest.version !== 1) throw new Error("Unsupported app backup version");
  sandboxDatabases.parse(manifest.databases.map((database) => database.declaration));
  /* Verify every artifact before touching any app database. */
  const dumps = await Promise.all(
    manifest.databases.map(async ({ declaration, object }) => ({
      declaration,
      base64: (await store.get(scope, object)).toString("base64"),
    })),
  );
  for (const dump of dumps) {
    if (dump.declaration.prepareCommand) {
      const result = await agentd.exec(dump.declaration.prepareCommand, { timeoutMs: 120_000 });
      if (result.code !== 0 || result.timedOut)
        throw new Error(`Database preparation failed for ${dump.declaration.name}`);
    }
    await agentd.restoreDatabase(dump);
  }
  return dumps.map((dump) => dump.declaration.name);
}

export async function backupWorkspace(
  db: Executor,
  workspace: WorkspaceRow,
  agentd: Agentd,
  reason: SandboxBackupManifest["reason"],
  options: { store?: BackupStore; backupId?: string } = {},
): Promise<BackupRow> {
  if (hostIdOf(workspace.body as WorkspaceBody))
    throw new Error("Managed sandbox backups do not change device workspaces");
  let backup: BackupRow | undefined;
  if (options.backupId) {
    [backup] = await db.select().from(schema.sandboxBackups).where(ownBackup(workspace, options.backupId));
    if (!backup) throw new Error("Backup not found in this workspace");
    if (backup.status === "succeeded") return backup;
  } else {
    [backup] = await db
      .insert(schema.sandboxBackups)
      .values({
        accountId: workspace.accountId,
        ownerUserId: workspace.ownerUserId,
        workspaceId: workspace.id,
        manifest: { version: 1, reason, databases: [] },
      })
      .returning();
  }
  if (!backup) throw new Error("Could not create app data backup");
  const scope = scopeOf(workspace, backup.id);
  const store = options.store ?? localBackupStore();
  try {
    await store.remove(scope);
    const [settings] = await db
      .select()
      .from(schema.sandboxWorkspaceSettings)
      .where(
        and(
          eq(schema.sandboxWorkspaceSettings.workspaceId, workspace.id),
          eq(schema.sandboxWorkspaceSettings.accountId, workspace.accountId),
          eq(schema.sandboxWorkspaceSettings.ownerUserId, workspace.ownerUserId),
        ),
      );
    const code: Record<string, string> = {};
    for (const repo of (workspace.body as WorkspaceBody).repos ?? []) {
      const hosted = await agentd.exec("git config --get veltic.hosted", { cwd: repo, timeoutMs: 15_000 });
      if (hosted.code !== 0 || hosted.stdout.trim() !== "true")
        throw new PermanentBackupError(
          `Could not back up ${repo}: connect the workspace to Veltic Git before checkpointing code`,
        );
      await agentd.syncGit(repo);
      const result = await agentd.exec("git rev-parse HEAD", { cwd: repo, timeoutMs: 15_000 });
      if (result.code !== 0 || !/^[a-f0-9]{40}$/.test(result.stdout.trim()))
        throw new Error(`Could not checkpoint ${repo}`);
      code[repo] = result.stdout.trim();
    }
    const databases = await backupDatabases(agentd, settings?.databases ?? [], store, scope);
    const [saved] = await db
      .update(schema.sandboxBackups)
      .set({
        status: "succeeded",
        manifest: { version: 1, reason, databases, code },
        error: null,
        completedAt: new Date(),
      })
      .where(ownBackup(workspace, backup.id))
      .returning();
    return saved!;
  } catch (error) {
    await db
      .update(schema.sandboxBackups)
      .set({
        status: "failed",
        error: failureText(
          "backup",
          await redactWorkspaceData(db, workspace, error instanceof Error ? error.message : "App backup failed"),
        ),
        completedAt: new Date(),
      })
      .where(ownBackup(workspace, backup.id));
    throw error;
  }
}

export async function restoreWorkspaceData(
  db: Executor,
  workspace: WorkspaceRow,
  agentd: Agentd,
  backupId?: string,
  options: { store?: BackupStore } = {},
) {
  if (hostIdOf(workspace.body as WorkspaceBody))
    throw new Error("Managed sandbox restore does not change device workspaces");
  const [backup] = await db
    .select()
    .from(schema.sandboxBackups)
    .where(and(ownBackup(workspace, backupId), eq(schema.sandboxBackups.status, "succeeded")))
    .orderBy(desc(schema.sandboxBackups.createdAt))
    .limit(1);
  if (!backup) throw new Error("No successful backup is available for this workspace");
  const databases = await restoreDatabases(
    agentd,
    backup.manifest,
    options.store ?? localBackupStore(),
    scopeOf(workspace, backup.id),
  );
  await db.update(schema.sandboxBackups).set({ restoredAt: new Date() }).where(ownBackup(workspace, backup.id));
  return {
    backupId: backup.id,
    from: (backup.completedAt ?? backup.createdAt).toISOString(),
    databases,
    code: backup.manifest.code ?? {},
  };
}

export async function verifyWorkspaceBackup(
  db: Executor,
  workspace: WorkspaceRow,
  backupId?: string,
  options: { store?: BackupStore } = {},
) {
  const [backup] = await db
    .select()
    .from(schema.sandboxBackups)
    .where(and(ownBackup(workspace, backupId), eq(schema.sandboxBackups.status, "succeeded")))
    .orderBy(desc(schema.sandboxBackups.createdAt))
    .limit(1);
  if (!backup) {
    if (backupId) throw new Error("The selected backup is not available in this workspace");
    const [settings] = await db
      .select()
      .from(schema.sandboxWorkspaceSettings)
      .where(
        and(
          eq(schema.sandboxWorkspaceSettings.workspaceId, workspace.id),
          eq(schema.sandboxWorkspaceSettings.accountId, workspace.accountId),
          eq(schema.sandboxWorkspaceSettings.ownerUserId, workspace.ownerUserId),
        ),
      );
    if (settings?.databases.length)
      throw new Error("A declared app database has no successful backup. The existing sandbox was retained");
    return null;
  }
  if (backup.manifest.version !== 1) throw new Error("Unsupported app backup version");
  const store = options.store ?? localBackupStore();
  await Promise.all(backup.manifest.databases.map(({ object }) => store.get(scopeOf(workspace, backup.id), object)));
  return backup;
}
