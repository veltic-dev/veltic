import { generateKeyPairSync, verify } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import {
  clearGithubInstallationTokens,
  githubAppJwt,
  githubInstallationRepositories,
  githubInstallationToken,
  githubRequest,
  githubUserInstallations,
  type GithubAppConfiguration,
} from "./github-app-client.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const config: GithubAppConfiguration = {
  appId: "123",
  slug: "veltic-test",
  clientId: "fake-client",
  clientSecret: "fake-client-secret",
  webhookSecret: "fake-webhook-secret",
  privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};
let server: Server;
let handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;
const previousOrigin = process.env.GITHUB_API_ORIGIN;
beforeAll(async () => {
  server = createServer((request, response) => {
    void handler(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fake GitHub address");
  process.env.GITHUB_API_ORIGIN = `http://127.0.0.1:${address.port}`;
});
afterEach(() => clearGithubInstallationTokens());
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  if (previousOrigin === undefined) delete process.env.GITHUB_API_ORIGIN;
  else process.env.GITHUB_API_ORIGIN = previousOrigin;
});
const json = (response: ServerResponse, value: unknown, status = 200) => {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
};
async function body(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString());
}

it("signs RS256 JWTs with clock-skew allowance and GitHub's ten-minute limit", () => {
  const now = Date.parse("2026-10-20T10:00:00Z");
  const jwt = githubAppJwt(config, now);
  const [header, payload, signature] = jwt.split(".");
  expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
  const claims = JSON.parse(Buffer.from(payload!, "base64url").toString());
  expect(claims).toEqual({ iss: "123", iat: now / 1000 - 60, exp: now / 1000 + 540 });
  expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
  expect(
    verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature!, "base64url")),
  ).toBe(true);
});

it("caches by app, installation, repository and permission, refreshing before expiry", async () => {
  const now = Date.now();
  const calls: Array<{ path: string; input: unknown }> = [];
  handler = async (request, response) => {
    calls.push({ path: request.url!, input: await body(request) });
    json(response, { token: `fake-token-${calls.length}`, expires_at: new Date(now + 3_600_000).toISOString() });
  };
  const read = { repositoryId: "42", access: "read" as const };
  expect(await githubInstallationToken(config, "10", read, now)).toBe("fake-token-1");
  expect(await githubInstallationToken(config, "10", read, now + 1_000)).toBe("fake-token-1");
  expect(await githubInstallationToken(config, "10", { ...read, access: "write" }, now)).toBe("fake-token-2");
  expect(await githubInstallationToken(config, "10", { ...read, repositoryId: "43" }, now)).toBe("fake-token-3");
  expect(await githubInstallationToken(config, "11", read, now)).toBe("fake-token-4");
  expect(await githubInstallationToken(config, "10", {}, now)).toBe("fake-token-5");
  expect(await githubInstallationToken(config, "10", read, now + 3_500_000)).toBe("fake-token-6");
  expect(calls[0]).toEqual({
    path: "/app/installations/10/access_tokens",
    input: { repository_ids: [42], permissions: { metadata: "read", contents: "read" } },
  });
  expect(calls[1]!.input).toEqual({ repository_ids: [42], permissions: { metadata: "read", contents: "write" } });
  expect(calls[4]!.input).toEqual({ permissions: { metadata: "read" } });
  await expect(githubInstallationToken(config, "10", { access: "write" })).rejects.toThrow("repository scope");
});

it("coalesces concurrent token requests and invalidates one installation independently", async () => {
  let calls = 0;
  handler = async (request, response) => {
    await body(request);
    calls++;
    json(response, { token: `fake-${calls}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
  };
  const results = await Promise.all(Array.from({ length: 8 }, () => githubInstallationToken(config, "10")));
  expect(new Set(results).size).toBe(1);
  expect(calls).toBe(1);
  await githubInstallationToken(config, "11");
  clearGithubInstallationTokens("10");
  await githubInstallationToken(config, "11");
  await githubInstallationToken(config, "10");
  expect(calls).toBe(3);
});

it("paginates installation repositories using a metadata-only token", async () => {
  const calls: string[] = [];
  const tokenBodies: unknown[] = [];
  const selections = (count: number, offset = 0) =>
    Array.from({ length: count }, (_, i) => ({
      id: offset + i + 1,
      name: `repo-${offset + i}`,
      full_name: `chosen/repo-${offset + i}`,
      owner: { login: "chosen" },
      private: true,
      default_branch: "main",
    }));
  handler = async (request, response) => {
    calls.push(request.url!);
    if (request.method === "POST") {
      tokenBodies.push(await body(request));
      return json(response, { token: "fake-metadata", expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    }
    expect(request.headers.authorization).toBe("Bearer fake-metadata");
    json(response, {
      total_count: 101,
      repositories: request.url!.endsWith("page=1") ? selections(100) : selections(1, 100),
    });
  };
  const repositories = await githubInstallationRepositories(config, "10");
  expect(tokenBodies).toEqual([{ permissions: { metadata: "read" } }]);
  expect(repositories).toHaveLength(101);
  expect(repositories.at(-1)!.full_name).toBe("chosen/repo-100");
  expect(calls).toEqual([
    "/app/installations/10/access_tokens",
    "/installation/repositories?per_page=100&page=1",
    "/installation/repositories?per_page=100&page=2",
  ]);
});

it("checks every page of installations authorized by the temporary user token", async () => {
  handler = (request, response) => {
    expect(request.headers.authorization).toBe("Bearer fake-user-authorization");
    const count = request.url!.endsWith("page=1") ? 100 : 1;
    json(response, {
      total_count: 101,
      installations: Array.from({ length: count }, (_, i) => ({
        id: count === 1 ? 999 : i + 1,
        account: { login: "chosen", type: "Organization" },
        repository_selection: "selected",
      })),
    });
  };
  const installations = await githubUserInstallations("fake-user-authorization");
  expect(installations).toHaveLength(101);
  expect(installations.at(-1)!.id).toBe(999);
});

it("discards upstream error bodies before an error can reach logs or jobs", async () => {
  handler = (_request, response) => json(response, { error: "fake-token-do-not-persist", ...config }, 403);
  await expect(githubRequest("/rejected", { token: "fake-token-do-not-persist" })).rejects.toThrow(
    "GitHub could not complete this request. Check the app installation and try again.",
  );
});
