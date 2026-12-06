import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import { requestSecretInputJsonSchema, requestSecretsInputJsonSchema } from "@veltic/shared";

const IMAGE = {
  image: Buffer.from("simulator screenshot").toString("base64"),
  mimeType: "image/jpeg",
  screen: { width: 402, height: 874 },
  viewport: { width: 368, height: 800 },
  url: "simulator://workspace-owned-device",
};
interface Reply {
  result?: {
    tools?: Array<{ name: string; inputSchema: { properties: Record<string, unknown>; required?: string[] } }>;
    content?: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0)) await stop();
});

async function mcp(os = "darwin", xcode: string | null = "Xcode 27.0") {
  const root = await mkdtemp(path.join(tmpdir(), "veltic-mcp-"));
  const socket = path.join(root, "agentd.sock");
  const requests: Array<{ method: string | undefined; route: string | undefined; body: Record<string, unknown> }> = [];
  const state = {
    build: { status: "succeeded", summary: "Installed and launched App", image: IMAGE },
    simulatorError: "",
    command: { code: 0, stdout: "Checks passed", stderr: "", timedOut: false },
    processes: [] as Array<{
      name: string;
      displayName?: string;
      repo?: string;
      port?: number;
      recommended?: boolean;
      status: string;
    }>,
  };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
    requests.push({ method: req.method, route: req.url, body });
    let response: unknown;
    switch (req.url) {
      case "/health":
        response = { root, os, arch: "arm64", apple: { xcode, axe: true, serveSim: true }, host: true };
        break;
      case "/apple/build":
        response = state.build;
        break;
      case "/apple/simulator":
        if (state.simulatorError) {
          res.statusCode = 400;
          response = { error: state.simulatorError };
        } else response = { summary: "Simulator captured", tree: "Continue (button)", ...IMAGE };
        break;
      case "/proc/logs":
        response = { lines: [{ seq: 1, text: "Server ready" }], status: "running" };
        break;
      case "/exec":
        response = state.command;
        break;
      case "/proc/start":
      case "/proc/static": {
        response = {
          name: body.name,
          displayName: body.displayName,
          repo: body.repo,
          recommended: body.recommended === true,
          port: req.url === "/proc/static" ? 4311 + state.processes.length : body.port,
          status: "running",
        };
        const process = response as (typeof state.processes)[number];
        if (process.recommended) for (const entry of state.processes) entry.recommended = false;
        state.processes = [...state.processes.filter((entry) => entry.name !== process.name), process];
        break;
      }
      case "/proc/list":
        response = state.processes;
        break;
      default:
        response = { ok: true };
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(response));
  });
  server.listen(socket);
  await once(server, "listening");
  const child = spawn(process.execPath, [new URL("../agentd/mcp.mjs", import.meta.url).pathname], {
    cwd: root,
    env: { ...process.env, VELTIC_ROOT: root, VELTIC_AGENTD_SOCKET: socket, VELTIC_HOST: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  let id = 0;
  const pending = new Map<
    number,
    { resolve: (reply: Reply) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const reply = JSON.parse(line) as Reply & { id: number };
    const waiting = pending.get(reply.id);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    pending.delete(reply.id);
    waiting.resolve(reply);
  });
  child.on("exit", () => {
    for (const waiting of pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error(`MCP exited: ${stderr}`));
    }
    pending.clear();
  });
  cleanup.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await rm(root, { recursive: true, force: true });
  });
  const request = (method: string, params: unknown = {}) =>
    new Promise<Reply>((resolve, reject) => {
      const seq = ++id;
      const timer = setTimeout(() => {
        pending.delete(seq);
        reject(new Error(`MCP ${method} timed out: ${stderr}`));
      }, 8_000);
      pending.set(seq, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: seq, method, params })}\n`);
    });
  const events = async () =>
    (await readFile(path.join(root, ".veltic/cli/events.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { root, requests, state, request, events };
}

describe("native MCP tools", () => {
  it("requests a secret through a secure question and records metadata only", async () => {
    const server = await mcp("linux", null);
    const tools = await server.request("tools/list");
    expect(tools.result?.tools?.find((tool) => tool.name === "request_secret")?.inputSchema).toEqual(
      requestSecretInputJsonSchema,
    );
    const secret = "must-never-be-recorded-123456";
    const result = await server.request("tools/call", {
      name: "request_secret",
      arguments: { name: "BRAVE_API_KEY", why: "Search the web", hosts: ["api.search.brave.com"], value: secret },
    });
    expect(result.result?.isError).toBeUndefined();
    expect(result.result?.content?.[0]?.text).toContain("secure secret field");
    expect(await server.events()).toEqual([
      expect.objectContaining({
        type: "request_secret",
        name: "BRAVE_API_KEY",
        why: "Search the web",
        hosts: ["api.search.brave.com"],
      }),
    ]);
    expect(JSON.stringify(await server.events())).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain(secret);
    for (const args of [
      { name: "bad-name", why: "Search" },
      { name: "KEY", why: " " },
      { name: "KEY", why: "Search", hosts: ["https://api.example.com"] },
      { name: "KEY", why: "Search", hosts: ["API.EXAMPLE.COM"] },
    ]) {
      expect((await server.request("tools/call", { name: "request_secret", arguments: args })).result?.isError).toBe(
        true,
      );
    }
    expect(await server.events()).toHaveLength(1);
  });

  it("requests all keys in one metadata-only panel without stopping the CLI", async () => {
    const server = await mcp("linux", null);
    const listed = await server.request("tools/list");
    expect(listed.result?.tools?.find((tool) => tool.name === "request_secrets")?.inputSchema).toEqual(
      requestSecretsInputJsonSchema,
    );
    const value = "must-never-enter-the-keys-event";
    const secrets = [
      {
        name: "API_KEY",
        why: "Fetch records",
        hosts: ["api.example.com"],
        foundIn: [{ path: ".env.example", line: 4 }],
      },
      {
        name: "NEXT_PUBLIC_KEY",
        why: "Show maps",
        optional: true,
        mode: "app",
        reason: "Built into the browser app.",
        foundIn: [{ path: "src/map.ts", line: 2 }],
      },
    ];
    const result = await server.request("tools/call", {
      name: "request_secrets",
      arguments: { secrets: secrets.map((item) => ({ ...item, value })) },
    });
    expect(result.result?.isError).toBeUndefined();
    expect(result.result?.content?.[0]?.text).toContain("Continue work");
    expect(await server.events()).toEqual([
      expect.objectContaining({ type: "request_secrets", secrets: [secrets[0], { ...secrets[1], hosts: [] }] }),
    ]);
    expect(JSON.stringify(await server.events())).not.toContain(value);
    expect(JSON.stringify(result)).not.toContain(value);
    expect(
      (await server.request("tools/call", { name: "request_secrets", arguments: { secrets: [] } })).result?.isError,
    ).toBe(true);
  });

  it("passes keys and network destinations through the same CLI request and supports network-only requests", async () => {
    const server = await mcp("linux", null);
    const listed = await server.request("tools/list");
    expect(listed.result?.tools?.find((tool) => tool.name === "request_secrets")?.inputSchema).toEqual(
      requestSecretsInputJsonSchema,
    );
    const value = "private-value-must-not-reach-network-events";
    const network = [
      {
        host: "public.api.bsky.app",
        why: "Load public posts",
        foundIn: [{ path: "mockups/lib/discovery.mjs", line: 42 }],
      },
    ];
    const secrets = [{ name: "BLUESKY_PASSWORD", why: "Sign in to Bluesky", hosts: ["bsky.social"], mode: "app" }];
    const combined = await server.request("tools/call", {
      name: "request_secrets",
      arguments: { secrets, network: network.map((item) => ({ ...item, value })), value },
    });
    expect(combined.result?.isError).toBeUndefined();
    expect(combined.result?.content?.[0]?.text).toContain("Continue work");
    const onlyNetwork = await server.request("tools/call", { name: "request_secrets", arguments: { network } });
    expect(onlyNetwork.result?.isError).toBeUndefined();
    expect(await server.events()).toEqual([
      expect.objectContaining({ type: "request_secrets", secrets, network }),
      expect.objectContaining({ type: "request_secrets", secrets: [], network }),
    ]);
    expect(JSON.stringify(await server.events())).not.toContain(value);
  });

  it("refuses malformed network requests without recording or opening a keys panel", async () => {
    const server = await mcp("linux", null);
    for (const network of [
      [{ host: "https://digg.com", why: "Load stories" }],
      [{ host: "digg.com/path", why: "Load stories" }],
      [{ host: "*.digg.com", why: "Load stories" }],
      [{ host: "127.0.0.1", why: "Load stories" }],
      [{ host: "localhost", why: "Load stories" }],
      [{ host: "invalid_host.com", why: "Load stories" }],
      [{ host: "digg.com", why: " " }],
      [{ host: "digg.com", why: "Load stories", foundIn: [{ path: "server.mjs", line: 0 }] }],
    ]) {
      const result = await server.request("tools/call", { name: "request_secrets", arguments: { network } });
      expect(result.result?.isError, JSON.stringify(network)).toBe(true);
    }
    await expect(server.events()).rejects.toThrow(/ENOENT/);
  });

  it("detects repository requirements without reading local dotenv values or symlinks", async () => {
    const server = await mcp("linux", null);
    const repo = path.join(server.root, "app");
    await mkdir(repo);
    await writeFile(path.join(repo, ".env.example"), "API_KEY=\nNEXT_PUBLIC_MAP_KEY=\n");
    await writeFile(path.join(repo, ".env.local"), "PRIVATE_VALUE=must-not-be-read\n");
    await writeFile(
      path.join(repo, "server.ts"),
      "process.env.API_KEY; const optional = process.env.OTHER_KEY || 'off';",
    );
    await symlink(path.join(repo, ".env.local"), path.join(repo, "leak.ts"));
    const result = await server.request("tools/call", {
      name: "detect_configuration",
      arguments: { repository: "app", existingNames: ["API_KEY"] },
    });
    expect(result.result?.isError).toBeUndefined();
    const detected = JSON.parse(result.result!.content![0]!.text!) as {
      secrets: Array<{ name: string; optional: boolean; mode: string }>;
    };
    expect(detected.secrets.map((item) => item.name)).toEqual(["NEXT_PUBLIC_MAP_KEY", "OTHER_KEY"]);
    expect(detected.secrets.find((item) => item.name === "NEXT_PUBLIC_MAP_KEY")?.mode).toBe("app");
    expect(detected.secrets.find((item) => item.name === "OTHER_KEY")?.optional).toBe(true);
    expect(JSON.stringify(result)).not.toContain("must-not-be-read");
    expect(
      (await server.request("tools/call", { name: "detect_configuration", arguments: { repository: ".." } })).result
        ?.isError,
    ).toBe(true);
  });

  it("detects ignored file credentials and keeps the requested file path in secure question metadata", async () => {
    const server = await mcp("linux", null);
    const repository = path.join(server.root, "app");
    await mkdir(path.join(repository, "mockups"), { recursive: true });
    await writeFile(path.join(repository, ".gitignore"), "*-key.txt\n");
    await writeFile(
      path.join(repository, "mockups/server.mjs"),
      'const key = process.env.GEMINI_API_KEY || readFileSync(path.join(__dirname, "gemini-key.txt"), "utf8");',
    );
    await writeFile(path.join(repository, "mockups/gemini-key.txt"), "synthetic-credential-never-returned");
    const result = await server.request("tools/call", {
      name: "detect_configuration",
      arguments: { repository: "app" },
    });
    expect(result.result?.isError).toBeUndefined();
    const detected = JSON.parse(result.result!.content![0]!.text!) as {
      secrets: Array<{ name: string; delivery: { repo: string; path: string } }>;
    };
    expect(detected.secrets).toEqual([
      expect.objectContaining({ name: "GEMINI_API_KEY", delivery: { repo: "app", path: "mockups/gemini-key.txt" } }),
    ]);
    expect(JSON.stringify(result)).not.toContain("synthetic-credential-never-returned");
    await server.request("tools/call", { name: "request_secrets", arguments: { secrets: detected.secrets } });
    expect(await server.events()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "request_secrets",
          secrets: [
            expect.objectContaining({
              name: "GEMINI_API_KEY",
              delivery: { repo: "app", path: "mockups/gemini-key.txt" },
            }),
          ],
        }),
      ]),
    );
    const invalid = await server.request("tools/call", {
      name: "request_secret",
      arguments: { name: "KEY", why: "Read file", delivery: { repo: "app", path: "../outside.key" } },
    });
    expect(invalid.result?.isError).toBe(true);
  });

  it("passes detected server calls into the CLI network request without UI profile links", async () => {
    const server = await mcp("linux", null);
    const repository = path.join(server.root, "app");
    await mkdir(path.join(repository, "mockups/lib"), { recursive: true });
    await writeFile(
      path.join(repository, "mockups/server.mjs"),
      'const key = process.env.BSKY_PASSWORD;\nfetch("https://bsky.social/xrpc/com.atproto.server.createSession");',
    );
    await writeFile(
      path.join(repository, "mockups/lib/discovery.mjs"),
      'export const discover = () => fetch("https://public.api.bsky.app/xrpc/app.bsky.feed.getFeed");',
    );
    await writeFile(
      path.join(repository, "mockups/profile.tsx"),
      'export const profile = <a href="https://x.com/siftly">Siftly</a>;',
    );
    const result = await server.request("tools/call", {
      name: "detect_configuration",
      arguments: { repository: "app" },
    });
    expect(result.result?.isError).toBeUndefined();
    const detected = JSON.parse(result.result!.content![0]!.text!) as {
      secrets: unknown[];
      network: Array<{ host: string; foundIn: Array<{ path: string; line: number }> }>;
    };
    expect(detected.network.map(({ host }) => host)).toEqual(["bsky.social", "public.api.bsky.app"]);
    expect(detected.network[1]?.foundIn).toEqual([{ path: "mockups/lib/discovery.mjs", line: 1 }]);
    const requested = await server.request("tools/call", {
      name: "request_secrets",
      arguments: { secrets: detected.secrets, network: detected.network },
    });
    expect(requested.result?.isError).toBeUndefined();
    expect(await server.events()).toEqual([
      expect.objectContaining({ type: "request_secrets", network: detected.network }),
    ]);
  });

  it("lists native tools only on a Mac with Xcode and caches health per MCP process", async () => {
    for (const [os, xcode, expected] of [
      ["linux", "Xcode fake", false],
      ["darwin", null, false],
      ["darwin", "Xcode 27.0", true],
    ] as const) {
      const server = await mcp(os, xcode);
      const listed = await server.request("tools/list");
      const names = listed.result!.tools!.map((tool) => tool.name);
      expect(names).toContain("browser");
      expect(names.includes("xcode_build_run")).toBe(expected);
      expect(names.includes("simulator")).toBe(expected);
      await server.request("tools/list");
      expect(server.requests.filter((r) => r.route === "/health")).toHaveLength(1);
      const called = await server.request("tools/call", {
        name: "simulator",
        arguments: { action: "tap", x: 20, y: 40 },
      });
      expect(called.error).toEqual(expected ? undefined : { code: -32602, message: "Unknown tool simulator" });
      expect(server.requests.some((r) => r.route?.startsWith("/apple/"))).toBe(expected);
    }
  });

  it("builds and captures the simulator, returning images and recording conversation thumbnails", async () => {
    const server = await mcp();
    const input = { cwd: "native-app", scheme: "App", platform: "ios", device: "workspace-owned-device" };
    const built = await server.request("tools/call", { name: "xcode_build_run", arguments: input });
    expect(server.requests.find((r) => r.route === "/apple/build")?.body).toEqual(input);
    expect(built.result?.isError).toBeUndefined();
    expect(built.result?.content).toContainEqual({ type: "image", data: IMAGE.image, mimeType: IMAGE.mimeType });
    expect(built.result?.content?.[0]?.text).toContain("402×874 points");
    const captured = await server.request("tools/call", {
      name: "simulator",
      arguments: { action: "screenshot", device: input.device },
    });
    expect(captured.result?.content?.[0]?.text).toContain("Continue (button)");
    expect(captured.result?.content?.[1]).toMatchObject({ type: "image", data: IMAGE.image });
    const shots = await server.events();
    expect(shots).toHaveLength(2);
    for (const shot of shots) {
      expect(shot).toMatchObject({
        type: "shot",
        url: IMAGE.url,
        mimeType: IMAGE.mimeType,
        viewport: "Native 402×874 pt",
      });
      expect(String(shot.path)).toMatch(/^\.veltic\/shots\//);
      expect(await readFile(path.join(server.root, String(shot.path)))).toEqual(Buffer.from(IMAGE.image, "base64"));
    }
  });

  it("marks a failed build or simulator request as an error", async () => {
    const server = await mcp();
    server.state.build = { ...server.state.build, status: "failed", summary: "App.swift:12: missing argument" };
    const built = await server.request("tools/call", { name: "xcode_build_run", arguments: { scheme: "App" } });
    expect(built.result).toMatchObject({
      isError: true,
      content: [expect.objectContaining({ text: expect.stringContaining("missing argument") }), expect.anything()],
    });
    server.state.simulatorError = "AXe is missing. Install the pinned helper in Veltic Host.";
    const tapped = await server.request("tools/call", {
      name: "simulator",
      arguments: { action: "tap", label: "Continue" },
    });
    expect(tapped.result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("AXe is missing") }],
    });
  });

  it("normalizes a host repository path before starting an app", async () => {
    const server = await mcp();
    await server.request("tools/call", {
      name: "start_app",
      arguments: {
        name: "Web App",
        command: "node server.js",
        cwd: `${server.root}/repo`,
        port: 4300,
        description: "Start the app",
        recommended: true,
      },
    });
    expect(server.requests.find((r) => r.route === "/proc/start")?.body).toEqual({
      name: "repo-web-app",
      displayName: "Web App",
      command: "node server.js",
      cwd: "repo",
      port: 4300,
      repo: "repo",
      recommended: true,
    });
    expect((await server.events())[0]).toMatchObject({
      type: "app",
      name: "repo-web-app",
      displayName: "Web App",
      cwd: "repo",
      repo: "repo",
      port: 4300,
      recommended: true,
      description: "Start the app",
    });
  });

  it("requires a short description before executing commands or starting previews", async () => {
    const server = await mcp("linux", null);
    const listed = await server.request("tools/list");
    for (const [name, args] of [
      ["run_command", { command: "pnpm test" }],
      ["start_app", { name: "site", command: "pnpm dev", port: 3000 }],
      ["serve_static", { name: "mockups", repo: "design", dir: "." }],
    ] as const) {
      const schema = listed.result?.tools?.find((tool) => tool.name === name)?.inputSchema;
      expect(schema?.required).toContain("description");
      expect(schema?.properties.description).toMatchObject({ maxLength: 80 });
      for (const description of [undefined, " ", "x".repeat(81), "Start\npreview"]) {
        const result = await server.request("tools/call", { name, arguments: { ...args, description } });
        expect(result.result?.isError).toBe(true);
        expect(result.result?.content?.[0]?.text).toContain("plain description");
      }
    }
    expect(server.requests.map((request) => request.route)).toEqual(["/health"]);
  });

  it("runs described commands in their repository and reports actual command status", async () => {
    const server = await mcp("linux", null);
    const result = await server.request("tools/call", {
      name: "run_command",
      arguments: {
        command: "pnpm typecheck && pnpm lint",
        cwd: `${server.root}/app`,
        description: "Run type check and lint",
        timeout_seconds: 90,
      },
    });
    expect(server.requests.find((request) => request.route === "/exec")?.body).toEqual({
      command: "pnpm typecheck && pnpm lint",
      cwd: "app",
      timeoutMs: 90_000,
    });
    expect(result.result?.content?.[0]?.text).toContain("Exit code 0\nChecks passed");
    expect(result.result?.isError).toBe(false);
    server.state.command = { code: 124, stdout: "", stderr: "Command exceeded its limit", timedOut: true };
    const timedOut = await server.request("tools/call", {
      name: "run_command",
      arguments: { command: "long-command", description: "Check the build", timeout_seconds: 10_000 },
    });
    expect(timedOut.result?.content?.[0]?.text).toContain("Exit code 124 (timed out)\nCommand exceeded its limit");
    expect(timedOut.result?.isError).toBe(true);
    expect(server.requests.at(-1)?.body).toMatchObject({ cwd: ".", timeoutMs: 900_000 });
  });

  it("serves static repositories and records actual process metadata", async () => {
    const server = await mcp("linux", null);
    const input = {
      repo: "design",
      dir: "mockups",
      name: "mockups",
      description: "Open the design mockups",
      recommended: true,
    };
    const result = await server.request("tools/call", { name: "serve_static", arguments: input });
    expect(server.requests.find((request) => request.route === "/proc/static")?.body).toEqual({
      ...input,
      name: "design-mockups",
      displayName: "mockups",
    });
    expect(result.result?.content?.[0]?.text).toBe("design-mockups: running on port 4311.");
    expect(await server.events()).toEqual([
      expect.objectContaining({
        type: "app",
        repo: "design",
        name: "design-mockups",
        displayName: "mockups",
        description: input.description,
        port: 4311,
        status: "running",
        recommended: true,
        service: "web",
      }),
    ]);
    expect(server.requests.some((request) => request.route === "/exec")).toBe(false);
  });

  it("records plan updates without creating a command or app event", async () => {
    const server = await mcp("linux", null);
    const items = [
      { id: "map", text: "Map both repositories", status: "in_progress" },
      { id: "install", text: "Install dependencies in parallel", status: "pending" },
      { id: "preview", text: "Start every runnable repository", status: "pending" },
    ];
    const result = await server.request("tools/call", { name: "plan", arguments: { items } });
    expect(result.result?.isError).toBeUndefined();
    expect(await server.events()).toEqual([expect.objectContaining({ type: "plan", items })]);
    expect(server.requests).toHaveLength(0);
    for (const invalid of [
      [],
      [{ id: "bad", text: "Invalid", status: "running" }],
      items.map((item) => ({ ...item, status: "in_progress" })),
    ]) {
      expect(
        (await server.request("tools/call", { name: "plan", arguments: { items: invalid } })).result?.isError,
      ).toBe(true);
    }
    expect(await server.events()).toHaveLength(1);
  });

  it("recommends only a preview with a running process and declared port", async () => {
    const server = await mcp("linux", null);
    server.state.processes = [
      { name: "app-site", displayName: "site", repo: "app", port: 3000, status: "running" },
      { name: "design-mockups", displayName: "mockups", repo: "design", port: 4311, status: "stopped" },
      { name: "app-install", displayName: "install", repo: "app", status: "running" },
    ];
    const missing = await server.request("tools/call", { name: "recommend_preview", arguments: { name: "missing" } });
    expect(missing.result?.isError).toBe(true);
    expect(missing.result?.content?.[0]?.text).toContain("unique app name");
    for (const name of ["mockups", "install"]) {
      const result = await server.request("tools/call", { name: "recommend_preview", arguments: { name } });
      expect(result.result?.isError).toBe(true);
      expect(result.result?.content?.[0]?.text).toContain("Choose a running preview app");
    }
    const result = await server.request("tools/call", { name: "recommend_preview", arguments: { name: "site" } });
    expect(result.result?.content?.[0]?.text).toBe("Recommended app-site.");
    expect(await server.events()).toEqual([expect.objectContaining({ type: "recommend_preview", name: "app-site" })]);
  });

  it("keeps same-name previews in different repositories and disambiguates recommendations", async () => {
    const server = await mcp("linux", null);
    for (const repo of ["alpha", "beta"]) {
      const result = await server.request("tools/call", {
        name: "serve_static",
        arguments: { name: "site", repo, dir: ".", description: `Open ${repo}` },
      });
      expect(result.result?.isError).toBeUndefined();
    }
    expect(server.state.processes).toEqual([
      expect.objectContaining({
        name: "alpha-site",
        displayName: "site",
        repo: "alpha",
        port: 4311,
        status: "running",
      }),
      expect.objectContaining({ name: "beta-site", displayName: "site", repo: "beta", port: 4312, status: "running" }),
    ]);
    const ambiguous = await server.request("tools/call", { name: "recommend_preview", arguments: { name: "site" } });
    expect(ambiguous.result?.isError).toBe(true);
    expect(ambiguous.result?.content?.[0]?.text).toContain("unique app name");
    const selected = await server.request("tools/call", {
      name: "recommend_preview",
      arguments: { name: "site", repo: "beta" },
    });
    expect(selected.result?.content?.[0]?.text).toBe("Recommended beta-site.");
    expect((await server.events()).at(-1)).toMatchObject({ type: "recommend_preview", name: "beta-site" });
    const freedBefore = server.requests.filter((request) => request.route === "/port/free").length;
    const colliding = await server.request("tools/call", {
      name: "start_app",
      arguments: {
        name: "site",
        repo: "other",
        cwd: "other",
        port: 4311,
        command: "pnpm dev",
        description: "Start the other site",
      },
    });
    expect(colliding.result?.isError).toBe(true);
    expect(colliding.result?.content?.[0]?.text).toContain("Port 4311 is used by alpha");
    expect(server.requests.filter((request) => request.route === "/port/free")).toHaveLength(freedBefore);
    expect(server.state.processes).toHaveLength(2);
  });

  it("keeps long process identities bounded and distinct while preserving service labels", async () => {
    const server = await mcp("linux", null);
    const service = "preview".repeat(16);
    for (const repo of ["alpha", "beta"]) {
      await server.request("tools/call", {
        name: "serve_static",
        arguments: { repo, name: service, dir: ".", description: `Open ${repo}` },
      });
    }
    const [alpha, beta] = server.state.processes;
    expect(alpha?.name.length).toBeLessThanOrEqual(76);
    expect(beta?.name.length).toBeLessThanOrEqual(76);
    expect(alpha?.name).not.toBe(beta?.name);
    expect(alpha?.displayName).toBe(service);
    expect(beta?.displayName).toBe(service);
  });
});
