import { schema, type Db, type Executor } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import type { WorkspaceBody } from "@veltic/shared";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NewEvent, Row, StoredEvent } from "../store.ts";
import { recordSecretUses, resolveWorkspaceEgress, syncWorkspaceEgress } from "./egress.ts";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn<(...args: unknown[]) => Promise<unknown[]>>(),
  engine: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));
vi.mock("@veltic/db", async (original) => ({
  ...(await original<typeof import("@veltic/db")>()),
  resolveSecrets: mocks.resolve,
}));
vi.mock("../store.ts", async (original) => ({
  ...(await original<typeof import("../store.ts")>()),
  forEngine: mocks.engine,
}));

const workspace = () =>
  ({
    id: "workspace",
    accountId: "account",
    ownerUserId: "owner",
    projectId: "project",
    body: { live: { turn: "idle", steps: 0 } } as WorkspaceBody,
  }) as Row;
const secret = {
  id: "secret",
  name: "KEY",
  value: "sensitive-test-credential",
  mode: "brokered",
  hosts: ["api.secret.example"],
};
function database(allowWorkspaceExtensions = true) {
  const upsert = vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined);
  const insertValues = vi.fn<(values: Record<string, unknown>) => { onConflictDoUpdate: typeof upsert }>(() => ({
    onConflictDoUpdate: upsert,
  }));
  const whereUpdate = vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined);
  const set = vi.fn<(values: Record<string, unknown>) => { where: typeof whereUpdate }>(() => ({ where: whereUpdate }));
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: async () =>
          table === schema.sandboxPolicies
            ? [{ policy: { allowedHosts: ["registry.npmjs.org"], allowWorkspaceExtensions } }]
            : [{ allowances: ["owner.example"] }],
      }),
    }),
    insert: () => ({ values: insertValues }),
    update: () => ({ set }),
    async transaction<T>(change: (tx: Executor) => Promise<T>): Promise<T> {
      return change(db as unknown as Executor);
    },
  };
  return { db, insertValues, upsert, set };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolve.mockResolvedValue([secret]);
});

describe("secret egress allowances and use metrics", () => {
  it("omits local housekeeping notices while retaining application denials and advancing its cursor", async () => {
    const row = workspace();
    const { db } = database();
    const draft = {
      body: row.body as WorkspaceBody,
      stored: [],
      event: vi.fn<(...args: unknown[]) => void>(),
      commit: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
    };
    mocks.engine.mockResolvedValue(draft);
    const at = "2026-10-19T12:00:00Z";
    const destinations = [
      { protocol: "IPV6-ICMP", address: "ff02::2" },
      { protocol: "IPV6-ICMP", address: "fe80::1" },
      { protocol: "IGMP", address: "224.0.0.22" },
      { protocol: "UDP", port: 5353, address: "224.0.0.251" },
      { protocol: "UDP", port: 5353, address: "ff02::fb" },
      { protocol: "TCP", port: 443, address: "fe80::1" },
      { protocol: "UDP", port: 443, address: "ff02::2" },
      { protocol: "UDP", port: 5353, address: "224.0.0.252" },
      { protocol: "IPV6-ICMP", address: "2606:4700:4700::1111" },
    ];
    const events = destinations.map((destination, index) => ({
      seq: index + 1,
      host: "direct network",
      reason: "firewall",
      at,
      count: 3,
      destination,
    }));
    const agentd = {
      egressPolicy: vi.fn<Agentd["egressPolicy"]>(async () => ({ ok: true })),
      egressEvents: vi.fn<Agentd["egressEvents"]>(async () => ({
        events: [
          ...events,
          {
            seq: 10,
            host: "local connection",
            reason: "connect failed",
            kind: "network-error",
            destination: destinations[0],
            at,
          },
        ],
        cursor: 10,
        generation: "generation",
      })),
    };
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(draft.event.mock.calls.map(([text]) => text)).toEqual([
      "Blocked direct TCP 443 to fe80::1 · 3 times",
      "Blocked direct UDP 443 to ff02::2 · 3 times",
      "Blocked direct UDP 5353 to 224.0.0.252 · 3 times",
      "Blocked direct IPV6-ICMP to 2606:4700:4700::1111 · 3 times",
      "Network error: connect failed",
    ]);
    expect(draft.body.live).toMatchObject({ egressCursor: 10, egressGeneration: "generation" });
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(draft.event).toHaveBeenCalledTimes(5);
    agentd.egressEvents.mockResolvedValue({
      events: [{ ...events[0]!, seq: 11 }],
      cursor: 11,
      generation: "generation",
    });
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(draft.event).toHaveBeenCalledTimes(5);
    expect(draft.body.live?.egressCursor).toBe(11);
    expect(draft.commit).toHaveBeenCalledTimes(3);
  });

  it("updates one direct-destination notice across batches and keeps distinct ports separate", async () => {
    const row = workspace();
    const { db, set } = database();
    const stored: StoredEvent[] = [];
    const pending: NewEvent[] = [];
    const draft = {
      body: row.body as WorkspaceBody,
      stored,
      event: vi.fn<(text: string, kind: string, data: Record<string, unknown>) => number>((text, kind, data) =>
        pending.push({ text, kind, data }),
      ),
      commit: vi.fn<() => Promise<void>>(async () => {
        for (const event of pending.splice(0))
          stored.push({ ...event, data: event.data ?? {}, seq: stored.length + 1 });
      }),
    };
    mocks.engine.mockResolvedValue(draft);
    const dialect = new PgDialect();
    const conditions: unknown[][] = [];
    set.mockImplementation((values) => ({
      where: vi.fn<(condition: unknown) => Promise<void>>(async (condition) => {
        const params = dialect.sqlToQuery(condition as SQL).params;
        conditions.push(params);
        const target = stored.find((event) => event.seq === params[3]);
        if (target) Object.assign(target, values);
      }),
    }));
    const first = {
      seq: 1,
      host: "direct network",
      reason: "firewall",
      at: "2026-10-19T12:00:00Z",
      count: 7,
      destination: { protocol: "UDP", port: 53, address: "1.1.1.1" },
    };
    const agentd = {
      egressPolicy: vi.fn<Agentd["egressPolicy"]>(async () => ({ ok: true })),
      egressEvents: vi
        .fn<Agentd["egressEvents"]>()
        .mockResolvedValue({ events: [first], cursor: 1, generation: "generation" }),
    };
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(stored.map((event) => event.text)).toEqual(["Blocked direct DNS (UDP 53) to 1.1.1.1 · 7 times"]);
    agentd.egressEvents.mockResolvedValue({
      events: [
        first,
        { ...first, seq: 2, count: 3, at: "2026-10-19T12:00:05Z" },
        { ...first, seq: 3, count: 2, at: "2026-10-19T12:00:10Z" },
        { ...first, seq: 4, count: 1, destination: { ...first.destination, port: 443 } },
      ],
      cursor: 4,
      generation: "generation",
    });
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(stored.map((event) => event.text)).toEqual([
      "Blocked direct DNS (UDP 53) to 1.1.1.1 · 12 times",
      "Blocked direct UDP 443 to 1.1.1.1",
    ]);
    expect(stored[0]?.data).toMatchObject({ count: 12, at: "2026-10-19T12:00:10Z" });
    expect(conditions).toEqual([[row.id, row.accountId, row.ownerUserId, 1]]);
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(draft.event).toHaveBeenCalledTimes(2);
    expect(set).toHaveBeenCalledTimes(1);
    expect(draft.body.live?.egressCursor).toBe(4);
  });

  it("records counted direct destinations and preserves legacy proxy notices", async () => {
    const row = workspace();
    const { db } = database();
    const draft = {
      body: row.body as WorkspaceBody,
      stored: [],
      event: vi.fn<(...args: unknown[]) => void>(),
      commit: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
    };
    mocks.engine.mockResolvedValue(draft);
    const at = "2026-10-19T12:00:00Z";
    const agentd = {
      egressPolicy: vi.fn<Agentd["egressPolicy"]>(async () => ({ ok: true })),
      egressEvents: vi.fn<Agentd["egressEvents"]>(async () => ({
        events: [
          {
            seq: 1,
            host: "direct network",
            reason: "firewall",
            at,
            count: 7,
            destination: { protocol: "UDP", port: 53, address: "1.1.1.1" },
          },
          {
            seq: 2,
            host: "direct network",
            reason: "firewall",
            at,
            destination: { protocol: "TCP", port: 443, address: "8.8.8.8" },
          },
          {
            seq: 3,
            host: "direct network",
            reason: "firewall",
            at,
            count: 2,
            destination: { protocol: "ICMP", address: "2606:4700:4700::1111" },
          },
          { seq: 4, host: "blocked.example", reason: "not allowed", at },
          { seq: 5, host: "direct network", reason: "connect failed", kind: "network-error", at },
        ],
        cursor: 5,
        generation: "generation",
      })),
    };
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(draft.event.mock.calls.map(([text]) => text)).toEqual([
      "Blocked direct DNS (UDP 53) to 1.1.1.1 · 7 times",
      "Blocked direct TCP 443 to 8.8.8.8",
      "Blocked direct ICMP to 2606:4700:4700::1111 · 2 times",
      "blocked: blocked.example",
      "Network error: connect failed",
    ]);
    expect(draft.event.mock.calls[0]?.[2]).toMatchObject({
      egress: false,
      count: 7,
      destination: { protocol: "UDP", port: 53, address: "1.1.1.1" },
    });
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(draft.event).toHaveBeenCalledTimes(5);
  });

  it("counts aggregated broker uses, accepts legacy events and ignores invalid counts", async () => {
    const { db, insertValues, set } = database();
    const event = {
      secretId: secret.id,
      at: "2026-10-19T12:00:00Z",
      host: "api.secret.example",
      outcome: "injected" as const,
    };
    await recordSecretUses(db as unknown as Executor, workspace(), [
      { ...event, seq: 1, count: 17 },
      { ...event, seq: 2, outcome: "blocked", count: 9 },
      { ...event, seq: 3 },
      ...[0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY].map((count, index) => ({
        ...event,
        seq: index + 4,
        count,
      })),
    ]);
    expect(insertValues.mock.calls.map(([values]) => ({ injected: values.injected, blocked: values.blocked }))).toEqual(
      [
        { injected: 17, blocked: 0 },
        { injected: 0, blocked: 9 },
        { injected: 1, blocked: 0 },
      ],
    );
    expect(set).toHaveBeenCalledTimes(2);
    const dialect = new PgDialect();
    expect(set.mock.calls.map(([values]) => dialect.sqlToQuery(values.useCount as SQL).params)).toEqual([[17], [1]]);
  });
  it("merges brokered, app and file secret hosts into the existing policy", async () => {
    mocks.resolve.mockResolvedValue([
      secret,
      { ...secret, id: "app", mode: "app", hosts: ["app.example", "api.openai.com"] },
      { ...secret, id: "file", mode: "app", hosts: ["file.example"], delivery: { repo: "app", path: "service.key" } },
    ]);
    const { db } = database();
    const row = workspace();
    const policy = await resolveWorkspaceEgress(db as unknown as Executor, row, ["https://control.example"]);
    expect(policy.allowedHosts).toEqual([
      "registry.npmjs.org",
      "owner.example",
      "api.secret.example",
      "app.example",
      "api.openai.com",
      "file.example",
    ]);
    expect(policy.controlPlaneOrigins).toEqual(["https://control.example"]);
    expect(mocks.resolve).toHaveBeenCalledWith(db, { ...row, workspaceId: row.id });
  });

  it("allows only organization, known-provider and organization-secret hosts under the organization lock", async () => {
    mocks.resolve.mockResolvedValue([
      secret,
      { ...secret, mode: "app", scope: "personal", hosts: ["app.example", "api.openai.com"] },
      { ...secret, scope: "organization", hosts: ["organization.example"] },
    ]);
    const { db } = database(false);
    expect((await resolveWorkspaceEgress(db as unknown as Executor, workspace(), [])).allowedHosts).toEqual([
      "registry.npmjs.org",
      "api.openai.com",
      "organization.example",
    ]);
  });

  it("deduplicates and caps exact hosts while retaining wildcards only in broker bindings", async () => {
    mocks.resolve.mockResolvedValue([
      {
        ...secret,
        hosts: ["*.supabase.co", "owner.example", ...Array.from({ length: 280 }, (_, i) => `host${i}.example`)],
      },
    ]);
    const { db } = database();
    const policy = await resolveWorkspaceEgress(db as unknown as Executor, workspace(), []);
    expect(policy.allowedHosts).toHaveLength(256);
    expect(new Set(policy.allowedHosts).size).toBe(256);
    expect(policy.allowedHosts).not.toContain("*.supabase.co");
    expect(policy.organizationAllowedHosts).toEqual(["registry.npmjs.org"]);
  });

  it("records a workspace notice when the egress policy update is rejected", async () => {
    const row = workspace();
    const { db } = database();
    const draft = {
      body: row.body as WorkspaceBody,
      stored: [],
      event: vi.fn<(...args: unknown[]) => void>(),
      commit: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
    };
    mocks.engine.mockResolvedValue(draft);
    const agentd = {
      egressPolicy: async () => {
        throw new Error("Invalid policy");
      },
      egressEvents: async () => ({ events: [], uses: [], cursor: 0, generation: "generation" }),
    } as unknown as Agentd;
    await syncWorkspaceEgress(db as unknown as Db, row, agentd, []);
    expect(draft.event).toHaveBeenCalledWith(
      "Network policy update failed. Retry the update before continuing.",
      "system",
      { networkError: true },
    );
    expect(draft.commit).toHaveBeenCalled();
  });

  it("updates a changed secret's hosts and removes deleted secret hosts on the next sync", async () => {
    const { db } = database();
    const row = workspace();
    const agentd = {
      egressPolicy: vi.fn<Agentd["egressPolicy"]>(async () => ({ ok: true })),
      egressEvents: async () => ({ events: [], uses: [], cursor: 0, generation: "generation" }),
    } as unknown as Agentd;
    mocks.engine.mockResolvedValue({ body: row.body, commit: async () => {} });
    await syncWorkspaceEgress(db as unknown as Db, row, agentd, []);
    expect(agentd.egressPolicy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        allowedHosts: ["registry.npmjs.org", "owner.example", "api.secret.example"],
      }),
    );
    mocks.resolve.mockResolvedValue([{ ...secret, mode: "app", hosts: ["changed.example"] }]);
    await syncWorkspaceEgress(db as unknown as Db, row, agentd, []);
    expect(agentd.egressPolicy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        allowedHosts: ["registry.npmjs.org", "owner.example", "changed.example"],
      }),
    );
    mocks.resolve.mockResolvedValue([]);
    await syncWorkspaceEgress(db as unknown as Db, row, agentd, []);
    expect(agentd.egressPolicy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        allowedHosts: ["registry.npmjs.org", "owner.example"],
      }),
    );
  });

  it("records scoped per-day and host injected and blocked counts", async () => {
    const { db, insertValues, set } = database();
    await recordSecretUses(db as unknown as Executor, workspace(), [
      { seq: 1, secretId: "secret", at: "2026-10-19T23:59:00Z", host: "api.secret.example", outcome: "injected" },
      { seq: 2, secretId: "secret", at: "2026-10-20T00:01:00Z", host: "other.example", outcome: "blocked" },
      {
        seq: 3,
        secretId: "not-for-workspace",
        at: "2026-10-19T12:00:00Z",
        host: "api.secret.example",
        outcome: "injected",
      },
      { seq: 4, secretId: "secret", at: "invalid", host: "api.secret.example", outcome: "injected" },
    ]);
    expect(insertValues.mock.calls).toEqual([
      [
        {
          secretId: "secret",
          accountId: "account",
          day: "2026-10-19",
          host: "api.secret.example",
          injected: 1,
          blocked: 0,
          lastUsedAt: new Date("2026-10-19T23:59:00Z"),
        },
      ],
      [
        {
          secretId: "secret",
          accountId: "account",
          day: "2026-10-20",
          host: "other.example",
          injected: 0,
          blocked: 1,
          lastUsedAt: new Date("2026-10-20T00:01:00Z"),
        },
      ],
    ]);
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0]?.[0]).toHaveProperty("lastUsedAt");
    expect(set.mock.calls[0]?.[0]).toHaveProperty("useCount");
  });

  it("commits use counts and cursor together and ignores replayed events", async () => {
    const row = workspace();
    const { db, insertValues } = database();
    const draft = {
      body: row.body as WorkspaceBody,
      stored: [],
      event: vi.fn<(...args: unknown[]) => void>(),
      commit: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
    };
    mocks.engine.mockResolvedValue(draft);
    const agentd = {
      egressPolicy: vi.fn<Agentd["egressPolicy"]>(async () => ({ ok: true })),
      egressEvents: vi.fn<Agentd["egressEvents"]>(async () => ({
        events: [],
        uses: [
          { seq: 1, secretId: "secret", at: "2026-10-19T12:00:00Z", host: "api.secret.example", outcome: "injected" },
        ],
        cursor: 1,
        generation: "generation",
      })),
    };
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(insertValues).toHaveBeenCalledTimes(1);
    expect(draft.body.live?.egressCursor).toBe(1);
    expect(draft.commit).toHaveBeenCalledWith(db, { bump: false });
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(insertValues).toHaveBeenCalledTimes(1);
  });

  it("accepts old agentd without use events", async () => {
    const row = workspace();
    const { db, insertValues } = database();
    const draft = {
      body: row.body as WorkspaceBody,
      stored: [],
      event: vi.fn<(...args: unknown[]) => void>(),
      commit: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
    };
    mocks.engine.mockResolvedValue(draft);
    const agentd = {
      egressPolicy: vi.fn<Agentd["egressPolicy"]>(async () => ({ ok: true })),
      egressEvents: vi.fn<Agentd["egressEvents"]>(async () => ({ events: [], cursor: 0, generation: "old-agentd" })),
    };
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(insertValues).not.toHaveBeenCalled();
    expect(draft.body.live?.egressGeneration).toBe("old-agentd");
  });

  it("records blocked secret notices with names and hosts only, once per cursor", async () => {
    const row = workspace();
    const { db } = database();
    const draft = {
      body: row.body as WorkspaceBody,
      stored: [],
      event: vi.fn<(...args: unknown[]) => void>(),
      commit: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
    };
    mocks.engine.mockResolvedValue(draft);
    const agentd = {
      egressPolicy: vi.fn<Agentd["egressPolicy"]>(async () => ({ ok: true })),
      egressEvents: vi.fn<Agentd["egressEvents"]>(async () => ({
        events: [],
        uses: [{ seq: 1, secretId: secret.id, host: "other.example", at: "2026-10-19T12:00:00Z", outcome: "blocked" }],
        cursor: 1,
        generation: "generation",
      })),
    };
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(draft.event).toHaveBeenCalledWith(expect.any(String), "system", {
      secretBlocked: { secretId: secret.id, name: secret.name, hosts: secret.hosts, host: "other.example" },
      at: "2026-10-19T12:00:00Z",
    });
    expect(JSON.stringify(draft.event.mock.calls)).not.toContain(secret.value);
    await syncWorkspaceEgress(db as unknown as Db, row, agentd as unknown as Agentd, []);
    expect(draft.event).toHaveBeenCalledTimes(1);
  });
});
