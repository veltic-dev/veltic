import { runDueJobs, schema } from "@veltic/db";
import { SEED_USERS } from "@veltic/db/seed";
import { resolveGithubRepositoryCredential } from "@veltic/gitsvc";
import { and, eq } from "drizzle-orm";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Writable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/env.ts";
import { jobHandlers } from "../src/jobs.ts";
import { cloneDatabase } from "./database.ts";
import { key, signIn, trpc, v1, WEB, type Session } from "./helpers.ts";

const webhookSecret = "fake-github-webhook-secret";
const clientSecret = "fake-github-client-secret";
const userToken = "fake-github-user-token";
const installationToken = "fake-github-installation-token";
const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();
const installation = {
  id: 101,
  account: { login: "chosen-organization", type: "Organization" },
  repository_selection: "selected",
  suspended_at: null as string | null,
  html_url: "https://github.com/organizations/chosen-organization/settings/installations/101",
};
const repository = (id: number) => ({
  id,
  name: `repository-${id}`,
  full_name: `chosen-organization/repository-${id}`,
  owner: { login: "chosen-organization" },
  private: true,
  default_branch: "main",
});
let accessibleInstallations = [installation];
let app: Awaited<ReturnType<typeof buildApp>>;
let database: Awaited<ReturnType<typeof cloneDatabase>>;
let pawel: Session, sarah: Session, guest: Session, olga: Session;
let accountId: string, userId: string;
let boundRepositoryId: string;
let fakeOrigin: string;
const requests: Array<{ method: string; path: string; authorization?: string; body: Record<string, unknown> }> = [];
const logs: string[] = [];
const fake = createServer(async (request, response) => {
  const url = new URL(request.url!, "http://github.test");
  let body = "";
  for await (const chunk of request) body += String(chunk);
  let parsed: Record<string, unknown> = {};
  if (body) {
    try {
      parsed = JSON.parse(body) as Record<string, unknown>;
    } catch {
      parsed = Object.fromEntries(new URLSearchParams(body));
    }
  }
  requests.push({
    method: request.method!,
    path: url.pathname + url.search,
    authorization: request.headers.authorization,
    body: parsed,
  });
  response.setHeader("content-type", "application/json");
  if (url.pathname === "/app-manifests/rejected-manifest-code/conversions") {
    response.statusCode = 502;
    response.end(JSON.stringify({ message: "Manifest conversion failed" }));
    return;
  }
  if (/^\/app-manifests\/[^/]+\/conversions$/.test(url.pathname)) {
    response.end(
      JSON.stringify({
        id: 77,
        slug: "veltic-test",
        client_id: "fake-client-id",
        client_secret: clientSecret,
        webhook_secret: webhookSecret,
        pem: privateKey,
      }),
    );
    return;
  }
  if (url.pathname === "/login/oauth/access_token") {
    response.end(JSON.stringify({ access_token: userToken, token_type: "bearer" }));
    return;
  }
  if (url.pathname === "/user/installations") {
    response.end(
      JSON.stringify({ total_count: accessibleInstallations.length, installations: accessibleInstallations }),
    );
    return;
  }
  if (url.pathname === "/app/installations/101") {
    response.end(JSON.stringify(installation));
    return;
  }
  if (/^\/app\/installations\/101\/access_tokens$/.test(url.pathname)) {
    response.end(
      JSON.stringify({ token: installationToken, expires_at: new Date(Date.now() + 3600_000).toISOString() }),
    );
    return;
  }
  if (url.pathname === "/installation/repositories") {
    const page = Number(url.searchParams.get("page") ?? "1");
    const repositories = page === 1 ? Array.from({ length: 100 }, (_, i) => repository(i + 1)) : [repository(101)];
    if (page === 1)
      response.setHeader("link", `<${fakeOrigin}/installation/repositories?per_page=100&page=2>; rel="next"`);
    response.end(JSON.stringify({ total_count: 101, repositories }));
    return;
  }
  response.statusCode = 404;
  response.end(JSON.stringify({ message: "Not found" }));
});

const q = (session: Session | null, name: string, input: object = {}) => trpc(app, session, "query", name, input);
const m = (session: Session | null, name: string, input: object = {}) =>
  trpc(app, session, "mutation", name, { ...input, idempotencyKey: key() });
const beginConnect = async (session = pawel) => {
  const result = await m(session, "githubApp.beginConnect");
  expect(result.status, result.message).toBe(200);
  return new URL(result.data.url).searchParams.get("state")!;
};
const callback = (session: Session | null, path: string, query: Record<string, string>) =>
  app.inject({
    method: "GET",
    url: `${path}?${new URLSearchParams(query)}`,
    headers: session ? { cookie: session.cookie } : {},
  });
const hook = async (event: string, payload: Record<string, unknown>, deliveryId = randomUUID(), signature?: string) => {
  const body = JSON.stringify(payload);
  return app.inject({
    method: "POST",
    url: "/github/webhook",
    payload: body,
    headers: {
      "content-type": "application/json",
      "x-github-event": event,
      "x-github-delivery": deliveryId,
      "x-hub-signature-256": signature ?? `sha256=${createHmac("sha256", webhookSecret).update(body).digest("hex")}`,
    },
  });
};
const linked = async () =>
  (
    await database.db
      .select()
      .from(schema.githubInstallations)
      .where(eq(schema.githubInstallations.accountId, accountId))
  )[0]!;

beforeAll(async () => {
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  const address = fake.address();
  if (!address || typeof address === "string") throw new Error("Fake GitHub did not start");
  fakeOrigin = `http://127.0.0.1:${address.port}`;
  vi.stubEnv("GITHUB_API_ORIGIN", fakeOrigin);
  vi.stubEnv("GITHUB_WEB_ORIGIN", fakeOrigin);
  vi.stubEnv("VELTIC_OPERATOR_EMAILS", SEED_USERS.pawel.email);
  vi.stubEnv("VELTIC_SECRETS_KEY", Buffer.alloc(32, 61).toString("base64"));
  for (const name of [
    "GITHUB_APP_ID",
    "GITHUB_APP_PRIVATE_KEY",
    "GITHUB_APP_WEBHOOK_SECRET",
    "GITHUB_APP_SLUG",
    "GITHUB_APP_CLIENT_ID",
    "GITHUB_APP_CLIENT_SECRET",
  ])
    vi.stubEnv(name, undefined);
  database = await cloneDatabase();
  app = await buildApp({
    db: database.db,
    config: loadConfig({ NODE_ENV: "test", API_ORIGIN: WEB, WEB_ORIGIN: WEB }),
    logger: {
      stream: new Writable({
        write(chunk, _encoding, done) {
          logs.push(String(chunk));
          done();
        },
      }),
    },
  });
  [pawel, sarah, guest, olga] = await Promise.all([
    signIn(app, "pawel"),
    signIn(app, "sarah"),
    signIn(app, "guest"),
    signIn(app, "olga"),
  ]);
  const me = (await q(pawel, "account.me")).data;
  accountId = me.accountId;
  userId = me.userId;
});
afterAll(async () => {
  await app?.close();
  await database?.drop();
  await new Promise<void>((resolve, reject) => fake.close((error) => (error ? reject(error) : resolve())));
  vi.unstubAllEnvs();
});

describe("instance operator setup", () => {
  it("consumes a manifest state even when GitHub rejects conversion", async () => {
    const begin = await m(pawel, "githubApp.beginSetup", { accountType: "personal" });
    expect(begin.status, begin.message).toBe(200);
    const state = begin.data.state;
    expect(
      (await callback(pawel, "/github/manifest/callback", { state, code: "rejected-manifest-code" })).headers.location,
    ).toContain("github=error");
    const conversionCount = requests.filter((request) => request.path.includes("/conversions")).length;
    expect(
      (await callback(pawel, "/github/manifest/callback", { state, code: "retry-manifest-code" })).headers.location,
    ).toContain("github=error");
    expect(requests.filter((request) => request.path.includes("/conversions"))).toHaveLength(conversionCount);
    expect(await database.db.select().from(schema.githubAppConfig)).toEqual([]);
  });

  it("refuses non-operators and uses a session-bound, single-use manifest state", async () => {
    expect((await m(sarah, "githubApp.beginSetup", { accountType: "personal" })).code).toBe("NOT_FOUND");
    const setupInput = {
      accountType: "organization",
      githubOrganization: "chosen-organization",
      idempotencyKey: key(),
    };
    const begin = await trpc(app, pawel, "mutation", "githubApp.beginSetup", setupInput);
    expect(begin.status, begin.message).toBe(200);
    const manifest = JSON.parse(begin.data.manifest);
    expect(begin.data.url).toContain("/organizations/chosen-organization/settings/apps/new");
    expect(manifest).toMatchObject({
      name: "Veltic (localhost:5180)",
      url: WEB,
      public: false,
      request_oauth_on_install: true,
      hook_attributes: { url: `${WEB}/github/webhook`, active: true },
      default_permissions: {
        contents: "write",
        metadata: "read",
        pull_requests: "write",
        checks: "write",
        statuses: "read",
      },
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
    const state = begin.data.state;
    vi.stubEnv("VELTIC_OPERATOR_EMAILS", "");
    expect((await trpc(app, pawel, "mutation", "githubApp.beginSetup", setupInput)).code).toBe("NOT_FOUND");
    vi.stubEnv("VELTIC_OPERATOR_EMAILS", SEED_USERS.pawel.email);
    expect((await callback(null, "/github/manifest/callback", { state, code: "manifest-code" })).statusCode).toBe(401);
    const wrongSession = await signIn(app, "pawel");
    expect(
      (await callback(wrongSession, "/github/manifest/callback", { state, code: "manifest-code" })).headers.location,
    ).toContain("github=error");
    const completed = await callback(pawel, "/github/manifest/callback", { state, code: "manifest-code" });
    expect(completed.headers.location).toBe(`${WEB}/settings/organization/github?github=setup`);
    expect(completed.headers["cache-control"]).toBe("no-store");
    expect(
      (await callback(pawel, "/github/manifest/callback", { state, code: "manifest-code" })).headers.location,
    ).toContain("github=error");
    expect(requests.filter((r) => r.path === "/app-manifests/manifest-code/conversions")).toHaveLength(1);
    const rows = await database.db.select().from(schema.githubAppConfig);
    expect(rows).toHaveLength(1);
    const stored = JSON.stringify(rows);
    const status = await q(pawel, "githubApp.get");
    expect(status.data).toMatchObject({
      appAvailable: true,
      appSlug: "veltic-test",
      isOperator: true,
      canManage: true,
    });
    for (const value of [clientSecret, webhookSecret, privateKey, "manifest-code"]) {
      expect(stored).not.toContain(value);
      expect(JSON.stringify(status)).not.toContain(value);
      expect(logs.join("")).not.toContain(value);
    }
  });
});

describe("installation verification and organization privacy", () => {
  it("refuses an installation absent from the GitHub user's access list", async () => {
    const state = await beginConnect();
    accessibleInstallations = [];
    const denied = await callback(pawel, "/github/setup", {
      state,
      code: "forbidden-installation-code",
      installation_id: "101",
    });
    expect(denied.headers.location).toContain("github=error");
    expect(await database.db.select().from(schema.githubInstallations)).toEqual([]);
    const exchangeCount = requests.filter((request) => request.path === "/login/oauth/access_token").length;
    accessibleInstallations = [installation];
    expect(
      (await callback(pawel, "/github/setup", { state, code: "retried-installation-code", installation_id: "101" }))
        .headers.location,
    ).toContain("github=error");
    expect(requests.filter((request) => request.path === "/login/oauth/access_token")).toHaveLength(exchangeCount);
    expect(await database.db.select().from(schema.githubInstallations)).toEqual([]);
  });

  it("links only after user OAuth verification and keeps user credentials out of persistent and response data", async () => {
    const state = await beginConnect();
    const response = await callback(pawel, "/github/callback", { state, code: "verified-installation-code" });
    expect(response.headers.location).toContain("github=connected");
    expect(await linked()).toMatchObject({
      installationId: "101",
      githubAccount: "chosen-organization",
      repositorySelection: "selected",
      status: "connected",
    });
    expect(
      requests.some((r) => r.path.startsWith("/user/installations") && r.authorization === `Bearer ${userToken}`),
    ).toBe(true);
    const persisted = JSON.stringify(await database.db.select().from(schema.operations));
    expect(persisted).not.toContain(userToken);
    expect(persisted).not.toContain("verified-installation-code");
    expect(logs.join("")).not.toContain(userToken);
    expect(logs.join("")).not.toContain("verified-installation-code");
    expect(
      (await callback(pawel, "/github/callback", { state, code: "verified-installation-code" })).headers.location,
    ).toContain("github=error");
    const otherOrganizationState = await beginConnect(olga);
    expect(
      (
        await callback(olga, "/github/callback", {
          state: otherOrganizationState,
          code: "other-organization-code",
          installation_id: "101",
        })
      ).headers.location,
    ).toContain("github=error");
    expect((await linked()).accountId).toBe(accountId);
  });

  it("continues setup through OAuth and requires an unambiguous verified installation", async () => {
    accessibleInstallations = [installation, { ...installation, id: 102 }];
    const ambiguousState = await beginConnect();
    expect(
      (await callback(pawel, "/github/callback", { state: ambiguousState, code: "ambiguous-code" })).headers.location,
    ).toContain("github=error");
    const state = await beginConnect();
    const continuation = await callback(pawel, "/github/setup", { state, installation_id: "101" });
    const authorization = new URL(String(continuation.headers.location));
    expect(authorization.pathname).toBe("/login/oauth/authorize");
    expect(authorization.searchParams.get("state")).toBe(state);
    expect((await callback(pawel, "/github/callback", { state, code: "continued-code" })).headers.location).toContain(
      "github=connected",
    );
    accessibleInstallations = [installation];
  });

  it("lists selected repositories through every GitHub page and scopes reads to the active organization", async () => {
    const result = await q(pawel, "githubApp.repositories", { search: "repository-101" });
    expect(result.status, result.message).toBe(200);
    expect(result.data).toMatchObject({
      connected: true,
      repositories: [
        {
          id: 101,
          installationId: "101",
          fullName: "chosen-organization/repository-101",
          private: true,
          defaultBranch: "main",
        },
      ],
    });
    expect(requests.some((r) => r.path.includes("/installation/repositories?") && r.path.includes("page=2"))).toBe(
      true,
    );
    expect((await q(sarah, "githubApp.get")).data.installations).toHaveLength(1);
    expect((await q(olga, "githubApp.get")).data.installations).toEqual([]);
    expect((await q(olga, "githubApp.repositories")).data.repositories).toEqual([]);
    for (const name of ["githubApp.get", "githubApp.repositories"]) {
      expect((await q(guest, name)).code).toBe("NOT_FOUND");
      expect((await q(null, name)).code).toBe("UNAUTHORIZED");
    }
    const row = await linked();
    expect(
      (await m(sarah, "githubApp.disconnect", { installationId: row.id, expectedRevision: row.revision })).code,
    ).toBe("NOT_FOUND");
    expect(
      (await m(olga, "githubApp.disconnect", { installationId: row.id, expectedRevision: row.revision })).code,
    ).toBe("NOT_FOUND");
    expect((await v1(app, guest, "GET", "/v1/organization/github")).status).toBe(404);
  });

  it("rechecks administrator permission when an idempotent result is replayed", async () => {
    const requestKey = key();
    const first = await trpc(app, pawel, "mutation", "githubApp.beginConnect", { idempotencyKey: requestKey });
    expect(first.status).toBe(200);
    await database.db
      .update(schema.accountMembers)
      .set({ role: "member" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, userId)));
    expect((await trpc(app, pawel, "mutation", "githubApp.beginConnect", { idempotencyKey: requestKey })).code).toBe(
      "NOT_FOUND",
    );
    await database.db
      .update(schema.accountMembers)
      .set({ role: "owner" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, userId)));
  });

  it("binds repository credentials to the linked organization and refuses unavailable repositories without falling back", async () => {
    const credential = await resolveGithubRepositoryCredential(
      database.db,
      accountId,
      "chosen-organization/repository-101",
    );
    expect(credential).toMatchObject({ installationId: "101", githubRepositoryId: "101" });
    expect(
      requests.some(
        (request) => request.path.endsWith("/access_tokens") && JSON.stringify(request.body.repository_ids) === "[101]",
      ),
    ).toBe(true);
    await expect(
      resolveGithubRepositoryCredential(database.db, accountId, "chosen-organization/hidden-repository"),
    ).rejects.toThrow("unavailable");
    const [repositoryRow] = await database.db
      .select()
      .from(schema.repositories)
      .where(eq(schema.repositories.accountId, accountId))
      .limit(1);
    boundRepositoryId = repositoryRow!.id;
    await database.db
      .update(schema.repositories)
      .set({
        github: "chosen-organization/repository-101",
        settings: {
          ...(repositoryRow!.settings as Record<string, unknown>),
          githubApp: { installationId: "101", repositoryId: "101" },
        },
      })
      .where(eq(schema.repositories.id, boundRepositoryId));
  });
});

describe("signed durable webhook ingress", () => {
  it("rejects invalid signatures before recording and deduplicates signed deliveries", async () => {
    installation.suspended_at = new Date().toISOString();
    const payload = { action: "suspend", installation };
    expect((await hook("installation", payload, randomUUID(), "sha256=incorrect")).statusCode).toBe(401);
    expect(await database.db.select().from(schema.githubWebhookDeliveries)).toEqual([]);
    const delivery = randomUUID();
    expect((await hook("installation", payload, delivery)).statusCode).toBe(200);
    expect((await hook("installation", payload, delivery)).statusCode).toBe(200);
    expect(await database.db.select().from(schema.githubWebhookDeliveries)).toHaveLength(1);
    expect((await linked()).status).toBe("connected");
    await runDueJobs(database.db, jobHandlers);
    expect((await linked()).status).toBe("suspended");
    await expect(
      resolveGithubRepositoryCredential(database.db, accountId, "chosen-organization/repository-101", "read", {
        installationId: "101",
        repositoryId: "101",
      }),
    ).rejects.toThrow("unavailable");
    const [affected] = await database.db
      .select()
      .from(schema.repositories)
      .where(eq(schema.repositories.id, boundRepositoryId));
    expect(affected?.settings).toMatchObject({ githubConnectionUnavailable: true });
    await hook("installation", { action: "unsuspend", installation });
    await runDueJobs(database.db, jobHandlers);
    expect((await linked()).status).toBe("suspended");
    installation.suspended_at = null;
    await hook("installation", { action: "unsuspend", installation });
    await runDueJobs(database.db, jobHandlers);
    expect((await linked()).status).toBe("connected");
    await hook("installation", { action: "suspend", installation });
    await runDueJobs(database.db, jobHandlers);
    expect((await linked()).status).toBe("connected");
  });

  it("marks removed repositories unavailable and restores explicitly added repositories", async () => {
    await hook("installation_repositories", {
      action: "removed",
      installation,
      repository_selection: "selected",
      repositories_removed: [repository(101)],
      repositories_added: [],
    });
    await runDueJobs(database.db, jobHandlers);
    const rows = () =>
      database.db
        .select()
        .from(schema.githubInstallationRepositories)
        .where(eq(schema.githubInstallationRepositories.githubRepositoryId, "101"));
    expect((await rows())[0]?.available).toBe(false);
    const [affected] = await database.db
      .select()
      .from(schema.repositories)
      .where(eq(schema.repositories.id, boundRepositoryId));
    expect(affected?.settings).toMatchObject({ githubConnectionUnavailable: true });
    await hook("installation_repositories", {
      action: "added",
      installation: { id: installation.id },
      repository_selection: "all",
      repositories_added: [repository(101)],
      repositories_removed: [],
    });
    await runDueJobs(database.db, jobHandlers);
    expect((await rows())[0]?.available).toBe(true);
    expect((await linked()).repositorySelection).toBe("all");
  });

  it("records pushes and pull requests without syncing code, and handles installation deletion", async () => {
    const before = await database.db.select().from(schema.repositories);
    await hook("push", {
      installation: { id: 101 },
      ref: "refs/heads/main",
      repository: repository(101),
      after: "untrusted-sha",
    });
    await hook("pull_request", {
      installation: { id: 101 },
      action: "opened",
      number: 12,
      repository: repository(101),
    });
    await runDueJobs(database.db, jobHandlers);
    expect(await database.db.select().from(schema.repositories)).toEqual(before);
    const recorded = await database.db.select().from(schema.githubWebhookDeliveries);
    expect(recorded.filter((row) => ["push", "pull_request"].includes(row.event))).toHaveLength(2);
    await hook("installation", { action: "deleted", installation });
    await runDueJobs(database.db, jobHandlers);
    expect((await linked()).status).toBe("deleted");
    await hook("installation", { action: "unsuspend", installation });
    await runDueJobs(database.db, jobHandlers);
    expect((await linked()).status).toBe("deleted");
    await expect(
      resolveGithubRepositoryCredential(database.db, accountId, "chosen-organization/repository-101", "write", {
        installationId: "101",
        repositoryId: "101",
      }),
    ).rejects.toThrow("unavailable");
  });

  it("disconnects under the current revision and replays safely without uninstalling the GitHub App", async () => {
    const row = await linked();
    expect(
      (await m(pawel, "githubApp.disconnect", { installationId: row.id, expectedRevision: row.revision - 1 })).code,
    ).toBe("PRECONDITION_FAILED");
    const input = { installationId: row.id, expectedRevision: row.revision, idempotencyKey: key() };
    const result = await trpc(app, pawel, "mutation", "githubApp.disconnect", input);
    expect(result.data).toMatchObject({ status: "disconnected", revision: row.revision + 1 });
    expect((await trpc(app, pawel, "mutation", "githubApp.disconnect", input)).data).toEqual(result.data);
    expect((await q(pawel, "githubApp.get")).data.installations).toEqual([]);
    expect(requests.every((request) => request.method !== "DELETE")).toBe(true);
    await expect(
      resolveGithubRepositoryCredential(database.db, accountId, "chosen-organization/repository-101", "write", {
        installationId: "101",
        repositoryId: "101",
      }),
    ).rejects.toThrow("unavailable");
  });
});
