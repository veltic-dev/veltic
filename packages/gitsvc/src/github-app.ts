import { requireOrgRole, schema, type Db, type Executor } from "@veltic/db";
import {
  VelticError,
  notFound,
  staleRevision,
  type AuthContext,
  type GithubAppInstallation,
  type GithubAppRepository,
} from "@veltic/shared";
import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  clearGithubInstallationTokens,
  githubInstallationRepositories as fetchRepositories,
  githubInstallationToken,
  githubRequest,
  githubUserInstallations,
  githubWebOrigin,
  loadGithubAppConfiguration,
  storeGithubAppConfiguration,
  type GithubAppConfiguration,
  type GithubRepositoryResponse,
} from "./github-app-client.ts";
import type { GithubGitCredential } from "./live.ts";

type Ctx = AuthContext & { db: Executor };
type CallbackCtx = AuthContext & { db: Db };
type InstallationRow = typeof schema.githubInstallations.$inferSelect;
const { githubAppStates, githubInstallations, githubInstallationRepositories, repositories } = schema;
const hashState = (state: string) => createHash("sha256").update(state).digest("hex");
const memberRoles = ["owner", "admin", "billing", "member", "viewer"] as const;
const manageRoles = ["owner", "admin"] as const;

export async function isGithubAppOperator({ db, userId }: Ctx) {
  // The first self-hosted owner can configure the instance without an email allowlist.
  const [instance] = await db
    .select({ ownerUserId: schema.instanceSettings.ownerUserId })
    .from(schema.instanceSettings)
    .where(eq(schema.instanceSettings.id, "instance"));
  if (instance?.ownerUserId === userId) return true;
  const [user] = await db.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, userId));
  const operators = (process.env.VELTIC_OPERATOR_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
  return !!user && operators.includes(user.email.toLowerCase());
}
export async function authorizeGithubApp(ctx: Ctx, name: string) {
  await requireOrgRole(
    ctx.db,
    ctx,
    name === "githubApp.beginConnect" || name === "githubApp.disconnect" ? manageRoles : memberRoles,
  );
  if (name === "githubApp.beginSetup" && !(await isGithubAppOperator(ctx))) throw notFound("GitHub App setup");
}
const manageUrl = (row: InstallationRow) =>
  row.accountType === "Organization"
    ? `${githubWebOrigin()}/organizations/${encodeURIComponent(row.githubAccount)}/settings/installations/${row.installationId}`
    : `${githubWebOrigin()}/settings/installations/${row.installationId}`;
const installationView = (row: InstallationRow): GithubAppInstallation => ({
  id: row.id,
  installationId: row.installationId,
  githubAccount: row.githubAccount,
  accountType: row.accountType,
  repositorySelection: row.repositorySelection,
  status: row.status,
  manageUrl: manageUrl(row),
  revision: row.revision,
});
const requireConfiguration = async (db: Executor) => {
  const config = await loadGithubAppConfiguration(db);
  if (!config) throw new VelticError("BAD_REQUEST", "Ask the instance operator to set up the Veltic GitHub App first.");
  return config;
};
async function newState(ctx: Ctx, purpose: "manifest" | "installation") {
  if (!ctx.sessionId) throw notFound("Session");
  const state = randomBytes(32).toString("base64url");
  await ctx.db.insert(githubAppStates).values({
    accountId: ctx.accountId,
    ownerUserId: ctx.userId,
    sessionId: ctx.sessionId,
    stateHash: hashState(state),
    purpose,
    expiresAt: new Date(Date.now() + 10 * 60_000),
  });
  return state;
}
async function stateRow(ctx: Ctx, state: string, purpose: "manifest" | "installation", consume = false) {
  if (!ctx.sessionId || !/^[\w-]{43}$/.test(state)) throw notFound("GitHub connection request");
  const where = and(
    eq(githubAppStates.accountId, ctx.accountId),
    eq(githubAppStates.ownerUserId, ctx.userId),
    eq(githubAppStates.sessionId, ctx.sessionId),
    eq(githubAppStates.stateHash, hashState(state)),
    eq(githubAppStates.purpose, purpose),
    isNull(githubAppStates.consumedAt),
    gt(githubAppStates.expiresAt, new Date()),
  );
  const [row] = consume
    ? await ctx.db.update(githubAppStates).set({ consumedAt: new Date() }).where(where).returning()
    : await ctx.db.select().from(githubAppStates).where(where);
  if (!row) throw notFound("GitHub connection request");
  return row;
}

export async function getGithubApp(ctx: Ctx) {
  await authorizeGithubApp(ctx, "githubApp.get");
  const config = await loadGithubAppConfiguration(ctx.db);
  const membership = await requireOrgRole(ctx.db, ctx, memberRoles);
  const installs = await ctx.db
    .select()
    .from(githubInstallations)
    .where(and(eq(githubInstallations.accountId, ctx.accountId), ne(githubInstallations.status, "disconnected")));
  return {
    appAvailable: !!config,
    isOperator: await isGithubAppOperator(ctx),
    canManage: manageRoles.some((role) => role === membership.role),
    appSlug: config?.slug ?? null,
    installations: installs.map(installationView),
  };
}
export async function beginGithubAppSetup(
  ctx: Ctx,
  input: { accountType: "organization" | "personal"; githubOrganization?: string },
  { origin }: { origin: string },
) {
  await authorizeGithubApp(ctx, "githubApp.beginSetup");
  if (await loadGithubAppConfiguration(ctx.db))
    throw new VelticError("BAD_REQUEST", "The Veltic GitHub App is already configured.");
  if (input.accountType === "organization" && !input.githubOrganization?.match(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/))
    throw new VelticError("BAD_REQUEST", "Enter the GitHub organization that will own the app.");
  const state = await newState(ctx, "manifest");
  const publicOrigin = new URL(origin).origin;
  const manifest = JSON.stringify({
    name: `Veltic (${new URL(publicOrigin).host})`,
    url: publicOrigin,
    hook_attributes: { url: `${publicOrigin}/github/webhook`, active: true },
    redirect_url: `${publicOrigin}/github/manifest/callback`,
    setup_url: `${publicOrigin}/github/setup`,
    callback_urls: [`${publicOrigin}/github/callback`],
    request_oauth_on_install: true,
    public: false,
    default_permissions: {
      contents: "write",
      metadata: "read",
      pull_requests: "write",
      issues: "read",
      checks: "write",
      statuses: "read",
    },
    // GitHub Apps receive installation lifecycle events automatically.
    default_events: [
      "push",
      "pull_request",
      "check_suite",
      "check_run",
      "issues",
      "pull_request_review",
      "pull_request_review_comment",
    ],
  });
  const pathname =
    input.accountType === "organization"
      ? `/organizations/${input.githubOrganization}/settings/apps/new`
      : "/settings/apps/new";
  return { url: `${githubWebOrigin()}${pathname}?state=${state}`, manifest, state };
}
export async function completeGithubAppManifest(root: CallbackCtx, input: { state: string; code: string }) {
  await authorizeGithubApp(root, "githubApp.beginSetup");
  await stateRow(root, input.state, "manifest", true);
  return root.db.transaction(async (db) => {
    const ctx = { ...root, db };
    await ctx.db.execute(sql`select pg_advisory_xact_lock(hashtextextended('github-app-configuration', 0))`);
    if (await loadGithubAppConfiguration(ctx.db))
      throw new VelticError("BAD_REQUEST", "The Veltic GitHub App is already configured.");
    const response = await githubRequest<{
      id: number;
      slug: string;
      client_id: string;
      client_secret: string;
      webhook_secret: string;
      pem: string;
    }>(`/app-manifests/${encodeURIComponent(input.code)}/conversions`, { body: {} });
    if (
      !response.id ||
      !response.slug ||
      !response.client_id ||
      !response.client_secret ||
      !response.webhook_secret ||
      !response.pem
    )
      throw new VelticError("BAD_REQUEST", "GitHub did not return a complete app configuration.");
    await storeGithubAppConfiguration(ctx.db, {
      appId: String(response.id),
      slug: response.slug,
      clientId: response.client_id,
      clientSecret: response.client_secret,
      webhookSecret: response.webhook_secret,
      privateKey: response.pem,
    });
    return { configured: true };
  });
}
export async function beginGithubAppConnect(ctx: Ctx, { origin: _origin }: { origin: string }) {
  await authorizeGithubApp(ctx, "githubApp.beginConnect");
  const config = await requireConfiguration(ctx.db);
  const state = await newState(ctx, "installation");
  return { url: `${githubWebOrigin()}/apps/${encodeURIComponent(config.slug)}/installations/new?state=${state}` };
}
export async function continueGithubAppAuthorization(
  ctx: Ctx,
  input: { state: string; installationId?: string; origin: string },
) {
  await authorizeGithubApp(ctx, "githubApp.beginConnect");
  const state = await stateRow(ctx, input.state, "installation");
  if (input.installationId && !/^\d+$/.test(input.installationId)) throw notFound("GitHub installation");
  if (input.installationId)
    await ctx.db
      .update(githubAppStates)
      .set({ installationId: input.installationId })
      .where(eq(githubAppStates.id, state.id));
  const config = await requireConfiguration(ctx.db);
  const query = new URLSearchParams({
    client_id: config.clientId,
    state: input.state,
    redirect_uri: `${new URL(input.origin).origin}/github/callback`,
  });
  return { url: `${githubWebOrigin()}/login/oauth/authorize?${query}` };
}
export async function completeGithubAppInstallation(
  root: CallbackCtx,
  input: { state: string; code: string; installationId?: string },
) {
  await authorizeGithubApp(root, "githubApp.beginConnect");
  const state = await stateRow(root, input.state, "installation", true);
  return root.db.transaction(async (db) => {
    const ctx = { ...root, db };
    const config = await requireConfiguration(ctx.db);
    const oauth = await githubRequest<{ access_token?: string }>("/login/oauth/access_token", {
      web: true,
      body: { client_id: config.clientId, client_secret: config.clientSecret, code: input.code },
    });
    if (!oauth.access_token) throw new VelticError("BAD_REQUEST", "GitHub authorization failed. Connect GitHub again.");
    const accessible = (await githubUserInstallations(oauth.access_token)).filter(
      (installation) => installation.app_id === undefined || String(installation.app_id) === config.appId,
    );
    const installationId = input.installationId ?? state.installationId;
    const installation = installationId
      ? accessible.find((item) => String(item.id) === installationId)
      : accessible.length === 1
        ? accessible[0]
        : undefined;
    if (!installation)
      throw new VelticError(
        "BAD_REQUEST",
        "Your GitHub account cannot verify this installation. Connect GitHub again and choose an accessible installation.",
      );
    await ctx.db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${String(installation.id)}::text || ':github-installation', 0))`,
    );
    const [existing] = await ctx.db
      .select()
      .from(githubInstallations)
      .where(eq(githubInstallations.installationId, String(installation.id)));
    if (existing && existing.accountId !== ctx.accountId && existing.status !== "disconnected")
      throw new VelticError(
        "BAD_REQUEST",
        "This GitHub installation is already connected to another Veltic organization.",
      );
    const values = {
      accountId: ctx.accountId,
      installationId: String(installation.id),
      githubAccount: installation.account.login,
      accountType: installation.account.type,
      repositorySelection: installation.repository_selection,
      status: installation.suspended_at ? ("suspended" as const) : ("connected" as const),
      installedByUserId: ctx.userId,
    };
    /* A disconnected row may be transferred after its old repository grants are removed. */
    if (existing && existing.accountId !== ctx.accountId)
      await ctx.db
        .delete(githubInstallationRepositories)
        .where(eq(githubInstallationRepositories.installationId, existing.id));
    const [linked] = existing
      ? await ctx.db
          .update(githubInstallations)
          .set({ ...values, revision: existing.revision + 1, updatedAt: new Date() })
          .where(eq(githubInstallations.id, existing.id))
          .returning()
      : await ctx.db.insert(githubInstallations).values(values).returning();
    if (!linked) throw notFound("GitHub installation");
    clearGithubInstallationTokens(linked.installationId);
    return installationView(linked);
  });
}

export async function markGithubRepositoriesUnavailable(
  db: Executor,
  installation: InstallationRow,
  fullNames?: string[],
  reason = "GitHub connection is unavailable. Choose repositories on GitHub or reconnect the installation.",
  repositoryIds?: string[],
) {
  const rows = await db
    .select()
    .from(repositories)
    .where(
      and(
        eq(repositories.accountId, installation.accountId),
        sql`${repositories.settings}->'githubApp'->>'installationId' = ${installation.installationId}`,
      ),
    )
    .for("update");
  for (const row of rows) {
    const settings = row.settings as Record<string, unknown>;
    const binding = settings.githubApp as { installationId?: string; repositoryId?: string } | undefined;
    if (
      binding?.installationId !== installation.installationId ||
      (fullNames &&
        !fullNames.some((name) => name.toLowerCase() === (row.github ?? "").toLowerCase()) &&
        !repositoryIds?.includes(binding.repositoryId ?? ""))
    )
      continue;
    await db
      .update(repositories)
      .set({
        settings: { ...settings, githubConnectionUnavailable: true, syncError: reason },
        revision: row.revision + 1,
        updatedAt: new Date(),
        ...(row.sync === "syncing" ? { sync: row.ahead ? "ahead" : "synced" } : {}),
      })
      .where(eq(repositories.id, row.id));
  }
}
export async function disconnectGithubApp(ctx: Ctx, input: { installationId: string; expectedRevision: number }) {
  await authorizeGithubApp(ctx, "githubApp.disconnect");
  const [row] = await ctx.db
    .select()
    .from(githubInstallations)
    .where(and(eq(githubInstallations.id, input.installationId), eq(githubInstallations.accountId, ctx.accountId)))
    .for("update");
  if (!row) throw notFound("GitHub installation");
  if (row.revision !== input.expectedRevision) throw staleRevision("This GitHub installation");
  const [updated] = await ctx.db
    .update(githubInstallations)
    .set({ status: "disconnected", revision: row.revision + 1, updatedAt: new Date() })
    .where(eq(githubInstallations.id, row.id))
    .returning();
  await markGithubRepositoriesUnavailable(ctx.db, row);
  clearGithubInstallationTokens(row.installationId);
  return installationView(updated!);
}
async function refreshRepositories(executor: Executor, config: GithubAppConfiguration, installation: InstallationRow) {
  const list = await fetchRepositories(config, installation.installationId);
  return executor.transaction(async (db) => {
    const previous = await db
      .select()
      .from(githubInstallationRepositories)
      .where(
        and(
          eq(githubInstallationRepositories.accountId, installation.accountId),
          eq(githubInstallationRepositories.installationId, installation.id),
          eq(githubInstallationRepositories.available, true),
        ),
      );
    const currentIds = new Set(list.map((repo) => String(repo.id)));
    const removed = previous.filter((repo) => !currentIds.has(repo.githubRepositoryId));
    if (removed.length)
      await markGithubRepositoriesUnavailable(
        db,
        installation,
        removed.map((repo) => repo.fullName),
        undefined,
        removed.map((repo) => repo.githubRepositoryId),
      );
    await db
      .update(githubInstallationRepositories)
      .set({ available: false, updatedAt: new Date() })
      .where(
        and(
          eq(githubInstallationRepositories.accountId, installation.accountId),
          eq(githubInstallationRepositories.installationId, installation.id),
        ),
      );
    for (const repo of list) {
      const values = {
        accountId: installation.accountId,
        installationId: installation.id,
        githubRepositoryId: String(repo.id),
        fullName: repo.full_name,
        name: repo.name,
        owner: repo.owner.login,
        private: repo.private,
        defaultBranch: repo.default_branch || "main",
        available: true,
        updatedAt: new Date(),
      };
      await db
        .insert(githubInstallationRepositories)
        .values(values)
        .onConflictDoUpdate({
          target: [githubInstallationRepositories.installationId, githubInstallationRepositories.githubRepositoryId],
          set: values,
        });
    }
    return list;
  });
}
const repositoryView = (repo: GithubRepositoryResponse, installation: InstallationRow): GithubAppRepository => ({
  id: repo.id,
  installationId: installation.installationId,
  fullName: repo.full_name,
  name: repo.name,
  owner: repo.owner.login,
  private: repo.private,
  defaultBranch: repo.default_branch || "main",
});
export async function listGithubAppRepositories(ctx: Ctx, input: { search?: string } = {}) {
  await authorizeGithubApp(ctx, "githubApp.repositories");
  const installs = await ctx.db
    .select()
    .from(githubInstallations)
    .where(and(eq(githubInstallations.accountId, ctx.accountId), ne(githubInstallations.status, "disconnected")));
  if (!installs.length) return { connected: false, repositories: [], manageUrls: [] };
  const config = await requireConfiguration(ctx.db);
  const result: GithubAppRepository[] = [];
  for (const installation of installs) {
    if (installation.status !== "connected") continue;
    const list = await refreshRepositories(ctx.db, config, installation);
    result.push(...list.map((repo) => repositoryView(repo, installation)));
  }
  const search = input.search?.trim().toLowerCase() ?? "";
  return {
    connected: true,
    repositories: result
      .filter((repo) => repo.fullName.toLowerCase().includes(search))
      .sort((a, b) => a.fullName.localeCompare(b.fullName)),
    manageUrls: installs.map((row) => ({ githubAccount: row.githubAccount, url: manageUrl(row) })),
  };
}

async function operatorCredential(db: Executor, accountId: string): Promise<GithubGitCredential> {
  const [account] = await db
    .select({ ownerUserId: schema.accounts.ownerUserId })
    .from(schema.accounts)
    .where(eq(schema.accounts.id, accountId));
  if (!account || !(await isGithubAppOperator({ db, accountId, userId: account.ownerUserId })))
    throw new VelticError("BAD_REQUEST", "Link your organization's GitHub App to import or sync repositories.");
  let token = process.env.GH_TOKEN;
  if (!token) {
    try {
      token = (
        await promisify(execFile)("gh", ["auth", "token", "--hostname", "github.com"], {
          timeout: 10_000,
          maxBuffer: 16_384,
        })
      ).stdout.trim();
    } catch {
      throw new VelticError(
        "BAD_REQUEST",
        "Link your organization's GitHub App or configure the instance operator's GitHub login.",
      );
    }
  }
  if (!token)
    throw new VelticError("BAD_REQUEST", "Link your organization's GitHub App to import or sync repositories.");
  return { token, operatorFallback: true, installationId: "", githubRepositoryId: "" };
}

export async function resolveGithubRepositoryCredential(
  db: Executor,
  accountId: string,
  remote: string,
  access: "read" | "write" = "read",
  binding?: { installationId: string; repositoryId?: string },
  pullRequests = false,
): Promise<GithubGitCredential | undefined> {
  const installs = await db.select().from(githubInstallations).where(eq(githubInstallations.accountId, accountId));
  const candidates = binding
    ? installs.filter((row) => row.installationId === binding.installationId)
    : installs.filter((row) => row.status !== "disconnected");
  if (!installs.length && !binding && !pullRequests) return operatorCredential(db, accountId);
  const config = await requireConfiguration(db);
  for (const installation of candidates) {
    if (installation.status !== "connected") continue;
    const list = await refreshRepositories(db, config, installation);
    const repo = list.find(
      (row) =>
        row.full_name.toLowerCase() === remote.toLowerCase() &&
        (!binding?.repositoryId || String(row.id) === binding.repositoryId),
    );
    if (!repo) continue;
    const token = await githubInstallationToken(config, installation.installationId, {
      repositoryId: String(repo.id),
      access,
      pullRequests,
    });
    return {
      token,
      installationId: installation.installationId,
      githubRepositoryId: String(repo.id),
      gitOrigin: githubWebOrigin(),
      defaultBranch: repo.default_branch,
    };
  }
  throw new VelticError(
    "BAD_REQUEST",
    "This repository is unavailable through the organization's GitHub installation. Choose repositories on GitHub or reconnect the installation.",
  );
}

export * from "./github-app-client.ts";
