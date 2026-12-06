import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { importFromGithub, pushToGithub } from "./live.ts";
import { git, gitCommand, publishedPath } from "./storage.ts";

let root: string;
let server: Server;
let origin: string;
let remote: string;
const token = "fake-repository-installation-token";
const requests: Array<{ url: string; authorization: string | undefined }> = [];
const previousGitDir = process.env.VELTIC_GIT_DIR;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "veltic-github-http-"));
  process.env.VELTIC_GIT_DIR = path.join(root, "veltic");
  const work = path.join(root, "source");
  const repos = path.join(root, "repos");
  remote = path.join(repos, "chosen", "project.git");
  await mkdir(path.dirname(remote), { recursive: true });
  await gitCommand(["init", "--initial-branch=main", work]);
  await writeFile(path.join(work, "README.md"), "Imported through a scoped installation token\n");
  await gitCommand(["add", "README.md"], { cwd: work });
  await gitCommand(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Initial"], {
    cwd: work,
  });
  await gitCommand(["clone", "--bare", work, remote]);
  await git(remote, "config", "http.receivepack", "true");
  await git(remote, "update-ref", "refs/heads/untouched", "HEAD");
  server = createServer((request, response) => {
    requests.push({ url: request.url!, authorization: request.headers.authorization });
    const expected = `basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
    if (request.headers.authorization?.replace(/^Basic /i, "basic ") !== expected) {
      response.writeHead(401, { "www-authenticate": 'Basic realm="GitHub"' });
      response.end();
      return;
    }
    const url = new URL(request.url!, "http://localhost");
    const child = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: repos,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        REMOTE_USER: "veltic",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.resume();
    child.on("error", () => response.writeHead(500).end());
    child.on("close", () => {
      const output = Buffer.concat(chunks);
      const split = output.indexOf("\r\n\r\n");
      if (split < 0) {
        response.writeHead(500).end();
        return;
      }
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of output.subarray(0, split).toString().split("\r\n")) {
        const colon = line.indexOf(":");
        const name = line.slice(0, colon).toLowerCase();
        const value = line.slice(colon + 1).trim();
        if (name === "status") status = parseInt(value, 10);
        else headers[name] = value;
      }
      response.writeHead(status, headers).end(output.subarray(split + 4));
    });
    request.pipe(child.stdin);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test Git server address");
  origin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  if (previousGitDir === undefined) delete process.env.VELTIC_GIT_DIR;
  else process.env.VELTIC_GIT_DIR = previousGitDir;
  await rm(root, { recursive: true, force: true });
});

it("imports and pushes with installation authentication, retaining only published Git and no credentials", async () => {
  const credential = { token, installationId: "101", githubRepositoryId: "202", gitOrigin: origin };
  const imported = await importFromGithub("chosen/project", "installation-import", credential);
  expect(imported.files).toEqual({ "README.md": "Imported through a scoped installation token\n" });
  const hosted = publishedPath("installation-import");
  expect(await git(hosted, "rev-parse", "HEAD")).toBe(imported.sha);
  const config = await readFile(path.join(hosted, "config"), "utf8");
  expect(config).not.toContain(token);
  expect(config).not.toContain("extraHeader");
  await expect(git(hosted, "rev-parse", "refs/heads/untouched")).rejects.toThrow(/unknown revision/);

  const result = await pushToGithub({
    remote: "chosen/project",
    files: { ...imported.files, "published.txt": "Explicitly published content\n" },
    lastRemoteSha: imported.sha,
    syncedPaths: Object.keys(imported.files),
    message: "Publish selected content",
    credential,
  });
  expect(result.kind).toBe("pushed");
  expect(await git(remote, "show", "main:published.txt")).toBe("Explicitly published content");
  expect(await git(remote, "rev-parse", "refs/heads/untouched")).toBe(imported.sha);
  expect(requests.some((request) => request.url.includes("git-receive-pack"))).toBe(true);
  expect(requests.every((request) => request.authorization === requests[0]!.authorization)).toBe(true);
  expect(requests.every((request) => !request.url.includes(token))).toBe(true);
  expect(JSON.stringify(imported)).not.toContain(token);
  expect(JSON.stringify(result)).not.toContain(token);
});
