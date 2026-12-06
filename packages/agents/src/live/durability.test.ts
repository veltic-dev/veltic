import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { localBackupStore } from "@veltic/sandbox";
import type { Agentd } from "@veltic/sandbox";
import type { SandboxBackupManifest } from "@veltic/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backupDatabases, restoreDatabases } from "./durability.ts";

describe("app database durability", () => {
  let directory: string;
  const scope = { accountId: "account", workspaceId: "workspace", backupId: "backup" };
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "veltic-durability-"));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  const databaseAgent = () => ({
    backupDatabase: vi.fn<Agentd["backupDatabase"]>(async () => ({
      base64: Buffer.from("app records").toString("base64"),
    })),
    restoreDatabase: vi.fn<Agentd["restoreDatabase"]>(async () => ({ ok: true })),
    exec: vi.fn<Agentd["exec"]>(async () => ({ code: 0, stdout: "", stderr: "", timedOut: false })),
  });

  it("copies every declared database into controlled storage and imports it into a new sandbox", async () => {
    const before = databaseAgent();
    const after = databaseAgent();
    const store = localBackupStore(directory);
    const declarations = [
      { name: "app", kind: "sqlite" as const, target: "repo/data/app.sqlite" },
      {
        name: "api",
        kind: "postgres" as const,
        target: "postgres://postgres@localhost/api",
        prepareCommand: "pnpm database:start",
      },
    ];
    const databases = await backupDatabases(before, declarations, store, scope);
    const manifest: SandboxBackupManifest = { version: 1, reason: "stop", databases };
    expect(await restoreDatabases(after, manifest, store, scope)).toEqual(["app", "api"]);
    expect(after.restoreDatabase.mock.calls.map(([input]) => input.declaration)).toEqual(declarations);
    expect(
      after.restoreDatabase.mock.calls.every(
        ([input]) => Buffer.from(input.base64, "base64").toString() === "app records",
      ),
    ).toBe(true);
    expect(after.exec).toHaveBeenCalledWith("pnpm database:start", { timeoutMs: 120_000 });
  });

  it("verifies all dumps before applying any data or starting a database", async () => {
    const agent = databaseAgent();
    const store = localBackupStore(directory);
    const databases = await backupDatabases(
      agent,
      [
        { name: "one", kind: "sqlite", target: "one.db", prepareCommand: "start database" },
        { name: "two", kind: "sqlite", target: "two.db" },
      ],
      store,
      scope,
    );
    await writeFile(path.join(directory, "account/workspace/backup/two"), "bad");
    await expect(restoreDatabases(agent, { version: 1, reason: "manual", databases }, store, scope)).rejects.toThrow(
      "size",
    );
    expect(agent.restoreDatabase).not.toHaveBeenCalled();
    expect(agent.exec).not.toHaveBeenCalled();
  });

  it("reports a failed database preparation and leaves its dump available", async () => {
    const agent = databaseAgent();
    const store = localBackupStore(directory);
    const databases = await backupDatabases(
      agent,
      [{ name: "app", kind: "postgres", target: "postgres://postgres@localhost/app", prepareCommand: "prepare" }],
      store,
      scope,
    );
    agent.exec.mockResolvedValue({ code: 1, stdout: "", stderr: "private credential", timedOut: false });
    await expect(restoreDatabases(agent, { version: 1, reason: "manual", databases }, store, scope)).rejects.toThrow(
      "preparation failed for app",
    );
    expect(agent.restoreDatabase).not.toHaveBeenCalled();
    expect((await store.get(scope, databases[0]!.object)).toString()).toBe("app records");
  });
});
