import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import https from "node:https";
import type { BrokeredSecret, EgressDeniedEvent, EgressPolicy, SecretUseEvent, SandboxRef } from "./types.ts";
import type {
  NativeBuildInput,
  NativeBuildResult,
  NativeState,
  SimulatorInput,
  SimulatorResult,
  SandboxDataDeclaration,
} from "@veltic/shared";
import { classifyKnownHost, REPO_CONFIGURATION_PROVIDERS } from "@veltic/shared";
import { sandboxConnection } from "./connectors.ts";

/* The control plane's client for agentd (../agentd/). Drivers put these files in the sandbox at
   /opt/veltic and run agentd.mjs. */
export const AGENTD_DIR = new URL("../agentd/", import.meta.url).pathname;
const AGENTD_NAMES = [
  "agentd.mjs",
  "browser.mjs",
  "environment.mjs",
  "static.mjs",
  "mcp.mjs",
  "configuration.mjs",
  "host.mjs",
  "apple.mjs",
  "android.mjs",
  "inputs.mjs",
  "git.mjs",
  "egressrules.mjs",
  "egressproxy.mjs",
  "egressinit.mjs",
  "isolation.mjs",
  "backup.mjs",
  "egressca.mjs",
  "egresssecrets.mjs",
  "egressadmin.mjs",
];
export const AGENTD_FILES: Record<string, string> = {
  ...Object.fromEntries(
    AGENTD_NAMES.map((name) => [name, readFileSync(new URL(`../agentd/${name}`, import.meta.url), "utf8")]),
  ),
  "publicaddress.mjs": readFileSync(new URL("../../shared/src/public-address.mjs", import.meta.url), "utf8"),
  "repoconfig.mjs": readFileSync(new URL("../../shared/src/domain/repo-config-runtime.mjs", import.meta.url), "utf8"),
  "repoconfigproviders.mjs": `export default ${JSON.stringify(REPO_CONFIGURATION_PROVIDERS)};`,
};
/* What a current agentd reports from /health (VERSION in agentd.mjs). */
export const AGENTD_VERSION = Object.values(AGENTD_FILES)
  .reduce((hash, content) => hash.update(content), createHash("sha256"))
  .digest("hex")
  .slice(0, 12);
let bundleDirectory: string | undefined;
export function agentdBundleDirectory() {
  if (bundleDirectory) return bundleDirectory;
  const directory = mkdtempSync(join(tmpdir(), "veltic-agentd-"));
  for (const [name, source] of Object.entries(AGENTD_FILES))
    writeFileSync(join(directory, name), source, { mode: 0o644 });
  bundleDirectory = directory;
  return directory;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}
export interface ExecOutput {
  stdout: string;
  stderr: string;
  /* Combined output in arrival order. Retains a bounded prefix so sanitizers never receive
     a tail whose leading characters have been cut out of the middle of a secret. */
  output: string;
  truncated?: boolean;
}
export interface WorkspaceHealth {
  ok: boolean;
  version?: string;
  bootedAt?: number;
  root: string;
  agentdDir: string;
  host: boolean;
  os: string;
  arch: string;
  apple: { xcode: string | null; axe: boolean; serveSim: boolean } | null;
  /* android: the Android SDK on this host, when one is installed. */
  android: AndroidHealth | null;
}
export interface AndroidHealth {
  sdk: string;
  adb: string;
  emulator: string | null;
  avdmanager: string | null;
  java: string | null;
  javaHome: string | null;
  kvm: boolean | null;
  systemImages: string[];
}
export const hasAndroidSdk = (health: Pick<WorkspaceHealth, "android">) =>
  !!(health.android?.sdk && health.android.emulator && health.android.java && health.android.systemImages.length);
const healthCache = new Map<string, { expires: number; value: Promise<WorkspaceHealth> }>();
export interface RepoChanges {
  changed: Record<string, string>;
  deleted: string[];
  skipped: string[];
  warnings?: Array<{ file: string; size: number; limit: number; reason: string }>;
  baseSha?: string;
  metadata?: Record<
    string,
    { size: number; kind: "text" | "image" | "binary"; hash: string; changed: boolean; storage: "sandbox" }
  >;
}
export interface ProcessInfo {
  pid?: number;
  name: string;
  displayName?: string;
  command: string;
  cwd: string;
  /* The port a preview app serves, when it was started with one. */
  port?: number | null;
  repo?: string | null;
  recommended?: boolean;
  status: "running" | "stopping" | "stopped" | "exited";
  exitCode: number | null;
  signal?: string | null;
  stopReason?: string | null;
  restartPolicy?: "never" | "on-failure-once";
  restartCount?: number;
  lastOomAt?: number | null;
  startedAt: number;
  lastSeq: number;
}
export interface BrowseInput {
  port: number;
  path?: string;
  viewport?: "desktop" | "tablet" | "mobile";
  colorScheme?: "light" | "dark";
  fullPage?: boolean;
  actions?: BrowseStep[];
}
export interface BrowseStep {
  action: "click" | "fill" | "press" | "hover" | "select" | "scroll" | "wait" | "goto";
  selector?: string;
  text?: string;
  value?: string;
  key?: string;
  path?: string;
  ms?: number;
  y?: number;
}
export interface BrowseResult {
  url: string;
  title: string;
  status: number | null;
  text: string;
  viewport: { width: number; height: number };
  /* The whole page's height, and where the screenshot starts in it. */
  page: { height: number; top: number };
  steps: string[];
  console: string[];
  image: string;
  mimeType: string;
}
export interface Tail {
  text: string;
  /* Where the next read starts: always after a complete line. */
  offset: number;
  size: number;
  missing?: boolean;
}
export interface StartProcess {
  name: string;
  displayName?: string;
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  port?: number;
  repo?: string;
  recommended?: boolean;
  /* Keep stdin open for writeInput; with pty, run it in a pseudo-terminal. */
  stdin?: boolean;
  pty?: boolean;
  restartPolicy?: "never" | "on-failure-once";
}
export interface ServeStaticInput {
  repo: string;
  dir: string;
  name: string;
  displayName?: string;
  recommended?: boolean;
}
export interface LogLines {
  lines: Array<{ seq: number; text: string }>;
  status: ProcessInfo["status"] | "missing";
  exitCode?: number | null;
  stopReason?: string | null;
  restartCount?: number;
  lastOomAt?: number | null;
}

export class Agentd {
  private readonly ref: SandboxRef;
  private readonly token: string;
  constructor(ref: SandboxRef, token: string) {
    this.ref = ref;
    this.token = token;
  }
  /* Headers for any request to agentd, including proxied preview traffic. */
  get headers(): Record<string, string> {
    return { ...this.ref.headers, authorization: `Bearer ${this.token}` };
  }
  get url() {
    return this.ref.url;
  }
  get connectionOptions() {
    return sandboxConnection(this.ref);
  }
  /* node:http rather than fetch: fetch gives up on any response slower than five minutes,
     and a build or test run can take longer. The only limit is the caller's. */
  private call<T>(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
    const url = new URL(path, this.ref.url);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers = {
      ...this.headers,
      ...(payload ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) } : {}),
    };
    return new Promise<T>((resolve, reject) => {
      const request = (url.protocol === "https:" ? https : http).request(
        url,
        { method, headers, ...this.connectionOptions },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("error", reject);
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            if ((res.statusCode ?? 500) >= 400)
              return reject(new Error(`agentd ${path} failed (${res.statusCode}): ${text.slice(0, 300)}`));
            try {
              resolve(JSON.parse(text) as T);
            } catch (error) {
              reject(error instanceof Error ? error : new Error(String(error)));
            }
          });
        },
      );
      const timer = setTimeout(
        () => request.destroy(new Error(`agentd ${path} took longer than ${Math.round(timeoutMs / 1000)}s`)),
        timeoutMs,
      );
      request.on("close", () => clearTimeout(timer));
      request.on("error", reject);
      request.end(payload);
    });
  }
  health() {
    return this.call<WorkspaceHealth>("GET", "/health", undefined, 15_000);
  }
  egressPolicy(policy: EgressPolicy) {
    return this.call<{ ok: true }>("POST", "/egress/policy", policy);
  }
  /* Replaces the brokered secrets the egress proxy holds, in memory only. `intercepting: false`
     means the workspace can't trust the proxy's CA (a Docker sandbox created before the broker),
     so no value is ever sent. Invalid secrets are left out and listed in `rejected`, without
     values. A proxy running code older than the broker answers 404. */
  egressSecrets(secrets: BrokeredSecret[]) {
    return this.call<{
      ok: true;
      intercepting: boolean;
      rejected: Array<{ index: number; id: string | null; error: string }>;
    }>("POST", "/egress/secrets", { secrets });
  }
  /* Secret uses alone; `egressEvents` returns them too as `uses`, on the same cursor. */
  egressSecretEvents(after = 0) {
    return this.call<{ events: SecretUseEvent[]; cursor: number; generation: string }>(
      "POST",
      "/egress/secret-events",
      { after },
    );
  }
  async egressEvents(after = 0) {
    const result = await this.call<{
      events: EgressDeniedEvent[];
      uses?: SecretUseEvent[];
      cursor: number;
      generation: string;
    }>("POST", "/egress/events", {
      after,
    });
    return {
      ...result,
      events: result.events.map((event) => {
        const knownHost = classifyKnownHost(event.host);
        return knownHost ? { ...event, knownHost } : event;
      }),
    };
  }
  async workspaceHealth(): Promise<WorkspaceHealth> {
    const key = `${this.url}:${this.token}:${JSON.stringify(this.ref.headers)}`;
    const cached = healthCache.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;
    const value = this.health()
      .then((health) => ({
        ...health,
        root: health.root ?? "/workspace",
        agentdDir: health.agentdDir ?? "/opt/veltic",
        host: health.host ?? false,
        os: health.os ?? "linux",
        arch: health.arch ?? "x64",
        apple: health.apple ?? null,
        android: health.android ?? null,
      }))
      .catch((error: unknown) => {
        healthCache.delete(key);
        throw error;
      });
    healthCache.set(key, { expires: Date.now() + 60_000, value });
    if (healthCache.size > 500) healthCache.delete(healthCache.keys().next().value!);
    return value;
  }
  appleState() {
    return this.call<NativeState>("GET", "/apple/state", undefined, 120_000);
  }
  appleDiscover(input: { cwd?: string } = {}) {
    return this.call<NativeState["projects"]>("POST", "/apple/discover", input, 120_000);
  }
  appleBuild(input: NativeBuildInput) {
    return this.call<NativeBuildResult>("POST", "/apple/build", input, 31 * 60_000);
  }
  appleBuildStart(input: NativeBuildInput & { id: string }) {
    return this.call<{ accepted: true }>("POST", "/apple/build/start", input, 30_000);
  }
  simulator(input: SimulatorInput) {
    /* android: emulator actions ride the same operation, routed by platform. */
    if (input.platform === "android") return this.emulator(input);
    return this.call<SimulatorResult>("POST", "/apple/simulator", input, 210_000);
  }
  /* android */
  androidState() {
    return this.call<NativeState>("GET", "/android/state", undefined, 120_000);
  }
  androidDiscover(input: { cwd?: string } = {}) {
    return this.call<NativeState["projects"]>("POST", "/android/discover", input, 120_000);
  }
  androidBuild(input: NativeBuildInput) {
    return this.call<NativeBuildResult>("POST", "/android/build", input, 31 * 60_000);
  }
  androidBuildStart(input: NativeBuildInput & { id: string }) {
    return this.call<{ accepted: true }>("POST", "/android/build/start", input, 30_000);
  }
  emulator(input: SimulatorInput) {
    return this.call<SimulatorResult>("POST", "/android/emulator", input, 330_000);
  }
  appleStream(input: { device?: string } = {}) {
    return this.simulator({ ...input, action: "stream" });
  }
  /* Whether the sandbox runs the agentd this control plane ships. */
  async current() {
    return (await this.health()).version === AGENTD_VERSION;
  }
  exec(command: string, options: { cwd?: string; timeoutMs?: number; env?: Record<string, string> } = {}) {
    const timeoutMs = options.timeoutMs ?? 120_000;
    return this.call<ExecResult>("POST", "/exec", { command, ...options, timeoutMs }, timeoutMs + 10_000);
  }
  /* Old daemons ignore the stream flag and return the usual JSON result, so the command is
     executed once even when the sandbox has not yet received this protocol extension. */
  execStream(
    command: string,
    options: { cwd?: string; timeoutMs?: number; env?: Record<string, string> },
    onOutput: (snapshot: ExecOutput) => void | Promise<void>,
  ): Promise<ExecResult> {
    const timeoutMs = options.timeoutMs ?? 120_000;
    const url = new URL("/exec", this.ref.url);
    const payload = JSON.stringify({ command, ...options, timeoutMs, stream: true });
    return new Promise((resolve, reject) => {
      const request = (url.protocol === "https:" ? https : http).request(
        url,
        {
          method: "POST",
          ...this.connectionOptions,
          headers: {
            ...this.headers,
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(payload)),
          },
        },
        (response) => {
          const streaming = response.headers["content-type"]?.includes("application/x-ndjson");
          let pending = "";
          let result: ExecResult | undefined;
          let updates = Promise.resolve();
          let updating = false;
          let nextOutput: ExecOutput | undefined;
          const fail = (error: unknown) => {
            request.destroy();
            reject(error instanceof Error ? error : new Error(String(error)));
          };
          const update = (snapshot: ExecOutput) => {
            nextOutput = snapshot;
            if (updating) return;
            updating = true;
            updates = (async () => {
              while (nextOutput) {
                const current = nextOutput;
                nextOutput = undefined;
                await onOutput(current);
              }
            })().finally(() => (updating = false));
            void updates.catch(fail);
          };
          const entry = (line: string) => {
            if (!line.trim()) return;
            const event = JSON.parse(line) as ExecOutput & ExecResult & { type: string; error?: string };
            if (event.type === "output") {
              update(event);
            } else if (event.type === "result") result = event;
            else throw new Error(event.error ?? "Invalid command stream event");
          };
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => {
            pending += chunk;
            if (!streaming || (response.statusCode ?? 500) >= 400) return;
            try {
              let newline;
              while ((newline = pending.indexOf("\n")) >= 0) {
                entry(pending.slice(0, newline));
                pending = pending.slice(newline + 1);
              }
            } catch (error) {
              fail(error);
            }
          });
          response.on("error", fail);
          response.on("end", () => {
            void (async () => {
              if ((response.statusCode ?? 500) >= 400)
                throw new Error(`agentd /exec failed (${response.statusCode}): ${pending.slice(0, 300)}`);
              if (streaming) {
                entry(pending);
                await updates;
                if (!result) throw new Error("agentd /exec stream ended without a result");
              } else {
                result = JSON.parse(pending) as ExecResult;
                await onOutput({ ...result, output: [result.stdout, result.stderr].filter(Boolean).join("\n") });
              }
              resolve({ code: result.code, stdout: result.stdout, stderr: result.stderr, timedOut: result.timedOut });
            })().catch(fail);
          });
        },
      );
      const timer = setTimeout(
        () => request.destroy(new Error(`agentd /exec took longer than ${Math.round((timeoutMs + 10_000) / 1000)}s`)),
        timeoutMs + 10_000,
      );
      request.on("close", () => clearTimeout(timer));
      request.on("error", reject);
      request.end(payload);
    });
  }
  backupDatabase(declaration: SandboxDataDeclaration) {
    return this.call<{ base64: string }>("POST", "/data/backup", declaration, 130_000);
  }
  restoreDatabase(input: { declaration: SandboxDataDeclaration; base64: string }) {
    return this.call<{ ok: true }>("POST", "/data/restore", input, 130_000);
  }
  /* Text files, or with base64 binary files given as base64. */
  writeFiles(files: Record<string, string>, options: { base64?: boolean; mode?: number } = {}) {
    return this.call<{ ok: true }>(
      "POST",
      "/files/write",
      {
        files,
        ...(options.base64 ? { encoding: "base64" } : {}),
        ...(options.mode === undefined ? {} : { mode: options.mode }),
      },
      120_000,
    );
  }
  /* Text comes back as content; with binary, other files up to 10 MB come back as base64. */
  readFile(path: string, options: { binary?: boolean } = {}) {
    return this.call<{ content: string | null; base64?: string; missing?: boolean; size?: number }>(
      "POST",
      "/files/read",
      { path, ...options },
    );
  }
  /* Opens an app running in the sandbox in a headless browser and returns a screenshot. */
  browse(input: BrowseInput) {
    return this.call<BrowseResult>("POST", "/browser", input, 130_000);
  }
  deleteFiles(paths: string[]) {
    return this.call<{ ok: true }>("POST", "/files/delete", { paths });
  }
  hostedRepo(input: {
    repo: string;
    publishedUrl: string;
    privateUrl: string;
    token: string;
    base: string;
    reset?: boolean;
  }) {
    return this.call<{ ok: true; restored?: boolean }>("POST", "/repo/hosted", input, 120_000);
  }
  syncGit(repo: string) {
    return this.call<{ ok: true }>("POST", "/repo/sync", { repo }, 120_000);
  }
  seed(repo: string, files: Record<string, string>) {
    return this.call<ExecResult>("POST", "/repo/seed", { repo, files }, 120_000);
  }
  changes(repo: string) {
    return this.call<RepoChanges>("POST", "/repo/changes", { repo }, 60_000);
  }
  startProcess(input: StartProcess) {
    return this.call<ProcessInfo>("POST", "/proc/start", input);
  }
  serveStatic(input: ServeStaticInput) {
    return this.call<ProcessInfo>("POST", "/proc/static", input);
  }
  /* Writes to a running process's stdin (it must have been started with stdin or pty). */
  writeInput(name: string, data: string) {
    return this.call<{ ok: boolean }>("POST", "/proc/input", { name, data });
  }
  /* A file's new complete lines from a byte offset. */
  tail(path: string, offset = 0) {
    return this.call<Tail>("POST", "/files/tail", { path, offset }, 60_000);
  }
  /* Stops whatever listens on the port, even if agentd didn't start it. */
  freePort(port: number) {
    return this.call<{ killed: number[] }>("POST", "/port/free", { port });
  }
  stopProcess(name: string) {
    return this.call<{ ok: true }>("POST", "/proc/stop", { name });
  }
  processes() {
    return this.call<ProcessInfo[]>("GET", "/proc/list");
  }
  logs(name: string, after = 0) {
    return this.call<LogLines>("POST", "/proc/logs", { name, after });
  }
  /* Waits until agentd answers, after a create or start. */
  async ready(timeoutMs = 90_000) {
    const until = Date.now() + timeoutMs;
    let last: unknown;
    while (Date.now() < until) {
      try {
        if ((await this.health()).ok) return;
      } catch (error) {
        last = error;
      }
      await new Promise((r) => setTimeout(r, 750));
    }
    throw new Error(`The sandbox didn't come up in time: ${String(last)}`);
  }
}
