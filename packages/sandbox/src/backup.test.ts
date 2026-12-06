import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteWorkspaceBackups, localBackupStore } from "./backup.ts";
// @ts-expect-error agentd ships dependency-free JavaScript
import { createDatabaseBackups } from "../agentd/backup.mjs";

describe("controlled backup storage", () => {
  let root: string;
  const scope = { accountId: "account", workspaceId: "workspace", backupId: "backup" };
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "veltic-backups-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("retains binary dumps independently of the workspace and verifies corruption", async () => {
    const store = localBackupStore(root);
    const bytes = Buffer.from([0, 255, 42, 10]);
    const object = await store.put(scope, "database", bytes);
    expect(await store.get(scope, object)).toEqual(bytes);
    await expect(store.put(scope, "database", bytes)).rejects.toThrow("EEXIST");
    await writeFile(path.join(root, "account/workspace/backup/database"), Buffer.from([0, 255, 43, 10]));
    await expect(store.get(scope, object)).rejects.toThrow("checksum");
    await store.remove(scope);
    await expect(store.get(scope, object)).rejects.toThrow("ENOENT");
  });

  it("separates owners and rejects traversal or linked objects", async () => {
    const store = localBackupStore(root);
    const object = await store.put(scope, "database", Buffer.from("dump"));
    await expect(store.get({ ...scope, workspaceId: "other" }, object)).rejects.toThrow("ENOENT");
    await expect(store.put(scope, "../outside", Buffer.from("x"))).rejects.toThrow("identifier");
    await expect(store.put({ ...scope, accountId: "../outside" }, "database", Buffer.from("x"))).rejects.toThrow(
      "identifier",
    );
    await expect(store.remove({ ...scope, backupId: "" })).rejects.toThrow("identifier");
    expect((await store.get(scope, object)).toString()).toBe("dump");
    const target = path.join(root, "account/workspace/backup/database");
    await rm(target);
    await writeFile(path.join(root, "secret"), "dump");
    await symlink(path.join(root, "secret"), target);
    await expect(store.get(scope, object)).rejects.toThrow("ELOOP");
    expect(await readFile(path.join(root, "secret"), "utf8")).toBe("dump");
  });

  it("deletes recorded and orphaned workspace dumps and safely repeats cleanup", async () => {
    const store = localBackupStore(root);
    const object = await store.put(scope, "database", Buffer.from("one"));
    const orphan = { ...scope, backupId: "orphan" };
    const orphanedObject = await store.put(orphan, "database", Buffer.from("orphaned"));
    const other = { ...scope, workspaceId: "other-workspace" };
    const retained = await store.put(other, "database", Buffer.from("two"));
    const deletion = { accountId: scope.accountId, workspaceId: scope.workspaceId, backupIds: [scope.backupId] };
    await deleteWorkspaceBackups(deletion, store);
    await deleteWorkspaceBackups(deletion, store);
    await expect(store.get(scope, object)).rejects.toThrow("ENOENT");
    await expect(store.get(orphan, orphanedObject)).rejects.toThrow("ENOENT");
    expect((await store.get(other, retained)).toString()).toBe("two");
  });
});

describe("database dump and import", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "veltic-database-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const run = promisify(execFile);

  it.runIf(existsSync("/usr/bin/sqlite3"))("restores a SQLite database after deleting its source files", async () => {
    const backups = createDatabaseBackups({ root });
    const declaration = { name: "app", kind: "sqlite", target: "app.sqlite" };
    await run("sqlite3", [
      path.join(root, "app.sqlite"),
      "pragma journal_mode=wal; create table records(value text); insert into records values ('retained');",
    ]);
    const dump = await backups.dump(declaration);
    await rm(path.join(root, "app.sqlite"));
    await backups.restore({ declaration, ...dump });
    expect((await run("sqlite3", [path.join(root, "app.sqlite"), "select value from records;"])).stdout.trim()).toBe(
      "retained",
    );
  });

  it("refuses paths outside the workspace including linked parent directories", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "veltic-outside-"));
    try {
      await symlink(outside, path.join(root, "linked"));
      const backups = createDatabaseBackups({ root });
      await expect(backups.dump({ kind: "sqlite", target: "../outside" })).rejects.toThrow("within");
      await expect(
        backups.restore({ declaration: { kind: "sqlite", target: "linked/new/app.sqlite" }, base64: "eA==" }),
      ).rejects.toThrow("within");
      expect(existsSync(path.join(outside, "new"))).toBe(false);
      await expect(
        backups.dump({ kind: "postgres", target: "postgres://user:secret@api.example.com/app" }),
      ).rejects.toThrow("local");
      await expect(
        backups.dump({ kind: "postgres", target: "postgres://user:secret@localhost/app?host=external.example.com" }),
      ).rejects.toThrow("local");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("keeps Postgres credentials out of command arguments and error output", async () => {
    const exec = vi.fn<
      (
        binary: string,
        args: string[],
        options: { env: NodeJS.ProcessEnv },
      ) => Promise<{ stdout: string; stderr: string }>
    >(async (_binary, args) => {
      const destination = args[args.indexOf("--file") + 1];
      if (destination) await writeFile(destination, "postgres dump");
      return { stdout: "", stderr: "" };
    });
    const backups = createDatabaseBackups({ root, env: { PGHOSTADDR: "external.example.com" }, exec });
    const declaration = { kind: "postgres", target: "postgres://builder:sensitive@localhost/app" };
    const dump = await backups.dump(declaration);
    expect(Buffer.from(dump.base64, "base64").toString()).toBe("postgres dump");
    expect(JSON.stringify(exec.mock.calls[0])).not.toContain("postgres://");
    const args = exec.mock.calls[0]![1];
    expect(JSON.stringify(args)).not.toContain("sensitive");
    expect(exec.mock.calls[0]![2].env.PGHOSTADDR).toBeUndefined();
    expect(exec.mock.calls[0]![2].env.PGPASSWORD).toBe("sensitive");
    exec.mockRejectedValueOnce(new Error("postgres://builder:sensitive@localhost/app"));
    await expect(backups.dump(declaration)).rejects.toThrow("pg_dump failed while copying app data");
  });
});
