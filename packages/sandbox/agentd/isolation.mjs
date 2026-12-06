import { chmodSync, lstatSync } from "node:fs";

export function secureFlyApi(directory = "/.fly", ownerUid = 0) {
  let stat;
  try {
    stat = lstatSync(directory);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  if (!stat.isDirectory() || stat.uid !== ownerUid)
    throw new Error("Fly runtime directory must be a root-owned directory");
  chmodSync(directory, 0o700);
  const protectedDirectory = lstatSync(directory);
  if ((protectedDirectory.mode & 0o077) !== 0 || protectedDirectory.uid !== ownerUid)
    throw new Error("Fly runtime API could not be isolated from the agent");
}
