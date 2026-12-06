import { spawn, type ChildProcess } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Agentd, AGENTD_FILES, AGENTD_VERSION } from "./agentd.ts";
import { BINARY_FILE_MAX_BYTES, encodeBinaryFile, hostRequest } from "@veltic/shared";
import { QUIET_TELEMETRY_ENV } from "../agentd/environment.mjs";

/* agentd as hostd runs it on a device (VELTIC_HOST=1), reached directly: the "host" driver
   itself only connects through the Veltic Host tunnel. */
let root: string;
let daemon: ChildProcess;
let listener: ChildProcess;
let agentd: Agentd;
let listenerPort: number;
const TOKEN = "host-agentd-test-token";
const port = async () => {
  const server = http.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
};

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "veltic-host-agentd-"));
  await writeFile(path.join(root, "memory.events"), "oom_kill 0\n");
  const assigned = await port();
  const agentdDir = path.join(root, "bundle");
  await mkdir(agentdDir);
  await Promise.all(
    Object.entries(AGENTD_FILES).map(([name, source]) => writeFile(path.join(agentdDir, name), source)),
  );
  daemon = spawn(process.execPath, [path.join(agentdDir, "agentd.mjs")], {
    env: {
      ...process.env,
      VELTIC_HOST: "1",
      VELTIC_MEMORY_EVENTS_PATH: path.join(root, "memory.events"),
      VELTIC_ROOT: root,
      VELTIC_AGENTD_DIR: agentdDir,
      VELTIC_AGENTD_PORT: String(assigned),
      VELTIC_AGENTD_HOST: "127.0.0.1",
      VELTIC_AGENTD_SOCKET: path.join(root, "agentd.sock"),
      VELTIC_AGENTD_TOKEN: TOKEN,
    },
    stdio: "ignore",
  });
  agentd = new Agentd(
    { driver: "local", externalId: "host-test", url: `http://127.0.0.1:${assigned}`, headers: {} },
    TOKEN,
  );
  await agentd.ready(10_000);
  listenerPort = await port();
  listener = spawn(
    process.execPath,
    [
      "-e",
      `require('node:http').createServer((q,s)=>s.end('untouched')).listen(${listenerPort},'127.0.0.1',()=>console.log('ready'))`,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  await once(listener.stdout!, "data");
});
afterAll(async () => {
  for (const child of [daemon, listener]) {
    if (!child || child.exitCode !== null) continue;
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    await exited;
  }
  await rm(root, { recursive: true, force: true });
});

it("reports host paths and platform, and keeps bearer authorization", async () => {
  expect(await agentd.workspaceHealth()).toMatchObject({
    ok: true,
    version: AGENTD_VERSION,
    root,
    host: true,
    os: process.platform,
    arch: process.arch,
  });
  const unauthenticated = await fetch(`${agentd.url}/health`);
  expect(unauthenticated.status).toBe(401);
  await agentd.writeFiles({ "repo/example.txt": "host workspace" });
  expect(await agentd.readFile(path.join(root, "repo/example.txt"))).toMatchObject({ content: "host workspace" });
  await expect(agentd.readFile("/outside/example.txt")).resolves.toMatchObject({ missing: true });
  expect((await agentd.exec("pwd", { cwd: "repo" })).stdout.trim()).toBe(path.join(root, "repo"));
});
it("writes owner-only secret files and tightens the mode of existing files", async () => {
  await agentd.writeFiles({ "repo/test-key.txt": "fake-test-key" });
  const file = path.join(root, "repo/test-key.txt");
  await chmod(file, 0o644);
  await agentd.writeFiles({ "repo/test-key.txt": "fake-rotated-key" }, { mode: 0o600 });
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  await symlink(file, path.join(root, "repo/linked-key.txt"));
  await expect(agentd.writeFiles({ "repo/linked-key.txt": "fake-link-key" }, { mode: 0o600 })).rejects.toThrow(
    "/files/write failed",
  );
  expect((await agentd.readFile("repo/test-key.txt")).content).toBe("fake-rotated-key");
  await mkdir(path.join(root, "sibling"));
  await symlink(path.join(root, "sibling"), path.join(root, "repo/linked-directory"));
  await expect(
    agentd.writeFiles({ "repo/linked-directory/sibling-key.txt": "fake-sibling-key" }, { mode: 0o600 }),
  ).rejects.toThrow("without symbolic links");
  expect((await agentd.readFile("sibling/sibling-key.txt")).missing).toBe(true);
  await agentd.writeFiles({ "repo/nested/secret/test-key.txt": "fake-new-key" }, { mode: 0o600 });
  expect((await stat(path.join(root, "repo/nested/secret/test-key.txt"))).mode & 0o777).toBe(0o600);
  expect((await agentd.readFile("repo/nested/secret/test-key.txt")).content).toBe("fake-new-key");
});
it("serves static repositories on free ports as tracked named apps", async () => {
  await agentd.writeFiles({
    "design/mockups/index.html": "<!doctype html><title>Design</title><h1>Mockups</h1>",
    "design/mockups/ai-key.txt": "fake-static-secret",
    "design/.git/config": "private git configuration",
  });
  await symlink(path.join(root, "repo"), path.join(root, "design/mockups/outside"));
  const app = await agentd.serveStatic({
    repo: "design",
    dir: "mockups",
    name: "mockups",
    displayName: "Design mockups",
    recommended: true,
  });
  expect(app).toMatchObject({
    name: "mockups",
    displayName: "Design mockups",
    repo: "design",
    recommended: true,
    status: "running",
  });
  expect(app.port).toBeGreaterThan(0);
  expect((await agentd.processes()).find((item) => item.name === "mockups")).toMatchObject({
    name: "mockups",
    repo: "design",
    port: app.port,
    recommended: true,
    status: "running",
  });
  const origin = `http://localhost:${app.port}`;
  const response = await fetch(origin);
  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(await response.text()).toContain("Mockups");
  for (const relative of ["/ai-key.txt", "/outside/test-key.txt", "/%2e%2e/.git/config"])
    expect((await fetch(origin + relative)).status).toBe(403);
  await expect(agentd.serveStatic({ repo: "design", dir: "../repo", name: "unsafe" })).rejects.toThrow(
    "relative directory",
  );
  await expect(agentd.serveStatic({ repo: "design", dir: ".git", name: "unsafe" })).rejects.toThrow(
    "relative directory",
  );
  await agentd.stopProcess("mockups");
  await expect
    .poll(async () => (await agentd.processes()).find((item) => item.name === "mockups")?.status)
    .toBe("stopped");
  await agentd.startProcess({
    name: app.name,
    displayName: app.displayName,
    command: app.command,
    cwd: app.cwd,
    repo: app.repo!,
    port: app.port!,
  });
  await expect
    .poll(async () =>
      fetch(origin)
        .then((page) => page.text())
        .catch(() => "starting"),
    )
    .toContain("Mockups");
  expect((await agentd.processes()).find((item) => item.name === "mockups")).toMatchObject({
    displayName: "Design mockups",
    port: app.port,
    status: "running",
  });
  await agentd.startProcess({ name: "preferred", command: "sleep 30", repo: "design", recommended: true });
  expect((await agentd.processes()).find((item) => item.name === "mockups")?.recommended).toBe(false);
  await agentd.stopProcess("preferred");
  await agentd.stopProcess("mockups");
  await expect
    .poll(async () => (await agentd.processes()).find((item) => item.name === "mockups")?.status)
    .toBe("stopped");
});
it("disables telemetry and update notifications in commands and named apps by default", async () => {
  const names = Object.keys(QUIET_TELEMETRY_ENV);
  const command = `node -e 'console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(names)}.map(name => [name, process.env[name]]))))'`;
  const result = await agentd.exec(command);
  expect(result.code, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(QUIET_TELEMETRY_ENV);
  await agentd.startProcess({ name: "telemetry-env", command });
  await expect
    .poll(async () => (await agentd.logs("telemetry-env")).lines.map((line) => line.text).join("\n"))
    .toContain(JSON.stringify(QUIET_TELEMETRY_ENV));
});
it("lets the local CLI tool execute scoped commands while file endpoints stay private", async () => {
  const local = (route: string, body: unknown) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const request = http.request(
        { socketPath: path.join(root, "agentd.sock"), path: route, method: "POST" },
        (response) => {
          let output = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => {
            output += chunk;
          });
          response.on("end", () => resolve({ status: response.statusCode ?? 500, body: output }));
        },
      );
      request.on("error", reject);
      request.end(JSON.stringify(body));
    });
  const command = await local("/exec", { command: "pwd", cwd: "repo", timeoutMs: 5000 });
  expect(command.status).toBe(200);
  expect(JSON.parse(command.body)).toMatchObject({ code: 0, stdout: `${path.join(root, "repo")}\n` });
  expect((await local("/exec", { command: "pwd", cwd: "/outside", timeoutMs: 5000 })).status).toBe(400);
  expect((await local("/files/read", { path: "repo/test-key.txt" })).status).toBe(404);
});
it("includes known host labels in blocked connection events", async () => {
  const server = http.createServer((_request, response) =>
    response.end(
      JSON.stringify({
        events: [
          { seq: 1, at: "2026-10-20T00:00:00Z", host: "sparrow.cloudflare.com", reason: "destination is not allowed" },
          { seq: 2, at: "2026-10-20T00:00:00Z", host: "unknown.test", reason: "destination is not allowed" },
        ],
        cursor: 2,
        generation: "test",
      }),
    ),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing egress daemon port");
  try {
    const client = new Agentd(
      { driver: "test", externalId: "egress", url: `http://127.0.0.1:${address.port}`, headers: {} },
      TOKEN,
    );
    const { events } = await client.egressEvents();
    expect(events[0]).toMatchObject({
      knownHost: { label: "Wrangler telemetry", category: "telemetry", safeToKeepBlocked: true },
    });
    expect(events[1]).not.toHaveProperty("knownHost");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
it("streams cumulative command output before exit while preserving the buffered result", async () => {
  const snapshots: string[] = [];
  let firstOutput!: () => void;
  const first = new Promise<void>((resolve) => (firstOutput = resolve));
  let completed = false;
  const result = agentd
    .execStream("printf first; sleep 0.3; printf second; printf warning >&2; exit 7", {}, (snapshot) => {
      snapshots.push(snapshot.output);
      if (snapshot.stdout === "first") firstOutput();
    })
    .then((out) => {
      completed = true;
      return out;
    });
  await first;
  expect(completed).toBe(false);
  expect(snapshots[0]).toBe("first");
  expect(await result).toEqual({ code: 7, stdout: "firstsecond", stderr: "warning", timedOut: false });
  expect(snapshots.at(-1)).toBe("firstsecondwarning");
  expect(await agentd.exec("printf firstsecond; printf warning >&2; exit 7")).toEqual({
    code: 7,
    stdout: "firstsecond",
    stderr: "warning",
    timedOut: false,
  });
});
it("preserves timeout status and output with streamed commands", async () => {
  const command = "printf before; sleep 2; printf after";
  const options = { timeoutMs: 150 };
  const streamed = await agentd.execStream(command, options, () => undefined);
  expect(streamed).toEqual({ code: -1, stdout: "before", stderr: "", timedOut: true });
  expect(await agentd.exec(command, options)).toEqual(streamed);
  const response = await fetch(`${agentd.url}/exec`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ command: "printf forbidden", stream: true }),
  });
  expect(response.status).toBe(401);
});
it("decodes characters split across command output buffers", async () => {
  const command =
    'node -e "process.stdout.write(Buffer.from([226])); setTimeout(() => process.stdout.write(Buffer.from([130,172])), 30)"';
  const snapshots: string[] = [];
  expect(await agentd.execStream(command, {}, (snapshot) => void snapshots.push(snapshot.output))).toMatchObject({
    code: 0,
    stdout: "€",
  });
  expect(snapshots.at(-1)).toBe("€");
  expect(snapshots.join("")).not.toContain("�");
});
it("keeps a bounded stable output prefix for sanitizing streamed snapshots", async () => {
  let final: { output: string; truncated?: boolean } | undefined;
  const result = await agentd.execStream(
    "node -e \"process.stdout.write('x'.repeat(200000) + 'tail')\"",
    {},
    (snapshot) => {
      final = snapshot;
    },
  );
  expect(final?.output).toBe("x".repeat(200000));
  expect(final?.truncated).toBe(true);
  expect(result.stdout).toHaveLength(200001);
  expect(result.stdout).toMatch(/^…x+tail$/);
});
it("executes once with legacy buffered daemons when streaming is requested", async () => {
  let requests = 0;
  const legacy = http.createServer((_request, response) => {
    requests += 1;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ code: 3, stdout: "old stdout", stderr: "old stderr", timedOut: false }));
  });
  legacy.listen(0, "127.0.0.1");
  await once(legacy, "listening");
  const address = legacy.address();
  if (!address || typeof address === "string") throw new Error("Missing legacy daemon port");
  try {
    const client = new Agentd(
      { driver: "local", externalId: "legacy", url: `http://127.0.0.1:${address.port}`, headers: {} },
      TOKEN,
    );
    const snapshots: string[] = [];
    expect(await client.execStream("command", {}, (snapshot) => void snapshots.push(snapshot.output))).toEqual({
      code: 3,
      stdout: "old stdout",
      stderr: "old stderr",
      timedOut: false,
    });
    expect(snapshots).toEqual(["old stdout\nold stderr"]);
    expect(requests).toBe(1);
  } finally {
    await new Promise<void>((resolve) => legacy.close(() => resolve()));
  }
});
it("coalesces slow output callbacks and waits for the final sanitized snapshot", async () => {
  const streaming = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    response.end(
      [
        ...["first", "middle", "last"].map((output) => ({ type: "output", stdout: output, stderr: "", output })),
        { type: "result", code: 0, stdout: "last", stderr: "", timedOut: false },
      ]
        .map((event) => `${JSON.stringify(event)}\n`)
        .join(""),
    );
  });
  streaming.listen(0, "127.0.0.1");
  await once(streaming, "listening");
  const address = streaming.address();
  if (!address || typeof address === "string") throw new Error("Missing streaming daemon port");
  try {
    const client = new Agentd(
      { driver: "local", externalId: "streaming", url: `http://127.0.0.1:${address.port}`, headers: {} },
      TOKEN,
    );
    const snapshots: string[] = [];
    await client.execStream("command", {}, async (snapshot) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      snapshots.push(snapshot.output);
    });
    expect(snapshots).toEqual(["first", "last"]);
  } finally {
    await new Promise<void>((resolve) => streaming.close(() => resolve()));
  }
});
it("keeps host scratch files in the workspace for commands and named processes", async () => {
  const expected = path.join(root, ".veltic/tmp");
  const command = await agentd.exec('printf "%s\\n%s\\n%s\\n" "$TMPDIR" "$TMP" "$TEMP"; mktemp');
  expect(command.code, command.stderr).toBe(0);
  const lines = command.stdout.trim().split("\n");
  expect(lines.slice(0, 3)).toEqual([expected, expected, expected]);
  expect(lines[3]).toMatch(new RegExp(`^${expected}/`));
  await agentd.startProcess({ name: "scratch-env", command: 'printf "%s" "$TMPDIR"' });
  await expect.poll(async () => (await agentd.logs("scratch-env")).lines.map((line) => line.text)).toContain(expected);
});
it("leaves a host listener outside its process list running", async () => {
  expect(await agentd.freePort(listenerPort)).toEqual({ killed: [] });
  expect(await fetch(`http://127.0.0.1:${listenerPort}`).then((r) => r.text())).toBe("untouched");
});
it("carries binary working changes and warns about files above the binary cap", async () => {
  await agentd.seed("binary-review", { "README.md": "base\n" });
  const bytes = Buffer.from([137, 80, 78, 71, 0, 255, 13, 10]);
  await agentd.writeFiles({ "binary-review/icon.png": encodeBinaryFile(bytes.toString("base64")) });
  await agentd.exec(
    `node -e "require('node:fs').writeFileSync('large.bin', Buffer.alloc(${BINARY_FILE_MAX_BYTES + 1}))"`,
    { cwd: "binary-review" },
  );
  const result = await agentd.changes("binary-review");
  expect(result.changed["icon.png"]).toBe(encodeBinaryFile(bytes.toString("base64")));
  expect(result.changed).not.toHaveProperty("large.bin");
  expect(result.skipped).toContain("large.bin");
  expect(result.warnings).toEqual([
    {
      file: "large.bin",
      size: BINARY_FILE_MAX_BYTES + 1,
      limit: BINARY_FILE_MAX_BYTES,
      reason: expect.stringContaining("cannot be shared"),
    },
  ]);
  expect((await agentd.readFile("binary-review/icon.png", { binary: true })).base64).toBe(bytes.toString("base64"));
});
it("reports the new published base after a pull or rebase while retaining working changes", async () => {
  await agentd.seed("pulled-base", { "base.txt": "base\n" });
  const before = await agentd.exec("git rev-parse HEAD", { cwd: "pulled-base" });
  await agentd.writeFiles({ "pulled-base/pulled.txt": "from main\n" });
  const commit = await agentd.exec(
    "git add -A && git -c user.name=Test -c user.email=test@example.com commit -qm 'Main advanced' && git update-ref refs/remotes/published/main HEAD && git rev-parse HEAD",
    { cwd: "pulled-base" },
  );
  expect(commit.code).toBe(0);
  expect(commit.stdout.trim()).not.toBe(before.stdout.trim());
  const changes = await agentd.changes("pulled-base");
  expect(changes.baseSha).toBe(commit.stdout.trim());
  expect(changes.changed).toMatchObject({ "pulled.txt": "from main\n" });
});
it.runIf(existsSync("/usr/bin/chromium"))("opens host apps with installed Chromium", { timeout: 30_000 }, async () => {
  const screen = await agentd.browse({ port: listenerPort });
  expect(screen.status).toBe(200);
  expect(screen.text).toContain("untouched");
  expect(screen.image.length).toBeGreaterThan(100);
  expect(screen.viewport).toMatchObject({ width: 1280, height: 800 });
  expect(await fetch(`http://127.0.0.1:${listenerPort}`).then((r) => r.text())).toBe("untouched");
});
it("refuses Apple commands on a Linux host", async () => {
  if (process.platform !== "linux") return;
  await expect(agentd.appleBuild({})).rejects.toThrow("Needs a Mac with Xcode");
  await expect(agentd.simulator({ action: "screenshot" })).rejects.toThrow("Needs a Mac with Xcode");
  expect((await agentd.appleState()).available).toBe(false);
});

async function finished(name: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const logs = await agentd.logs(name);
    if (logs.status === "exited" || logs.status === "stopped") return logs;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Process ${name} did not stop`);
}
it("reports cgroup OOM kills even when a shell masks the exit status", async () => {
  await agentd.startProcess({ name: "oom", command: "printf 'oom_kill 1\\n' > memory.events; kill -KILL $$" });
  const killed = await finished("oom");
  expect(killed).toMatchObject({ exitCode: 137, stopReason: "Stopped: out of memory" });
  expect(killed.lastOomAt).toBeGreaterThan(0);
  expect(killed.lines.map((line) => line.text).join("\n")).not.toContain("exited with code 0");
  await agentd.startProcess({
    name: "oom-wrapper",
    command: "printf 'oom_kill 2\\n' > memory.events; bash -c 'kill -KILL $$'; echo wrapper-finished",
  });
  expect(await finished("oom-wrapper")).toMatchObject({ exitCode: 137, stopReason: "Stopped: out of memory" });
  await agentd.startProcess({ name: "unrelated", command: "printf 'oom_kill 3\\n' > memory.events; exit 1" });
  expect(await finished("unrelated")).toMatchObject({ exitCode: 1, stopReason: "Stopped: exited with code 1" });
  await agentd.startProcess({ name: "killed", command: "kill -KILL $$" });
  expect(await finished("killed")).toMatchObject({ exitCode: 137, stopReason: "Stopped: signal SIGKILL" });
});
it("restarts a crashed app once and preserves the final reason", async () => {
  await agentd.startProcess({
    name: "crash",
    command: "echo attempt >> attempts; exit 7",
    restartPolicy: "on-failure-once",
  });
  const logs = await finished("crash");
  expect(logs).toMatchObject({ exitCode: 7, restartCount: 1, stopReason: "Stopped: exited with code 7" });
  expect((await agentd.readFile("attempts")).content).toBe("attempt\nattempt\n");
  expect(logs.lines.filter((line) => line.text.includes("Restarting once"))).toHaveLength(1);
  await agentd.startProcess({ name: "normal", command: "exit 0", restartPolicy: "on-failure-once" });
  expect(await finished("normal")).toMatchObject({ exitCode: 0, restartCount: 0, stopReason: null });
  await agentd.startProcess({ name: "stop", command: "sleep 30", restartPolicy: "on-failure-once" });
  await agentd.stopProcess("stop");
  expect(await finished("stop")).toMatchObject({ restartCount: 0, stopReason: null });
});
it("forwards preview headers and rewrites only the authenticated origin for HTTP and WebSockets", async () => {
  const app = http.createServer((req, res) => res.end(JSON.stringify(req.headers)));
  app.on("upgrade", (req, socket) => {
    socket.end(
      `HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n${JSON.stringify(req.headers)}`,
    );
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const address = app.address();
  if (!address || typeof address === "string") throw new Error("Missing app port");
  const preview = "https://workspace.preview.example:8443";
  const forwarded = {
    ...agentd.headers,
    "x-veltic-port": String(address.port),
    "x-veltic-preview-origin": preview,
    origin: preview,
    referer: `${preview}/settings?tab=profile`,
    "x-forwarded-host": "forged.example",
  };
  try {
    const headers = await fetch(agentd.url, { headers: forwarded }).then((res) => res.json());
    const expected = {
      host: `localhost:${address.port}`,
      origin: `http://localhost:${address.port}`,
      referer: `http://localhost:${address.port}/settings?tab=profile`,
      "x-forwarded-host": "workspace.preview.example:8443",
      "x-forwarded-proto": "https",
      "x-forwarded-port": "8443",
    };
    expect(headers).toMatchObject(expected);
    expect(headers).not.toHaveProperty("x-veltic-preview-origin");
    expect(headers).not.toHaveProperty("authorization");
    const external = await fetch(agentd.url, {
      headers: { ...forwarded, origin: "https://elsewhere.example", referer: "https://elsewhere.example/path" },
    }).then((res) => res.json());
    expect(external).toMatchObject({ origin: "https://elsewhere.example", referer: "https://elsewhere.example/path" });
    const upgraded = await new Promise<unknown>((resolve, reject) => {
      const request = http.get(agentd.url, { headers: { ...forwarded, connection: "Upgrade", upgrade: "websocket" } });
      request.on("upgrade", (_reply, socket, head) => {
        let body = head.toString();
        socket.on("data", (chunk: Buffer) => (body += chunk.toString()));
        socket.on("end", () => {
          socket.destroy();
          resolve(JSON.parse(body));
        });
        socket.on("error", reject);
      });
      request.on("error", reject);
    });
    expect(upgraded).toMatchObject(expected);
  } finally {
    app.closeAllConnections();
    await new Promise<void>((resolve) => app.close(() => resolve()));
  }
});

it("never proxies a preview to agentd's own port", async () => {
  const own = new URL(agentd.url).port;
  const refused = await fetch(agentd.url, { headers: { ...agentd.headers, "x-veltic-port": own } });
  expect(refused.status).toBe(403);
  expect(await refused.text()).toContain("belongs to Veltic");
  const upgrade = await new Promise<string>((resolve) => {
    const request = http.get(agentd.url, {
      headers: { ...agentd.headers, "x-veltic-port": own, connection: "Upgrade", upgrade: "websocket" },
    });
    request.on("upgrade", () => resolve("upgraded"));
    request.on("response", () => resolve("response"));
    request.on("error", () => resolve("closed"));
  });
  expect(upgrade).toBe("closed");
  const app = await fetch(agentd.url, { headers: { ...agentd.headers, "x-veltic-port": String(listenerPort) } });
  expect(await app.text()).toBe("untouched");
});

it("ships the complete shared-address bundle through the validated personal Host protocol", () => {
  expect(AGENTD_FILES["publicaddress.mjs"]).toContain("export function publicAddress");
  expect(
    hostRequest.safeParse({
      method: "workspace.start",
      params: {
        workspaceId: "00000000-0000-4000-8000-000000000000",
        token: TOKEN,
        agentd: { version: AGENTD_VERSION, files: AGENTD_FILES },
      },
    }).success,
  ).toBe(true);
});
