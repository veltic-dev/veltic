import { schema, type Db } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import type { WorkspaceBody } from "@veltic/shared";
import { expect, it, vi } from "vitest";
import type { Row } from "../store.ts";
import { CONTAINER_WORKSPACE } from "./common.ts";
import { step } from "./runner.ts";

const mocks = vi.hoisted(() => ({
  chat: vi.fn<typeof import("@veltic/gateway").chat>(),
  egress: vi.fn<typeof import("./egress.ts").syncWorkspaceEgress>(),
  secrets: vi.fn<typeof import("./secrets.ts").syncWorkspaceSecrets>(),
}));
vi.mock("@veltic/gateway", async (original) => ({
  ...(await original<typeof import("@veltic/gateway")>()),
  chat: mocks.chat,
}));
vi.mock("./egress.ts", async (original) => ({
  ...(await original<typeof import("./egress.ts")>()),
  syncWorkspaceEgress: mocks.egress,
}));
vi.mock("./secrets.ts", async (original) => ({
  ...(await original<typeof import("./secrets.ts")>()),
  syncWorkspaceSecrets: mocks.secrets,
}));
vi.mock("./common.ts", async (original) => ({
  ...(await original<typeof import("./common.ts")>()),
  update: async () => null,
}));
vi.mock("./spend.ts", () => ({
  canSpend: async () => ({ ok: true, maxCostUsd: 1 }),
  budgetStopReason: () => undefined,
  recordSpend: async () => {},
}));

it("syncs the configuration saved with a keys answer before the legacy loop forwards its confirmation", async () => {
  const row = {
    id: "workspace",
    accountId: "account",
    ownerUserId: "owner",
    projectId: "project",
    status: "running",
    secretsVersion: 1,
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
  const savedRow = { ...row, secretsVersion: 2 };
  let current = row;
  const event = { seq: 2, kind: "user", text: "Added API_KEY · api.service.example allowed", data: { answers: 1 } };
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          const result =
            table === schema.agentWorkspaces
              ? [current]
              : table === schema.agentTranscripts
                ? [
                    {
                      messages: [{ role: "assistant", content: "Waiting for access." }],
                      consumedSeq: 1,
                      base: {},
                    },
                  ]
                : [];
          return {
            then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(result).then(resolve),
            orderBy: async () => {
              current = savedRow;
              return [event];
            },
          };
        },
      }),
    }),
  } as unknown as Db;
  const allowed = Promise.withResolvers<void>();
  const delivered = Promise.withResolvers<void>();
  mocks.egress.mockImplementation(async () => allowed.promise);
  mocks.secrets.mockImplementation(async () => delivered.promise);
  const completed = new Error("Model received the confirmation");
  mocks.chat.mockRejectedValue(completed);
  const agentd = { workspaceHealth: async () => CONTAINER_WORKSPACE } as Agentd;
  const pending = step(
    { db, secret: "test", egressOrigins: ["https://control.example"] } as Parameters<typeof step>[0],
    row.id,
    agentd,
  ).catch((error: unknown) => error);
  await vi.waitFor(() => expect(mocks.egress).toHaveBeenCalledOnce());
  expect(mocks.egress.mock.calls[0]?.[1]).toBe(savedRow);
  expect(mocks.egress.mock.calls[0]?.[3]).toEqual(["https://control.example"]);
  expect(mocks.secrets).not.toHaveBeenCalled();
  expect(mocks.chat).not.toHaveBeenCalled();
  allowed.resolve();
  await vi.waitFor(() => expect(mocks.secrets).toHaveBeenCalledOnce());
  expect(mocks.secrets.mock.calls[0]?.[1]).toBe(savedRow);
  expect(mocks.chat).not.toHaveBeenCalled();
  delivered.resolve();
  expect(await pending).toBe(completed);
  expect(mocks.chat.mock.calls[0]?.[0].messages).toContainEqual({ role: "user", content: `Answer: ${event.text}` });
});
