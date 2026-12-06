import { schema, type Db } from "@veltic/db";
import { VelticError, type WorkspaceBody } from "@veltic/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Draft, type Row } from "../store.ts";
import { modelProgress, workspaceBackupModel } from "./model-status.ts";

const mocks = vi.hoisted(() => ({
  update: vi.fn<typeof import("./common.ts").update>(),
  requireProjectModel: vi.fn<typeof import("@veltic/db").requireProjectModel>(),
}));
vi.mock("@veltic/db", async (original) => ({
  ...(await original<typeof import("@veltic/db")>()),
  requireProjectModel: mocks.requireProjectModel,
}));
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
    status: "running",
    body: {
      repos: [],
      terminals: [],
      files: {},
      collaborators: [],
      branch: "private",
      progress: "Reading AGENTS.md",
      usage: { model: 0, compute: 0, limit: 10 },
      live: { turn: "pending", steps: 0 },
    } satisfies WorkspaceBody,
  } as Row;
  const draft = new Draft(row);
  let settings: unknown = {};
  const db = {
    select: () => ({
      from: (table: unknown) => ({ where: async () => (table === schema.accounts ? [{ settings }] : [row]) }),
    }),
  } as unknown as Db;
  mocks.update.mockImplementation(async (_db, _row, change) => {
    await change(draft);
    row.body = draft.body;
    row.status = draft.status;
    return draft;
  });
  return {
    db,
    row,
    draft,
    settings: (value: unknown) => {
      settings = value;
    },
  };
}

afterEach(() => vi.useRealTimers());
beforeEach(() => mocks.requireProjectModel.mockReset());

describe("honest model progress", () => {
  const event = {
    model: "DeepSeek V4.1 Flash",
    deployment: "deepseek-v4p1-flash",
    startedAt: 1000,
    attempt: 0 as const,
    boundUsd: 0.02,
  };

  it("records the request clock, retry and first response independently of the last tool label", async () => {
    const { db, row, draft } = fixture();
    await modelProgress(db, row.id, { ...event, type: "started" });
    expect(draft.body.live?.modelCall).toMatchObject({
      startedAt: 1000,
      phase: "waiting",
      responseStarted: false,
      boundUsd: 0.02,
    });
    expect(draft.body.progress).toBe("Reading AGENTS.md");
    await modelProgress(db, row.id, { ...event, type: "retry", attempt: 1 });
    await modelProgress(db, row.id, { ...event, type: "started", attempt: 1 });
    expect(draft.body.live?.modelCall?.phase).toBe("retrying");
    await modelProgress(db, row.id, { ...event, type: "response", attempt: 1 });
    expect(draft.body.live?.modelCall).toMatchObject({ phase: "waiting", responseStarted: true });
    await modelProgress(db, row.id, { ...event, type: "finished" });
    expect(draft.body.live?.modelCall).toMatchObject({ responseStarted: true, boundUsd: 0.02 });
  });

  it("keeps unavailable intent and a cooldown even when the failed transport finishes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const { db, row, draft } = fixture();
    await modelProgress(db, row.id, { ...event, type: "waiting", retryAfterMs: 60_000 });
    await modelProgress(db, row.id, { ...event, type: "finished" });
    expect(draft.body.live?.modelCall).toMatchObject({ phase: "unavailable", retryAt: 70_000 });
    expect(draft.body.live?.turn).toBe("pending");
  });

  it("announces each same-model deployment or approved backup once", async () => {
    const { db, row, draft } = fixture();
    const fallback = {
      ...event,
      type: "fallback" as const,
      reason: "deployment" as const,
      deployment: "deepseek-v4p1-flash-1017",
      attempt: 1 as const,
    };
    await modelProgress(db, row.id, fallback);
    await modelProgress(db, row.id, fallback);
    await modelProgress(db, row.id, { ...fallback, model: "GLM-5.3 Flash", reason: "backup" });
    expect(draft.events.map((item) => item.text)).toEqual([
      "DeepSeek's main endpoint is slow; continuing on a pinned deployment of the same model.",
      "DeepSeek's main endpoint is slow; continuing on GLM-5.3 Flash, as your organization allows.",
    ]);
  });
});

describe("backup model authorization", () => {
  it("honors a narrower team model policy without swallowing storage errors", async () => {
    const f = fixture();
    f.settings({ modelBackup: { enabled: true, model: "GLM-5.3 Flash" } });
    mocks.requireProjectModel.mockRejectedValueOnce(new VelticError("BAD_REQUEST", "Team policy denies this model"));
    expect(await workspaceBackupModel(f.db, f.row)).toBeUndefined();
    expect(mocks.requireProjectModel).toHaveBeenCalledWith(
      f.db,
      { accountId: "account", userId: "owner" },
      "project",
      "veltic",
      "GLM-5.3 Flash",
    );
    mocks.requireProjectModel.mockRejectedValueOnce(new Error("Storage is offline"));
    await expect(workspaceBackupModel(f.db, f.row)).rejects.toThrow("Storage is offline");
  });
  it("requires the organization's explicit enabled setting and permitted model", async () => {
    const f = fixture();
    expect(await workspaceBackupModel(f.db, f.row)).toBeUndefined();
    f.settings({ modelBackup: { enabled: false, model: "GLM-5.3 Flash" } });
    expect(await workspaceBackupModel(f.db, f.row)).toBeUndefined();
    f.settings({ modelBackup: { enabled: true, model: "GLM-5.3 Flash" } });
    expect(await workspaceBackupModel(f.db, f.row)).toBe("GLM-5.3 Flash");
    f.settings({
      modelBackup: { enabled: true, model: "GLM-5.3 Flash" },
      models: { kindsOff: ["managed"], labsOff: [] },
    });
    expect(await workspaceBackupModel(f.db, f.row)).toBeUndefined();
    f.settings({ modelBackup: { enabled: true, model: "GLM-5.3 Flash" } });
    (f.row.body as WorkspaceBody).aiAccess = { source: "fireworks", session: 0 };
    expect(await workspaceBackupModel(f.db, f.row)).toBeUndefined();
  });
});
