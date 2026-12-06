import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";

const detector = import("./repoconfig.mjs").catch(() => import("../../shared/src/domain/repo-config-runtime.mjs"));
const MAX_FILES = 2000;
const MAX_BYTES = 4_000_000;
const MAX_FILE_BYTES = 200_000;
const OMIT = new Set([
  ".git",
  ".veltic",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
  "vendor",
  "coverage",
]);

/* Only templates and source files are read. Local dotenv values never enter detection. */
export async function collectRepoConfiguration(root, repository) {
  const { isRepoConfigurationFile } = await detector;
  const workspace = await realpath(root);
  const base = await realpath(path.resolve(workspace, repository));
  if (base === workspace || !base.startsWith(`${workspace}${path.sep}`))
    throw new Error("Select a repository in this workspace.");
  const files = {};
  let bytes = 0;
  let visited = 0;
  const walk = async (directory, depth = 0) => {
    if (depth > 14 || visited >= MAX_FILES || bytes >= MAX_BYTES) return;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (visited >= MAX_FILES || bytes >= MAX_BYTES) break;
      if (entry.isSymbolicLink() || OMIT.has(entry.name)) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      visited += 1;
      const relative = path.relative(base, absolute).split(path.sep).join("/");
      if (!isRepoConfigurationFile(relative)) continue;
      const stat = await lstat(absolute);
      if (stat.size > MAX_FILE_BYTES || bytes + stat.size > MAX_BYTES) continue;
      const content = await readFile(absolute, "utf8");
      if (content.includes("\0")) continue;
      files[relative] = content;
      bytes += stat.size;
    }
  };
  await walk(base);
  const metadata = async (file) => {
    if (!file.startsWith(`${workspace}${path.sep}`)) return null;
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) return null;
      const resolved = await realpath(file);
      return resolved.startsWith(`${workspace}${path.sep}`) ? await readFile(file, "utf8") : null;
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      return null;
    }
  };
  const git = await metadata(path.join(base, ".git"));
  let gitDirectory = git?.startsWith("gitdir:")
    ? path.resolve(base, git.slice("gitdir:".length).trim())
    : path.join(base, ".git");
  const common = await metadata(path.join(gitDirectory, "commondir"));
  if (common?.trim()) gitDirectory = path.resolve(gitDirectory, common.trim());
  const exclude = await metadata(path.join(gitDirectory, "info/exclude"));
  if (exclude !== null) files[".git/info/exclude"] = exclude;
  return files;
}
export async function detectConfiguration(root, repository, existingNames = []) {
  const { detectRepoConfiguration } = await detector;
  const files = await collectRepoConfiguration(root, repository);
  let providers = [];
  try {
    providers = (await import("./repoconfigproviders.mjs")).default;
  } catch {}
  return detectRepoConfiguration(files, { existingNames, providers, repository });
}
