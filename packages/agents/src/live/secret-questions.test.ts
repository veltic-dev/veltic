import { schema, type Executor } from "@veltic/db";
import type { WorkspaceBody } from "@veltic/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Draft, type Row } from "../store.ts";
import { openKeysQuestion, upsertKeysQuestion, waitForKeys } from "./secret-questions.ts";

const configured = vi.hoisted(() => ({ names: [] as string[], allowed: [] as string[] }));
vi.mock("./egress.ts", () => ({
  resolveWorkspaceEgress: vi.fn<() => Promise<{ allowedHosts: string[]; controlPlaneOrigins: string[] }>>(async () => ({
    allowedHosts: configured.allowed,
    controlPlaneOrigins: [],
  })),
}));
vi.mock("@veltic/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@veltic/db")>()),
  resolveSecrets: vi.fn<() => Promise<Array<{ name: string }>>>(async () => configured.names.map((name) => ({ name }))),
}));
vi.mock("../redaction.ts", () => ({
  redactWorkspaceData: vi.fn<(_db: unknown, _row: unknown, data: unknown) => Promise<unknown>>(
    async (_db, _row, data) => data,
  ),
}));
const key = (name: string) => ({ name, why: `Run ${name}`, foundIn: [{ path: ".env.example", line: 1 }] });
const draft = () =>
  new Draft({
    id: "workspace",
    accountId: "account",
    ownerUserId: "owner",
    projectId: "project",
    status: "running",
    name: "Setup",
    model: "mock",
    revision: 1,
    body: {
      question: "",
      keysSkipped: [key("OLD_KEY")],
      repos: [],
      terminals: [],
      files: {},
      collaborators: [],
      usage: { model: 0, compute: 0, limit: 10 },
    } as unknown as WorkspaceBody,
  } as Row);
const executor = () => {
  const where = vi.fn<() => Promise<void>>(async () => {});
  const set = vi.fn<(...args: unknown[]) => { where: typeof where }>(() => ({ where }));
  const update = vi.fn<(...args: unknown[]) => { set: typeof set }>(() => ({ set }));
  return { tx: { update } as unknown as Executor, update, set };
};
beforeEach(() => {
  configured.names = [];
  configured.allowed = [];
});

describe("workspace keys questions", () => {
  it("collects several names in one question without stopping independent work", async () => {
    const d = draft();
    const { tx } = executor();
    await upsertKeysQuestion(tx, d, [key("FIRST_KEY"), key("SECOND_KEY")]);
    expect(d.events).toHaveLength(1);
    expect(openKeysQuestion(d)?.data.secrets).toHaveLength(2);
    expect(d.status).toBe("running");
    expect(d.body.keysSkipped).toBeUndefined();
    expect(waitForKeys(d)).toBe(true);
    expect(d.status).toBe("waiting");
  });

  it("updates the same pending question when two tools request keys in one turn", async () => {
    const d = draft();
    const { tx, update } = executor();
    await upsertKeysQuestion(tx, d, [key("FIRST_KEY")]);
    const id = openKeysQuestion(d)?.data.questionId;
    await upsertKeysQuestion(tx, d, [key("FIRST_KEY"), key("SECOND_KEY")]);
    expect(d.events).toHaveLength(1);
    expect(openKeysQuestion(d)?.data).toMatchObject({ questionId: id, requestRevision: 2 });
    expect(openKeysQuestion(d)?.data.secrets).toHaveLength(2);
    expect(update).not.toHaveBeenCalled();
  });

  it("updates one persisted question with a new request revision and filters configured names", async () => {
    const d = draft();
    d.stored.push({
      seq: 4,
      kind: "question",
      text: "Old",
      data: { kind: "secret", questionId: "workspace:4", requestRevision: 6, secrets: [key("FIRST_KEY")] },
    });
    configured.names = ["FIRST_KEY"];
    const { tx, update, set } = executor();
    await upsertKeysQuestion(tx, d, [key("FIRST_KEY"), key("SECOND_KEY")]);
    expect(update).toHaveBeenCalledWith(schema.agentEvents);
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          questionId: "workspace:4",
          requestRevision: 7,
          secrets: [expect.objectContaining({ name: "SECOND_KEY" })],
        }),
      }),
    );
    expect(d.events).toHaveLength(0);
    expect(openKeysQuestion(d)?.data.requestRevision).toBe(7);
  });
  it("keeps a newer ordinary question visible when an existing keys panel updates", async () => {
    const d = draft();
    d.stored.push(
      { seq: 4, kind: "question", text: "Keys", data: { kind: "secret", secrets: [key("FIRST_KEY")] } },
      { seq: 5, kind: "question", text: "Choose a database", data: { options: ["Local", "Hosted"] } },
    );
    const { tx } = executor();
    await upsertKeysQuestion(tx, d, [key("FIRST_KEY"), key("SECOND_KEY")]);
    expect(d.body.question).toBe("Choose a database");
    expect(openKeysQuestion(d)?.data.secrets).toHaveLength(2);
  });

  it("collects keys and network access together and preserves both when later requests add services", async () => {
    const d = draft();
    const { tx } = executor();
    const network = [
      { host: "digg.com", why: "Load discovery stories", foundIn: [{ path: "lib/discovery.mjs", line: 42 }] },
    ];
    await upsertKeysQuestion(tx, d, [key("API_KEY")], network);
    const first = openKeysQuestion(d)!;
    expect(first.data).toMatchObject({ secrets: [key("API_KEY")], network });
    expect(d.status).toBe("running");
    await upsertKeysQuestion(tx, d, [], [{ host: "hn.algolia.com", why: "Load Hacker News" }]);
    expect(d.events).toHaveLength(1);
    expect(openKeysQuestion(d)?.data).toMatchObject({
      questionId: first.data.questionId,
      requestRevision: 2,
      secrets: [key("API_KEY")],
      network: [network[0], { host: "hn.algolia.com", why: "Load Hacker News" }],
    });
  });

  it("opens a network-only question, excluding destinations already allowed by policy or defaults", async () => {
    const d = draft();
    const { tx } = executor();
    configured.allowed = ["api.github.com"];
    const pending = { host: "digg.com", why: "Load public stories" };
    await upsertKeysQuestion(
      tx,
      d,
      [],
      [
        { host: "api.openai.com", why: "Use the model" },
        { host: "api.github.com", why: "Read public repositories" },
        pending,
      ],
    );
    expect(openKeysQuestion(d)?.data).toMatchObject({ secrets: [], network: [pending] });
    expect(waitForKeys(d)).toBe(true);
    expect(d.status).toBe("waiting");
    const allowed = draft();
    await upsertKeysQuestion(tx, allowed, [], [{ host: "api.github.com", why: "Read repositories" }]);
    expect(openKeysQuestion(allowed)).toBeUndefined();
  });
});
