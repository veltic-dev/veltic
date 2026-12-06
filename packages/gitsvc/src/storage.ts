import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BINARY_FILE_MAX_BYTES, decodeBinaryFile, encodeBinaryFile } from "@veltic/shared";

/* This module has no database dependency so the seed can use the same Git storage. */
export const gitRoot = () => {
  if (process.env.NODE_ENV === "test" && !process.env.VELTIC_GIT_DIR)
    throw new Error("Tests must set VELTIC_GIT_DIR to temporary storage.");
  return path.resolve(process.env.VELTIC_GIT_DIR ?? new URL("../../../data/git", import.meta.url).pathname);
};
const key = (id: string) => {
  if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error("Invalid Git storage identity");
  return id;
};
export const publishedPath = (repoId: string) => path.join(gitRoot(), "published", `${key(repoId)}.git`);
export const privatePath = (repoId: string, workspaceId: string) =>
  path.join(gitRoot(), "private", key(workspaceId), `${key(repoId)}.git`);

export class GitCommandError extends Error {
  readonly output: Buffer;
  constructor(message: string, output: Buffer) {
    super(message);
    this.output = output;
  }
}

export function gitCommand(
  args: string[],
  options: { input?: Buffer | string; env?: Record<string, string>; cwd?: string } = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (name.startsWith("GIT_")) delete env[name];
    const child = spawn("git", ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd: options.cwd,
      env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    let bytes = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.stdout.on("data", (b: Buffer) => {
      bytes += b.length;
      if (bytes > 128 * 1024 * 1024) child.kill("SIGKILL");
      else chunks.push(b);
    });
    child.stderr.on("data", (b: Buffer) => errors.push(b));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0)
        reject(
          new GitCommandError(Buffer.concat(errors).toString().trim() || "Git command failed", Buffer.concat(chunks)),
        );
      else resolve(Buffer.concat(chunks));
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.input);
  });
}
export const git = async (dir: string, ...args: string[]) =>
  (await gitCommand(["--git-dir", dir, ...args])).toString().trim();
export const head = (dir: string, branch: string) => git(dir, "rev-parse", "--verify", `refs/heads/${branch}`);
export const validPath = (file: string) =>
  file.length > 0 &&
  !file.includes("\0") &&
  !file.includes("\\") &&
  !file.split("/").some((p) => !p || p === "." || p === ".." || p.toLowerCase() === ".git");

export async function initBare(dir: string, branch = "main") {
  await gitCommand(["check-ref-format", `refs/heads/${branch}`]);
  await mkdir(dir, { recursive: true });
  await gitCommand(["init", "--bare", `--initial-branch=${branch}`, dir]);
  for (const [name, value] of Object.entries({
    "gc.auto": "0",
    "receive.fsckObjects": "true",
    "transfer.fsckObjects": "true",
    "uploadpack.allowAnySHA1InWant": "false",
    "uploadpack.allowReachableSHA1InWant": "false",
    "uploadpack.allowTipSHA1InWant": "false",
    "uploadpack.hideRefs": "refs/veltic/",
    "receive.hideRefs": "refs/reviews/",
    "http.getanyfile": "false",
  }))
    await git(dir, "config", name, value);
}

export async function ensurePrivate(repoId: string, workspaceId: string, branch: string, base?: string) {
  const dir = privatePath(repoId, workspaceId);
  try {
    await readFile(path.join(dir, "config"));
  } catch {
    await initBare(dir, "work/main");
    await writeFile(path.join(dir, "objects/info/alternates"), `${publishedPath(repoId)}/objects\n`);
    await git(dir, "update-ref", "refs/heads/work/main", base ?? (await head(publishedPath(repoId), branch)));
  }
  return dir;
}

/* An isolated index creates trees without checking untrusted paths out on the API host. */
export interface GitIdentity {
  name: string;
  email: string;
}
export interface CommitIdentity {
  author?: GitIdentity;
  committer?: GitIdentity;
  authorDate?: string;
  committerDate?: string;
}

export async function commitFiles(
  dir: string,
  base: string | null,
  changes: Record<string, string | null>,
  message: string,
  replace = false,
  identity: CommitIdentity = {},
) {
  const temp = await mkdtemp(path.join(tmpdir(), "veltic-index-"));
  const env = { GIT_INDEX_FILE: path.join(temp, "index") };
  const run = (args: string[], input?: string | Buffer) => gitCommand(["--git-dir", dir, ...args], { env, input });
  try {
    await run(base && !replace ? ["read-tree", `${base}^{tree}`] : ["read-tree", "--empty"]);
    const staged = (await run(["ls-files", "--stage", "-z"])).toString().split("\0");
    const modes = new Map(staged.filter(Boolean).map((line) => [line.slice(line.indexOf("\t") + 1), line.slice(0, 6)]));
    for (const [file, content] of Object.entries(changes).sort(([a], [b]) => a.localeCompare(b))) {
      if (!validPath(file)) throw new Error("Invalid repository file path");
      if (content === null) await run(["update-index", "-z", "--index-info"], `0 ${"0".repeat(40)}\t${file}\0`);
      else {
        const encoded = decodeBinaryFile(content);
        const blob = (
          await run(["hash-object", "-w", "--stdin"], encoded === null ? content : Buffer.from(encoded, "base64"))
        )
          .toString()
          .trim();
        await run(["update-index", "--add", "--cacheinfo", `${modes.get(file) ?? "100644"},${blob},${file}`]);
      }
    }
    const tree = (await run(["write-tree"])).toString().trim();
    return (
      await gitCommand(["--git-dir", dir, "commit-tree", tree, ...(base ? ["-p", base] : [])], {
        input: `${message}\n`,
        env: {
          GIT_AUTHOR_NAME: identity.author?.name ?? "Veltic",
          GIT_AUTHOR_EMAIL: identity.author?.email ?? "noreply@veltic.dev",
          GIT_COMMITTER_NAME: identity.committer?.name ?? "Veltic",
          GIT_COMMITTER_EMAIL: identity.committer?.email ?? "noreply@veltic.dev",
          GIT_AUTHOR_DATE: identity.authorDate ?? "2000-01-01T00:00:00Z",
          GIT_COMMITTER_DATE: identity.committerDate ?? "2000-01-01T00:00:00Z",
        },
      })
    )
      .toString()
      .trim();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export interface GitFileWarning {
  file: string;
  size: number;
  limit: number;
  reason: string;
}
export interface GitFileMetadata {
  size: number;
  kind: "text" | "image" | "binary";
  hash: string;
  storage: "git";
}
const imagePath = /\.(png|jpe?g|gif|webp|svg|avif|ico)$/i;
const binaryPath =
  /\.(bin|pdf|zip|gz|br|tar|7z|woff2?|ttf|otf|eot|mp[34]|mov|webm|ogg|wav|wasm|exe|dll|so|dylib|sqlite|db)$/i;

/* ls-tree returns object identities and sizes without loading any repository blobs. */
export async function readFileManifest(dir: string, sha: string): Promise<Record<string, GitFileMetadata>> {
  const entries = (await gitCommand(["--git-dir", dir, "ls-tree", "-rlz", sha])).toString().split("\0");
  return Object.fromEntries(
    entries.flatMap((entry) => {
      if (!entry) return [];
      const tab = entry.indexOf("\t");
      const [mode, type, hash, size] = entry.slice(0, tab).trim().split(/\s+/);
      const file = entry.slice(tab + 1);
      if (type !== "blob" || mode === "120000" || !validPath(file)) return [];
      return [
        [
          file,
          {
            size: Number(size),
            kind: imagePath.test(file)
              ? ("image" as const)
              : binaryPath.test(file)
                ? ("binary" as const)
                : ("text" as const),
            hash: hash!,
            storage: "git" as const,
          },
        ],
      ];
    }),
  );
}

const encodedContent = (bytes: Buffer, file: string) => {
  const text = bytes.toString("utf8");
  return !bytes.includes(0) &&
    Buffer.from(text).equals(bytes) &&
    decodeBinaryFile(text) === null &&
    !binaryPath.test(file) &&
    !imagePath.test(file.replace(/\.svg$/i, ".txt"))
    ? text
    : encodeBinaryFile(bytes.toString("base64"));
};

export async function readGitFile(dir: string, sha: string, file: string): Promise<string | null> {
  if (!validPath(file)) throw new Error("Invalid repository file path");
  const metadata = (await readFileManifest(dir, sha))[file];
  if (!metadata) return null;
  const bytes = await gitCommand(["--git-dir", dir, "cat-file", "blob", metadata.hash]);
  return encodedContent(bytes, file);
}

/* Compatibility caches are bounded text projections. Complete content lives in Git. */
export async function readTextProjection(
  dir: string,
  sha: string,
  options: { paths?: string[]; maxFileBytes?: number; maxTotalBytes?: number } = {},
): Promise<Record<string, string>> {
  const metadata = await readFileManifest(dir, sha);
  const files: Record<string, string> = {};
  const selected: Array<{ file: string; hash: string }> = [];
  let total = 0;
  for (const file of options.paths ?? Object.keys(metadata)) {
    const entry = metadata[file];
    if (
      !entry ||
      entry.kind !== "text" ||
      entry.size > (options.maxFileBytes ?? 256 * 1024) ||
      total + entry.size > (options.maxTotalBytes ?? 2 * 1024 * 1024)
    )
      continue;
    selected.push({ file, hash: entry.hash });
    total += entry.size;
  }
  if (!selected.length) return files;
  const output = await gitCommand(["--git-dir", dir, "cat-file", "--batch"], {
    input: `${selected.map((entry) => entry.hash).join("\n")}\n`,
  });
  let offset = 0;
  for (const { file } of selected) {
    const end = output.indexOf(10, offset);
    const size = Number(output.subarray(offset, end).toString().split(" ")[2]);
    const content = encodedContent(output.subarray(end + 1, end + 1 + size), file);
    if (decodeBinaryFile(content) === null) files[file] = content;
    offset = end + size + 2;
  }
  return files;
}

export async function readFiles(
  dir: string,
  sha: string,
  warn?: (warning: GitFileWarning) => void,
): Promise<Record<string, string>> {
  const entries = (await gitCommand(["--git-dir", dir, "ls-tree", "-rlz", sha])).toString().split("\0");
  const selected: Array<{ file: string; object: string }> = [];
  let total = 0;
  for (const entry of entries) {
    if (!entry) continue;
    const tab = entry.indexOf("\t");
    const [mode, type, object, sizeText] = entry.slice(0, tab).trim().split(/\s+/);
    const file = entry.slice(tab + 1);
    const size = Number(sizeText);
    if (type !== "blob" || mode === "120000" || !validPath(file)) continue;
    if (size > BINARY_FILE_MAX_BYTES || total + size > 32_000_000 || selected.length >= 1500) {
      warn?.({
        file,
        size,
        limit: size > BINARY_FILE_MAX_BYTES ? BINARY_FILE_MAX_BYTES : 32_000_000,
        reason:
          size > BINARY_FILE_MAX_BYTES
            ? "File exceeds the review size limit and cannot be shared."
            : "Repository review size limit reached; this file is not available in Changes.",
      });
      continue;
    }
    selected.push({ file, object: object! });
    total += size;
  }
  if (!selected.length) return {};
  const output = await gitCommand(["--git-dir", dir, "cat-file", "--batch"], {
    input: selected.map((s) => s.object).join("\n") + "\n",
  });
  const files: Record<string, string> = {};
  let offset = 0;
  for (const { file } of selected) {
    const end = output.indexOf(10, offset);
    const size = Number(output.subarray(offset, end).toString().split(" ")[2]);
    const bytes = output.subarray(end + 1, end + 1 + size);
    const text = bytes.toString("utf8");
    files[file] =
      !bytes.includes(0) &&
      Buffer.from(text).equals(bytes) &&
      decodeBinaryFile(text) === null &&
      !binaryPath.test(file) &&
      !/\.(png|jpe?g|gif|webp)$/i.test(file)
        ? text
        : encodeBinaryFile(bytes.toString("base64"));
    offset = end + size + 2;
  }
  return files;
}

/* Receive-pack always runs this hook, even for crafted requests that bypass discovery. */
export async function installWorkHook(dir: string) {
  const hooks = path.join(dir, "veltic-hooks");
  await mkdir(hooks, { recursive: true });
  const temporary = path.join(hooks, `.pre-receive-${randomUUID()}`);
  await writeFile(
    temporary,
    `#!/bin/sh\n[ "$VELTIC_WORKSPACE_PUSH" = 1 ] || exit 1\nwhile read old new ref; do\n  case "$ref" in refs/heads/work/?*) ;; *) echo 'Only private work refs can be pushed' >&2; exit 1 ;; esac\ndone\n`,
    { mode: 0o755 },
  );
  await rename(temporary, path.join(hooks, "pre-receive"));
  return hooks;
}

export interface DiskRepository {
  id: string;
  branch: string;
  sha: string;
  files: unknown;
  settings: unknown;
}
export async function initializePublished(row: DiskRepository, options: { projection?: boolean } = {}) {
  const dir = publishedPath(row.id);
  const settings = (row.settings ?? {}) as {
    gitAliases?: Record<string, string>;
    mainHistory?: Record<string, Record<string, string>>;
  };
  let current = await head(dir, row.branch).catch(() => null);
  const aliases = { ...settings.gitAliases };
  if (!current) {
    await initBare(dir, row.branch);
    let parent: string | null = null;
    for (const [legacy, files] of Object.entries(settings.mainHistory ?? {})) {
      parent = await commitFiles(dir, parent, files, `Retained published revision ${legacy}`, true);
      aliases[legacy] = parent;
      await git(dir, "update-ref", `refs/veltic/legacy/${key(legacy)}`, parent);
    }
    current = await commitFiles(dir, parent, row.files as Record<string, string>, "Initialize Veltic repository", true);
    if (row.sha) {
      aliases[row.sha] = current;
      await git(dir, "update-ref", `refs/veltic/legacy/${key(row.sha)}`, current);
    }
    await git(dir, "update-ref", `refs/heads/${row.branch}`, current, "0".repeat(40));
  }
  // Recover alias metadata after a database transaction failed following initialization.
  for (const line of (
    await git(dir, "for-each-ref", "--format=%(refname:strip=3) %(objectname)", "refs/veltic/legacy/")
  ).split("\n")) {
    const [legacy, sha] = line.split(" ");
    if (legacy && sha) aliases[legacy] = sha;
  }
  const warnings: GitFileWarning[] = [];
  const files = options.projection === false ? {} : await readTextProjection(dir, current);
  return { sha: current, files, aliases, warnings };
}
