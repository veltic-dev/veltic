import {
  can,
  effectiveSecrets,
  decryptSecret,
  redactSecrets,
  requireProjectRole,
  resolveRedactionSecrets,
  resolveSecretRows,
  schedule,
  schema,
  type Executor,
  type JobHandler,
  type SecretContext,
} from "@veltic/db";
import {
  detectRepoConfiguration,
  SETUP_PROFILES,
  savedAppSetup,
  type StartupCommands,
  notFound,
  VelticError,
  type SavedAppSetup,
  staleRevision,
  type AppSetup,
  type AuthContext,
  type SetupProfileId,
  type SetupStage,
} from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { publishedSetupFiles } from "./setup-files.ts";
import { detectAppSetup } from "./detect-setup.ts";
import { requireRepo, type Ctx } from "./common.ts";

/* App setup is owner-private until explicitly copied to a project default. Live setup
   stores commands, paths and ports; sample setup steps remain deterministic in mock mode. */
export const SETUP_CHECK_JOB = "repos.appSetupCheck";
const CHECK_DELAY = 900;
const { appSetups } = schema;

type Body = Omit<AppSetup, "repoId" | "stage" | "revision"> & { enforce?: boolean; buildPatch?: boolean };
type Row = typeof appSetups.$inferSelect;
const DETECTED: Body = {
  ...savedAppSetup.parse({}),
  live: false,
  source: "private",
  shared: false,
  requiredChecks: null,
  canManageRequiredChecks: false,
  repositoryRevision: 0,
  profile: "imported",
  enabled: false,
  secret: false,
  database: false,
  buildFixed: false,
  web: "pnpm dev",
  api: "pnpm api",
  checks: [],
  error: null,
};

const bodyOf = (row: Row | undefined): Body => ({ ...DETECTED, ...((row?.body ?? {}) as Partial<Body>) });
const toSetup = (repoId: string, row: Row | undefined): AppSetup => {
  const { enforce: _enforce, buildPatch: _patch, ...body } = bodyOf(row);
  return { ...body, repoId, stage: (row?.stage ?? "detected") as SetupStage, revision: row?.revision ?? 0 };
};

async function find(db: Executor, ctx: AuthContext, repoId: string, lock = false) {
  const query = db
    .select()
    .from(appSetups)
    .where(
      and(
        eq(appSetups.repositoryId, repoId),
        eq(appSetups.ownerUserId, ctx.userId),
        eq(appSetups.accountId, ctx.accountId),
      ),
    );
  const [row] = await (lock ? query.for("update") : query);
  return row;
}

async function save(
  db: Executor,
  ctx: AuthContext,
  repoId: string,
  row: Row | undefined,
  stage: SetupStage,
  body: Body,
) {
  if (!row) {
    const [created] = await db
      .insert(appSetups)
      .values({ accountId: ctx.accountId, ownerUserId: ctx.userId, repositoryId: repoId, stage, body, revision: 1 })
      .returning();
    return toSetup(repoId, created);
  }
  const [updated] = await db
    .update(appSetups)
    .set({ stage, body, revision: row.revision + 1, updatedAt: new Date() })
    .where(eq(appSetups.id, row.id))
    .returning();
  return toSetup(repoId, updated);
}

/* Loads the caller's setup for a repository in one of their projects, checking the
   revision they last saw. A setup that was never saved is at revision 0. */
async function current(db: Executor, ctx: AuthContext, repoId: string, expectedRevision: number) {
  await requireRepo(db, ctx, repoId);
  const row = await find(db, ctx, repoId, true);
  if ((row?.revision ?? 0) !== expectedRevision) throw staleRevision("Your app setup");
  return row;
}

const profileBody = (profile: SetupProfileId): Body => {
  const p = SETUP_PROFILES[profile];
  return {
    ...DETECTED,
    profile,
    enabled: true,
    secret: !p.needsSecret,
    database: !p.needsDatabase,
    buildFixed: !p.brokenBuild,
    web: p.web,
    api: p.api,
    checks: [],
    error: null,
  };
};

export async function applyProfile(db: Executor, ctx: AuthContext, repoId: string, profile: SetupProfileId) {
  const row = await find(db, ctx, repoId, true);
  return save(db, ctx, repoId, row, "configured", { ...bodyOf(row), ...profileBody(profile) });
}

export async function effectiveAppSetup(db: Executor, ctx: AuthContext, repoId: string): Promise<AppSetup> {
  const [repo] = await db
    .select()
    .from(schema.repositories)
    .where(and(eq(schema.repositories.id, repoId), eq(schema.repositories.accountId, ctx.accountId)));
  if (!repo) throw notFound("Repository");
  const row = await find(db, ctx, repoId);
  const settings = repo.settings as { sharedAppSetup?: SavedAppSetup; requiredChecks?: string[] | null };
  const files = await publishedSetupFiles(repo);
  const detected = detectAppSetup(files);
  const existingNames = effectiveSecrets(
    await resolveSecretRows(db, { accountId: ctx.accountId, ownerUserId: ctx.userId, projectId: repo.projectId }),
  ).map((secret) => secret.name);
  const own = row ? savedAppSetup.parse({ ...detected, ...(row.body as object) }) : undefined;
  const config = own ?? (settings.sharedAppSetup ? savedAppSetup.parse(settings.sharedAppSetup) : detected);
  const result = toSetup(repoId, row);
  return {
    ...result,
    ...config,
    configuration: detectRepoConfiguration(files, { existingNames }),
    web: config.processes[0]?.command ?? result.web,
    api: config.processes[1]?.command ?? "",
    source: row ? "private" : settings.sharedAppSetup ? "project" : "detected",
    shared: Boolean(settings.sharedAppSetup),
    live: process.env.MODEL_MODE === "live",
    requiredChecks: settings.requiredChecks ?? null,
    repositoryRevision: repo.revision,
  };
}
export async function getAppSetup({ db, ...ctx }: Ctx, input: { repoId: string }): Promise<AppSetup> {
  const repo = await requireRepo(db, ctx, input.repoId);
  const row = await find(db, ctx, input.repoId);
  const settings = repo.settings as { sharedAppSetup?: SavedAppSetup; requiredChecks?: string[] | null };
  const setup =
    process.env.MODEL_MODE === "live"
      ? await effectiveAppSetup(db, ctx, input.repoId)
      : {
          ...toSetup(input.repoId, row),
          ...(!row && settings.sharedAppSetup
            ? { ...savedAppSetup.parse(settings.sharedAppSetup), source: "project" as const }
            : {}),
        };
  return {
    ...setup,
    configuration:
      setup.configuration ??
      detectRepoConfiguration(await publishedSetupFiles(repo), {
        existingNames: effectiveSecrets(
          await resolveSecretRows(db, { accountId: ctx.accountId, ownerUserId: ctx.userId, projectId: repo.projectId }),
        ).map((secret) => secret.name),
      }),
    shared: Boolean(settings.sharedAppSetup),
    requiredChecks: settings.requiredChecks ?? null,
    repositoryRevision: repo.revision,
    canManageRequiredChecks: await can(db, ctx, "project.admin", { projectId: repo.projectId }),
  };
}

export async function chooseSetupExample(
  { db, ...ctx }: Ctx,
  input: { repoId: string; profile: SetupProfileId; expectedRevision: number },
): Promise<AppSetup> {
  const row = await current(db, ctx, input.repoId, input.expectedRevision);
  return save(db, ctx, input.repoId, row, "configured", { ...bodyOf(row), ...profileBody(input.profile) });
}

export async function assertSecretFreeAppSetup(db: Executor, ctx: SecretContext, setup: unknown) {
  const rows = await resolveSecretRows(db, ctx);
  const secrets = [
    ...rows.map((row) => ({ ...row, value: decryptSecret(row) })),
    ...(ctx.workspaceId ? await resolveRedactionSecrets(db, ctx) : []),
  ];
  const containsSecret = (value: unknown): boolean => {
    if (typeof value === "string")
      return (
        redactSecrets(value, secrets) !== value ||
        secrets.some((secret) => secret.value.length > 0 && value.includes(secret.value))
      );
    if (Array.isArray(value)) return value.some(containsSecret);
    return Boolean(value && typeof value === "object" && Object.values(value).some(containsSecret));
  };
  if (containsSecret(setup))
    throw new VelticError(
      "BAD_REQUEST",
      "App setup cannot contain secret values. Read them from environment variables instead.",
    );
}

export async function saveStartupCommands(
  { db, ...ctx }: Ctx,
  input: { repoId: string; expectedRevision: number } & StartupCommands,
): Promise<AppSetup> {
  const repo = await requireRepo(db, ctx, input.repoId, { lock: true });
  await requireProjectRole(db, ctx, repo.projectId, "member");
  const row = await current(db, ctx, input.repoId, input.expectedRevision);
  const base = await getAppSetup({ db, ...ctx }, input);
  const legacyProcesses = input.web
    ? [
        { name: "web", command: input.web, cwd: ".", port: 3000, readinessPath: "/" },
        ...(input.api ? [{ name: "api", command: input.api, cwd: ".", port: 4000, readinessPath: "/" }] : []),
      ]
    : undefined;
  const config = savedAppSetup.parse({
    ...base,
    ...input,
    processes: input.processes ?? legacyProcesses ?? base.processes,
  });
  const body = {
    ...bodyOf(row),
    ...config,
    enabled: true,
    web: input.web ?? config.processes[0]?.command ?? base.web,
    api: input.api ?? config.processes[1]?.command ?? "",
  };
  await assertSecretFreeAppSetup(
    db,
    { accountId: ctx.accountId, ownerUserId: ctx.userId, projectId: repo.projectId },
    { ...config, web: body.web, api: body.api, requiredChecks: input.requiredChecks },
  );
  if (input.shareWithProject !== undefined || input.requiredChecks !== undefined) {
    if (input.expectedRepositoryRevision !== repo.revision) throw staleRevision("This repository");
    if (input.requiredChecks !== undefined) await requireProjectRole(db, ctx, repo.projectId, "admin");
    const settings = { ...(repo.settings as Record<string, unknown>) };
    if (input.shareWithProject === true) settings.sharedAppSetup = config;
    if (input.shareWithProject === false) delete settings.sharedAppSetup;
    if (input.requiredChecks !== undefined) settings.requiredChecks = input.requiredChecks;
    await db
      .update(schema.repositories)
      .set({ settings, revision: repo.revision + 1, updatedAt: new Date() })
      .where(eq(schema.repositories.id, repo.id));
  }
  await save(db, ctx, input.repoId, row, "configured", body);
  return getAppSetup({ db, ...ctx }, input);
}

export async function resolveSetupStep(
  { db, ...ctx }: Ctx,
  input: { repoId: string; step: "secret" | "database" | "build"; expectedRevision: number },
): Promise<AppSetup> {
  if (process.env.MODEL_MODE === "live")
    throw new VelticError(
      "BAD_REQUEST",
      "Configure real secrets and data in the workspace; sample values are available only in mock mode.",
    );
  const row = await current(db, ctx, input.repoId, input.expectedRevision);
  const body = bodyOf(row);
  const stage = (row?.stage ?? "detected") as SetupStage;
  if (input.step === "secret") return save(db, ctx, input.repoId, row, stage, { ...body, secret: true });
  if (input.step === "database") return save(db, ctx, input.repoId, row, stage, { ...body, database: true });
  const profile = SETUP_PROFILES[body.profile];
  return save(db, ctx, input.repoId, row, "configured", {
    ...body,
    buildFixed: true,
    buildPatch: true,
    ...(body.error ? { web: profile.web, api: profile.api } : {}),
    error: null,
  });
}

/* Missing configuration stops here with nothing scheduled; otherwise the build check runs
   as a job and settles the stage. */
export async function runSetupChecks(
  { db, ...ctx }: Ctx,
  input: { repoId: string; expectedRevision: number },
): Promise<AppSetup> {
  const row = await current(db, ctx, input.repoId, input.expectedRevision);
  if (process.env.MODEL_MODE === "live")
    throw new VelticError(
      "BAD_REQUEST",
      "Save the setup, then start an app workspace to verify it. Run review checks on a published snapshot.",
    );
  const body = { ...bodyOf(row), enabled: true, enforce: true };
  const profile = SETUP_PROFILES[body.profile];
  if ((profile.needsSecret && !body.secret) || (profile.needsDatabase && !body.database))
    return save(db, ctx, input.repoId, row, "configured", body);
  const saved = await save(db, ctx, input.repoId, row, "checking", body);
  await schedule(db, {
    accountId: ctx.accountId,
    kind: SETUP_CHECK_JOB,
    payload: { repoId: input.repoId, ownerUserId: ctx.userId, revision: saved.revision },
    delayMs: CHECK_DELAY,
  });
  return saved;
}

const knownCommand = (command: string) => command.trim().startsWith("pnpm ");

export const setupCheckJob: JobHandler = async (db, { accountId, payload }) => {
  const ctx = { accountId, userId: String(payload.ownerUserId) };
  const row = await find(db, ctx, String(payload.repoId), true);
  if (!row || row.stage !== "checking" || row.revision !== payload.revision) return;
  const body = bodyOf(row);
  const commandsOk = knownCommand(body.web) && (!body.api || knownCommand(body.api));
  const error = commandsOk
    ? null
    : "Command not recognized by this demo. Try pnpm dev for the frontend and pnpm api for the API.";
  await save(db, ctx, String(payload.repoId), row, body.buildFixed && commandsOk ? "ready" : "failed", {
    ...body,
    error,
  });
};
