import { backupWorkspace, compactWorkspaceFiles, failureText, hasRawDetail, liveMode } from "@veltic/agents";
import {
  admitWorkspaceStart,
  requireWorkspaceCapacity,
  secretsLiveSecret,
  redactSecretData,
  requireOwnWorkspace,
  resolveRedactionSecrets,
  schedule,
  schema,
  type Executor,
  type JobHandler,
} from "@veltic/db";
import { agentdFor, deleteWorkspaceBackups, DEFAULT_ALLOWED_HOSTS } from "@veltic/sandbox";
import {
  contracts,
  hostIdOf,
  notFound,
  sandboxEgressPolicy,
  staleRevision,
  VelticError,
  type SandboxBackupManifest,
  type WorkspaceBody,
} from "@veltic/shared";
import { and, desc, eq, inArray } from "drizzle-orm";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";

const { agentWorkspaces, sandboxPolicies, sandboxWorkspaceSettings, sandboxBackups, sandboxRestores, sandboxes } =
  schema;
type WorkspaceRow = typeof agentWorkspaces.$inferSelect;
const scope = (row: WorkspaceRow) => ({ accountId: row.accountId, ownerUserId: row.ownerUserId, workspaceId: row.id });
const whereOwner = (table: typeof sandboxBackups | typeof sandboxRestores, row: WorkspaceRow) =>
  and(eq(table.workspaceId, row.id), eq(table.accountId, row.accountId), eq(table.ownerUserId, row.ownerUserId));
const backupView = (row: typeof sandboxBackups.$inferSelect) => ({
  id: row.id,
  workspaceId: row.workspaceId,
  status: row.status,
  databases: row.manifest.databases.map((item) => item.declaration.name),
  checkpoints: row.manifest.code ?? {},
  // Sandbox backup sizes are measured from the stored dump objects.
  bytes:
    row.status === "succeeded" ? row.manifest.databases.reduce((total, item) => total + item.object.bytes, 0) : null,
  databaseSizes: Object.fromEntries(row.manifest.databases.map((item) => [item.declaration.name, item.object.bytes])),
  error: row.error,
  createdAt: row.createdAt.toISOString(),
  completedAt: row.completedAt?.toISOString() ?? null,
  restoredAt: row.restoredAt?.toISOString() ?? null,
});
const restoreView = (row: typeof sandboxRestores.$inferSelect) => ({
  id: row.id,
  workspaceId: row.workspaceId,
  backupId: row.backupId,
  status: row.status,
  report: row.report,
  error: row.error,
  createdAt: row.createdAt.toISOString(),
  completedAt: row.completedAt?.toISOString() ?? null,
});
async function policy(db: Executor, accountId: string) {
  const [row] = await db.select().from(sandboxPolicies).where(eq(sandboxPolicies.accountId, accountId));
  const providers = DEFAULT_ALLOWED_HOSTS.filter((host) => /anthropic|claude|openai|chatgpt|x\.ai/.test(host));
  return {
    ...sandboxEgressPolicy.parse(row?.policy ?? {}),
    revision: row?.revision ?? 0,
    alwaysAllowed: { registries: DEFAULT_ALLOWED_HOSTS.filter((host) => !providers.includes(host)), providers },
  };
}
async function settings(db: Executor, row: WorkspaceRow) {
  const [found] = await db
    .select()
    .from(sandboxWorkspaceSettings)
    .where(eq(sandboxWorkspaceSettings.workspaceId, row.id));
  const [box] = await db.select().from(sandboxes).where(eq(sandboxes.workspaceId, row.id));
  return {
    workspaceId: row.id,
    allowances: found?.allowances ?? [],
    databases: found?.databases ?? [],
    revision: found?.revision ?? 0,
    policy: await policy(db, row.accountId),
    computeState: box?.state ?? ("missing" as const),
    stopPending: (row.body as WorkspaceBody).live?.stopPending ?? false,
  };
}
async function owned(ctx: OpCtx, workspaceId: string, expectedRevision?: number) {
  const row = await requireOwnWorkspace(ctx.db, ctx, workspaceId, { lock: expectedRevision !== undefined });
  if (expectedRevision !== undefined && row.revision !== expectedRevision) throw staleRevision("Workspace");
  return row;
}
function managed(row: WorkspaceRow) {
  if (hostIdOf(row.body as WorkspaceBody))
    throw new VelticError("BAD_REQUEST", "Device workspace data stays on its owner's device.");
}
function liveRunnerAvailable(row: WorkspaceRow) {
  if ((row.body as WorkspaceBody).engine === "live" && !liveMode())
    throw new VelticError(
      "BAD_REQUEST",
      "The live sandbox runner is disabled. Enable live mode before requesting backup or restore.",
    );
}
type SettingsPatch = { allowances?: string[]; databases?: typeof sandboxWorkspaceSettings.$inferInsert.databases };
async function changeSettings(
  ctx: OpCtx,
  input: { workspaceId: string; expectedRevision: number },
  patch: SettingsPatch | ((current: typeof sandboxWorkspaceSettings.$inferSelect) => SettingsPatch),
) {
  const row = await owned(ctx, input.workspaceId);
  managed(row);
  await ctx.db.insert(sandboxWorkspaceSettings).values(scope(row)).onConflictDoNothing();
  const [current] = await ctx.db
    .select()
    .from(sandboxWorkspaceSettings)
    .where(eq(sandboxWorkspaceSettings.workspaceId, row.id))
    .for("update");
  if (current!.revision !== input.expectedRevision) throw staleRevision("Sandbox settings");
  const changes = typeof patch === "function" ? patch(current!) : patch;
  await ctx.db
    .update(sandboxWorkspaceSettings)
    .set({ ...changes, revision: current!.revision + 1 })
    .where(eq(sandboxWorkspaceSettings.workspaceId, row.id));
  return settings(ctx.db, row);
}
export const sandboxOps = {
  settings: op(contracts.sandboxSettings, async (ctx, input) => settings(ctx.db, await owned(ctx, input.workspaceId))),
  allow: op(contracts.sandboxAllow, async (ctx, input) => {
    const row = await owned(ctx, input.workspaceId);
    const current = await settings(ctx.db, row);
    if (input.allowed !== false && !current.policy.allowWorkspaceExtensions)
      throw new VelticError("BAD_REQUEST", "Organization policy does not allow workspace network extensions.");
    return changeSettings(ctx, input, (locked) => {
      const allowances =
        input.allowed === false
          ? locked.allowances.filter((host) => host !== input.hostname)
          : [...new Set([...locked.allowances, input.hostname])];
      if (allowances.length > 100)
        throw new VelticError("BAD_REQUEST", "A workspace can have at most 100 additional hosts.");
      return { allowances };
    });
  }),
  declareData: op(contracts.sandboxDeclareData, (ctx, input) =>
    changeSettings(ctx, input, { databases: input.databases }),
  ),
  policy: op(contracts.sandboxPolicy, (ctx) => policy(ctx.db, ctx.accountId)),
  setPolicy: op(contracts.sandboxSetPolicy, async (ctx, input) => {
    await ctx.db.insert(sandboxPolicies).values({ accountId: ctx.accountId }).onConflictDoNothing();
    const [row] = await ctx.db
      .select()
      .from(sandboxPolicies)
      .where(eq(sandboxPolicies.accountId, ctx.accountId))
      .for("update");
    if (row!.revision !== input.expectedRevision) throw staleRevision("Network policy");
    await ctx.db
      .update(sandboxPolicies)
      .set({ policy: input.policy, revision: row!.revision + 1 })
      .where(eq(sandboxPolicies.accountId, ctx.accountId));
    return policy(ctx.db, ctx.accountId);
  }),
  backups: op(contracts.sandboxBackups, async (ctx, input) => {
    const row = await owned(ctx, input.workspaceId);
    return (
      await ctx.db
        .select()
        .from(sandboxBackups)
        .where(whereOwner(sandboxBackups, row))
        .orderBy(desc(sandboxBackups.createdAt))
        .limit(50)
    ).map(backupView);
  }),
  backup: op(contracts.sandboxBackup, async (ctx, input) => {
    const row = await owned(ctx, input.workspaceId, input.expectedRevision);
    managed(row);
    liveRunnerAvailable(row);
    if (liveMode() && (row.body as WorkspaceBody).engine === "live") {
      const [box] = await ctx.db.select().from(sandboxes).where(eq(sandboxes.workspaceId, row.id));
      if (box?.state !== "running")
        throw new VelticError("BAD_REQUEST", "Start the workspace before backing up its app data.");
    }
    const [backup] = await ctx.db.insert(sandboxBackups).values(scope(row)).returning();
    await ctx.db
      .update(agentWorkspaces)
      .set({ revision: row.revision + 1 })
      .where(eq(agentWorkspaces.id, row.id));
    await schedule(ctx.db, {
      accountId: ctx.accountId,
      kind: "sandbox.backup",
      payload: { workspaceId: row.id, backupId: backup!.id, expectedRevision: row.revision + 1 },
    });
    return backupView(backup!);
  }),
  restore: op(contracts.sandboxRestore, async (ctx, input) => {
    const row = await owned(ctx, input.workspaceId, input.expectedRevision);
    managed(row);
    liveRunnerAvailable(row);
    if (["running", "starting"].includes(row.status))
      throw new VelticError("BAD_REQUEST", "Pause or stop the agent before restoring this workspace.");
    const [pending] = await ctx.db
      .select()
      .from(sandboxRestores)
      .where(and(whereOwner(sandboxRestores, row), inArray(sandboxRestores.status, ["pending", "running"])));
    if (pending) throw new VelticError("IN_PROGRESS", "This workspace already has a restore in progress.");
    const [backup] = await ctx.db
      .select()
      .from(sandboxBackups)
      .where(
        and(
          whereOwner(sandboxBackups, row),
          eq(sandboxBackups.status, "succeeded"),
          input.backupId ? eq(sandboxBackups.id, input.backupId) : undefined,
        ),
      )
      .orderBy(desc(sandboxBackups.createdAt))
      .limit(1);
    if (input.backupId && !backup) throw notFound("Backup");
    if (!backup && (await settings(ctx.db, row)).databases.length)
      throw new VelticError(
        "BAD_REQUEST",
        "A declared app database has no successful backup. Back up the workspace before restoring it.",
      );
    await admitWorkspaceStart(ctx.db, scope(row));
    const [restore] = await ctx.db
      .insert(sandboxRestores)
      .values({ ...scope(row), backupId: backup?.id ?? null })
      .returning();
    await ctx.db
      .update(agentWorkspaces)
      .set({ revision: row.revision + 1 })
      .where(eq(agentWorkspaces.id, row.id));
    await schedule(ctx.db, {
      accountId: ctx.accountId,
      kind: "sandbox.restore",
      payload: { workspaceId: row.id, restoreId: restore!.id, expectedRevision: row.revision + 1 },
    });
    return restoreView(restore!);
  }),
  restores: op(contracts.sandboxRestores, async (ctx, input) => {
    const row = await owned(ctx, input.workspaceId);
    return (
      await ctx.db
        .select()
        .from(sandboxRestores)
        .where(whereOwner(sandboxRestores, row))
        .orderBy(desc(sandboxRestores.createdAt))
        .limit(50)
    ).map(restoreView);
  }),
};
export const sandboxesRouter = t.router({
  settings: asQuery(sandboxOps.settings),
  allow: asMutation(sandboxOps.allow),
  declareData: asMutation(sandboxOps.declareData),
  policy: asQuery(sandboxOps.policy),
  setPolicy: asMutation(sandboxOps.setPolicy),
  backups: asQuery(sandboxOps.backups),
  backup: asMutation(sandboxOps.backup),
  restore: asMutation(sandboxOps.restore),
  restores: asQuery(sandboxOps.restores),
});

export const sandboxJobs: Record<string, JobHandler> = {
  "sandbox.deleteBackups": async (_db, job) => {
    await deleteWorkspaceBackups({
      accountId: job.accountId,
      workspaceId: String(job.payload.workspaceId),
      backupIds: job.payload.backupIds as string[],
    });
  },
  "sandbox.backup": async (db, job) => {
    const [row] = await db
      .select()
      .from(agentWorkspaces)
      .where(
        and(eq(agentWorkspaces.id, String(job.payload.workspaceId)), eq(agentWorkspaces.accountId, job.accountId)),
      );
    const [backup] = await db
      .select()
      .from(sandboxBackups)
      .where(and(eq(sandboxBackups.id, String(job.payload.backupId)), eq(sandboxBackups.accountId, job.accountId)));
    if (
      !row ||
      !backup ||
      backup.status !== "pending" ||
      backup.workspaceId !== row.id ||
      backup.ownerUserId !== row.ownerUserId
    )
      return;
    try {
      if (row.revision !== job.payload.expectedRevision)
        throw new Error("The workspace changed before backup began. Request a new backup.");
      const body = row.body as WorkspaceBody;
      liveRunnerAvailable(row);
      if (liveMode() && body.engine === "live") {
        const [box] = await db.select().from(sandboxes).where(eq(sandboxes.workspaceId, row.id));
        if (!box || box.state !== "running") throw new Error("The sandbox is unavailable. Backup did not complete.");
        const agentd = agentdFor(
          { ...box, headers: box.headers as Record<string, string> },
          row.id,
          secretsLiveSecret(),
        );
        await backupWorkspace(db, row, agentd, "manual", { backupId: backup.id });
      } else {
        const declared = await settings(db, row);
        const manifest: SandboxBackupManifest = {
          version: 1,
          reason: "manual",
          databases: declared.databases.map((declaration) => ({
            declaration,
            object: {
              name: declaration.name,
              bytes: 0,
              sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            },
          })),
          code: body.baseSha ?? {},
          mockData: { appData: body.appData ?? {}, files: body.files },
        };
        await db
          .update(sandboxBackups)
          .set({ status: "succeeded", manifest, completedAt: new Date() })
          .where(eq(sandboxBackups.id, backup.id));
      }
    } catch (error) {
      const detail = redactSecretData(
        error instanceof Error ? error.message : String(error),
        await resolveRedactionSecrets(db, { ...row, workspaceId: row.id }),
      );
      if (hasRawDetail(detail)) console.warn(`[sandbox.backup] backup ${backup.id} failed: ${detail}`);
      await db
        .update(sandboxBackups)
        .set({ status: "failed", error: failureText("backup", detail), completedAt: new Date() })
        .where(eq(sandboxBackups.id, backup.id));
    }
  },
  "sandbox.restore": async (db, job) => {
    const [row] = await db
      .select()
      .from(agentWorkspaces)
      .where(and(eq(agentWorkspaces.id, String(job.payload.workspaceId)), eq(agentWorkspaces.accountId, job.accountId)))
      .for("update");
    const [restore] = await db
      .select()
      .from(sandboxRestores)
      .where(and(eq(sandboxRestores.id, String(job.payload.restoreId)), eq(sandboxRestores.accountId, job.accountId)));
    if (
      !row ||
      !restore ||
      restore.status !== "pending" ||
      restore.workspaceId !== row.id ||
      restore.ownerUserId !== row.ownerUserId
    )
      return;
    const [backup] = restore.backupId
      ? await db
          .select()
          .from(sandboxBackups)
          .where(
            and(
              eq(sandboxBackups.id, restore.backupId),
              whereOwner(sandboxBackups, row),
              eq(sandboxBackups.status, "succeeded"),
            ),
          )
      : [];
    const body = structuredClone(row.body as WorkspaceBody);
    if (body.engine === "live" && !liveMode()) {
      await db
        .update(sandboxRestores)
        .set({
          status: "failed",
          error: "The live sandbox runner is disabled. No restore was performed.",
          completedAt: new Date(),
        })
        .where(eq(sandboxRestores.id, restore.id));
      return;
    }
    if (["running", "starting"].includes(row.status) || row.revision !== job.payload.expectedRevision) {
      await db
        .update(sandboxRestores)
        .set({
          status: "failed",
          error: "The agent resumed before restore began. Pause or stop it and request restore again.",
          completedAt: new Date(),
        })
        .where(eq(sandboxRestores.id, restore.id));
      return;
    }
    try {
      await requireWorkspaceCapacity(db, scope(row));
    } catch (error) {
      if (!(error instanceof VelticError)) throw error;
      await db
        .update(sandboxRestores)
        .set({ status: "failed", error: error.message, completedAt: new Date() })
        .where(eq(sandboxRestores.id, restore.id));
      return;
    }
    if (liveMode() && body.engine === "live") {
      body.live = {
        ...body.live,
        restoreId: restore.id,
        restoreBackupId: restore.backupId ?? "latest",
        turn: "idle",
      } as WorkspaceBody["live"];
      body.generation = (body.generation ?? 0) + 1;
      await compactWorkspaceFiles(db, row, body);
      await db
        .update(agentWorkspaces)
        .set({ body, status: "starting", revision: row.revision + 1 })
        .where(eq(agentWorkspaces.id, row.id));
      await db.update(sandboxRestores).set({ status: "running" }).where(eq(sandboxRestores.id, restore.id));
      return;
    }
    const mock = backup?.manifest.mockData;
    if (mock) {
      body.appData = mock.appData as WorkspaceBody["appData"];
      body.files = mock.files as WorkspaceBody["files"];
    }
    body.generation = (body.generation ?? 0) + 1;
    const completedAt = new Date();
    await compactWorkspaceFiles(db, row, body);
    await db
      .update(agentWorkspaces)
      .set({ body, status: "done", revision: row.revision + 1, updatedAt: completedAt })
      .where(eq(agentWorkspaces.id, row.id));
    await db
      .update(sandboxRestores)
      .set({
        status: "succeeded",
        completedAt,
        report: {
          code: backup?.manifest.code ?? {},
          databases: backup?.manifest.databases.map((item) => item.declaration.name) ?? [],
          dataFrom: backup?.completedAt?.toISOString() ?? null,
          mock: true,
        },
      })
      .where(eq(sandboxRestores.id, restore.id));
    if (backup)
      await db.update(sandboxBackups).set({ restoredAt: completedAt }).where(eq(sandboxBackups.id, backup.id));
  },
};
