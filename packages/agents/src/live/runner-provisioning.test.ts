import { schema, type Db, type Executor } from "@veltic/db";
import type { SandboxDriver, SandboxRef } from "@veltic/sandbox";
import type { WorkspaceBody } from "@veltic/shared";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Row } from "../store.ts";
import { createSandbox, startLiveRunner, startSandbox, stopLiveWorkspace } from "./runner.ts";
import { withWorkspaceProvisioning } from "./provisioning.ts";

const mocks = vi.hoisted(() => ({ update: vi.fn<(...args: unknown[]) => Promise<null>>(async () => null) }));
vi.mock("./common.ts", async (original) => ({
  ...(await original<typeof import("./common.ts")>()),
  update: mocks.update,
}));

function fixture() {
  const row = {
    id: "workspace",
    accountId: "account",
    ownerUserId: "owner",
    projectId: "project",
    status: "starting",
    body: {
      repos: [],
      files: {},
      terminals: [],
      collaborators: [],
      branch: "private",
      progress: "Starting",
      usage: { model: 0, compute: 0, limit: 10 },
      computeTarget: { kind: "host", id: "host" },
      live: { turn: "idle", steps: 0 },
    } as WorkspaceBody,
  } as Row;
  const state = {
    current: row as Row | undefined,
    project: { settings: {} } as { settings: { deletion?: unknown } } | undefined,
    acquired: true,
    locked: false,
    failSave: false,
  };
  const provider = Promise.withResolvers<SandboxRef>();
  const providerEntered = Promise.withResolvers<void>();
  const host = Promise.withResolvers<unknown[]>();
  const hostEntered = Promise.withResolvers<void>();
  const persisted: Array<{ locked: boolean; values: Record<string, unknown> }> = [];
  const locks: SQL[] = [];
  const execute = vi.fn<(query: SQL) => Promise<{ rows: { acquired: boolean }[] }>>(async (query) => {
    locks.push(query);
    state.locked = state.acquired;
    return { rows: [{ acquired: state.acquired }] };
  });
  const db = {
    execute,
    select: () => ({
      from: (table: unknown) => ({
        where: async () => {
          if (table === schema.hosts) {
            hostEntered.resolve();
            return host.promise;
          }
          if (table === schema.projects) return state.project ? [state.project] : [];
          return table === schema.agentWorkspaces && state.current ? [state.current] : [];
        },
        then: (resolve: (value: unknown[]) => unknown) => Promise.resolve([]).then(resolve),
      }),
    }),
    insert: () => ({
      values: async (values: Record<string, unknown>) => {
        if (state.failSave) throw new Error("Persistence failed");
        persisted.push({ locked: state.locked, values });
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          persisted.push({ locked: state.locked, values });
        },
      }),
    }),
    async transaction<T>(change: (tx: Executor) => Promise<T>) {
      try {
        return await change(db as unknown as Executor);
      } finally {
        state.locked = false;
      }
    },
  };
  const mutateProvider = vi.fn<() => Promise<SandboxRef>>(async () => {
    providerEntered.resolve();
    return provider.promise;
  });
  const driver = {
    name: "host",
    create: mutateProvider,
    start: mutateProvider,
    stop: vi.fn<() => Promise<void>>(async () => undefined),
    destroy: vi.fn<() => Promise<void>>(async () => undefined),
    status: vi.fn<() => Promise<"running">>(async () => "running"),
  } satisfies SandboxDriver;
  const ctx = {
    db: db as unknown as Db,
    driver,
    secret: "test",
    gatewayUrl: "http://gateway",
    retired: new Set<string>(),
    log: vi.fn<() => void>(),
  } as unknown as Parameters<typeof createSandbox>[0];
  const ref: SandboxRef = {
    workspaceId: row.id,
    driver: "host",
    externalId: "machine",
    url: "http://127.0.0.1:1",
    headers: {},
  };
  return {
    row,
    state,
    db: db as unknown as Db,
    ctx,
    driver,
    provider,
    providerEntered,
    persisted,
    locks,
    host,
    hostEntered,
    ref,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("project deletion and live sandbox provisioning", () => {
  it("retires a workspace while an earlier tick is still awaiting its host", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const f = fixture();
    const runner = startLiveRunner(f.db, {
      driver: f.driver,
      secret: "test",
      gatewayUrl: "http://gateway",
      intervalMs: 1,
      hostState: () => ({ online: true, paused: false }),
    });
    try {
      await vi.advanceTimersByTimeAsync(1);
      await f.hostEntered.promise;
      await stopLiveWorkspace(f.row.id);
      f.state.current = undefined;
      f.state.project = undefined;
      f.host.resolve([{ id: "host", name: "Host", revokedAt: null }]);
      await vi.advanceTimersByTimeAsync(1);
      expect(f.driver.create).not.toHaveBeenCalled();
      expect(f.locks).toHaveLength(0);
      expect(mocks.update).not.toHaveBeenCalled();
    } finally {
      runner.stop();
    }
  });

  it.each([
    "missing project",
    "deleting project",
    "missing workspace",
    "stopped workspace",
    "deleting workspace",
    "retired workspace",
    "exclusive deletion lock",
  ])("refuses a stale provisioning attempt after %s", async (reason) => {
    const f = fixture();
    if (reason === "missing project") f.state.project = undefined;
    if (reason === "deleting project") f.state.project!.settings.deletion = { jobId: "delete" };
    if (reason === "missing workspace") f.state.current = undefined;
    if (reason === "stopped workspace") f.state.current = { ...f.row, status: "stopped" };
    if (reason === "deleting workspace")
      f.state.current = { ...f.row, body: { ...(f.row.body as WorkspaceBody), projectDeletion: true } };
    if (reason === "retired workspace") f.ctx.retired.add(f.row.id);
    if (reason === "exclusive deletion lock") f.state.acquired = false;
    const provision = vi.fn<() => Promise<void>>();
    expect(await withWorkspaceProvisioning(f.db, f.row, f.ctx.retired, provision)).toBeNull();
    expect(provision).not.toHaveBeenCalled();
  });

  it("keeps a deferred provider create protected until its sandbox is persisted", async () => {
    const f = fixture();
    const creating = createSandbox(f.ctx, f.row);
    await f.providerEntered.promise;
    expect(f.state.locked).toBe(true);
    f.ctx.retired.add(f.row.id);
    f.provider.resolve(f.ref);
    expect(await creating).toBeNull();
    expect(f.persisted).toEqual([
      { locked: true, values: expect.objectContaining({ workspaceId: f.row.id, externalId: "machine" }) },
    ]);
    expect(f.state.locked).toBe(false);
    const lock = new PgDialect().sqlToQuery(f.locks[0]!);
    expect(lock.sql).toContain("pg_try_advisory_xact_lock_shared");
    expect(lock.sql).toContain(":project-deletion");
    expect(lock.params).toEqual([f.row.projectId]);
  });

  it("protects refresh stop, provider start and persistence with the same shared lock", async () => {
    const f = fixture();
    const box = {
      workspaceId: f.row.id,
      driver: "host",
      externalId: "machine",
      url: f.ref.url,
      headers: {},
      state: "stopped",
      updatedAt: new Date(),
    } as typeof schema.sandboxes.$inferSelect;
    f.driver.stop.mockImplementation(async () => {
      expect(f.state.locked).toBe(true);
    });
    const starting = startSandbox(f.ctx, f.row, box, true);
    await f.providerEntered.promise;
    expect(f.state.locked).toBe(true);
    f.ctx.retired.add(f.row.id);
    f.provider.resolve(f.ref);
    expect(await starting).toBeNull();
    expect(f.driver.stop).toHaveBeenCalledOnce();
    expect(f.persisted).toEqual([{ locked: true, values: expect.objectContaining({ state: "running" }) }]);
    expect(f.locks).toHaveLength(2);
  });

  it("destroys a newly created provider resource if persistence fails", async () => {
    const f = fixture();
    f.state.failSave = true;
    f.provider.resolve(f.ref);
    await expect(createSandbox(f.ctx, f.row)).rejects.toThrow("Persistence failed");
    expect(f.driver.destroy).toHaveBeenCalledWith(f.ref);
    expect(f.persisted).toHaveLength(0);
  });
});
