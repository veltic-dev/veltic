import { readdir, rm, rmdir } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { gitRoot, privatePath, publishedPath } from "./storage.ts";

/* Storage identities come from authorized database rows, never from repository file paths. */
export async function deleteProjectGit(
  accountId: string,
  repositoryIds: string[],
  workspaceIds: string[],
  ownerIds: string[],
) {
  const privateRoot = path.join(gitRoot(), "private");
  const directories = await readdir(privateRoot, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const known = new Set(workspaceIds);
  for (const directory of directories) {
    if (!directory.isDirectory() || !/^[A-Za-z0-9-]+$/.test(directory.name)) continue;
    for (const repositoryId of repositoryIds)
      await rm(privatePath(repositoryId, directory.name), { recursive: true, force: true });
    if (known.has(directory.name))
      await rmdir(path.join(privateRoot, directory.name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT" && error.code !== "ENOTEMPTY") throw error;
      });
  }
  for (const repositoryId of repositoryIds) {
    const published = publishedPath(repositoryId);
    const entries = await readdir(path.dirname(published), { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      },
    );
    const stagingPrefix = `${path.basename(published)}.import-`;
    for (const entry of entries)
      if (
        entry.isDirectory() &&
        entry.name.startsWith(stagingPrefix) &&
        /^[A-Za-z0-9]{6}$/.test(entry.name.slice(stagingPrefix.length))
      )
        await rm(path.join(path.dirname(published), entry.name), { recursive: true, force: true });
    await rm(published, { recursive: true, force: true });
    for (const ownerId of ownerIds) {
      const scope = createHash("sha256").update(`${accountId}/${ownerId}/${repositoryId}`).digest("hex");
      await rm(path.join(gitRoot(), "check-dependencies", scope), { recursive: true, force: true });
    }
  }
}
