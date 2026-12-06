import * as board from "@veltic/board";
import {
  decryptSecret,
  encryptSecret,
  requireProjectMember,
  requireProjectRole,
  schedule,
  type Executor,
} from "@veltic/db";
import {
  integrationCredential,
  notFound,
  staleRevision,
  VelticError,
  type ExternalItem,
  type IntegrationCredential,
  type IntegrationProviderId,
  type IntegrationScope,
} from "@veltic/shared";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { afterRollback, type OpCtx } from "../../../op.ts";
import {
  credentialOf,
  firstProjectRepo,
  integrationCredentials,
  integrationExternalRefs,
  integrationInstalls,
  integrationOutboundCalls,
  manageInstall,
  memberInstall,
  projects,
  tasks,
  type CredentialRow,
  type InstallRow,
} from "../core.ts";
import { capability, fetchItem, identify, ProviderError, providerNames, search, type Credential } from "./clients.ts";
import { providerHttp, type ProviderHttp } from "./egress.ts";

/* Credential connections: a person-supplied API key, token or webhook URL, checked with
   a real request, then stored encrypted with VELTIC_SECRETS_KEY and bound to the install
   id and account. It is never returned or logged; the operation ledger keeps only the
   usual hash of the request. */

export const DELIVER_JOB = "integrations.deliver";

const http = (): ProviderHttp => providerHttp();

export type Connection = { install: InstallRow; credential: CredentialRow };

export const sealCredential = (install: { id: string; accountId: string }, credential: Credential) =>
  encryptSecret(JSON.stringify(credential), install);

export function openCredential(connection: Connection): Credential {
  const { install, credential } = connection;
  if (!credential.encrypted) throw new VelticError("BAD_REQUEST", "This connection has no saved credential.");
  const raw = decryptSecret({ ...credential.encrypted, id: install.id, accountId: install.accountId });
  return integrationCredential.parse(JSON.parse(raw));
}

export const webOrigin = () => (process.env.WEB_ORIGIN ?? "http://localhost:5180").replace(/\/$/, "");
export const taskLink = (projectId: string, taskId: string) => `${webOrigin()}/projects/${projectId}?task=${taskId}`;

const providerMessage = (error: unknown) =>
  error instanceof ProviderError
    ? error.message
    : `The provider could not be reached: ${error instanceof Error ? error.message.slice(0, 160) : "unknown error"}.`;

const badCredential = (error: unknown) => new VelticError("BAD_REQUEST", providerMessage(error));

/* Records an auth failure on the connection without bumping its revision, so a person
   editing it is not interrupted by a background check. */
export async function markFailing(db: Executor, connection: Connection, message: string) {
  const changed = await db
    .update(integrationInstalls)
    .set({ status: "failing", updatedAt: new Date() })
    .where(and(eq(integrationInstalls.id, connection.install.id), eq(integrationInstalls.status, "connected")))
    .returning({ id: integrationInstalls.id });
  if (changed.length)
    await db
      .update(integrationCredentials)
      .set({ checkedAt: new Date(), checkMessage: message.slice(0, 300), updatedAt: new Date() })
      .where(eq(integrationCredentials.installId, connection.install.id));
}

const connectedMessage = (provider: IntegrationProviderId, actor: string) =>
  actor ? `Connected as ${actor}.` : `${providerNames[provider]} accepted a test message.`;

/* The install's own unique workspace key: one credential connection per project,
   provider and owner. The provider's real workspace id lives on the credential row. */
const installKey = (projectId: string, ownerUserId: string | null) =>
  `credential:${projectId}:${ownerUserId ?? "project"}`;

const projectName = async (db: Executor, install: InstallRow) => {
  const [project] = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, install.projectId!));
  return project?.name ?? "this project";
};

export async function connectWithCredential(
  ctx: OpCtx,
  input: { projectId: string; scope: IntegrationScope; credential: IntegrationCredential },
): Promise<Connection> {
  const provider = input.credential.provider;
  if (input.scope === "project") await requireProjectRole(ctx.db, ctx, input.projectId, "admin");
  else await requireProjectMember(ctx.db, ctx, input.projectId);
  if (input.scope === "personal" && capability(provider) === "notify")
    throw new VelticError(
      "BAD_REQUEST",
      `${providerNames[provider]} posts project updates, so it connects for the whole project. Personal alerts live in Personal settings → Notifications.`,
    );
  const ownerUserId = input.scope === "personal" ? ctx.userId : null;
  const key = installKey(input.projectId, ownerUserId);
  await ctx.db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${key}:${provider}`}, 0))`);
  const [existing] = await ctx.db
    .select()
    .from(integrationInstalls)
    .where(
      and(
        eq(integrationInstalls.accountId, ctx.accountId),
        eq(integrationInstalls.provider, provider),
        eq(integrationInstalls.externalWorkspaceId, key),
      ),
    );
  if (existing && existing.status !== "disconnected")
    throw new VelticError(
      "BAD_REQUEST",
      `${providerNames[provider]} is already connected here. Replace its credential or disconnect it first.`,
    );
  const [project] = await ctx.db
    .select({ name: projects.name })
    .from(projects)
    .where(and(eq(projects.id, input.projectId), eq(projects.accountId, ctx.accountId)));
  if (!project) throw notFound("Project");
  let identity;
  try {
    identity = await identify(http(), input.credential, project.name);
  } catch (error) {
    throw badCredential(error);
  }
  const now = new Date();
  const fields = {
    externalWorkspaceName: identity.externalWorkspaceName.slice(0, 200),
    installedByUserId: ctx.userId,
    scopes: [capability(provider)],
    status: "connected",
  };
  const [install] = existing
    ? await ctx.db
        .update(integrationInstalls)
        .set({ ...fields, revision: existing.revision + 1, updatedAt: now })
        .where(eq(integrationInstalls.id, existing.id))
        .returning()
    : await ctx.db
        .insert(integrationInstalls)
        .values({
          accountId: ctx.accountId,
          projectId: input.projectId,
          provider,
          externalWorkspaceId: key,
          sample: false,
          tokenRef: "",
          ...fields,
        })
        .returning();
  const values = {
    externalWorkspaceId: identity.externalWorkspaceId.slice(0, 200),
    encrypted: sealCredential(install!, input.credential),
    hint: identity.hint.slice(0, 120),
    checkedAt: now,
    checkMessage: connectedMessage(provider, identity.actor),
    settings: capability(provider) === "notify" ? { notifySince: now.toISOString() } : {},
    updatedAt: now,
  };
  const [credential] = await ctx.db
    .insert(integrationCredentials)
    .values({
      installId: install!.id,
      accountId: ctx.accountId,
      projectId: input.projectId,
      provider,
      scope: input.scope,
      ownerUserId,
      ...values,
    })
    .onConflictDoUpdate({ target: integrationCredentials.installId, set: values })
    .returning();
  return { install: install!, credential: credential! };
}

async function loadConnection(ctx: OpCtx, installId: string, manage: boolean): Promise<Connection> {
  const install = manage ? await manageInstall(ctx, installId) : await memberInstall(ctx, installId);
  const credential = install.sample ? null : await credentialOf(ctx.db, install.id);
  if (!credential) throw new VelticError("BAD_REQUEST", "Sample workspaces have no credential.");
  return { install, credential };
}

async function saveCheck(
  db: Executor,
  current: Connection,
  install: Partial<InstallRow>,
  credential: Partial<CredentialRow>,
): Promise<Connection> {
  const now = new Date();
  const [savedInstall] = await db
    .update(integrationInstalls)
    .set({ ...install, revision: current.install.revision + 1, updatedAt: now })
    .where(eq(integrationInstalls.id, current.install.id))
    .returning();
  const [savedCredential] = await db
    .update(integrationCredentials)
    .set({ ...credential, updatedAt: now })
    .where(eq(integrationCredentials.installId, current.install.id))
    .returning();
  return { install: savedInstall!, credential: savedCredential! };
}

export async function rotateCredential(
  ctx: OpCtx,
  input: { installId: string; expectedRevision: number; credential: IntegrationCredential },
) {
  const current = await loadConnection(ctx, input.installId, true);
  const { install } = current;
  if (install.revision !== input.expectedRevision) throw staleRevision("This connection");
  if (install.status === "disconnected") throw new VelticError("BAD_REQUEST", "Connect this provider again instead.");
  if (input.credential.provider !== install.provider)
    throw new VelticError(
      "BAD_REQUEST",
      `Use a ${providerNames[install.provider as IntegrationProviderId]} credential.`,
    );
  let identity;
  try {
    identity = await identify(http(), input.credential, await projectName(ctx.db, install));
  } catch (error) {
    throw badCredential(error);
  }
  if (identity.externalWorkspaceId !== current.credential.externalWorkspaceId)
    throw new VelticError(
      "BAD_REQUEST",
      `That credential reaches ${identity.externalWorkspaceName}, not ${install.externalWorkspaceName}. Disconnect and connect again to switch workspaces.`,
    );
  return saveCheck(
    ctx.db,
    current,
    { status: "connected", externalWorkspaceName: identity.externalWorkspaceName.slice(0, 200) },
    {
      encrypted: sealCredential(install, input.credential),
      hint: identity.hint.slice(0, 120),
      checkedAt: new Date(),
      checkMessage: connectedMessage(install.provider as IntegrationProviderId, identity.actor),
    },
  );
}

export async function checkConnection(ctx: OpCtx, input: { installId: string; expectedRevision: number }) {
  const current = await loadConnection(ctx, input.installId, true);
  const { install } = current;
  if (install.revision !== input.expectedRevision) throw staleRevision("This connection");
  if (install.status === "disconnected") throw new VelticError("BAD_REQUEST", "This connection is disconnected.");
  let status = install.status;
  let message: string;
  try {
    const identity = await identify(http(), openCredential(current), await projectName(ctx.db, install));
    status = identity.externalWorkspaceId === current.credential.externalWorkspaceId ? "connected" : "failing";
    message =
      status === "connected"
        ? connectedMessage(install.provider as IntegrationProviderId, identity.actor)
        : `The credential now reaches ${identity.externalWorkspaceName}. Replace it.`;
  } catch (error) {
    if (error instanceof ProviderError && error.auth) status = "failing";
    message = providerMessage(error);
  }
  return saveCheck(ctx.db, current, { status }, { checkedAt: new Date(), checkMessage: message.slice(0, 300) });
}

/* Disconnecting erases the credential; imported tasks and their links stay on the board. */
export async function eraseConnection(db: Executor, install: InstallRow): Promise<Connection> {
  await db
    .update(integrationOutboundCalls)
    .set({ status: "cancelled" })
    .where(and(eq(integrationOutboundCalls.installId, install.id), eq(integrationOutboundCalls.status, "pending")));
  const current = await credentialOf(db, install.id);
  if (!current) throw notFound("Integration");
  return saveCheck(
    db,
    { install, credential: current },
    { status: "disconnected" },
    { encrypted: null, hint: "", checkMessage: "", settings: {} },
  );
}

export async function removeConnection(ctx: OpCtx, input: { installId: string; expectedRevision: number }) {
  const current = await loadConnection(ctx, input.installId, true);
  if (current.install.revision !== input.expectedRevision) throw staleRevision("This connection");
  return eraseConnection(ctx.db, current.install);
}

async function usable(ctx: OpCtx, installId: string) {
  const current = await loadConnection(ctx, installId, false);
  const { install } = current;
  if (capability(install.provider as IntegrationProviderId) !== "import")
    throw new VelticError("BAD_REQUEST", "This provider only receives project updates.");
  if (install.status === "failing")
    throw new VelticError("BAD_REQUEST", current.credential.checkMessage || "The saved credential was rejected.");
  if (install.status !== "connected") throw new VelticError("BAD_REQUEST", "This connection is disconnected.");
  return current;
}

const refKind = (provider: string) => (provider === "notion" ? "task_page" : "task_issue");

/* Board tasks already imported from these items, across this project's connections to
   the same provider workspace, so a personal and a project connection don't duplicate. */
async function importedTasks(db: Executor, { install, credential }: Connection, externalIds: string[]) {
  if (!externalIds.length) return new Map<string, { taskId: string; taskKey: string }>();
  const rows = await db
    .select({ externalId: integrationExternalRefs.externalId, taskId: tasks.id, taskKey: tasks.key })
    .from(integrationExternalRefs)
    .innerJoin(integrationCredentials, eq(integrationCredentials.installId, integrationExternalRefs.installId))
    .innerJoin(tasks, eq(tasks.id, integrationExternalRefs.taskId))
    .where(
      and(
        eq(integrationExternalRefs.accountId, install.accountId),
        eq(integrationExternalRefs.projectId, install.projectId!),
        eq(integrationExternalRefs.provider, install.provider),
        eq(integrationExternalRefs.kind, refKind(install.provider)),
        eq(integrationCredentials.externalWorkspaceId, credential.externalWorkspaceId),
        isNotNull(integrationExternalRefs.taskId),
        inArray(integrationExternalRefs.externalId, externalIds),
      ),
    );
  return new Map(rows.map((row) => [row.externalId, { taskId: row.taskId, taskKey: row.taskKey }]));
}

async function asProvider<T>(db: Executor, current: Connection, run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ProviderError && error.auth) await markFailing(db, current, error.message);
    throw badCredential(error);
  }
}

export async function searchItems(
  ctx: OpCtx,
  input: { installId: string; query: string; parentId?: string },
): Promise<ExternalItem[]> {
  const current = await usable(ctx, input.installId);
  const credential = openCredential(current);
  const items = await asProvider(ctx.db, current, () => search(http(), credential, input.query, input.parentId));
  const imported = await importedTasks(
    ctx.db,
    current,
    items.map((item) => item.externalId),
  );
  return items.map((item) => ({
    ...item,
    title: item.title.slice(0, 300),
    taskId: imported.get(item.externalId)?.taskId ?? null,
    taskKey: imported.get(item.externalId)?.taskKey ?? null,
  }));
}

const DESCRIPTION_MAX = 5000;
const describe = (provider: string, key: string, url: string, markdown: string) => {
  const footer = `\n\n---\nImported from ${providerNames[provider as IntegrationProviderId]}${key && provider !== "notion" ? ` ${key}` : ""}: ${url}`;
  const room = DESCRIPTION_MAX - footer.length;
  const body = markdown.trim();
  return (body.length > room ? `${body.slice(0, room - 1)}…` : body) + footer;
};

/* Imports run inside the mutation's transaction, so a provider's auth failure is recorded
   after the rollback rather than with it. */
const importFailure = (current: Connection, error: unknown) =>
  error instanceof ProviderError && error.auth
    ? afterRollback(badCredential(error), (db) => markFailing(db, current, error.message))
    : badCredential(error);

/* Serializes imports of one item into one project across connections to the same provider
   workspace, so concurrent imports can't both create a task for it. */
async function lockImports(db: Executor, { install, credential }: Connection, externalIds: string[]) {
  for (const externalId of [...new Set(externalIds)].sort()) {
    const key = `import:${install.projectId}:${install.provider}:${credential.externalWorkspaceId}:${externalId}`;
    await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  }
}

export async function importItems(ctx: OpCtx, input: { installId: string; externalIds: string[] }) {
  const current = await usable(ctx, input.installId);
  const { install } = current;
  const credential = openCredential(current);
  const ids = [...new Set(input.externalIds)];
  const existing = await importedTasks(ctx.db, current, ids);
  /* Every provider request happens before the board lock: a slow provider must not hold
     up other board changes in the project. */
  const fetched = new Map<string, Awaited<ReturnType<typeof fetchItem>>>();
  for (const externalId of ids) {
    if (existing.has(externalId)) continue;
    try {
      fetched.set(externalId, await fetchItem(http(), credential, externalId));
    } catch (error) {
      throw importFailure(current, error);
    }
  }
  const fetchedIds = [...fetched.values()].map((item) => item.externalId);
  await lockImports(ctx.db, current, fetchedIds);
  const imported = await importedTasks(ctx.db, current, fetchedIds);
  const repo = await firstProjectRepo(ctx.db, ctx.accountId, install.projectId!);
  const results: Array<{ externalId: string; taskId: string; taskKey: string; created: boolean }> = [];
  for (const externalId of ids) {
    const found = existing.get(externalId);
    if (found) {
      results.push({ externalId, ...found, created: false });
      continue;
    }
    const item = fetched.get(externalId)!;
    const again = imported.get(item.externalId);
    if (again) {
      results.push({ externalId, ...again, created: false });
      continue;
    }
    const task = await board.createTask(ctx, {
      projectId: install.projectId!,
      title: (item.title || `${providerNames[install.provider as IntegrationProviderId]} item`).slice(0, 100),
      description: describe(install.provider, item.key, item.url, item.markdown),
      repos: repo ? [repo.slug] : [],
      status: "todo",
      externalSource: providerNames[install.provider as IntegrationProviderId],
      externalId: (install.provider === "notion" ? item.externalId : item.key || item.externalId).slice(0, 100),
    });
    imported.set(item.externalId, { taskId: task.id, taskKey: task.key });
    await ctx.db
      .insert(integrationExternalRefs)
      .values({
        accountId: ctx.accountId,
        projectId: install.projectId!,
        installId: install.id,
        provider: install.provider,
        kind: refKind(install.provider),
        taskId: task.id,
        externalId: item.externalId,
        externalKey: (item.key === "Page" ? item.title : item.key).slice(0, 200),
        externalUrl: item.url.slice(0, 2000),
        data: { importedByUserId: ctx.userId },
      })
      .onConflictDoUpdate({
        target: [integrationExternalRefs.installId, integrationExternalRefs.kind, integrationExternalRefs.externalId],
        set: { taskId: task.id, updatedAt: new Date() },
      });
    if (install.provider !== "notion") {
      const [row] = await ctx.db
        .insert(integrationOutboundCalls)
        .values({
          accountId: ctx.accountId,
          installId: install.id,
          provider: install.provider,
          method: install.provider === "linear" ? "attachmentLinkURL" : "remotelink",
          taskId: task.id,
          dedupeKey: `link:${task.id}`,
          payload: {
            kind: "link_back",
            externalId: item.externalId,
            key: item.key,
            url: taskLink(install.projectId!, task.id),
            title: `Veltic ${task.key}: ${task.title}`.slice(0, 200),
          },
          status: "pending",
        })
        .onConflictDoNothing()
        .returning({ id: integrationOutboundCalls.id });
      if (row) await schedule(ctx.db, { accountId: ctx.accountId, kind: DELIVER_JOB, payload: { outboundId: row.id } });
    }
    results.push({ externalId, taskId: task.id, taskKey: task.key, created: true });
  }
  return results;
}
