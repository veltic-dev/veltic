import type { Db } from "@veltic/db";
import type { WorkspaceBody } from "@veltic/shared";
import { describe, expect, it, vi } from "vitest";
import { Draft, type Row } from "../store.ts";
import { recordSpend, recoverModelReservation } from "./spend.ts";

const mocks = vi.hoisted(() => ({ forEngine: vi.fn<typeof import("../store.ts").forEngine>() }));
vi.mock("../store.ts", async (original) => ({
  ...(await original<typeof import("../store.ts")>()),
  forEngine: mocks.forEngine,
}));

function fixture(responseStarted: boolean) {
  const row = {
    id: "workspace",
    accountId: "account",
    ownerUserId: "owner",
    projectId: "project",
    status: "running",
    body: {
      repos: [],
      files: {},
      terminals: [],
      collaborators: [],
      branch: "private",
      progress: "Working",
      usage: { model: 0, compute: 0, limit: 10 },
      modelReservation: 10,
      live: {
        turn: "pending",
        steps: 0,
        modelCall: {
          id: "old",
          startedAt: 1,
          model: "DeepSeek V4.1 Flash",
          provider: "Fireworks",
          deployment: "deepseek-v4p1-flash-1017",
          phase: "waiting",
          boundUsd: 0.02,
          responseStarted,
        },
      },
    } satisfies WorkspaceBody,
  } as Row;
  const draft = new Draft(row);
  vi.spyOn(draft, "commit").mockImplementation(async () => {
    row.body = draft.body;
    return undefined as never;
  });
  mocks.forEngine.mockResolvedValue(draft);
  const db = {
    select: () => ({ from: () => ({ where: async () => [row] }) }),
    transaction: async (change: (tx: unknown) => Promise<unknown>) => change(db),
  } as unknown as Db;
  return { db, row, draft };
}

describe("orphaned model calls after a server restart", () => {
  it("releases a pre-response reservation for zero without discarding the pending turn", async () => {
    const { db, row, draft } = fixture(false);
    await recoverModelReservation(db, row.id);
    expect(draft.body.modelReservation).toBeUndefined();
    expect(draft.body.usage.model).toBe(0);
    expect(draft.body.live?.turn).toBe("pending");
    expect(draft.body.live?.modelCall).toBeUndefined();
  });

  it("settles an interrupted response at its bounded call cost, never the remaining workspace budget", async () => {
    const { db, row, draft } = fixture(true);
    await recoverModelReservation(db, row.id);
    expect(draft.body.usage.model).toBe(0.02);
    expect(draft.body.modelReservation).toBeUndefined();
    expect(draft.events.at(-1)).toMatchObject({
      kind: "model_usage",
      data: { deployment: "deepseek-v4p1-flash-1017", costUsd: 0.02 },
    });
    await recoverModelReservation(db, row.id);
    expect(draft.body.usage.model).toBe(0.02);
  });

  it("keeps append-only usage tied to the serving deployment and backup model", async () => {
    const { db, row, draft } = fixture(false);
    await recordSpend(db, row.id, {
      input: 30,
      output: 20,
      cacheRead: 5,
      cacheWrite: 0,
      costUsd: 0.001,
      served: "GLM-5.3 Flash",
      deployment: "glm-5p3-flash",
    });
    expect(draft.events.at(-1)).toMatchObject({
      kind: "model_usage",
      data: {
        served: "GLM-5.3 Flash",
        deployment: "glm-5p3-flash",
        input: 30,
        output: 20,
        cacheRead: 5,
        costUsd: 0.001,
      },
    });
  });
});
