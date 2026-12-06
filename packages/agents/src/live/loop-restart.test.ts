import { schema, type Db, type Executor } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import { GatewayBudgetError, type ChatMessage } from "@veltic/gateway";
import type { WorkspaceBody } from "@veltic/shared";
import { describe, expect, it, vi } from "vitest";
import { Draft, type Row } from "../store.ts";
import { CONTAINER_WORKSPACE } from "./common.ts";
import { step } from "./runner.ts";

const mocks = vi.hoisted(() => ({
  chat: vi.fn<typeof import("@veltic/gateway").chat>(),
  runTool: vi.fn<typeof import("./tools.ts").runTool>(),
  forEngine: vi.fn<typeof import("../store.ts").forEngine>(),
  update: vi.fn<typeof import("./common.ts").update>(),
  budgetStop: vi.fn<(permitted: unknown, error: unknown) => { reason: string } | undefined>(() => undefined),
}));
vi.mock("@veltic/gateway", async (original) => ({
  ...(await original<typeof import("@veltic/gateway")>()),
  chat: mocks.chat,
}));
vi.mock("@veltic/db", async (original) => ({
  ...(await original<typeof import("@veltic/db")>()),
  resolveRedactionSecrets: async () => [],
  resolveSecrets: async () => [],
}));
vi.mock("./tools.ts", async (original) => ({
  ...(await original<typeof import("./tools.ts")>()),
  runTool: mocks.runTool,
}));
vi.mock("../store.ts", async (original) => ({
  ...(await original<typeof import("../store.ts")>()),
  forEngine: mocks.forEngine,
}));
vi.mock("./common.ts", async (original) => ({
  ...(await original<typeof import("./common.ts")>()),
  update: mocks.update,
}));
vi.mock("./spend.ts", () => ({
  canSpend: async () => ({ ok: true, maxCostUsd: 1 }),
  budgetStopReason: (permitted: unknown, error: unknown) => mocks.budgetStop(permitted, error),
  recordSpend: async () => {},
  recoverModelReservation: async () => {},
}));
vi.mock("./running-now.ts", () => ({ appendRunningNow: async () => {} }));
vi.mock("../redaction.ts", () => ({ redactWorkspaceData: async <T>(_db: unknown, _row: unknown, value: T) => value }));

describe("legacy live loop restart boundaries", () => {
  it("continues after an applied tool without repeating its already completed model call or applying the tool again", async () => {
    let row = {
      id: "workspace",
      accountId: "account",
      ownerUserId: "owner",
      projectId: "project",
      status: "running",
      body: {
        engine: "live",
        repos: [],
        files: {},
        terminals: [],
        collaborators: [],
        branch: "private",
        progress: "Working",
        usage: { model: 0, compute: 0, limit: 10 },
        live: { turn: "pending", steps: 0, harness: "loop" },
      } satisfies WorkspaceBody,
    } as Row;
    let transcript = {
      messages: [{ role: "user", content: "Create page.html" }] as ChatMessage[],
      consumedSeq: 1,
      base: {},
    };
    const events: Draft["events"] = [];
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            const result =
              table === schema.agentWorkspaces ? [row] : table === schema.agentTranscripts ? [transcript] : [];
            return {
              then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(result).then(resolve),
              orderBy: async () => result,
            };
          },
        }),
      }),
      update: () => ({
        set: (values: Partial<typeof transcript>) => ({
          where: async () => {
            transcript = { ...transcript, ...structuredClone(values) };
          },
        }),
      }),
      transaction: async <T>(change: (tx: Executor) => Promise<T>) => change(db as unknown as Executor),
    } as unknown as Db;
    const draft = () => {
      const current = new Draft(row);
      vi.spyOn(current, "commit").mockImplementation(async () => {
        row = { ...row, body: current.body, status: current.status };
        events.push(...current.events);
        return undefined as never;
      });
      return current;
    };
    mocks.forEngine.mockImplementation(async () => draft());
    mocks.update.mockImplementation(async (_db, _row, change) => {
      const current = draft();
      await change(current);
      await current.commit(db as unknown as Executor, { bump: false });
      return current;
    });
    const call = {
      id: "write",
      type: "function" as const,
      function: { name: "bash", arguments: '{"command":"touch page.html"}' },
    };
    mocks.chat.mockResolvedValueOnce({
      message: { role: "assistant", content: "Creating the page.", tool_calls: [call] },
      finishReason: "tool_calls",
      usage: { prompt: 10, completion: 5 },
      costUsd: 0.001,
      served: "DeepSeek V4.1 Flash",
      deployment: "deepseek-v4p1-flash-1017",
    });
    mocks.chat.mockResolvedValueOnce({
      message: { role: "assistant", content: "The page already exists. Finished." },
      finishReason: "stop",
      usage: { prompt: 20, completion: 5 },
      costUsd: 0.001,
      served: "DeepSeek V4.1 Flash",
      deployment: "deepseek-v4p1-flash-1017",
    });
    const toolApplied = Promise.withResolvers<void>();
    mocks.runTool.mockImplementation(async () => {
      toolApplied.resolve();
      return new Promise(() => {});
    });
    const agentd = { workspaceHealth: async () => CONTAINER_WORKSPACE } as Agentd;
    const ctx = { db } as Parameters<typeof step>[0];
    void step(ctx, row.id, agentd);
    await toolApplied.promise;
    expect(transcript.messages.at(-1)).toMatchObject({ role: "assistant", tool_calls: [call] });
    expect(events.filter((event) => event.kind === "agent").map((event) => event.text)).toEqual(["Creating the page."]);
    await step(ctx, row.id, agentd);
    expect(mocks.runTool).toHaveBeenCalledOnce();
    expect(
      events.filter((event) => event.text === "Veltic restarted; continuing where the agent left off."),
    ).toHaveLength(1);
    expect(mocks.chat).toHaveBeenCalledTimes(2);
    expect(mocks.chat.mock.calls[1]?.[0].messages).toContainEqual(
      expect.objectContaining({
        role: "tool",
        tool_call_id: "write",
        content: expect.stringContaining("It may have completed"),
      }),
    );
    expect(row.status).toBe("done");
  });

  /* A limit stop already paused the agent with its own note; it is not a failed step. */
  it("ends the step quietly when the gateway refuses a call for the limit", async () => {
    const row = {
      id: "workspace",
      accountId: "account",
      ownerUserId: "owner",
      projectId: "project",
      status: "running",
      body: {
        engine: "live",
        repos: [],
        files: {},
        terminals: [],
        collaborators: [],
        branch: "private",
        progress: "Working",
        usage: { model: 0.0025, compute: 0, limit: 0.02 },
        live: { turn: "pending", steps: 0, harness: "loop" },
      } satisfies WorkspaceBody,
    } as Row;
    const transcript = { messages: [{ role: "user", content: "Create page.html" }], consumedSeq: 1, base: {} };
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            const result =
              table === schema.agentWorkspaces ? [row] : table === schema.agentTranscripts ? [transcript] : [];
            return {
              then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(result).then(resolve),
              orderBy: async () => result,
            };
          },
        }),
      }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
      transaction: async <T>(change: (tx: Executor) => Promise<T>) => change(db as unknown as Executor),
    } as unknown as Db;
    mocks.update.mockImplementation(async (_db, _row, change) => {
      const current = new Draft(row);
      await change(current);
      return current;
    });
    mocks.chat.mockReset();
    mocks.chat.mockRejectedValueOnce(
      new GatewayBudgetError("Stopped at limit.", { remainingUsd: 0.0175, neededUsd: 0.0193 }),
    );
    mocks.budgetStop.mockReturnValueOnce({ reason: "This agent's spending limit has $0.0175 left." });
    const agentd = { workspaceHealth: async () => CONTAINER_WORKSPACE } as Agentd;
    await expect(step({ db } as Parameters<typeof step>[0], row.id, agentd)).resolves.toBe(false);
  });
});
