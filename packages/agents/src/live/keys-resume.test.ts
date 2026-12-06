import { schema, type Db } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import type { WorkspaceBody } from "@veltic/shared";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Draft, type Row } from "../store.ts";
import { PiRun } from "./pi-run.ts";
import { CliRun } from "./cli/run.ts";

const mocks = vi.hoisted(() => ({
  sync: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
  egress: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
  update: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null),
}));
vi.mock("./secrets.ts", async (original) => ({
  ...(await original<typeof import("./secrets.ts")>()),
  syncWorkspaceSecrets: mocks.sync,
}));
vi.mock("./egress.ts", async (original) => ({
  ...(await original<typeof import("./egress.ts")>()),
  syncWorkspaceEgress: mocks.egress,
}));
vi.mock("./common.ts", async (original) => ({
  ...(await original<typeof import("./common.ts")>()),
  update: mocks.update,
}));
vi.mock("../uploads.ts", () => ({ loadUploads: vi.fn<() => Promise<[]>>(async () => []) }));

function fixture() {
  const row = {
    id: "workspace",
    accountId: "account",
    ownerUserId: "owner",
    projectId: "project",
    status: "running",
    name: "Setup",
    model: "mock",
    revision: 1,
    secretsVersion: 2,
    body: {
      branch: "private",
      progress: "Working",
      repos: [],
      files: {},
      terminals: [],
      collaborators: [],
      usage: { model: 0, compute: 0, limit: 10 },
      live: { turn: "pending", steps: 0, secretsSyncedVersion: 1 },
    } as WorkspaceBody,
  } as Row;
  const events: Array<{ seq: number; kind: string; text: string; data: Record<string, unknown> }> = [];
  const eventFilters: SQL[] = [];
  const draft = new Draft(row);
  const saved = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: (filter: SQL) => {
          if (table === schema.agentEvents) eventFilters.push(filter);
          const result =
            table === schema.agentEvents ? events : table === schema.agentWorkspaces ? [row] : [{ base: {} }];
          return {
            then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve(result).then(resolve),
            orderBy: async () => result,
            limit: async () => result.slice(0, 1),
          };
        },
      }),
    }),
    update: () => ({ set: () => ({ where: saved }) }),
  } as unknown as Db;
  const ctx = {
    db,
    secret: "test",
    gatewayUrl: "http://gateway",
    egressOrigins: ["https://control.example"],
    log: () => {},
  };
  const run = new PiRun(ctx, row, {} as Agentd);
  const cli = new CliRun(ctx, row, {} as Agentd, "claude");
  Object.assign(cli, { state: async () => "Workspace ready" });
  return { row, draft, events, eventFilters, run, cli };
}
beforeEach(() => {
  mocks.sync.mockReset();
  mocks.egress.mockReset();
  mocks.update.mockReset();
});

describe("saving keys during a live run", () => {
  it("syncs network access and secrets before a confirmation steers the running model", async () => {
    const { run, row, events } = fixture();
    events.push({
      seq: 2,
      kind: "user",
      text: "Added API_KEY",
      data: { instructions: "The owner added 1 keys: API_KEY. Restart the apps that need them." },
    });
    const delivered = Promise.withResolvers<void>();
    const allowed = Promise.withResolvers<void>();
    mocks.egress.mockImplementation(async () => allowed.promise);
    mocks.sync.mockImplementation(async () => delivered.promise);
    const steer = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    Object.assign(run, { session: { steer } });
    const pending = run.steerNew();
    await vi.waitFor(() => expect(mocks.egress).toHaveBeenCalledOnce());
    expect(mocks.egress.mock.calls[0]?.[1]).toBe(row);
    expect(mocks.egress.mock.calls[0]?.[3]).toEqual(["https://control.example"]);
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(steer).not.toHaveBeenCalled();
    allowed.resolve();
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());
    expect(mocks.sync.mock.calls[0]?.[1]).toBe(row);
    expect(steer).not.toHaveBeenCalled();
    delivered.resolve();
    await pending;
    expect(steer).toHaveBeenCalledOnce();
    expect(steer).toHaveBeenCalledWith(
      expect.stringContaining("The owner added 1 keys: API_KEY. Restart the apps that need them."),
      undefined,
    );
  });

  it("syncs network access and secrets before passing a confirmation to an official CLI", async () => {
    const { cli, events } = fixture();
    events.push({ seq: 2, kind: "user", text: "Added API_KEY", data: { secret: true } });
    const allowed = Promise.withResolvers<void>();
    const delivered = Promise.withResolvers<void>();
    mocks.egress.mockImplementation(async () => allowed.promise);
    mocks.sync.mockImplementation(async () => delivered.promise);
    const ready = vi.fn<(value: { text: string }) => void>();
    const pending = (cli as unknown as { pendingMessages(): Promise<{ text: string }> }).pendingMessages().then(ready);
    await vi.waitFor(() => expect(mocks.egress).toHaveBeenCalledOnce());
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(ready).not.toHaveBeenCalled();
    allowed.resolve();
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());
    expect(ready).not.toHaveBeenCalled();
    delivered.resolve();
    await pending;
    expect(ready).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining("Added API_KEY") }));
  });

  it("keeps a key confirmation pending when it arrives as the model finishes", async () => {
    const { run, draft, events } = fixture();
    mocks.update.mockImplementation(async (_db, _row, change) => {
      events.push({ seq: 2, kind: "user", text: "Added API_KEY", data: { secret: true } });
      await (change as (d: Draft) => Promise<void>)(draft);
    });
    await (run as unknown as { finish(): Promise<void> }).finish();
    expect(draft.status).toBe("running");
    expect(draft.body.live?.turn).toBe("pending");
    expect(draft.body.progress).toBe("Reading your message");
  });
});

describe("blocked service notices during a run", () => {
  const blocked = {
    seq: 4,
    kind: "system",
    text: "blocked: public.api.bsky.app",
    data: { egress: true, host: "public.api.bsky.app", reason: "Host is not allowed" },
  };

  it("steers pi with the blocked service and a structured network request without waiting for an owner message", async () => {
    const { run, events, eventFilters } = fixture();
    events.push(blocked);
    const steer = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
    Object.assign(run, { session: { steer } });
    await run.steerNew();
    expect(steer).toHaveBeenCalledOnce();
    const text = String(steer.mock.calls[0]?.[0]);
    expect(text).toContain("An app request to public.api.bsky.app was blocked");
    expect(text).toContain("Say in one sentence");
    expect(text).toContain("request_secrets with secrets: [] and network:");
    expect(text).toContain('host: "public.api.bsky.app"');
    const filter = new PgDialect().sqlToQuery(eventFilters[0]!).sql;
    expect(filter).toContain("'system'");
    expect(filter).toContain("->>'egress' = 'true'");
  });

  it("feeds an official CLI the same structured request when only a blocked-host event arrives", async () => {
    const { cli, events, eventFilters } = fixture();
    events.push(blocked);
    const result = await (
      cli as unknown as { pendingMessages(): Promise<{ text: string; seq: number }> }
    ).pendingMessages();
    expect(result.seq).toBe(4);
    expect(result.text).toContain("An app request to public.api.bsky.app was blocked");
    expect(result.text).toContain("request_secrets with secrets: [] and network:");
    expect(result.text).toContain("Never ask for network access in a free-text question");
    const filter = new PgDialect().sqlToQuery(eventFilters[0]!).sql;
    expect(filter).toContain("'system'");
    expect(filter).toContain("->>'egress' = 'true'");
  });
});
