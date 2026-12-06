import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rm } from "node:fs/promises";
import path from "node:path";

export interface BackupScope {
  accountId: string;
  workspaceId: string;
  backupId: string;
}
export interface BackupObject {
  name: string;
  bytes: number;
  sha256: string;
}
export interface BackupStore {
  put(scope: BackupScope, name: string, bytes: Uint8Array): Promise<BackupObject>;
  get(scope: BackupScope, object: BackupObject): Promise<Buffer>;
  remove(scope: BackupScope): Promise<void>;
  removeWorkspace?(scope: Pick<BackupScope, "accountId" | "workspaceId">): Promise<void>;
}

export async function deleteWorkspaceBackups(
  scope: { accountId: string; workspaceId: string; backupIds: string[] },
  store: BackupStore = localBackupStore(),
) {
  for (const backupId of scope.backupIds)
    await store.remove({ accountId: scope.accountId, workspaceId: scope.workspaceId, backupId });
  await store.removeWorkspace?.({ accountId: scope.accountId, workspaceId: scope.workspaceId });
}

const segment = (value: string) => {
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(value)) throw new Error("Invalid backup storage identifier");
  return value;
};
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/* Only the control plane mounts this directory. Object keys never come from workspace paths. */
export function localBackupStore(
  directory = process.env.VELTIC_BACKUP_DIR ?? new URL("../../../data/backups", import.meta.url).pathname,
): BackupStore {
  const root = path.resolve(directory);
  const checked = async (
    scope: Pick<BackupScope, "accountId" | "workspaceId"> & { backupId?: string },
    create = false,
  ) => {
    const parts = [
      segment(scope.accountId),
      segment(scope.workspaceId),
      ...("backupId" in scope ? [segment(scope.backupId ?? "")] : []),
    ];
    if (create) await mkdir(root, { recursive: true, mode: 0o700 });
    let dir = await realpath(root);
    for (const part of parts) {
      dir = path.join(dir, part);
      if (create)
        await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
      const stat = await lstat(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Backup scope must use real directories");
    }
    return dir;
  };
  return {
    async put(scope, name, bytes) {
      segment(name);
      const dir = await checked(scope, true);
      const file = await open(
        path.join(dir, name),
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await file.writeFile(bytes);
        await file.sync();
      } catch (error) {
        await file.close();
        await rm(path.join(dir, name), { force: true });
        throw error;
      }
      await file.close();
      const parent = await open(dir, constants.O_RDONLY);
      try {
        await parent.sync();
      } finally {
        await parent.close();
      }
      return { name, bytes: bytes.byteLength, sha256: digest(bytes) };
    },
    async get(scope, object) {
      const dir = await checked(scope);
      const file = await open(path.join(dir, segment(object.name)), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== object.bytes)
          throw new Error("Backup object size does not match its manifest");
        const bytes = await file.readFile();
        if (digest(bytes) !== object.sha256) throw new Error("Backup object checksum does not match its manifest");
        return bytes;
      } finally {
        await file.close();
      }
    },
    async remove(scope) {
      let dir: string;
      try {
        dir = await checked(scope);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      await rm(dir, { recursive: true, force: true });
    },
    async removeWorkspace(scope) {
      let dir: string;
      try {
        dir = await checked(scope);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      await rm(dir, { recursive: true, force: true });
    },
  };
}
