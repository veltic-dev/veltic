import type { Db } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import { describe, expect, it, vi } from "vitest";
import { CONTAINER_WORKSPACE } from "./common.ts";
import { PiRun } from "./pi-run.ts";
import { pendingRun } from "./pending.ts";
import type { Row } from "../store.ts";

vi.mock("./prompt.ts", () => ({ velticPrompt: async () => "test prompt" }));

const database = (read: () => unknown[]) =>
  ({
    select: () => ({ from: () => ({ where: async () => read() }) }),
  }) as unknown as Db;
const row = (status: string, turn: string) => ({ id: "workspace", status, body: { live: { turn } } }) as Row;

describe("live run reconciliation", () => {
  it("waits for repository imports even when a pending run is already marked running", async () => {
    const importing = row("running", "pending");
    importing.body = { ...(importing.body as object), importPending: true };
    expect(
      await pendingRun(
        database(() => [importing]),
        "workspace",
      ),
    ).toBeNull();
  });
  it("reads current intent instead of restarting a normally finished run from an old tick", async () => {
    let current = row("running", "pending");
    const stale = current;
    const db = database(() => [current]);
    expect(await pendingRun(db, stale.id)).toBe(current);
    current = row("done", "idle");
    expect(await pendingRun(db, stale.id)).toBeNull();
    const health = vi.fn<Agentd["workspaceHealth"]>();
    const log = vi.fn<() => void>();
    await new PiRun({ db, secret: "test", gatewayUrl: "http://gateway", log }, stale, {
      workspaceHealth: health,
    } as unknown as Agentd).start().done;
    expect(health).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("rechecks completed state before announcing interruption and prompting an existing session", async () => {
    let current = row("running", "pending");
    const prompt = vi.fn<() => Promise<void>>();
    const dispose = vi.fn<() => void>();
    const session = { subscribe: vi.fn<() => void>(), prompt, dispose };
    const db = database(() => [current]);
    const run = new PiRun({ db, secret: "test", gatewayUrl: "http://gateway", log: vi.fn<() => void>() }, current, {
      workspaceHealth: async () => CONTAINER_WORKSPACE,
    } as unknown as Agentd);
    const internals = run as unknown as {
      hasHistory: boolean;
      open: () => Promise<unknown>;
      pendingMessages: () => Promise<unknown>;
    };
    vi.spyOn(internals, "open").mockImplementation(async () => {
      internals.hasHistory = true;
      current = row("done", "idle");
      return session;
    });
    vi.spyOn(internals, "pendingMessages").mockResolvedValue({ text: "", seq: 1, images: [] });
    await run.start().done;
    expect(prompt).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it.each([
    ["paused", "pending"],
    ["running", "idle"],
    ["stopped", "pending"],
  ])("does not start a %s workspace with %s intent", async (status, turn) => {
    expect(
      await pendingRun(
        database(() => [row(status!, turn!)]),
        "workspace",
      ),
    ).toBeNull();
  });
});
