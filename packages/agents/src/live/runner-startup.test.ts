import { schema, type Db, type Executor } from "@veltic/db";
import type { Agentd, SandboxDriver, SandboxRef } from "@veltic/sandbox";
import type { StartupProgress, WorkspaceBody } from "@veltic/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Draft, type Row } from "../store.ts";
import { startLiveRunner } from "./runner.ts";

const mocks = vi.hoisted(() => ({
  update: vi.fn<typeof import("./common.ts").update>(),
  agentdFor: vi.fn<typeof import("@veltic/sandbox").agentdFor>(),
  startConfiguredApps: vi.fn<typeof import("./app-setup.ts").startConfiguredApps>(),
}));
vi.mock("./common.ts", async (original) => ({
  ...(await original<typeof import("./common.ts")>()),
  update: mocks.update,
}));
vi.mock("@veltic/sandbox", async (original) => ({
  ...(await original<typeof import("@veltic/sandbox")>()),
  agentdFor: mocks.agentdFor,
}));
vi.mock("./egress.ts", () => ({
  resolveWorkspaceEgress: async () => ({ allowedHosts: [], controlPlaneOrigins: [] }),
  syncWorkspaceEgress: async () => undefined,
}));
vi.mock("./secrets.ts", () => ({ syncWorkspaceSecrets: async () => undefined }));
vi.mock("./app-setup.ts", () => ({
  startConfiguredApps: mocks.startConfiguredApps,
  appSetupInstructions: async () => "",
}));
vi.mock("../redaction.ts", () => ({ redactWorkspaceData: async <T>(_db: unknown, _row: unknown, value: T) => value }));

function fixture(machineMs: number, importMs: number) {
  mocks.startConfiguredApps.mockResolvedValue([]);
  const origin = Date.now();
  const state = {
    row: {
      id: "workspace",
      accountId: "account",
      ownerUserId: "owner",
      projectId: "project",
      status: "starting",
      updatedAt: new Date(origin),
      body: {
        engine: "live",
        repos: ["site", "api"],
        files: {},
        terminals: [],
        collaborators: [],
        branch: "private",
        progress: "Importing your repositories",
        usage: { model: 0, compute: 0, limit: 10 },
        computeTarget: { kind: "managed", id: "managed" },
        idle: "keep",
        live: { turn: "idle", steps: 0 },
        importPending: true,
      } satisfies WorkspaceBody,
    } as Row,
    box: undefined as typeof schema.sandboxes.$inferSelect | undefined,
    transcript: false,
    importedAt: null as number | null,
    machineStartedAt: null as number | null,
    seedTimes: [] as number[],
    events: [] as Draft["events"],
  };
  const data = (table: unknown): unknown[] => {
    if (table === schema.agentWorkspaces) return [state.row];
    if (table === schema.projects) return [{ settings: {} }];
    if (table === schema.sandboxes) return state.box ? [state.box] : [];
    if (table === schema.agentTranscripts) return state.transcript ? [{}] : [];
    if (table === schema.repositories)
      return [
        { slug: "site", files: { "index.html": "<title>Site</title>" }, settings: {} },
        { slug: "api", files: { "server.mjs": "// Imported server" }, settings: {} },
      ];
    return [];
  };
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: async () => data(table),
        then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve(data(table)).then(resolve),
      }),
    }),
    execute: async () => ({ rows: [{ acquired: true }] }),
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        if (table === schema.sandboxes)
          state.box = {
            ...values,
            activeAt: new Date(),
            updatedAt: new Date(),
          } as typeof schema.sandboxes.$inferSelect;
        return {
          then: (resolve: () => unknown) => Promise.resolve().then(resolve),
          onConflictDoUpdate: async () => {
            state.transcript = true;
          },
        };
      },
    }),
    async transaction<T>(change: (tx: Executor) => Promise<T>) {
      return change(db as unknown as Executor);
    },
  };
  mocks.update.mockImplementation(async (_db, _row, change) => {
    const draft = new Draft(state.row);
    await change(draft);
    state.events.push(...draft.events);
    state.row = { ...state.row, status: draft.status, body: draft.body };
    return draft;
  });
  const agentd = {
    ready: vi.fn<Agentd["ready"]>(async () => undefined),
    seed: vi.fn<Agentd["seed"]>(async () => {
      expect((state.row.body as WorkspaceBody).importPending).toBeUndefined();
      state.seedTimes.push(Date.now() - origin);
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    }),
    workspaceHealth: async () => ({ root: "/workspace" }),
  };
  mocks.agentdFor.mockReturnValue(agentd as unknown as Agentd);
  const ref: SandboxRef = {
    driver: "startup-test",
    workspaceId: state.row.id,
    externalId: "machine",
    volumeId: "volume",
    url: "http://sandbox.invalid",
    headers: {},
  };
  const driver: SandboxDriver = {
    name: "startup-test",
    create: vi.fn<SandboxDriver["create"]>(async () => {
      state.machineStartedAt = Date.now() - origin;
      await new Promise((resolve) => setTimeout(resolve, machineMs));
      return ref;
    }),
    start: async () => ref,
    stop: async () => undefined,
    destroy: async () => undefined,
    status: async () => "running",
  };
  if (importMs >= 0)
    setTimeout(() => {
      const body = structuredClone(state.row.body as WorkspaceBody);
      delete body.importPending;
      state.importedAt = Date.now() - origin;
      state.row = { ...state.row, body };
    }, importMs);
  const start = () =>
    startLiveRunner(db as unknown as Db, {
      driver,
      secret: "test",
      gatewayUrl: "http://gateway.invalid",
      intervalMs: 100,
      log: (message, error) => {
        throw new Error(`${message}: ${String(error)}`);
      },
    });
  const progress = () =>
    state.events.flatMap((event) => (event.data?.startup ? [event.data.startup as StartupProgress] : []));
  return { origin, state, driver, agentd, start, progress };
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("sandbox startup alongside repository import", () => {
  it("overlaps a 25 second machine create with a 9 second import, and waits for both before cloning", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const f = fixture(25_000, 9_000);
    const runner = f.start();
    try {
      await vi.advanceTimersByTimeAsync(9_000);
      expect(f.state.machineStartedAt).toBe(100);
      expect(f.state.importedAt).toBe(9_000);
      expect(f.agentd.seed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(17_000);
      expect(f.driver.create).toHaveBeenCalledOnce();
      expect(f.agentd.seed).toHaveBeenCalledTimes(2);
      expect(f.state.seedTimes).toEqual([25_100, 25_100]);
      expect(f.progress().map((event) => event.stage)).toEqual([
        "machine_created",
        "volume_attached",
        "repositories_cloned",
        "agent_ready",
      ]);
      expect(f.progress().at(-1)?.at).toBe(new Date(f.origin + 25_100).toISOString());
      expect(f.state.row.status).toBe("done");
    } finally {
      runner.stop();
    }
  });

  it("persists machine readiness across a runner restart and never clones an unfinished import", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const f = fixture(2_000, 9_000);
    const first = f.start();
    await vi.advanceTimersByTimeAsync(5_000);
    first.stop();
    expect(f.state.box?.state).toBe("running");
    expect(f.state.transcript).toBe(false);
    expect(f.agentd.seed).not.toHaveBeenCalled();
    expect(f.progress().map((event) => event.stage)).toEqual(["machine_created", "volume_attached"]);
    const second = f.start();
    try {
      await vi.advanceTimersByTimeAsync(3_900);
      expect(f.agentd.seed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(500);
      expect(f.driver.create).toHaveBeenCalledOnce();
      expect(f.state.seedTimes).toEqual([9_000, 9_000]);
      expect(f.state.transcript).toBe(true);
      expect(f.progress()).toHaveLength(4);
      expect(f.state.row.status).toBe("done");
    } finally {
      second.stop();
    }
  });

  it("keeps the machine ready without seeding or running the agent while an import remains blocked", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const f = fixture(1_000, -1);
    const runner = f.start();
    try {
      await vi.advanceTimersByTimeAsync(5_000);
      expect(f.state.box?.state).toBe("running");
      expect(f.agentd.seed).not.toHaveBeenCalled();
      expect(f.state.transcript).toBe(false);
      expect(f.progress().map((event) => event.stage)).toEqual(["machine_created", "volume_attached"]);
      expect(f.state.row.status).toBe("starting");
    } finally {
      runner.stop();
    }
  });

  it("readies the agent to repair saved app failures and preserves a notice about the failed command", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const f = fixture(1_000, 500);
    mocks.startConfiguredApps.mockRejectedValueOnce(new Error("site: configured dependency install failed"));
    const runner = f.start();
    try {
      await vi.advanceTimersByTimeAsync(2_000);
      expect(f.state.transcript).toBe(true);
      expect(f.progress().at(-1)?.stage).toBe("agent_ready");
      expect((f.state.row.body as WorkspaceBody).live?.notices).toEqual([
        "Saved app setup needs attention: site: configured dependency install failed. Inspect the failed app and continue with the other repositories.",
      ]);
      expect(f.state.row.status).toBe("done");
    } finally {
      runner.stop();
    }
  });
});
