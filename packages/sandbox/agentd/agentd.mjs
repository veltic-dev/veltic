/* agentd: the daemon inside a Veltic sandbox. The control plane is its only client and
   every request carries the sandbox's bearer token. It runs commands, reads and writes the
   workspace's files, keeps named app processes with their logs, and proxies preview
   traffic (HTTP and WebSocket) to an app port, and opens those apps in a headless browser
   (browser.mjs). Inside the sandbox, a local socket serves the app and browser routes to
   Veltic's MCP server (mcp.mjs), which coding CLIs use. No dependencies; Node 22 or later. */
import { hostedGit } from "./git.mjs";
import { createDatabaseBackups } from "./backup.mjs";
import { spawn } from "node:child_process";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { closeSync, constants, existsSync, readFileSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { browse, closeBrowsers, isBrowserPort } from "./browser.mjs";
import { createAndroid } from "./android.mjs";
import { createApple } from "./apple.mjs";
import { prepareHostEnvironment, ptyCommand } from "./host.mjs";
import { QUIET_TELEMETRY_ENV } from "./environment.mjs";

const tokenFd = process.env.VELTIC_AGENTD_TOKEN_FD ? Number(process.env.VELTIC_AGENTD_TOKEN_FD) : null;
const TOKEN = tokenFd === null ? (process.env.VELTIC_AGENTD_TOKEN ?? "") : readFileSync(tokenFd, "utf8");
if (tokenFd !== null) closeSync(tokenFd);
delete process.env.VELTIC_AGENTD_TOKEN_FD;
delete process.env.VELTIC_AGENTD_TOKEN;
const PORT = Number(process.env.VELTIC_AGENTD_PORT ?? 8080);
const ROOT = path.resolve(process.env.VELTIC_ROOT ?? "/workspace");
const HOST = process.env.VELTIC_HOST === "1";
const AGENTD_DIR = process.env.VELTIC_AGENTD_DIR ?? "/opt/veltic";
for (const [name, value] of Object.entries(QUIET_TELEMETRY_ENV)) process.env[name] ??= value;
process.env.VELTIC_ROOT = ROOT;
process.env.VELTIC_AGENTD_DIR = AGENTD_DIR;
if (process.env.VELTIC_TOOLS_DIR)
  process.env.PATH = `${process.env.VELTIC_TOOLS_DIR}${path.delimiter}${process.env.PATH ?? ""}`;
const OUTPUT_LIMIT = 200_000;
const FILE_LIMIT = 256_000;
const BINARY_LIMIT = 10_000_000;
const BINARY_PREFIX = "\u0001veltic:base64:";
const TAIL_LIMIT = 512_000;
/* Where processes in the sandbox reach agentd without the token (mcp.mjs). */
export const LOCAL_SOCKET =
  process.env.VELTIC_AGENTD_SOCKET ?? (HOST ? path.join(ROOT, ".veltic/agentd.sock") : "/tmp/veltic-agentd.sock");
process.env.VELTIC_AGENTD_SOCKET = LOCAL_SOCKET;
const APPLE_ENV = HOST ? await prepareHostEnvironment(ROOT) : process.env;
const LOG_LINES = 400;
// oxlint-disable-next-line no-control-regex -- terminal colour codes are control characters
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
const SKIP = /(^|\/)(node_modules|\.git|dist|build|\.next|\.vite|coverage|\.turbo|\.cache)(\/|$)/;

/* The hash of agentd's own files, so the control plane can tell a sandbox runs an old one. */
const VERSION = [
  "./agentd.mjs",
  "./browser.mjs",
  "./environment.mjs",
  "./static.mjs",
  "./mcp.mjs",
  "./configuration.mjs",
  "./host.mjs",
  "./apple.mjs",
  "./android.mjs",
  "./inputs.mjs",
  "./git.mjs",
  "./egressrules.mjs",
  "./egressproxy.mjs",
  "./egressinit.mjs",
  "./isolation.mjs",
  "./backup.mjs",
  "./egressca.mjs",
  "./egresssecrets.mjs",
  "./egressadmin.mjs",
  "./publicaddress.mjs",
  "./repoconfig.mjs",
  "./repoconfigproviders.mjs",
]
  .filter((file) => existsSync(new URL(file, import.meta.url)))
  .reduce((hash, file) => hash.update(readFileSync(new URL(file, import.meta.url))), createHash("sha256"))
  .digest("hex")
  .slice(0, 12);

/* When this agentd started: older than the sandbox's last stop means it was resumed, not booted. */
const BOOTED_AT = Date.now();

if (!TOKEN) throw new Error("VELTIC_AGENTD_TOKEN is required");

const authorized = (req) => {
  const given = Buffer.from(String(req.headers.authorization ?? "").replace(/^Bearer /, ""));
  const want = Buffer.from(TOKEN);
  return given.length === want.length && timingSafeEqual(given, want);
};
const inside = (relative = ".") => {
  const full = path.resolve(ROOT, relative);
  if (full !== ROOT && !full.startsWith(`${ROOT}/`))
    throw Object.assign(new Error("Path is outside the workspace"), { status: 400 });
  return full;
};
const cap = (text) => (text.length > OUTPUT_LIMIT ? `…${text.slice(-OUTPUT_LIMIT)}` : text);

/* ---------- Commands ---------- */
/* Nothing runs interactively: stdin is closed and the usual prompts are off, so a command that
   would ask for input (a password, a pager, "Ok to proceed?") fails or proceeds at once instead
   of waiting until it times out. */
const UNATTENDED = {
  CI: "1",
  DEBIAN_FRONTEND: "noninteractive",
  GIT_TERMINAL_PROMPT: "0",
  PAGER: "cat",
  GIT_PAGER: "cat",
  npm_config_yes: "true",
};
const commands = new Set();
function run(command, { cwd = ".", timeoutMs = 120_000, env = {} } = {}, onOutput) {
  return new Promise((resolve) => {
    const child = spawn("bash", [HOST ? "-c" : "-lc", command], {
      cwd: inside(cwd),
      env: { ...process.env, ...env, ...UNATTENDED, VELTIC_AGENTD_TOKEN: "" },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    commands.add(child);
    let stdout = "";
    let stderr = "";
    let output = "";
    let outputTruncated = false;
    let outputTimer;
    let lastOutputAt = 0;
    let timedOut = false;
    const flushOutput = () => {
      clearTimeout(outputTimer);
      outputTimer = undefined;
      lastOutputAt = Date.now();
      onOutput?.({ stdout, stderr, output, truncated: outputTruncated });
    };
    const append = (channel, data) => {
      if (channel === "stdout") stdout = cap(stdout + data);
      else stderr = cap(stderr + data);
      if (!onOutput) return;
      if (output.length + data.length > OUTPUT_LIMIT) outputTruncated = true;
      output = (output + data).slice(0, OUTPUT_LIMIT);
      if (Date.now() - lastOutputAt >= 100) flushOutput();
      else outputTimer ??= setTimeout(flushOutput, 100);
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (data) => append("stdout", data));
    child.stderr.on("data", (data) => append("stderr", data));
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, timeoutMs);
    child.on("close", (code) => {
      commands.delete(child);
      clearTimeout(timer);
      if (onOutput) flushOutput();
      resolve({ code: code ?? -1, stdout, stderr, timedOut });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      if (onOutput) flushOutput();
      resolve({ code: -1, stdout, stderr: String(error), timedOut });
    });
  });
}
const git = (repo, args) =>
  run(`git -c user.email=agent@veltic.dev -c user.name="Veltic agent" ${args}`, { cwd: repo, timeoutMs: 60_000 });

const hosted = hostedGit(inside);

/* ---------- Files ---------- */
/* Text by default; with encoding "base64", each value is a binary file's bytes. */
async function writeFiles(files, encoding = "utf8", mode) {
  if (mode !== undefined && (!Number.isInteger(mode) || mode < 0 || mode > 0o777))
    throw Object.assign(new Error("Invalid file mode"), { status: 400 });
  for (const [relative, content] of Object.entries(files)) {
    const full = inside(relative);
    const encoded = content.startsWith(BINARY_PREFIX) ? content.slice(BINARY_PREFIX.length) : null;
    const data = encoding === "base64" || encoded !== null ? Buffer.from(encoded ?? content, "base64") : content;
    if (mode === undefined) {
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, data);
      continue;
    }
    let parent = ROOT;
    for (const part of path.relative(ROOT, path.dirname(full)).split(path.sep).filter(Boolean)) {
      parent = path.join(parent, part);
      await mkdir(parent, { mode: 0o700 }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
      if (!(await lstat(parent)).isDirectory())
        throw Object.assign(new Error("Secret file parents must be directories, without symbolic links"), {
          status: 400,
        });
    }
    const existing = await lstat(full).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (existing && !existing.isFile())
      throw Object.assign(new Error("Secret file target must be a regular file, without symbolic links"), {
        status: 400,
      });
    const temporary = path.join(parent, `.veltic-secret-${randomUUID()}`);
    const file = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.chmod(mode);
      await file.writeFile(data);
      await file.close();
      await rename(temporary, full);
    } finally {
      await file.close().catch(() => undefined);
      await rm(temporary, { force: true });
    }
  }
}
const isText = (buffer) =>
  !buffer.includes(0) &&
  Buffer.from(buffer.toString("utf8")).equals(buffer) &&
  !buffer.toString("utf8").startsWith(BINARY_PREFIX);

/* A repository's working files start from the published files, committed as the base, so
   changes are what git reports against that commit. */
async function seed(repo, files) {
  const dir = inside(repo);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await writeFiles(Object.fromEntries(Object.entries(files).map(([file, content]) => [`${repo}/${file}`, content])));
  await git(repo, "init -q -b main");
  await git(repo, "add -A");
  const committed = await git(repo, "commit -q --allow-empty -m base");
  await git(repo, "tag -f veltic-base");
  return committed;
}
/* Working changes against the seeded base (tag veltic-base, else the first commit), so
   whatever the agent committed in its sandbox still counts as a working change. */
async function changes(repo) {
  const tagged = await git(repo, "rev-parse -q --verify refs/tags/veltic-base");
  const base =
    tagged.code === 0 ? "veltic-base" : (await git(repo, "rev-list --max-parents=0 HEAD")).stdout.trim().split("\n")[0];
  const diff = await git(repo, `diff --name-status -z --no-renames ${base || "HEAD"}`);
  const untracked = await git(repo, "ls-files --others --exclude-standard -z");
  const changed = {};
  const deleted = [];
  const skipped = [];
  const warnings = [];
  const metadata = {};
  const parts = diff.stdout.split("\0").filter(Boolean);
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) files.push({ status: parts[i], file: parts[i + 1] });
  for (const file of untracked.stdout.split("\0").filter(Boolean)) files.push({ status: "A", file });
  for (const { status, file } of files) {
    if (SKIP.test(file)) continue;
    if (status.startsWith("D")) {
      deleted.push(file);
      continue;
    }
    try {
      const buffer = await readFile(inside(`${repo}/${file}`));
      const image = /\.(png|jpe?g|gif|webp|svg|avif|ico)$/i.test(file);
      const text =
        isText(buffer) &&
        !/\.(png|jpe?g|gif|webp|avif|ico|bin|pdf|zip|gz|br|tar|7z|woff2?|ttf|otf|eot|mp[34]|mov|webm|ogg|wav|wasm|exe|dll|so|dylib|sqlite|db)$/i.test(
          file,
        );
      metadata[file] = {
        size: buffer.length,
        kind: image ? "image" : text ? "text" : "binary",
        hash: createHash("sha1").update(`blob ${buffer.length}\0`).update(buffer).digest("hex"),
        changed: true,
        storage: "sandbox",
      };
      const limit = text ? FILE_LIMIT : BINARY_LIMIT;
      if (buffer.length > limit) {
        skipped.push(file);
        warnings.push({
          file,
          size: buffer.length,
          limit,
          reason: `File exceeds the ${text ? "text" : "binary"} review size limit and cannot be shared.`,
        });
      } else changed[file] = text ? buffer.toString("utf8") : `${BINARY_PREFIX}${buffer.toString("base64")}`;
    } catch {
      deleted.push(file);
    }
  }
  const published = await git(repo, "symbolic-ref --quiet refs/remotes/published/HEAD");
  const reference = published.code === 0 ? published.stdout.trim() : "refs/remotes/published/main";
  const common = /^refs\/remotes\/published\/[A-Za-z0-9_./-]+$/.test(reference)
    ? await git(repo, `merge-base HEAD '${reference}'`)
    : null;
  const baseSha = common?.code === 0 ? common.stdout.trim() : undefined;
  return { changed, deleted, skipped, warnings, metadata, ...(baseSha ? { baseSha } : {}) };
}

/* A file's text from a byte offset, up to its last complete line, so a reader that keeps the
   returned offset never sees half a line or half a character. */
async function tail(relative, offset = 0, limit = TAIL_LIMIT) {
  let file;
  try {
    file = await open(inside(relative), "r");
  } catch {
    return { text: "", offset, size: 0, missing: true };
  }
  try {
    const { size } = await file.stat();
    if (offset >= size) return { text: "", offset, size };
    const buffer = Buffer.alloc(Math.min(limit, size - offset));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    const chunk = buffer.subarray(0, bytesRead);
    const end = chunk.lastIndexOf(10) + 1;
    /* A line longer than the limit comes back whole-limit, so the reader still moves on. */
    const used = end || (bytesRead === limit ? bytesRead : 0);
    return { text: chunk.subarray(0, used).toString("utf8"), offset: offset + used, size };
  } finally {
    await file.close();
  }
}

/* ---------- Processes ---------- */
/* Named processes: preview apps (with the port they serve), and coding CLIs Veltic runs. With
   stdin, input can be written to the process later (a sign-in code); with pty, it runs in a
   pseudo-terminal, for programs that only prompt on one. */
const processes = new Map();
function oomKills() {
  try {
    const events = readFileSync(process.env.VELTIC_MEMORY_EVENTS_PATH ?? "/sys/fs/cgroup/memory.events", "utf8");
    return Number(/^oom_kill\s+(\d+)$/m.exec(events)?.[1] ?? 0);
  } catch {
    return 0;
  }
}
function startProcess({
  name,
  displayName = name,
  command,
  cwd = ".",
  env = {},
  port = null,
  repo = null,
  recommended = false,
  stdin = false,
  pty = false,
  restartPolicy = "never",
  onLine,
}) {
  stopProcess(name);
  if (recommended) for (const entry of processes.values()) entry.recommended = false;
  const entry = {
    name,
    displayName,
    command,
    cwd,
    port: Number(port) || null,
    repo,
    recommended: !!recommended,
    status: "running",
    exitCode: null,
    signal: null,
    stopReason: null,
    restartPolicy,
    restartCount: 0,
    lastOomAt: null,
    startedAt: Date.now(),
    lines: [],
    seq: 0,
  };
  let killedChild = false;
  const log = (chunk) => {
    onLine?.(String(chunk));
    if (/\bKilled\b|SIGKILL|signal 9|exit(?:ed)?(?: with code)? 137/.test(String(chunk))) killedChild = true;
    for (const line of String(chunk).split(/\r?\n/)) {
      const text = line.replace(ANSI, "");
      if (!text.trim()) continue;
      entry.lines.push({ seq: ++entry.seq, text: text.slice(0, 2000) });
      if (entry.lines.length > LOG_LINES) entry.lines.shift();
    }
  };
  const launch = () => {
    entry.status = "running";
    entry.exitCode = null;
    entry.signal = null;
    entry.stopReason = null;
    const beforeOom = oomKills();
    killedChild = false;
    const line = pty ? ptyCommand(command) : command;
    const child = spawn("bash", [HOST ? "-c" : "-lc", line], {
      cwd: inside(cwd),
      env: { ...process.env, ...env, ...UNATTENDED, VELTIC_AGENTD_TOKEN: "", BROWSER: "none", FORCE_COLOR: "0" },
      detached: true,
      stdio: [stdin || pty ? "pipe" : "ignore", "pipe", "pipe"],
    });
    child.stdin?.on("error", () => undefined);
    entry.child = child;
    child.stdout.on("data", log);
    child.stderr.on("data", log);
    child.on("close", (code, signal) => {
      const stopped = entry.status === "stopping";
      /* Shells and package managers can mask a killed child's status with exit 0. */
      const outOfMemory =
        !stopped && (signal === "SIGKILL" || code === 137 || (code === 0 && killedChild)) && oomKills() > beforeOom;
      entry.status = stopped ? "stopped" : "exited";
      entry.signal = signal;
      entry.exitCode = outOfMemory ? 137 : (code ?? (signal === "SIGKILL" ? 137 : -1));
      entry.stopReason = stopped
        ? null
        : outOfMemory
          ? "Stopped: out of memory"
          : signal
            ? `Stopped: signal ${signal}`
            : code
              ? `Stopped: exited with code ${code}`
              : null;
      if (outOfMemory) entry.lastOomAt = Date.now();
      log(
        outOfMemory
          ? "[Stopped: out of memory]"
          : signal
            ? `[process stopped by ${signal}]`
            : `[process exited with code ${code}]`,
      );
      if (
        !stopped &&
        (outOfMemory || signal || code !== 0) &&
        restartPolicy === "on-failure-once" &&
        entry.restartCount === 0 &&
        processes.get(name) === entry
      ) {
        entry.restartCount += 1;
        log("[Restarting once after a crash]");
        launch();
      }
    });
    child.on("error", (error) => {
      entry.stopReason = `Stopped: ${error.message}`;
      log(`[process failed: ${error.message}]`);
    });
  };
  processes.set(name, entry);
  launch();
  return describe(entry);
}
async function serveStatic({ repo, dir = ".", name, displayName = name, recommended = false }) {
  const relativePath = (value) =>
    typeof value === "string" &&
    value.length > 0 &&
    !path.isAbsolute(value) &&
    !value.includes("\\") &&
    !value.split("/").some((part) => part === ".." || (part.startsWith(".") && part !== "."));
  if (!relativePath(repo) || !relativePath(dir) || typeof name !== "string" || !name.trim() || name.length > 100)
    throw Object.assign(new Error("A repository, relative directory and app name are required"), { status: 400 });
  const workspace = await realpath(ROOT);
  const repository = await realpath(inside(repo));
  if (repository === workspace || !repository.startsWith(`${workspace}${path.sep}`))
    throw Object.assign(new Error("Repository is outside the workspace"), { status: 400 });
  const directory = await realpath(path.resolve(repository, dir));
  if (
    (directory !== repository && !directory.startsWith(`${repository}${path.sep}`)) ||
    !relativePath(path.relative(repository, directory) || ".") ||
    !(await stat(directory)).isDirectory()
  )
    throw Object.assign(new Error("Static directory is outside the repository"), { status: 400 });
  const quote = (value) => `'${value.replace(/'/g, "'\\''")}'`;
  const command = `${quote(process.execPath)} ${quote(path.join(AGENTD_DIR, "static.mjs"))} ${quote(directory)}`;
  let timer;
  let pending = "";
  let announced = false;
  const ready = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error("The static preview did not start")), 5000);
    startProcess({
      name,
      displayName,
      command,
      cwd: repo,
      repo,
      recommended,
      onLine: (chunk) => {
        if (announced) return;
        pending = (pending + chunk).slice(-1000);
        const assigned = /VELTIC_STATIC_PORT=(\d+)/.exec(pending)?.[1];
        if (!assigned) return;
        announced = true;
        const entry = processes.get(name);
        entry.port = Number(assigned);
        entry.command = `${command} ${entry.port}`;
        resolve(describe(entry));
      },
    });
  });
  try {
    return await ready;
  } catch (error) {
    stopProcess(name);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
function writeInput(name, data) {
  const entry = processes.get(name);
  if (!entry || entry.status !== "running" || !entry.child.stdin) return { ok: false };
  entry.child.stdin.write(String(data));
  return { ok: true };
}
function stopProcess(name) {
  const entry = processes.get(name);
  if (!entry || entry.status !== "running") return;
  entry.status = "stopping";
  try {
    process.kill(-entry.child.pid, "SIGTERM");
  } catch {}
  setTimeout(() => {
    if (entry.status === "stopped" || entry.status === "exited") return;
    try {
      process.kill(-entry.child.pid, "SIGKILL");
    } catch {}
  }, 3000).unref();
}
/* Stops whatever listens on a port, including servers started outside agentd (a shell's
   `&`). Uses /proc, so no tools need to be installed in the image. */
async function freePort(port) {
  if (HOST) {
    const owned = [...processes.values()].filter((p) => p.port === Number(port) && p.status === "running");
    for (const entry of owned) stopProcess(entry.name);
    if (owned.length) await new Promise((resolve) => setTimeout(resolve, 800));
    return { killed: owned.map((p) => p.child.pid) };
  }
  const hex = Number(port).toString(16).toUpperCase().padStart(4, "0");
  const inodes = new Set();
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    const text = await readFile(table, "utf8").catch(() => "");
    for (const line of text.split("\n").slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols[1]?.endsWith(`:${hex}`) && cols[3] === "0A") inodes.add(cols[9]);
    }
  }
  if (!inodes.size) return { killed: [] };
  const killed = [];
  for (const pid of await readdir("/proc").catch(() => [])) {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
    const fds = await readdir(`/proc/${pid}/fd`).catch(() => []);
    for (const fd of fds) {
      const link = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => "");
      const inode = /^socket:\[(\d+)\]$/.exec(link)?.[1];
      if (inode && inodes.has(inode)) {
        killed.push(Number(pid));
        break;
      }
    }
  }
  for (const pid of killed)
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  await new Promise((r) => setTimeout(r, 800));
  for (const pid of killed)
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  for (const entry of processes.values()) if (killed.includes(entry.child?.pid)) entry.status = "stopping";
  return { killed };
}
const describe = ({
  name,
  displayName,
  command,
  cwd,
  port,
  repo,
  recommended,
  status,
  exitCode,
  signal,
  stopReason,
  restartPolicy,
  restartCount,
  lastOomAt,
  startedAt,
  seq,
  child,
}) => ({
  name,
  displayName,
  command,
  cwd,
  port,
  repo,
  recommended,
  status,
  exitCode,
  signal,
  stopReason,
  restartPolicy,
  restartCount,
  lastOomAt,
  startedAt,
  lastSeq: seq,
  ...(child?.pid ? { pid: child.pid } : {}),
});

/* ---------- Preview proxy ---------- */
/* Ports that are never an app: agentd itself, its browsers' DevTools and, in a sandbox,
   the egress proxy and its admin service (egressinit.mjs). */
const SANDBOX_SERVICE_PORTS = HOST ? [] : [8080, 18080, 18082];
const reservedPort = (port) =>
  !Number.isInteger(port) ||
  port < 1 ||
  port > 65535 ||
  port === PORT ||
  SANDBOX_SERVICE_PORTS.includes(port) ||
  isBrowserPort(port);
const STRIP = ["authorization", "x-veltic-port", "x-veltic-preview-origin", "fly-force-instance-id", "host"];
function appHeaders(req, port) {
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !STRIP.includes(k)));
  const preview = req.headers["x-veltic-preview-origin"];
  if (typeof preview === "string") {
    const origin = new URL(preview);
    headers["x-forwarded-host"] = origin.host;
    headers["x-forwarded-proto"] = origin.protocol.slice(0, -1);
    headers["x-forwarded-port"] = origin.port || (origin.protocol === "https:" ? "443" : "80");
    for (const key of ["origin", "referer"]) {
      const value = headers[key];
      if (typeof value !== "string") continue;
      try {
        const source = new URL(value);
        if (source.origin !== origin.origin) continue;
        headers[key] =
          key === "origin"
            ? `http://localhost:${port}`
            : `http://localhost:${port}${source.pathname}${source.search}${source.hash}`;
      } catch {}
    }
  }
  return { ...headers, host: `localhost:${port}` };
}
function connectApp(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => resolve("127.0.0.1"));
    socket.on("error", () => {
      const v6 = net.connect({ host: "::1", port }, () => resolve("::1"));
      v6.on("error", reject);
      v6.end();
    });
    socket.end();
  });
}
async function proxy(req, res, port) {
  let host;
  try {
    host = await connectApp(port);
  } catch {
    res.writeHead(502, { "content-type": "text/plain" });
    return res.end(`Nothing is listening on port ${port} yet.`);
  }
  const headers = appHeaders(req, port);
  const upstream = http.request({ host, port, method: req.method, path: req.url, headers }, (reply) => {
    res.writeHead(reply.statusCode ?? 502, reply.headers);
    reply.pipe(res);
  });
  upstream.on("error", (error) => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
    res.end(String(error.message));
  });
  req.pipe(upstream);
}
async function proxyUpgrade(req, socket, head, port) {
  let host;
  try {
    host = await connectApp(port);
  } catch {
    return socket.destroy();
  }
  const upstream = net.connect({ host, port }, () => {
    const headers = Object.entries(appHeaders(req, port)).map(([k, v]) => `${k}: ${v}`);
    upstream.write([`${req.method} ${req.url} HTTP/1.1`, ...headers, "", ""].join("\r\n"));
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
}

/* ---------- HTTP ---------- */
/* Output cut to a limit can end in half an emoji; replies carry only well-formed text. */
const json = (value) => JSON.stringify(value, (_key, v) => (typeof v === "string" ? v.toWellFormed() : v));
const body = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch (error) {
        reject(Object.assign(error, { status: 400 }));
      }
    });
    req.on("error", reject);
  });
const apple = createApple({
  root: ROOT,
  env: APPLE_ENV,
  startProcess,
  stopProcess,
  getProcess: (name) => {
    const entry = processes.get(name);
    return entry ? describe(entry) : null;
  },
});
const databaseBackups = createDatabaseBackups({ root: ROOT });
/* android: the emulator twin of the Apple tooling, on hosts with the Android SDK. */
const android = createAndroid({
  root: ROOT,
  startProcess,
  stopProcess,
  getProcess: (name) => {
    const entry = processes.get(name);
    return entry ? describe(entry) : null;
  },
});
const routes = {
  "POST /data/backup": async (b) => databaseBackups.dump(b),
  "POST /data/restore": async (b) => databaseBackups.restore(b),
  "GET /health": async () => ({
    ok: true,
    root: ROOT,
    agentdDir: AGENTD_DIR,
    host: HOST,
    os: process.platform,
    arch: process.arch,
    apple: await apple.health(),
    android: await android.health(),
    node: process.version,
    version: VERSION,
    bootedAt: BOOTED_AT,
  }),
  "POST /exec": async (b) => run(b.command, b),
  "POST /files/write": async (b) => (await writeFiles(b.files ?? {}, b.encoding, b.mode), { ok: true }),
  "POST /files/read": async (b) => {
    try {
      const buffer = await readFile(inside(b.path));
      if (isText(buffer)) return { content: buffer.toString("utf8"), size: buffer.length };
      const base64 = b.binary && buffer.length <= BINARY_LIMIT ? buffer.toString("base64") : undefined;
      return { content: null, size: buffer.length, ...(base64 ? { base64 } : {}) };
    } catch {
      return { content: null, missing: true };
    }
  },
  "POST /files/delete": async (b) => {
    for (const file of b.paths ?? []) await rm(inside(file), { force: true, recursive: true });
    return { ok: true };
  },
  "POST /repo/hosted": async (b) => hosted.setup(b),
  "POST /repo/sync": async (b) => hosted.sync(b.repo),
  "POST /repo/seed": async (b) => seed(b.repo, b.files ?? {}),
  "POST /repo/changes": async (b) => changes(b.repo),
  "POST /files/tail": async (b) => tail(b.path, b.offset ?? 0, Math.min(b.limit ?? TAIL_LIMIT, TAIL_LIMIT)),
  "POST /proc/start": async (b) => startProcess(b),
  "POST /proc/static": async (b) => serveStatic(b),
  "POST /proc/input": async (b) => writeInput(b.name, b.data ?? ""),
  "POST /proc/stop": async (b) => (stopProcess(b.name), { ok: true }),
  "POST /port/free": async (b) => freePort(b.port),
  "POST /browser": async (b) => browse(b),
  "GET /apple/state": async () => apple.state(),
  "POST /apple/discover": async (b) => apple.discover(b),
  "POST /apple/build": async (b) => apple.build(b, b.id),
  "POST /apple/build/start": async (b) => {
    return new Promise((resolve, reject) => {
      void apple.build(b, b.id, () => resolve({ accepted: true })).catch(reject);
    });
  },
  "POST /apple/simulator": async (b) => apple.simulator(b),
  "POST /apple/tool": async (b) => apple.shellTool(b),
  /* android */
  "GET /android/state": async () => android.state(),
  "POST /android/discover": async (b) => android.discover(b),
  "POST /android/build": async (b) => android.build(b, b.id),
  "POST /android/build/start": async (b) => {
    return new Promise((resolve, reject) => {
      void android.build(b, b.id, () => resolve({ accepted: true })).catch(reject);
    });
  },
  "POST /android/emulator": async (b) => android.emulator(b),
  "GET /proc/list": async () => [...processes.values()].map(describe),
  "POST /proc/logs": async (b) => {
    const entry = processes.get(b.name);
    if (!entry) return { lines: [], status: "missing" };
    return { ...describe(entry), lines: entry.lines.filter((l) => l.seq > (b.after ?? 0)) };
  },
};

/* The owner's CLI can execute commands and control previews through the local socket.
   Dedicated file and Git endpoints remain bearer-only. */
const LOCAL_ROUTES = [
  "GET /health",
  "POST /exec",
  "GET /proc/list",
  "POST /proc/start",
  "POST /proc/static",
  "POST /proc/stop",
  "POST /proc/logs",
  "POST /port/free",
  "POST /browser",
  "GET /apple/state",
  "POST /apple/discover",
  "POST /apple/build",
  "POST /apple/simulator",
  "POST /apple/tool",
  /* android */
  "GET /android/state",
  "POST /android/discover",
  "POST /android/build",
  "POST /android/emulator",
];
async function handle(req, res, local) {
  const key = `${req.method} ${req.url?.split("?")[0]}`;
  const handler = local && !LOCAL_ROUTES.includes(key) ? undefined : routes[key];
  if (!handler) {
    res.writeHead(404, { "content-type": "text/plain" });
    return res.end("Not found");
  }
  try {
    const input = req.method === "POST" ? await body(req) : {};
    if (key === "POST /exec" && input.stream === true) {
      inside(input.cwd ?? ".");
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.flushHeaders();
      let pendingOutput;
      const result = await run(input.command, input, (output) => {
        pendingOutput = output;
        if (res.destroyed || res.writableNeedDrain) return;
        res.write(`${json({ type: "output", ...output })}\n`);
        pendingOutput = undefined;
      });
      if (pendingOutput && !res.destroyed) res.write(`${json({ type: "output", ...pendingOutput })}\n`);
      return res.end(`${json({ type: "result", ...result })}\n`);
    }
    const result = await handler(input);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(json(result));
  } catch (error) {
    if (res.headersSent) return res.end(`${json({ type: "error", error: error.message })}\n`);
    res.writeHead(error.status ?? 500, { "content-type": "application/json" });
    res.end(json({ error: error.message }));
  }
}
const server = http.createServer(async (req, res) => {
  if (!authorized(req)) {
    res.writeHead(401, { "content-type": "text/plain" });
    return res.end("Unauthorized");
  }
  const port = Number(req.headers["x-veltic-port"]);
  if (port && reservedPort(port)) {
    res.writeHead(403, { "content-type": "text/plain" });
    return res.end(`Port ${port} belongs to Veltic, not an app.`);
  }
  if (port) return proxy(req, res, port);
  return handle(req, res, false);
});
server.on("upgrade", (req, socket, head) => {
  const port = Number(req.headers["x-veltic-port"]);
  if (!authorized(req) || !port || reservedPort(port)) return socket.destroy();
  proxyUpgrade(req, socket, head, port);
});
await mkdir(ROOT, { recursive: true });
server.requestTimeout = 0;
server.listen(PORT, process.env.VELTIC_AGENTD_HOST ?? "0.0.0.0", () =>
  console.warn(`agentd listening on ${PORT}, workspace ${ROOT}`),
);
await mkdir(path.dirname(LOCAL_SOCKET), { recursive: true });
await rm(LOCAL_SOCKET, { force: true });
const localServer = http.createServer((req, res) => handle(req, res, true));
localServer.requestTimeout = 0;
/* Without the local socket the CLI agents lose Veltic's MCP tools, but agentd keeps serving. */
localServer.on("error", (error) => console.warn(`agentd local socket ${LOCAL_SOCKET} unavailable: ${error.message}`));
localServer.listen(LOCAL_SOCKET, () => void chmod(LOCAL_SOCKET, 0o600).catch(() => undefined));
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const entry of processes.values()) stopProcess(entry.name);
  for (const child of commands) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {}
  }
  await Promise.all([apple.close(), android.close(), closeBrowsers()]);
  server.close();
  localServer.close();
  setTimeout(() => {
    for (const child of commands) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }
    process.exit(0);
  }, 3200).unref();
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
