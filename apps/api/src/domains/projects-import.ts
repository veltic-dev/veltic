import { randomUUID } from "node:crypto";
import { compactWorkspaceFiles, liveMode } from "@veltic/agents";
import { requireProjectMember, schedule, schema, type Db, type Executor, type JobHandler } from "@veltic/db";
import {
  detectedStack,
  hydrateRepository,
  importFromGithub,
  listRepos,
  resolveGithubRepositoryCredential,
} from "@veltic/gitsvc";
import { notFound, NP_STEPS, staleRevision, VelticError, type ProjectImport, type WorkspaceBody } from "@veltic/shared";
import { and, asc, eq, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { OpCtx } from "../op.ts";

const { projectImports, projects, repositories, agentWorkspaces } = schema;
const IMPORT_JOB = "projects.import";
const LEASE_MS = 15 * 60_000;
const MAX_RECOVERIES = 3;
type ImportRow = typeof projectImports.$inferSelect;
type Step = ProjectImport["steps"][number]["id"];
const failureReasons: Record<Step, string> = {
  connect: "GitHub could not be reached. Check the repository connection and try again.",
  copy: "The repository history could not be copied. Check repository access and try again.",
  prepare: "The project board could not be prepared. Try again to finish the import.",
};
const initial = (remote: string, repositoryId: string, attempt = 1, revision = 0): ProjectImport => ({
  remote,
  repositoryId,
  status: "pending",
  steps: ["connect", "copy", "prepare"].map((id) => ({ id: id as Step, status: "pending", error: null })),
  commitCount: null,
  attempt,
  revision,
});

async function saveProgress(db: Executor, row: ImportRow, progress: ProjectImport) {
  progress = { ...progress, repositoryId: row.repositoryId };
  await db.update(projectImports).set({ progress }).where(eq(projectImports.repositoryId, row.repositoryId));
  await db
    .update(projects)
    .set({
      settings: sql`jsonb_set(
        jsonb_set(${projects.settings}, '{imports}', coalesce(${projects.settings}->'imports', '{}'::jsonb)),
        array['imports', ${row.repositoryId}], ${JSON.stringify(progress)}::jsonb
      )`,
      updatedAt: new Date(),
    })
    .where(and(eq(projects.id, row.projectId), eq(projects.accountId, row.accountId)));
  row.progress = progress;
  return progress;
}

async function advance(
  db: Executor,
  row: ImportRow,
  step: Step,
  status: "running" | "failed" | "succeeded",
  error: string | null = null,
) {
  const index = row.progress.steps.findIndex((candidate) => candidate.id === step);
  return saveProgress(db, row, {
    ...row.progress,
    revision: row.progress.revision + 1,
    status: status === "failed" ? "failed" : step === "prepare" && status === "succeeded" ? "succeeded" : "running",
    steps: row.progress.steps.map((candidate, i) => ({
      ...candidate,
      status: i < index ? "succeeded" : i === index ? status : "pending",
      error: i === index ? error : null,
    })),
  });
}

async function load(db: Executor, accountId: string, projectId: string, attempt?: number, repositoryId?: string) {
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.accountId, accountId), eq(projects.id, projectId)));
  if (!project || (project.settings as { deletion?: unknown }).deletion) return null;
  const rows = await db
    .select()
    .from(projectImports)
    .where(
      and(
        eq(projectImports.accountId, accountId),
        eq(projectImports.projectId, projectId),
        repositoryId ? eq(projectImports.repositoryId, repositoryId) : undefined,
      ),
    )
    .for("update");
  const legacy = (project.settings as { import?: { remote?: string } }).import;
  const initialRows = rows.filter((row) => row.workspaceId !== null);
  const matching = initialRows.filter((row) => row.progress.remote === legacy?.remote);
  const row =
    rows.length === 1
      ? rows[0]
      : matching.length === 1
        ? matching[0]
        : initialRows.length === 1
          ? initialRows[0]
          : undefined;
  if (!row || (attempt !== undefined && row.progress.attempt !== attempt)) return null;
  return row;
}

const enqueue = (db: Executor, row: ImportRow, stage: string, delayMs: number) =>
  schedule(db, {
    accountId: row.accountId,
    kind: IMPORT_JOB,
    payload: { projectId: row.projectId, repositoryId: row.repositoryId, attempt: row.progress.attempt, stage },
    delayMs,
  });

export async function enqueueProjectImport(
  ctx: OpCtx,
  input: { projectId: string; repositoryId: string; workspaceId?: string; remote: string },
) {
  const [row] = await ctx.db
    .insert(projectImports)
    .values({
      projectId: input.projectId,
      repositoryId: input.repositoryId,
      workspaceId: input.workspaceId ?? null,
      accountId: ctx.accountId,
      ownerUserId: ctx.userId,
      progress: initial(input.remote, input.repositoryId),
    })
    .returning();
  if (!row) throw new Error("The import could not be scheduled.");
  if (input.workspaceId)
    await ctx.db
      .update(projects)
      .set({
        settings: sql`jsonb_set(${projects.settings}, '{initialImportIds}',
        coalesce(${projects.settings}->'initialImportIds', '[]'::jsonb) || ${JSON.stringify([input.repositoryId])}::jsonb)`,
      })
      .where(and(eq(projects.id, input.projectId), eq(projects.accountId, ctx.accountId)));
  await saveProgress(ctx.db, row, row.progress);
  await enqueue(ctx.db, row, "connect", 350);
}

export async function retryProjectImport(
  ctx: OpCtx,
  input: { projectId: string; repositoryId?: string; expectedRevision: number },
) {
  const row = await load(ctx.db, ctx.accountId, input.projectId, undefined, input.repositoryId);
  if (!row) throw notFound("Project import");
  if (row.progress.revision !== input.expectedRevision) throw staleRevision("This import");
  if (row.progress.status !== "failed")
    throw new VelticError("BAD_REQUEST", "This import is already in progress or complete.");
  const progress = initial(row.progress.remote, row.repositoryId, row.progress.attempt + 1, row.progress.revision + 1);
  await ctx.db
    .update(projectImports)
    .set({ readyAt: null, leaseToken: null, leaseExpiresAt: null, recoveries: 0 })
    .where(eq(projectImports.repositoryId, row.repositoryId));
  await saveProgress(ctx.db, row, progress);
  await enqueue(ctx.db, row, "connect", 0);
  return progress;
}

async function finish(db: Executor, row: ImportRow) {
  const [repo] = await db
    .select()
    .from(repositories)
    .where(
      and(
        eq(repositories.id, row.repositoryId),
        eq(repositories.accountId, row.accountId),
        eq(repositories.projectId, row.projectId),
      ),
    );
  if (!repo) throw new Error("The imported repository is unavailable.");
  const settings = { ...(repo.settings as Record<string, unknown>) };
  delete settings.importPending;
  await db
    .update(repositories)
    .set({ settings, sync: "synced", updatedAt: new Date() })
    .where(eq(repositories.id, repo.id));
  const hydrated = await hydrateRepository(db, { ...repo, settings, sync: "synced" });
  await advance(db, row, "prepare", "succeeded");
  await db
    .update(projectImports)
    .set({ readyAt: null, leaseToken: null, leaseExpiresAt: null })
    .where(eq(projectImports.repositoryId, row.repositoryId));
  if (!row.workspaceId) return;
  const [workspace] = await db
    .select()
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.id, row.workspaceId),
        eq(agentWorkspaces.accountId, row.accountId),
        eq(agentWorkspaces.ownerUserId, row.ownerUserId),
        eq(agentWorkspaces.projectId, row.projectId),
      ),
    )
    .for("update");
  if (!workspace) throw new Error("The imported project is unavailable.");
  const body = structuredClone(workspace.body as WorkspaceBody);
  const imports = await db
    .select()
    .from(projectImports)
    .where(
      and(
        eq(projectImports.projectId, row.projectId),
        eq(projectImports.accountId, row.accountId),
        eq(projectImports.workspaceId, row.workspaceId),
      ),
    );
  const complete = imports.every((entry) => entry.progress.status === "succeeded");
  const startSetup = complete && body.importPending;
  if (complete) delete body.importPending;
  body.progress = complete ? "Setting up your project" : "Importing your repositories";
  body.baseSha = { ...body.baseSha, [repo.slug]: hydrated.sha };
  await compactWorkspaceFiles(db, { id: workspace.id, accountId: row.accountId, projectId: row.projectId }, body);
  await db.update(agentWorkspaces).set({ body, updatedAt: new Date() }).where(eq(agentWorkspaces.id, workspace.id));
  if (startSetup && !liveMode())
    await schedule(db, {
      accountId: row.accountId,
      kind: "projects.setup",
      payload: { workspaceId: workspace.id, step: NP_STEPS.repo[0]![0] },
      delayMs: 0,
    });
}

/* Jobs advance mock imports with explicit clocks. Live imports enter a leased queue; no
   GitHub request runs while the jobs transaction is open. */
export const projectImportJobs: Record<string, JobHandler> = {
  [IMPORT_JOB]: async (db, job) => {
    const { projectId, repositoryId, attempt, stage } = job.payload;
    if (typeof projectId !== "string" || typeof attempt !== "number") return;
    const row = await load(
      db,
      job.accountId,
      projectId,
      attempt,
      typeof repositoryId === "string" ? repositoryId : undefined,
    );
    if (!row || ["failed", "succeeded"].includes(row.progress.status)) return;
    try {
      await db.transaction(async (tx) => {
        if (stage === "connect") {
          if (row.progress.steps[0]!.status !== "pending") return;
          await advance(tx, row, "connect", "running");
          if (liveMode())
            await tx
              .update(projectImports)
              .set({ readyAt: new Date() })
              .where(eq(projectImports.repositoryId, row.repositoryId));
          else await enqueue(tx, row, "copy", 650);
          return;
        }
        if (stage === "complete") {
          if (row.progress.steps[2]!.status === "running") await finish(tx, row);
          return;
        }
        if (liveMode()) return;
        if (stage === "copy" && row.progress.steps[0]!.status === "running") {
          await advance(tx, row, "copy", "running");
          await enqueue(tx, row, "prepare", 1800);
        }
        if (stage === "prepare" && row.progress.steps[1]!.status === "running") {
          await saveProgress(tx, row, { ...row.progress, commitCount: 128 });
          await advance(tx, row, "prepare", "running");
          await enqueue(tx, row, "complete", 700);
        }
      });
    } catch {
      const fresh = await load(
        db,
        job.accountId,
        projectId,
        attempt,
        typeof repositoryId === "string" ? repositoryId : undefined,
      );
      const step = stage === "connect" ? "connect" : stage === "copy" ? "copy" : "prepare";
      if (fresh) await advance(db, fresh, step, "failed", failureReasons[step]);
    }
  },
};

async function claim(db: Db, now: Date) {
  return db.transaction(async (tx) => {
    const [candidate] = await tx
      .select()
      .from(projectImports)
      .where(
        and(
          isNotNull(projectImports.readyAt),
          lte(projectImports.readyAt, now),
          or(isNull(projectImports.leaseExpiresAt), lte(projectImports.leaseExpiresAt, now)),
        ),
      )
      .orderBy(asc(projectImports.readyAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!candidate) return null;
    const [project] = await tx.select().from(projects).where(eq(projects.id, candidate.projectId));
    if (!project || (project.settings as { deletion?: unknown }).deletion) {
      await tx
        .update(projectImports)
        .set({ readyAt: null, leaseToken: null, leaseExpiresAt: null })
        .where(eq(projectImports.repositoryId, candidate.repositoryId));
      return null;
    }
    if (["failed", "succeeded"].includes(candidate.progress.status)) {
      await tx
        .update(projectImports)
        .set({ readyAt: null, leaseToken: null, leaseExpiresAt: null })
        .where(eq(projectImports.repositoryId, candidate.repositoryId));
      return null;
    }
    const recoveries = candidate.recoveries + (candidate.leaseToken ? 1 : 0);
    if (recoveries > MAX_RECOVERIES) {
      await advance(
        tx,
        candidate,
        "copy",
        "failed",
        "The import was interrupted several times. Try again to continue.",
      );
      await tx
        .update(projectImports)
        .set({ readyAt: null, leaseToken: null, leaseExpiresAt: null })
        .where(eq(projectImports.repositoryId, candidate.repositoryId));
      return null;
    }
    const leaseToken = randomUUID();
    const [row] = await tx
      .update(projectImports)
      .set({
        leaseToken,
        leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
        recoveries,
      })
      .where(eq(projectImports.repositoryId, candidate.repositoryId))
      .returning();
    return row ?? null;
  });
}

async function withLease(db: Db, row: ImportRow, work: (tx: Executor, fresh: ImportRow) => Promise<void>) {
  return db.transaction(async (tx) => {
    const fresh = await load(tx, row.accountId, row.projectId, row.progress.attempt, row.repositoryId);
    if (!fresh || fresh.leaseToken !== row.leaseToken) return false;
    await work(tx, fresh);
    return true;
  });
}

export async function runProjectImportWork(db: Db, now = new Date()) {
  if (!liveMode()) return false;
  const row = await claim(db, now);
  if (!row) return false;
  let step: Step = "connect";
  try {
    const credential = await resolveGithubRepositoryCredential(db, row.accountId, row.progress.remote);
    if (
      !(await withLease(db, row, async (tx, fresh) => {
        await advance(tx, fresh, "copy", "running");
      }))
    )
      return true;
    step = "copy";
    const imported = await importFromGithub(row.progress.remote, row.repositoryId, credential);
    step = "prepare";
    await withLease(db, row, async (tx, fresh) => {
      const [repo] = await tx
        .select()
        .from(repositories)
        .where(
          and(
            eq(repositories.id, fresh.repositoryId),
            eq(repositories.accountId, fresh.accountId),
            eq(repositories.projectId, fresh.projectId),
          ),
        )
        .for("update");
      if (!repo) throw new Error("The imported repository is unavailable.");
      const settings = { ...(repo.settings as Record<string, unknown>) };
      await tx
        .update(repositories)
        .set({
          files: imported.files,
          sha: imported.sha,
          branch: imported.branch,
          stack: detectedStack(imported.files),
          sync: "syncing",
          settings: {
            ...settings,
            ...(credential && !credential.operatorFallback
              ? {
                  githubApp: { installationId: credential.installationId, repositoryId: credential.githubRepositoryId },
                }
              : {}),
            lastSync: {
              ref: imported.branch,
              sha: imported.sha.slice(0, 7),
              at: new Date().toISOString(),
              remoteSha: imported.sha,
              paths: Object.keys(imported.files),
            },
          },
          updatedAt: new Date(),
        })
        .where(eq(repositories.id, repo.id));
      await saveProgress(tx, fresh, { ...fresh.progress, commitCount: imported.commitCount ?? null });
      await advance(tx, fresh, "prepare", "running");
      await tx
        .update(projectImports)
        .set({ readyAt: null, leaseToken: null, leaseExpiresAt: null })
        .where(eq(projectImports.repositoryId, fresh.repositoryId));
      await enqueue(tx, fresh, "complete", 300);
    });
  } catch {
    await withLease(db, row, async (tx, fresh) => {
      await advance(tx, fresh, step, "failed", failureReasons[step]);
      await tx
        .update(projectImports)
        .set({ readyAt: null, leaseToken: null, leaseExpiresAt: null })
        .where(eq(projectImports.repositoryId, fresh.repositoryId));
    });
  } finally {
    // Deletion waits for this lease before removing its repository objects.
    await db
      .update(projectImports)
      .set({ leaseToken: null, leaseExpiresAt: null })
      .where(and(eq(projectImports.repositoryId, row.repositoryId), eq(projectImports.leaseToken, row.leaseToken!)));
  }
  return true;
}

export function startProjectImportWorker(db: Db, intervalMs = 500) {
  if (!liveMode()) return () => {};
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await runProjectImportWork(db);
    } catch {
      // A later poll recovers the durable queue after database availability returns.
    } finally {
      running = false;
    }
  }, intervalMs);
  return () => clearInterval(timer);
}

/* Existing projects use the same queue without creating or exposing a private workspace. */
export async function importProjectRepositories(ctx: OpCtx, input: { projectId: string; remotes: string[] }) {
  const { db } = ctx;
  await requireProjectMember(db, ctx, input.projectId);
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${ctx.accountId}::text || ':repositories', 0))`);
  const existing = await db.select().from(repositories).where(eq(repositories.accountId, ctx.accountId));
  const members = existing.filter((repo) => repo.projectId === input.projectId);
  for (const remote of input.remotes) {
    if (members.some((repo) => repo.github?.toLowerCase() === remote.toLowerCase()))
      throw new VelticError("BAD_REQUEST", "This repository is already in the project.");
    if (members.some((repo) => repo.name.toLowerCase() === remote.split("/")[1]!.toLowerCase()))
      throw new VelticError("BAD_REQUEST", "A repository with that name already exists in this project.");
  }
  if (new Set(input.remotes.map((remote) => remote.split("/")[1]!.toLowerCase())).size !== input.remotes.length)
    throw new VelticError("BAD_REQUEST", "Repositories in one project need different names.");
  const importedIds: string[] = [];
  for (const remote of input.remotes) {
    const name = remote.split("/")[1]!;
    let slug = name.toLowerCase();
    for (let suffix = 2; existing.some((repo) => repo.slug === slug); suffix++)
      slug = `${name.toLowerCase()}-${suffix}`;
    const files: Record<string, string> = liveMode() ? {} : { "README.md": `# ${name}\n\nImported from ${remote}.\n` };
    const [repo] = await db
      .insert(repositories)
      .values({
        accountId: ctx.accountId,
        projectId: input.projectId,
        slug,
        name,
        description: `Imported from ${remote}`,
        stack: detectedStack(files),
        branch: "main",
        sha: "",
        github: remote,
        sync: "syncing",
        files,
        settings: { importPending: true, envTemplate: "imported" },
      })
      .returning();
    if (!repo) throw new Error("The repository could not be created.");
    existing.push(repo);
    importedIds.push(repo.id);
    await enqueueProjectImport(ctx, { projectId: input.projectId, repositoryId: repo.id, remote });
  }
  return (await listRepos(ctx, { projectId: input.projectId })).filter((repo) => importedIds.includes(repo.id));
}
