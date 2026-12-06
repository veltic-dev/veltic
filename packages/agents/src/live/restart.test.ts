import type { AgentSessionEvent, FileEntry } from "@earendil-works/pi-coding-agent";
import { schema, type Db } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import type { WorkspaceBody } from "@veltic/shared";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { Draft, type Row } from "../store.ts";
import { CONTAINER_WORKSPACE } from "./common.ts";
import { PiRun, restoredPiRequest } from "./pi-run.ts";

const mocks = vi.hoisted(() => ({ update: vi.fn<typeof import("./common.ts").update>() }));
vi.mock("./common.ts", async (original) => ({
  ...(await original<typeof import("./common.ts")>()),
  update: mocks.update,
}));
vi.mock("./prompt.ts", () => ({ velticPrompt: async () => "test prompt" }));
vi.mock("./running-now.ts", () => ({ appendRunningNow: async () => undefined }));
vi.mock("../redaction.ts", () => ({ redactWorkspaceData: async <T>(_db: unknown, _row: unknown, value: T) => value }));

type Checkpoint = {
  seq: number;
  state: "inflight" | "settled" | "waiting";
  resumed?: boolean;
  reply?: { id: string; text: string; stepId: string | null };
};
type Saved = { consumedSeq: number; messages: { format: "pi"; entries: FileEntry[]; request?: Checkpoint } };
type Internals = {
  queue: Promise<void>;
  consumedSeq: number;
  deliveredSeq: number;
  request: Checkpoint | undefined;
  hasHistory: boolean;
  open(): Promise<unknown>;
  pendingMessages(): Promise<{ text: string; seq: number; images: [] }>;
  state(): Promise<string>;
  completionCheck(): Promise<void>;
  persist(): Promise<void>;
  handle(event: AgentSessionEvent): Promise<void>;
};

function fixture(initial?: Partial<Saved>) {
  let row = {
    id: "workspace",
    accountId: "account",
    ownerUserId: "owner",
    projectId: "project",
    name: "Setup",
    status: "running",
    body: {
      repos: [],
      files: {},
      terminals: [],
      collaborators: [],
      branch: "private",
      progress: "Working",
      usage: { model: 0, compute: 0, limit: 10 },
      live: { turn: "pending", steps: 0 },
    } satisfies WorkspaceBody,
  } as Row;
  const saved: Saved = { consumedSeq: 0, messages: { format: "pi", entries: [] }, ...initial };
  const history: Array<{ seq: number; kind: string; text: string; data: Record<string, unknown> }> = [];
  const owners = [{ seq: 1, text: "Build the page" }];
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: (condition: SQL) => {
          const after = Number(new PgDialect().sqlToQuery(condition).params[1] ?? 0);
          const rows =
            table === schema.agentWorkspaces
              ? [row]
              : table === schema.agentEvents
                ? owners.filter((event) => event.seq > after)
                : [];
          return {
            then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(rows).then(resolve),
            limit: async () => rows,
          };
        },
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({ where: async () => Object.assign(saved, structuredClone(values)) }),
    }),
  } as unknown as Db;
  mocks.update.mockImplementation(async (_db, _row, change) => {
    const draft = new Draft(row);
    draft.stored.push(...(history as typeof draft.stored));
    await change(draft);
    for (const event of draft.events) history.push({ ...event, seq: history.length + 1, data: event.data ?? {} });
    row = { ...row, body: draft.body, status: draft.status };
    return draft;
  });
  function create(
    prompt: (text: string, emit: (message: unknown) => Promise<void>) => Promise<void>,
    driver?: { connected(): boolean },
  ) {
    const run = new PiRun(
      { db, secret: "test", gatewayUrl: "http://gateway", log: vi.fn<() => void>(), driver },
      row,
      { workspaceHealth: async () => CONTAINER_WORKSPACE } as Agentd,
    );
    const internal = run as unknown as Internals;
    let listener: (event: AgentSessionEvent) => void = () => {};
    const entries = structuredClone(saved.messages.entries);
    const aborted = Promise.withResolvers<void>();
    const emit = async (message: unknown) => {
      entries.push({
        type: "message",
        id: `entry-${entries.length}`,
        parentId: entries.at(-1)?.id ?? null,
        timestamp: new Date().toISOString(),
        message,
      } as FileEntry);
      listener({ type: "message_end", message } as AgentSessionEvent);
      await internal.queue;
    };
    const session = {
      sessionManager: { getHeader: () => undefined, getEntries: () => entries },
      subscribe: (fn: typeof listener) => {
        listener = fn;
      },
      prompt: vi.fn<(text: string) => Promise<void>>(async (text: string) => {
        await emit({ role: "user", content: [{ type: "text", text }] });
        await Promise.race([prompt(text, emit), aborted.promise]);
      }),
      abort: async () => {
        aborted.resolve();
      },
      steer: vi.fn<(text: string) => Promise<void>>(async () => {}),
      dispose: vi.fn<() => void>(),
    };
    vi.spyOn(internal, "open").mockImplementation(async () => {
      internal.hasHistory = entries.length > 0;
      internal.request = restoredPiRequest(structuredClone(saved.messages), saved.consumedSeq);
      internal.consumedSeq = saved.consumedSeq;
      internal.deliveredSeq = saved.consumedSeq;
      return session;
    });
    vi.spyOn(internal, "pendingMessages").mockImplementation(async () => {
      const fresh = owners.filter((event) => event.seq > internal.consumedSeq);
      return {
        text: fresh.map((event) => event.text).join("\n"),
        seq: fresh.at(-1)?.seq ?? internal.consumedSeq,
        images: [],
      };
    });
    vi.spyOn(internal, "state").mockResolvedValue("<state>");
    vi.spyOn(internal, "completionCheck").mockResolvedValue();
    return { run, internal, session, emit };
  }
  return { db, saved, history, owners, create, row: () => row };
}

const answer = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Built the page." }] };

describe("durable pi turns across an API restart", () => {
  it("keeps undelivered steering pending when an in-flight response settles normally", async () => {
    const f = fixture();
    const inFlight = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const first = f.create(async (_text, emit) => {
      inFlight.resolve();
      await release.promise;
      await emit(answer);
    });
    first.run.start();
    await inFlight.promise;
    f.owners.push({ seq: 2, text: "Use the smaller logo" });
    await first.run.steerNew();
    release.resolve();
    await first.run.done;
    expect(f.saved.consumedSeq).toBe(1);
    expect(f.row().status).toBe("running");
    expect((f.row().body as WorkspaceBody).live?.turn).toBe("pending");
    const next = f.create(async (text, emit) => {
      expect(text).toContain("Use the smaller logo");
      await emit(answer);
    });
    await next.run.start().done;
    expect(f.saved.consumedSeq).toBe(2);
  });
  it("recognizes a completed response appended during shutdown even if its checkpoint remained inflight", async () => {
    const entry = {
      type: "message",
      id: "last-answer",
      parentId: null,
      timestamp: new Date().toISOString(),
      message: answer,
    } as FileEntry;
    const f = fixture({
      consumedSeq: 1,
      messages: { format: "pi", entries: [entry], request: { seq: 1, state: "inflight" } },
    });
    const restarted = f.create(async () => {});
    await restarted.run.start().done;
    expect(restarted.session.prompt).not.toHaveBeenCalled();
    expect(f.history.filter((event) => event.kind === "agent").map((event) => event.text)).toEqual(["Built the page."]);
    expect(f.row().status).toBe("done");
  });

  it("keeps an owner message unread until a queued steering message reaches the durable session", async () => {
    const f = fixture();
    const inFlight = Promise.withResolvers<void>();
    const first = f.create(async () => {
      inFlight.resolve();
      await new Promise(() => {});
    });
    first.run.start();
    await inFlight.promise;
    f.owners.push({ seq: 2, text: "Use the smaller logo" });
    await first.run.steerNew();
    expect(first.session.steer).toHaveBeenCalledWith("Use the smaller logo", undefined);
    await first.internal.persist();
    expect(f.saved.consumedSeq).toBe(1);
    await first.run.stop("restart");
    await first.run.done;
    const second = f.create(async (text, emit) => {
      expect(text).toContain("Use the smaller logo");
      await emit(answer);
    });
    await second.run.start().done;
    expect(f.saved.consumedSeq).toBe(2);
    expect(second.session.prompt).toHaveBeenCalledOnce();
  });

  it("continues from a durable tool result without re-executing the applied tool", async () => {
    const f = fixture();
    const applied = vi.fn<() => void>();
    const inFlight = Promise.withResolvers<void>();
    const first = f.create(async (_text, emit) => {
      await emit({
        role: "assistant",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "write", name: "write", arguments: { path: "page.html", content: "Built" } }],
      });
      applied();
      await emit({
        role: "toolResult",
        toolCallId: "write",
        toolName: "write",
        content: [{ type: "text", text: "Saved page.html" }],
        isError: false,
      });
      inFlight.resolve();
      await new Promise(() => {});
    });
    first.run.start();
    await inFlight.promise;
    await first.run.stop("restart");
    await first.run.done;
    const second = f.create(async (_text, emit) => {
      await emit(answer);
    });
    await second.run.start().done;
    expect(applied).toHaveBeenCalledOnce();
    expect(
      f.saved.messages.entries.some((entry) => entry.type === "message" && entry.message.role === "toolResult"),
    ).toBe(true);
    expect(second.session.prompt).toHaveBeenCalledOnce();
  });
  it("resumes an interrupted in-flight turn once with its delivered request intact", async () => {
    const f = fixture();
    const inFlight = Promise.withResolvers<void>();
    const first = f.create(async () => {
      inFlight.resolve();
      await new Promise(() => {});
    });
    first.run.start();
    await inFlight.promise;
    expect(f.saved.consumedSeq).toBe(1);
    expect(f.saved.messages.entries).toHaveLength(1);
    await first.run.stop("restart");
    await first.run.done;
    expect(f.row().status).toBe("running");
    expect((f.row().body as WorkspaceBody).live?.turn).toBe("pending");
    const second = f.create(async (text, emit) => {
      expect(text).toContain("Do not repeat completed work");
      expect(f.saved.messages.request).toMatchObject({ state: "inflight", resumed: true });
      await emit(answer);
    });
    await second.run.start().done;
    expect(second.session.prompt).toHaveBeenCalledOnce();
    expect(
      f.history.filter((event) => event.text === "Veltic restarted; continuing where the agent left off."),
    ).toHaveLength(1);
    expect(f.row().status).toBe("done");
    expect(f.saved.messages.request?.state).toBe("settled");
  });

  it("never repeats a model call after its complete answer was persisted and applied", async () => {
    const f = fixture({
      consumedSeq: 1,
      messages: {
        format: "pi",
        entries: [],
        request: { seq: 1, state: "settled", reply: { id: "answer", text: "Built the page.", stepId: null } },
      },
    });
    f.history.push({ seq: 1, kind: "agent", text: "Built the page.", data: { piMessageId: "answer" } });
    const restarted = f.create(async () => {
      throw new Error("No model call is needed");
    });
    await restarted.run.start().done;
    expect(restarted.session.prompt).not.toHaveBeenCalled();
    expect(f.history.filter((event) => event.kind === "agent")).toHaveLength(1);
    expect(f.row().status).toBe("done");
  });

  it("recovers an unshown durable reply without calling the model again", async () => {
    const f = fixture({
      consumedSeq: 1,
      messages: {
        format: "pi",
        entries: [],
        request: { seq: 1, state: "settled", reply: { id: "answer", text: "Built the page.", stepId: null } },
      },
    });
    const restarted = f.create(async () => {});
    await restarted.run.start().done;
    expect(restarted.session.prompt).not.toHaveBeenCalled();
    expect(f.history.filter((event) => event.kind === "agent").map((event) => event.text)).toEqual(["Built the page."]);
  });

  it("preserves pending intent during a provider cooldown then retries automatically without a new owner message", async () => {
    const f = fixture({
      consumedSeq: 1,
      messages: { format: "pi", entries: [], request: { seq: 1, state: "waiting" } },
    });
    const body = f.row().body as WorkspaceBody;
    body.live!.modelCall = {
      id: "old",
      startedAt: 1,
      model: "DeepSeek V4.1 Flash",
      provider: "Fireworks",
      phase: "unavailable",
      retryAt: Date.now() + 60_000,
    };
    const blocked = f.create(async () => {});
    await blocked.run.start().done;
    expect(blocked.session.prompt).not.toHaveBeenCalled();
    body.live!.modelCall.retryAt = Date.now() - 1;
    const recovered = f.create(async (_text, emit) => {
      await emit(answer);
    });
    await recovered.run.start().done;
    expect(recovered.session.prompt).toHaveBeenCalledOnce();
    expect(f.history.some((event) => event.text.includes("Veltic restarted;"))).toBe(false);
    expect(f.row().status).toBe("done");
  });

  it("does not automatically resume the same interrupted turn twice", async () => {
    const f = fixture({
      consumedSeq: 1,
      messages: { format: "pi", entries: [], request: { seq: 1, state: "inflight", resumed: true } },
    });
    const restarted = f.create(async () => {});
    await restarted.run.start().done;
    expect(restarted.session.prompt).not.toHaveBeenCalled();
    expect(f.row().status).toBe("paused");
    expect(f.history.at(-1)?.text).toContain("Send a message to continue");
  });
});

describe("model call failures in a pi turn", () => {
  const refusal = (status: number, message: string) => ({
    role: "assistant",
    stopReason: "error",
    content: [],
    errorMessage: `${status} ${JSON.stringify({ type: "error", error: { type: "permission_error", message } })}`,
  });

  /* The self-hosted test, 2026-11-14: the gateway refused a call for its reservation and paused
     the agent with a plain note, and the run then added "the model call failed (402 {json})"
     and "Send a message to try again", which can't help. */
  it("adds nothing after the gateway paused the agent at its limit", async () => {
    const f = fixture();
    const run = f.create(async (_text, emit) => {
      await mocks.update(f.db, f.row(), (d) => {
        d.status = "paused";
        d.body.pauseReason = "limit";
        d.body.limitShortfall = { leftUsd: 0.0175, neededUsd: 0.0193 };
        d.event("Stopped at limit. This agent's spending limit has $0.0175 left.", "system");
      });
      await emit(refusal(402, "Stopped at limit. $0.0175 is left."));
    });
    await run.run.start().done;
    expect(f.history.map((event) => event.text)).not.toContainEqual(expect.stringMatching(/model call failed|402/));
    expect((f.row().body as WorkspaceBody).live?.error).toBeUndefined();
  });

  it("stores a provider failure as one plain sentence, keeping the provider's words as detail", async () => {
    const f = fixture();
    const run = f.create(async (_text, emit) => {
      await emit(refusal(403, "This model is unavailable"));
    });
    await run.run.start().done;
    const failure = f.history.find((event) => event.data.title);
    expect(failure?.text).toBe(
      "The model provider refused the request: This model is unavailable. Send a message to try again.",
    );
    expect(failure?.data.detail).toContain('403 {"type":"error"');
    expect(f.history.map((event) => event.text)).not.toContainEqual(expect.stringContaining("{"));
  });
});

describe("a pi turn when this server's runner disconnects", () => {
  /* `veltic update`, 2026-11-14: the runner stopped the sandbox under a working agent, and the
     run's next sandbox call failed. That is an interruption, not the agent failing: the turn
     is kept and continues once the runner is back, as after an API restart. */
  it("keeps the turn for the next run instead of stopping on an error", async () => {
    const f = fixture();
    let connected = true;
    const first = f.create(
      async () => {
        connected = false;
        throw new Error("The device disconnected.");
      },
      { connected: () => connected },
    );
    await first.run.start().done;
    expect(f.history.map((event) => event.text)).not.toContainEqual(expect.stringMatching(/error|disconnected/i));
    expect(f.row().status).toBe("running");
    expect((f.row().body as WorkspaceBody).live?.turn).toBe("pending");
    expect((f.row().body as WorkspaceBody).live?.error).toBeUndefined();
    expect(f.saved.messages.request).toMatchObject({ seq: 1, state: "inflight" });

    connected = true;
    const resumed = f.create(async (text, emit) => {
      expect(text).toContain("Veltic restarted while you were working.");
      await emit(answer);
    });
    await resumed.run.start().done;
    expect(f.history.map((event) => event.text)).toContain("Veltic restarted; continuing where the agent left off.");
    expect(f.row().status).toBe("done");
  });
});
