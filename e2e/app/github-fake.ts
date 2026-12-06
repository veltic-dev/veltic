import { generateKeyPairSync } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { createGithubMirrorFake } from "../../apps/api/test/github-mirror-fake.ts";
import { GITHUB_PORT, WEB } from "./env.ts";

// This server issues test credentials only. No GitHub account or network is used by the suite.
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const mirror = await createGithubMirrorFake();
let manifest: { redirect_url: string; setup_url: string; callback_urls: string[] } | undefined;
const installation = {
  id: 4242,
  account: { login: "acme", type: "Organization" },
  repository_selection: "selected",
  suspended_at: null,
};
const repositories = Array.from({ length: 101 }, (_, index) => {
  const name = index === 0 ? "storefront" : index === 100 ? "api" : `repository-${index}`;
  return {
    id: index + 1000,
    full_name: `acme/${name}`,
    name,
    owner: { login: "acme" },
    private: index === 0 || index === 100,
    default_branch: index === 100 ? "develop" : "main",
  };
});
const json = (response: ServerResponse, body: unknown, status = 200) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};
const redirect = (response: ServerResponse, url: URL) => {
  response.writeHead(302, { location: url.toString() });
  response.end();
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url!, `http://127.0.0.1:${GITHUB_PORT}`);
  if (url.pathname === "/health") return json(response, { ok: true });
  if (await mirror.handle(request, response, url)) return;
  if (url.pathname === "/__test/mirrors")
    return json(response, { pulls: mirror.pulls, comments: mirror.comments, requests: mirror.requests });
  if (request.method === "POST" && url.pathname.endsWith("/settings/apps/new")) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    manifest = JSON.parse(new URLSearchParams(Buffer.concat(chunks).toString()).get("manifest")!);
    const callback = new URL(manifest!.redirect_url);
    callback.searchParams.set("state", url.searchParams.get("state")!);
    callback.searchParams.set("code", "manifest-test");
    return redirect(response, callback);
  }
  if (url.pathname === "/app-manifests/manifest-test/conversions")
    return json(response, {
      id: 99,
      slug: "veltic-test",
      client_id: "test-client",
      client_secret: "test-client-secret",
      webhook_secret: "test-webhook-secret",
      pem: privateKey.export({ type: "pkcs8", format: "pem" }),
    });
  if (url.pathname === "/apps/veltic-test/installations/new") {
    const callback = new URL(manifest?.callback_urls[0] ?? `${WEB}/github/callback`);
    callback.searchParams.set("state", url.searchParams.get("state")!);
    callback.searchParams.set("code", "connect-code");
    return redirect(response, callback);
  }
  if (url.pathname === "/login/oauth/access_token")
    return json(response, { access_token: "test-user-token", token_type: "bearer" });
  if (url.pathname === "/user/installations") return json(response, { total_count: 1, installations: [installation] });
  if (url.pathname === "/app/installations/4242/access_tokens")
    return json(response, {
      token: "test-installation-token",
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
  if (url.pathname === "/installation/repositories") {
    const page = Number(url.searchParams.get("page") ?? "1");
    return json(response, {
      total_count: repositories.length,
      repositories: repositories.slice((page - 1) * 100, page * 100),
    });
  }
  if (url.pathname === "/organizations/acme/settings/installations/4242") {
    response.writeHead(200, { "content-type": "text/html" });
    return response.end("<h1>Choose repositories on GitHub</h1>");
  }
  return json(response, { error: "Unknown fake GitHub route." }, 404);
});
server.listen(GITHUB_PORT, "127.0.0.1");
