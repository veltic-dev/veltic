import { decodeBinaryFile } from "@veltic/shared";
import { git as diskGit, initBare, publishedPath, validPath } from "./storage.ts";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, lstat, rename, rm, writeFile, mkdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

/* Real GitHub, for live mode (MODEL_MODE=live): the control plane clones and pushes with the
   authorized organization's per-command credential. Sandboxes never receive GitHub credentials
   (invariant 1), and only published main is ever pushed (invariant 2). Hosted Git keeps the complete tree; database text projections support older readers.
   A push writes what changed and deletes only files Veltic itself synced before,
   so binaries and anything else outside the text projection stay as they are on GitHub. */
const run = promisify(execFile);
export const liveGithub = (env = process.env) => env.MODEL_MODE === "live";

const MAX_FILES = 1500;
const MAX_TOTAL = 2 * 1024 * 1024;
const MAX_FILE = 256 * 1024;
const SKIP = /(^|\/)(node_modules|dist|build|\.next|coverage|vendor)(\/|$)/;
const isText = (buffer: Buffer) => !buffer.subarray(0, 8000).includes(0);

export interface GithubGitCredential {
  token: string;
  operatorFallback?: boolean;
  installationId: string;
  githubRepositoryId: string;
  gitOrigin?: string;
  defaultBranch?: string;
}
export function gitCredentialEnvironment(credential?: GithubGitCredential): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|GIT_CONFIG.*|GIT_ASKPASS|SSH_ASKPASS)$/.test(
          key,
        ),
    ),
  );
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: credential ? "2" : "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    ...(credential
      ? {
          GIT_CONFIG_KEY_1: `http.${new URL(credential.gitOrigin ?? "https://github.com").origin}/.extraheader`,
          GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${credential.token}`).toString("base64")}`,
        }
      : {}),
  };
}
export async function authenticatedGit(cwd: string, args: string[], credential?: GithubGitCredential) {
  try {
    return (
      await run("git", ["-c", "user.name=Veltic", "-c", "user.email=noreply@veltic.dev", ...args], {
        cwd,
        timeout: 120_000,
        maxBuffer: 64 * 1024 * 1024,
        env: gitCredentialEnvironment(credential),
      })
    ).stdout.trim();
  } catch {
    throw new Error("GitHub Git operation failed. Check repository access and try again.");
  }
}
const git = (cwd: string, ...args: string[]) => authenticatedGit(cwd, args);
async function clone(remote: string, credential?: GithubGitCredential) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(remote)) throw new Error(`"${remote}" isn't an owner/name GitHub repository.`);
  const dir = await mkdtemp(path.join(tmpdir(), "veltic-gh-"));
  try {
    const origin = new URL(credential?.gitOrigin ?? "https://github.com").origin;
    await run("git", ["clone", `${origin}/${remote}.git`, dir, "--single-branch", "--quiet"], {
      timeout: 180_000,
      env: gitCredentialEnvironment(credential),
    });
  } catch {
    await rm(dir, { recursive: true, force: true });
    throw new Error(`Couldn't clone ${remote} from GitHub. Check repository access and try again.`);
  }
  return dir;
}

export interface Imported {
  files: Record<string, string>;
  skipped: string[];
  sha: string;
  branch: string;
  commitCount?: number;
}
async function readTree(dir: string): Promise<Pick<Imported, "files" | "skipped">> {
  const listed = (await git(dir, "ls-files", "-z")).split("\0").filter(Boolean);
  const files: Record<string, string> = {};
  const skipped: string[] = [];
  let total = 0;
  for (const file of listed) {
    if (SKIP.test(file) || Object.keys(files).length >= MAX_FILES) {
      skipped.push(file);
      continue;
    }
    const stat = await lstat(path.join(dir, file)).catch(() => null);
    const buffer =
      stat?.isFile() && stat.size <= MAX_FILE ? await readFile(path.join(dir, file)).catch(() => null) : null;
    if (!buffer || !isText(buffer) || buffer.length > MAX_FILE || total + buffer.length > MAX_TOTAL) {
      skipped.push(file);
      continue;
    }
    total += buffer.length;
    files[file] = buffer.toString("utf8");
  }
  return { files, skipped };
}

/* The repository's text files at GitHub's default branch head. */
export async function importFromGithub(
  remote: string,
  repoId?: string,
  credential?: GithubGitCredential,
): Promise<Imported> {
  const target = repoId ? publishedPath(repoId) : null;
  const retained = target && (await readFile(path.join(target, "veltic-import.json"), "utf8").catch(() => null));
  if (retained) {
    const { remote: savedRemote, result } = JSON.parse(retained) as { remote: string; result: Imported };
    if (savedRemote !== remote) throw new Error("The import storage identity belongs to another repository.");
    return result;
  }
  if (
    target &&
    (await lstat(target).then(
      () => true,
      () => false,
    ))
  )
    throw new Error("The import storage identity is already in use.");
  const dir = await clone(remote, credential);
  let initializing: string | null = null;
  try {
    const tree = await readTree(dir);
    const branch = await git(dir, "rev-parse", "--abbrev-ref", "HEAD");
    const result: Imported = {
      ...tree,
      sha: await git(dir, "rev-parse", "HEAD"),
      branch,
      commitCount: Number(await git(dir, "rev-list", "--count", "HEAD")),
    };
    if (target) {
      await mkdir(path.dirname(target), { recursive: true });
      initializing = await mkdtemp(`${target}.import-`);
      await initBare(initializing, branch);
      await diskGit(initializing, "fetch", "--no-tags", dir, `refs/heads/${branch}:refs/heads/${branch}`);
      await writeFile(path.join(initializing, "veltic-import.json"), JSON.stringify({ remote, result }));
      await rename(initializing, target);
      initializing = null;
    }
    return result;
  } catch (error) {
    if (initializing) await rm(initializing, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* Reads GitHub's default branch without pushing anything: whether it moved since Veltic last
   synced, and if so the remote files that differ from published main. */
export async function checkGithubRemote(input: {
  remote: string;
  files: Record<string, string>;
  lastRemoteSha: string | null;
  credential?: GithubGitCredential;
}): Promise<{ moved: false; remoteSha: string } | { moved: true; remoteSha: string; files: Record<string, string> }> {
  const dir = await clone(input.remote, input.credential);
  try {
    const head = await git(dir, "rev-parse", "HEAD").catch(() => null);
    if (!head || head === input.lastRemoteSha) return { moved: false, remoteSha: head ?? "" };
    const remote = await readTree(dir);
    const files = Object.fromEntries(
      Object.entries(remote.files).filter(([file, content]) => input.files[file] !== content),
    );
    return { moved: true, remoteSha: head, files };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export type PushResult =
  | { kind: "pushed" | "unchanged"; remoteSha: string; paths: string[] }
  | { kind: "diverged"; remoteSha: string; files: Record<string, string> };

/* Pushes published main. If GitHub moved since the last sync, nothing is pushed: the
   remote's differing files come back for a reconcile in a private workspace. */
export async function pushToGithub(input: {
  remote: string;
  files: Record<string, string>;
  lastRemoteSha: string | null;
  syncedPaths: string[];
  publishedPaths?: string[];
  message: string;
  credential?: GithubGitCredential;
}): Promise<PushResult> {
  const dir = await clone(input.remote, input.credential);
  try {
    const head = await git(dir, "rev-parse", "HEAD").catch(() => null);
    /* Never synced before: only an empty GitHub repository takes Veltic's files directly. */
    if (head && head !== input.lastRemoteSha) {
      const remote = await readTree(dir);
      const differing = Object.fromEntries(
        Object.entries(remote.files).filter(([file, content]) => input.files[file] !== content),
      );
      return { kind: "diverged", remoteSha: head, files: differing };
    }
    for (const [file, content] of Object.entries(input.files)) {
      if (!validPath(file)) continue;
      const full = path.join(dir, file);
      if (!full.startsWith(dir + path.sep)) continue;
      await mkdir(path.dirname(full), { recursive: true });
      const base64 = decodeBinaryFile(content);
      await writeFile(full, base64 === null ? content : Buffer.from(base64, "base64"));
    }
    const published = new Set(input.publishedPaths ?? Object.keys(input.files));
    for (const file of input.syncedPaths)
      if (validPath(file) && !published.has(file)) await unlink(path.join(dir, file)).catch(() => undefined);
    await git(dir, "add", "-A");
    const status = await git(dir, "status", "--porcelain");
    if (!status) return { kind: "unchanged", remoteSha: head ?? "", paths: Object.keys(input.files) };
    await git(dir, "commit", "-q", "-m", input.message);
    await authenticatedGit(dir, ["push", "-q", "origin", "HEAD"], input.credential);
    return { kind: "pushed", remoteSha: await git(dir, "rev-parse", "HEAD"), paths: Object.keys(input.files) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
