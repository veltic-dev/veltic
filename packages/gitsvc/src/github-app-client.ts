import { decryptSecret, encryptSecret, schema, type Executor } from "@veltic/db";
import { VelticError } from "@veltic/shared";
import { createHash, createSign } from "node:crypto";
import { eq } from "drizzle-orm";

export interface GithubAppConfiguration {
  appId: string;
  slug: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  privateKey: string;
}
const CONFIG_ID = "default";
const CONFIG_BINDING = { id: CONFIG_ID, accountId: "veltic-instance-github-app" };
export const githubApiOrigin = () => (process.env.GITHUB_API_ORIGIN ?? "https://api.github.com").replace(/\/$/, "");
export const githubWebOrigin = () => (process.env.GITHUB_WEB_ORIGIN ?? "https://github.com").replace(/\/$/, "");

export async function loadGithubAppConfiguration(db: Executor): Promise<GithubAppConfiguration | null> {
  const env = process.env;
  if (
    env.GITHUB_APP_ID &&
    env.GITHUB_APP_SLUG &&
    env.GITHUB_APP_CLIENT_ID &&
    env.GITHUB_APP_CLIENT_SECRET &&
    env.GITHUB_APP_WEBHOOK_SECRET &&
    env.GITHUB_APP_PRIVATE_KEY
  )
    return {
      appId: env.GITHUB_APP_ID,
      slug: env.GITHUB_APP_SLUG,
      clientId: env.GITHUB_APP_CLIENT_ID,
      clientSecret: env.GITHUB_APP_CLIENT_SECRET,
      webhookSecret: env.GITHUB_APP_WEBHOOK_SECRET,
      privateKey: env.GITHUB_APP_PRIVATE_KEY,
    };
  const [stored] = await db.select().from(schema.githubAppConfig).where(eq(schema.githubAppConfig.id, CONFIG_ID));
  const base = stored
    ? (JSON.parse(decryptSecret({ ...stored, accountId: CONFIG_BINDING.accountId })) as GithubAppConfiguration)
    : null;
  const config = {
    appId: env.GITHUB_APP_ID || base?.appId,
    slug: env.GITHUB_APP_SLUG || base?.slug,
    clientId: env.GITHUB_APP_CLIENT_ID || base?.clientId,
    clientSecret: env.GITHUB_APP_CLIENT_SECRET || base?.clientSecret,
    webhookSecret: env.GITHUB_APP_WEBHOOK_SECRET || base?.webhookSecret,
    privateKey: env.GITHUB_APP_PRIVATE_KEY || base?.privateKey,
  };
  if (Object.values(config).every((value) => !value)) return null;
  if (Object.values(config).some((value) => typeof value !== "string" || !value))
    throw new VelticError(
      "BAD_REQUEST",
      "GitHub App configuration is incomplete. Ask the instance operator to complete setup.",
    );
  return config as GithubAppConfiguration;
}

export async function storeGithubAppConfiguration(db: Executor, config: GithubAppConfiguration) {
  const encrypted = encryptSecret(JSON.stringify(config), CONFIG_BINDING);
  await db
    .insert(schema.githubAppConfig)
    .values({ id: CONFIG_ID, ...encrypted })
    .onConflictDoUpdate({
      target: schema.githubAppConfig.id,
      set: { ...encrypted, updatedAt: new Date() },
    });
  clearGithubInstallationTokens();
}

export function githubAppJwt(config: Pick<GithubAppConfiguration, "appId" | "privateKey">, now = Date.now()) {
  const seconds = Math.floor(now / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: config.appId })).toString(
    "base64url",
  );
  const input = `${header}.${payload}`;
  try {
    const signer = createSign("RSA-SHA256");
    signer.update(input);
    return `${input}.${signer.sign(config.privateKey, "base64url")}`;
  } catch {
    throw new VelticError(
      "BAD_REQUEST",
      "The GitHub App signing key is invalid. Ask the instance operator to check setup.",
    );
  }
}

/* Upstream response bodies, authorization headers and network errors can contain tokens.
   Keep errors generic before they reach durable jobs, request logs or API responses. */
export async function githubRequest<T>(
  pathname: string,
  options: { token?: string; body?: unknown; web?: boolean; method?: "GET" | "POST" | "PATCH" | "DELETE" } = {},
): Promise<T> {
  try {
    const response = await fetch(`${options.web ? githubWebOrigin() : githubApiOrigin()}${pathname}`, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers: {
        accept: "application/json",
        "x-github-api-version": "2022-11-28",
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    });
    if (!response.ok) throw new Error("GitHub request failed");
    return (response.status === 204 ? undefined : await response.json()) as T;
  } catch {
    throw new VelticError(
      "BAD_REQUEST",
      "GitHub could not complete this request. Check the app installation and try again.",
    );
  }
}

interface TokenEntry {
  token: string;
  expiresAt: number;
}
const installationTokens = new Map<string, TokenEntry>();
const pendingTokens = new Map<string, Promise<string>>();
export function clearGithubInstallationTokens(installationId?: string) {
  for (const key of installationTokens.keys())
    if (!installationId || key.split(":")[1] === installationId) installationTokens.delete(key);
}
export async function githubInstallationToken(
  config: GithubAppConfiguration,
  installationId: string,
  scope: { repositoryId?: string; access?: "read" | "write"; pullRequests?: boolean } = {},
  now = Date.now(),
): Promise<string> {
  if (!/^[1-9]\d*$/.test(installationId) || !Number.isSafeInteger(Number(installationId)))
    throw new VelticError("BAD_REQUEST", "The GitHub installation identifier is invalid.");
  if (
    scope.repositoryId &&
    (!/^[1-9]\d*$/.test(scope.repositoryId) || !Number.isSafeInteger(Number(scope.repositoryId)))
  )
    throw new VelticError("BAD_REQUEST", "The GitHub repository identifier is invalid.");
  if (scope.access && !scope.repositoryId)
    throw new VelticError("BAD_REQUEST", "GitHub content access requires a repository scope.");
  const identity = createHash("sha256").update(config.appId).update(config.privateKey).digest("hex");
  const key = `${identity}:${installationId}:${scope.repositoryId ?? "list"}:${scope.access ?? "metadata"}:${scope.pullRequests ? "prs" : "git"}`;
  const cached = installationTokens.get(key);
  if (cached && cached.expiresAt - 180_000 > now) return cached.token;
  const pending = pendingTokens.get(key);
  if (pending) return pending;
  const request = (async () => {
    const permissions = {
      metadata: "read",
      ...(scope.access ? { contents: scope.access } : {}),
      ...(scope.pullRequests ? { pull_requests: "write" } : {}),
    };
    const response = await githubRequest<{ token: string; expires_at: string }>(
      `/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
      {
        token: githubAppJwt(config, now),
        body: { permissions, ...(scope.repositoryId ? { repository_ids: [Number(scope.repositoryId)] } : {}) },
      },
    );
    const expiresAt = Date.parse(response.expires_at);
    if (!response.token || !Number.isFinite(expiresAt) || expiresAt <= now)
      throw new VelticError("BAD_REQUEST", "GitHub returned an invalid installation credential.");
    installationTokens.set(key, { token: response.token, expiresAt });
    return response.token;
  })();
  pendingTokens.set(key, request);
  try {
    return await request;
  } finally {
    pendingTokens.delete(key);
  }
}

export interface GithubInstallationResponse {
  id: number;
  app_id?: number;
  account: { login: string; type: string };
  repository_selection: "all" | "selected";
  suspended_at?: string | null;
}
export interface GithubRepositoryResponse {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string };
  private: boolean;
  default_branch: string;
}
export async function githubUserInstallations(token: string) {
  const result: GithubInstallationResponse[] = [];
  for (let page = 1; page <= 1000; page++) {
    const response = await githubRequest<{ installations: GithubInstallationResponse[]; total_count?: number }>(
      `/user/installations?per_page=100&page=${page}`,
      { token },
    );
    if (!Array.isArray(response.installations))
      throw new VelticError("BAD_REQUEST", "GitHub did not return the accessible installations.");
    if (
      response.installations.some(
        (installation) =>
          !Number.isSafeInteger(installation.id) || installation.id <= 0 || !installation.account?.login,
      )
    )
      throw new VelticError("BAD_REQUEST", "GitHub returned an invalid installation list.");
    result.push(...response.installations);
    if (
      response.installations.length < 100 ||
      (response.total_count !== undefined && result.length >= response.total_count)
    )
      return result;
  }
  throw new VelticError("BAD_REQUEST", "The GitHub installation list is too large. Try again with a narrower account.");
}
export async function githubInstallationRepositories(config: GithubAppConfiguration, installationId: string) {
  const token = await githubInstallationToken(config, installationId);
  const result: GithubRepositoryResponse[] = [];
  for (let page = 1; page <= 1000; page++) {
    const response = await githubRequest<{ repositories: GithubRepositoryResponse[]; total_count?: number }>(
      `/installation/repositories?per_page=100&page=${page}`,
      { token },
    );
    if (!Array.isArray(response.repositories))
      throw new VelticError("BAD_REQUEST", "GitHub did not return the selected repositories.");
    if (
      response.repositories.some(
        (repo) => !Number.isSafeInteger(repo.id) || repo.id <= 0 || !repo.full_name || !repo.owner?.login,
      )
    )
      throw new VelticError("BAD_REQUEST", "GitHub returned an invalid repository list.");
    result.push(...response.repositories);
    if (
      response.repositories.length < 100 ||
      (response.total_count !== undefined && result.length >= response.total_count)
    )
      return result;
  }
  throw new VelticError("BAD_REQUEST", "The GitHub repository list is too large. Choose fewer repositories on GitHub.");
}
