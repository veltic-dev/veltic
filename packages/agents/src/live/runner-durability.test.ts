import { schema } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import type { WorkspaceBody } from "@veltic/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Draft, type Row } from "../store.ts";
import { PermanentBackupError } from "./durability.ts";
import { backupIfDue, stopAtResourceLimit, stopSandbox } from "./runner.ts";

const mocks = vi.hoisted(() => ({
  events: [] as Array<{ kind: string; text: string }>,
  backup: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  hasData: vi.fn<(...args: unknown[]) => Promise<boolean>>(),
  failure: vi.fn<(...args: unknown[]) => Promise<void>>(),
}));
vi.mock("./durability.ts", async (original) => ({
  ...(await original<typeof import("./durability.ts")>()),
  backupWorkspace: mocks.backup,
  hasAppData: mocks.hasData,
  recordBackupFailure: mocks.failure,
}));
vi.mock("../redaction.ts", () => ({
  redactWorkspaceData: async (_db: unknown, _row: unknown, value: unknown) => value,
}));
vi.mock("./common.ts", async (original) => ({
  ...(await original<typeof import("./common.ts")>()),
  update: async (_db: unknown, row: Row, change: (draft: Draft) => void) => {
    const draft = new Draft(row);
    change(draft);
    mocks.events.push(...draft.events);
    row.body = draft.body;
    row.status = draft.status;
    return draft;
  },
}));

type Backup = typeof schema.sandboxBackups.$inferSelect;
function fixture() {
  const row = {
    id: "workspace",
    accountId: "account",
    ownerUserId: "owner",
    projectId: "project",
    status: "stopped",
    body: {
      repos: ["app"],
      branch: "agent/test",
      collaborators: [],
      progress: "Stop pending",
      usage: { model: 0, compute: 0, limit: 10 },
      files: {},
      live: { turn: "idle", steps: 0, stopPending: true },
      terminals: [{ id: "agent", name: "Agent", repo: "app", command: "", lines: [], status: "running" }],
    } as WorkspaceBody,
  } as Row;
  const box = {
    workspaceId: row.id,
    driver: "fly",
    externalId: "machine",
    volumeId: "retained-volume",
    url: "http://127.0.0.1:1",
    headers: {},
    state: "running",
    updatedAt: new Date(0),
  } as typeof schema.sandboxes.$inferSelect;
  const attempts: Backup[] = [];
  const set = vi.fn<(...args: unknown[]) => { where: (...args: unknown[]) => Promise<void> }>(() => ({
    where: async () => undefined,
  }));
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({ orderBy: () => ({ limit: async () => attempts.toReversed() }) }),
      }),
    }),
    update: () => ({ set }),
  };
  const driver = {
    name: "fly",
    status: vi.fn<() => Promise<string>>(async () => "running"),
    suspend: vi.fn<() => Promise<void>>(async () => undefined),
    stop: vi.fn<() => Promise<void>>(async () => undefined),
    destroy: vi.fn<() => Promise<void>>(async () => undefined),
  };
  const ctx = {
    db,
    driver,
    secret: "test-secret",
    log: vi.fn<(...args: unknown[]) => void>(),
  } as unknown as Parameters<typeof stopSandbox>[0];
  const failed = (error = "Backup transport failed", at = Date.now() - 60_000) =>
    ({
      status: "failed",
      error,
      manifest: { reason: "stop" },
      createdAt: new Date(at),
      completedAt: new Date(at),
    }) as Backup;
  return { row, box, attempts, driver, ctx, set, failed };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.events.length = 0;
  mocks.backup.mockResolvedValue({});
  mocks.hasData.mockResolvedValue(true);
});

describe("stopping retained compute", () => {
  it("persists runner disk quota notices and prevents automatic workspace restart", async () => {
    const { ctx, row, box, driver, set } = fixture();
    row.status = "running";
    ctx.driver = {
      ...driver,
      resourceNotice: async () => "Workspace stopped at its 10240 MiB disk limit.",
    } as unknown as typeof ctx.driver;
    expect(await stopAtResourceLimit(ctx, row, box)).toBe(true);
    expect(row.status).toBe("stopped");
    expect((row.body as WorkspaceBody).progress).toContain("disk limit");
    expect((row.body as WorkspaceBody).live?.error).toContain("disk limit");
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ state: "stopped" }));
    expect(driver.destroy).not.toHaveBeenCalled();
    expect(await stopAtResourceLimit(ctx, row, box)).toBe(false);
  });
  it("stops immediately when Veltic Git is not configured and retains the workspace disk", async () => {
    const { ctx, row, box, driver, set } = fixture();
    mocks.backup.mockRejectedValue(
      new PermanentBackupError("connect the workspace to Veltic Git before checkpointing code"),
    );
    await stopSandbox(ctx, row, box);
    expect(driver.suspend).toHaveBeenCalledWith(expect.objectContaining({ volumeId: "retained-volume" }));
    expect(driver.destroy).not.toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ state: "stopped" }));
    const body = row.body as WorkspaceBody;
    expect(body.live?.stopPending).toBeUndefined();
    expect(body.progress).toContain("Stopped without a final backup:");
    expect(body.progress).toContain("your files stay on the workspace's disk");
    expect(body.terminals[0]?.status).toBe("stopped");
  });

  it("backs off transient failures, then stops after three persisted attempts", async () => {
    const { ctx, row, box, attempts, driver, failed } = fixture();
    mocks.backup.mockImplementation(async () => {
      attempts.push(failed("Backup transport failed", Date.now()));
      throw new Error("Backup transport failed");
    });
    await stopSandbox(ctx, row, box);
    expect(driver.suspend).not.toHaveBeenCalled();
    expect((row.body as WorkspaceBody).live?.stopPending).toBe(true);
    await stopSandbox(ctx, row, box);
    expect(mocks.backup).toHaveBeenCalledTimes(1);
    attempts[0] = failed();
    await stopSandbox(ctx, row, box);
    expect(driver.suspend).not.toHaveBeenCalled();
    attempts[1] = failed();
    await stopSandbox(ctx, row, box);
    expect(mocks.backup).toHaveBeenCalledTimes(3);
    expect(driver.suspend).toHaveBeenCalledTimes(1);
    expect((row.body as WorkspaceBody).live?.stopPending).toBeUndefined();
  });

  it("honors persisted retry exhaustion after the control plane restarts", async () => {
    const { ctx, row, box, attempts, driver, failed } = fixture();
    attempts.push(failed(), failed(), failed());
    await stopSandbox(ctx, row, box);
    expect(mocks.backup).not.toHaveBeenCalled();
    expect(driver.suspend).toHaveBeenCalledTimes(1);
    expect((row.body as WorkspaceBody).progress).toContain("Backup transport failed");
  });

  it("tells the owner in plain words when the final backup could not reach Veltic Git", async () => {
    const { ctx, row, box, attempts, driver, failed } = fixture();
    const raw =
      "agentd /git/sync failed (500): fatal: unable to access 'http://172.30.212.10:8787/git/ws-4f1c/app.git/': Failed to connect to 172.30.212.10 port 8787: Connection refused";
    attempts.push(failed(raw), failed(raw));
    mocks.backup.mockRejectedValue(new Error(raw));
    await stopSandbox(ctx, row, box);
    expect(driver.suspend).toHaveBeenCalledTimes(1);
    const shown = [(row.body as WorkspaceBody).progress, ...mocks.events.map((event) => event.text)].join("\n");
    expect(shown).toContain(
      "Stopped without a final backup: the workspace couldn't reach Veltic Git on this server; your files stay on the workspace's disk",
    );
    expect(shown).not.toMatch(/172\.30|http:|agentd|\(500\)|fatal/);
    expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining("Final app data backup failed"), raw);
  });

  it("keeps the stop pending until the provider confirms compute is stopped", async () => {
    const { ctx, row, box, driver, set } = fixture();
    driver.suspend.mockRejectedValue(new Error("Provider unavailable"));
    await expect(stopSandbox(ctx, row, box)).rejects.toThrow("Provider unavailable");
    expect(set).not.toHaveBeenCalled();
    expect((row.body as WorkspaceBody).live?.stopPending).toBe(true);
    expect((row.body as WorkspaceBody).progress).toContain("Stop pending:");
  });

  it.each([true, false])("confirms idle stops without claiming restored memory (suspend: %s)", async (suspend) => {
    const { ctx, row, box, driver } = fixture();
    (row.body as WorkspaceBody).live!.idleStopMinutes = 30;
    if (!suspend) delete (driver as Partial<typeof driver>).suspend;
    await stopSandbox(ctx, row, box);
    expect(mocks.events.at(-1)?.text).toBe(
      "Stopped after 30 minutes idle to save compute. Files, working changes and app data are kept. Send a message or start the workspace to continue.",
    );
    expect((row.body as WorkspaceBody).live?.idleStopMinutes).toBeUndefined();
  });

  it("uses the driver's stop when suspend is unavailable", async () => {
    const { ctx, row, box, driver } = fixture();
    delete (driver as Partial<typeof driver>).suspend;
    await stopSandbox(ctx, row, box);
    expect(driver.stop).toHaveBeenCalledTimes(1);
    expect((row.body as WorkspaceBody).progress).toBe("Stopped: compute off, files and app data retained");
  });
});

describe("scheduled app backups", () => {
  it("does not attempt a backup before an app declares persistent data", async () => {
    const { ctx, row } = fixture();
    mocks.hasData.mockResolvedValue(false);
    await backupIfDue(ctx, row, {} as Agentd);
    expect(mocks.backup).not.toHaveBeenCalled();
    expect(mocks.failure).not.toHaveBeenCalled();
  });

  it("records repeated scheduled failures through the counted backup alert", async () => {
    const { ctx, row } = fixture();
    const error = new Error("Database unavailable");
    mocks.backup.mockRejectedValue(error);
    await backupIfDue(ctx, row, {} as Agentd);
    expect(mocks.failure).toHaveBeenCalledWith(ctx.db, row, error);
  });
});
