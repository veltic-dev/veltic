import type { Db } from "@veltic/db";
import type { SandboxDataDeclaration } from "@veltic/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NewEvent, Row, StoredEvent } from "../store.ts";
import { hasAppData, recordBackupFailure } from "./durability.ts";

const mocks = vi.hoisted(() => ({ engine: vi.fn<(...args: unknown[]) => Promise<unknown>>() }));
vi.mock("../store.ts", async (original) => ({
  ...(await original<typeof import("../store.ts")>()),
  forEngine: mocks.engine,
}));
vi.mock("../redaction.ts", () => ({
  redactWorkspaceData: async (_db: unknown, _row: unknown, value: string) =>
    value.replaceAll("secret-value", "[REDACTED]"),
}));

const row = { id: "workspace", accountId: "account", ownerUserId: "owner", projectId: "project" } as Row;
function fixture() {
  let databases: SandboxDataDeclaration[] = [];
  const stored: StoredEvent[] = [];
  const pending: NewEvent[] = [];
  const commit = vi.fn<() => Promise<void>>(async () => {
    for (const event of pending.splice(0)) stored.push({ ...event, data: event.data ?? {}, seq: stored.length + 1 });
  });
  mocks.engine.mockResolvedValue({
    stored,
    event: (text: string, kind: string, data: Record<string, unknown>) => pending.push({ text, kind, data }),
    commit,
  });
  const db = {
    select: () => ({ from: () => ({ where: async () => (databases.length ? [{ databases }] : []) }) }),
    update: () => ({
      set: ({ data }: { data: Record<string, unknown> }) => ({
        where: async () => {
          const target = stored.findLast((event) => event.data.reason === data.reason);
          if (target) target.data = data;
        },
      }),
    }),
    async transaction<T>(change: (tx: unknown) => Promise<T>) {
      return change(db);
    },
  };
  return { db: db as unknown as Db, stored, commit, declare: (items: SandboxDataDeclaration[]) => (databases = items) };
}

beforeEach(() => vi.clearAllMocks());

describe("automatic app backup eligibility", () => {
  it("waits for declared app data, including on a new workspace without settings", async () => {
    const { db, declare } = fixture();
    expect(await hasAppData(db, row)).toBe(false);
    declare([{ name: "app", kind: "sqlite", target: "app/data.sqlite" }]);
    expect(await hasAppData(db, row)).toBe(true);
    declare([]);
    expect(await hasAppData(db, row)).toBe(false);
  });
});

describe("backup conversation alerts", () => {
  it("keeps repeated identical failures in one event and increments its count", async () => {
    const { db, stored } = fixture();
    await recordBackupFailure(db, row, new Error("Database unavailable"));
    await recordBackupFailure(db, row, new Error("Database unavailable"));
    await recordBackupFailure(db, row, new Error("Database unavailable"));
    expect(stored).toHaveLength(1);
    expect(stored[0]?.data).toEqual({ backupAlert: true, reason: "Database unavailable", count: 3 });
    expect(stored[0]?.text).toContain("retained sandbox has not been deleted");
  });

  it("records distinct causes separately and groups using redacted details", async () => {
    const { db, stored } = fixture();
    await recordBackupFailure(db, row, new Error("Could not back up secret-value"));
    await recordBackupFailure(db, row, new Error("Could not back up secret-value"));
    await recordBackupFailure(db, row, new Error("Storage unavailable"));
    expect(stored).toHaveLength(2);
    expect(stored.map((event) => event.data.count)).toEqual([2, 1]);
    expect(JSON.stringify(stored)).not.toContain("secret-value");
    expect(mocks.engine).toHaveBeenCalledWith(db, "account", "workspace");
  });
});
