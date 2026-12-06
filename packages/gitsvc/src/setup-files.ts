import { isRepoConfigurationFile } from "@veltic/shared";
import path from "node:path";
import type { RepoRow } from "./common.ts";
import { initializePublished, publishedPath, readFileManifest, readTextProjection } from "./storage.ts";

const lockfiles = new Set(["pnpm-lock.yaml", "yarn.lock", "package-lock.json"]);
const setupFile = (file: string) =>
  /^(?:package\.json|pnpm-workspace\.yaml|turbo\.json|Procfile|Dockerfile)$/.test(path.posix.basename(file));

/* Detection reads selected published files, independent of the compatibility cache's
   size limit. Lockfile presence is enough to choose an install command. */
export async function publishedSetupFiles(repo: RepoRow) {
  if ((repo.settings as { importPending?: boolean }).importPending) return {};
  const disk = await initializePublished(repo, { projection: false });
  const dir = publishedPath(repo.id);
  const manifest = await readFileManifest(dir, disk.sha);
  const paths = Object.keys(manifest)
    .filter((file) => setupFile(file) || isRepoConfigurationFile(file))
    .sort((a, b) => Number(setupFile(b)) - Number(setupFile(a)) || a.localeCompare(b))
    .slice(0, 2000);
  const files = await readTextProjection(dir, disk.sha, { paths, maxFileBytes: 200_000, maxTotalBytes: 4_000_000 });
  for (const file of Object.keys(manifest)) if (lockfiles.has(file)) files[file] = "present";
  return files;
}
