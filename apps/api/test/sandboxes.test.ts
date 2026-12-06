import { runDueJobs, schema } from "@veltic/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { resolveWorkspaceEgress, syncWorkspaceEgress } from "../../../packages/agents/src/live/egress.ts";
import type { Agentd } from "@veltic/sandbox";
import { vi } from "vitest";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let workspace: typeof schema.agentWorkspaces.$inferSelect;
const query = (name: string, input: object = {}, who = pawel) =>
  trpc(ctx.app, who, "query", `sandboxes.${name}`, input);
const mutate = (name: string, input: object, who = pawel) =>
  trpc(ctx.app, who, "mutation", `sandboxes.${name}`, { idempotencyKey: key(), ...input });
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  workspace = (
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.slug, "email-signin"))
  )[0]!;
});
afterAll(() => ctx?.stop());

it("allows exact owner-selected hosts with revision checks, idempotency and organization policy", async () => {
  expect((await query("settings", { workspaceId: workspace.id })).data).toMatchObject({
    allowances: [],
    databases: [],
    revision: 0,
  });
  const input = { workspaceId: workspace.id, hostname: "api.stripe.com", expectedRevision: 0, idempotencyKey: key() };
  const allowed = await mutate("allow", input);
  expect(allowed.data).toMatchObject({ allowances: ["api.stripe.com"], revision: 1 });
  expect((await mutate("allow", input)).data).toEqual(allowed.data);
  expect((await mutate("allow", { ...input, hostname: "example.com", idempotencyKey: key() })).code).toBe(
    "PRECONDITION_FAILED",
  );
  for (const hostname of ["*.example.com", "1.1.1.1", "https://example.com", "localhost", "example.com:443"]) {
    expect((await mutate("allow", { workspaceId: workspace.id, hostname, expectedRevision: 1 })).code).toBe(
      "BAD_REQUEST",
    );
  }
  const policy = await query("policy");
  expect(policy.data).toMatchObject({
    revision: 0,
    allowWorkspaceExtensions: true,
    alwaysAllowed: {
      registries: expect.arrayContaining(["registry.npmjs.org", "pypi.org"]),
      providers: expect.arrayContaining(["api.openai.com", "api.anthropic.com"]),
    },
  });
  const closed = await mutate("setPolicy", {
    expectedRevision: 0,
    policy: { allowedHosts: ["registry.npmjs.org"], allowWorkspaceExtensions: false },
  });
  expect(closed.data).toMatchObject({ revision: 1, allowWorkspaceExtensions: false });
  expect(await resolveWorkspaceEgress(ctx.db, workspace, ["https://control.example.com"])).toEqual({
    allowedHosts: ["registry.npmjs.org"],
    organizationAllowedHosts: ["registry.npmjs.org"],
    controlPlaneOrigins: ["https://control.example.com"],
  });
  expect(
    (await mutate("allow", { workspaceId: workspace.id, hostname: "example.com", expectedRevision: 1 })).code,
  ).toBe("BAD_REQUEST");
  expect((await mutate("setPolicy", { expectedRevision: 0, policy: { allowedHosts: [] } })).code).toBe(
    "PRECONDITION_FAILED",
  );
  expect((await mutate("setPolicy", { expectedRevision: 1, policy: { allowedHosts: [] } }, sarah)).code).toBe(
    "NOT_FOUND",
  );
  await mutate("setPolicy", { expectedRevision: 1, policy: { allowedHosts: [], allowWorkspaceExtensions: true } });
});

it("records blocked hosts privately and catches up across egress-proxy restarts", async () => {
  const egressPolicy = vi.fn<Agentd["egressPolicy"]>(async () => ({ ok: true }));
  const egressEvents = vi.fn<Agentd["egressEvents"]>(async () => ({
    events: [{ seq: 1, at: "2026-10-16T10:00:00.000Z", host: "denied.example.com", reason: "Host is not allowed" }],
    cursor: 1,
    generation: "first",
  }));
  const client = { egressPolicy, egressEvents } as unknown as Agentd;
  await syncWorkspaceEgress(ctx.db, workspace, client, ["https://control.example.com"]);
  let [current] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id));
  egressEvents.mockResolvedValueOnce({ events: [], cursor: 1, generation: "second" });
  egressEvents.mockResolvedValueOnce({
    events: [{ seq: 1, at: "2026-10-16T11:00:00.000Z", host: "another.example.com", reason: "Host is not allowed" }],
    cursor: 1,
    generation: "second",
  });
  await syncWorkspaceEgress(ctx.db, current!, client, []);
  expect(egressEvents).toHaveBeenLastCalledWith(0);
  const events = await trpc(ctx.app, pawel, "query", "agents.events", { workspaceId: workspace.id, after: 0 });
  expect(JSON.stringify(events.data)).toContain("blocked: denied.example.com");
  expect(JSON.stringify(events.data)).toContain("blocked: another.example.com");
  expect((await trpc(ctx.app, sarah, "query", "agents.events", { workspaceId: workspace.id, after: 0 })).code).toBe(
    "NOT_FOUND",
  );
  [current] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id));
  workspace = current!;
});

it("keeps repeated direct denials in one private notice per destination", async () => {
  const first = {
    seq: 1,
    at: "2026-10-19T12:00:00.000Z",
    host: "direct network",
    reason: "Default-deny firewall",
    count: 7,
    destination: { protocol: "UDP", port: 53, address: "1.1.1.1" },
  };
  const egressPolicy = vi.fn<Agentd["egressPolicy"]>(async () => ({ ok: true }));
  const egressEvents = vi
    .fn<Agentd["egressEvents"]>()
    .mockResolvedValue({ events: [first], cursor: 1, generation: "direct" });
  const client = { egressPolicy, egressEvents } as unknown as Agentd;
  await syncWorkspaceEgress(ctx.db, workspace, client, []);
  const before = await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, workspace.id));
  const original = before.find((event) => event.text === "Blocked direct DNS (UDP 53) to 1.1.1.1 · 7 times");
  expect(original).toBeDefined();
  egressEvents.mockResolvedValue({
    events: [
      { ...first, seq: 2, count: 9 },
      { ...first, seq: 3, count: 2, destination: { ...first.destination, port: 443 } },
    ],
    cursor: 3,
    generation: "direct",
  });
  await syncWorkspaceEgress(ctx.db, workspace, client, []);
  await syncWorkspaceEgress(ctx.db, workspace, client, []);
  const after = await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, workspace.id));
  const direct = after.filter((event) => Boolean((event.data as { destination?: unknown }).destination));
  expect(direct).toHaveLength(2);
  expect(direct.find((event) => event.id === original!.id)).toMatchObject({
    text: "Blocked direct DNS (UDP 53) to 1.1.1.1 · 16 times",
    data: { count: 16 },
  });
  expect(direct.find((event) => event.id !== original!.id)?.text).toBe("Blocked direct UDP 443 to 1.1.1.1 · 2 times");
  expect((await trpc(ctx.app, sarah, "query", "agents.events", { workspaceId: workspace.id, after: 0 })).code).toBe(
    "NOT_FOUND",
  );
  workspace = (
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id))
  )[0]!;
});

it("validates local app-data declarations, refusing remote databases and escaping paths", async () => {
  const declared = await mutate("declareData", {
    workspaceId: workspace.id,
    expectedRevision: 1,
    databases: [
      { name: "app", kind: "sqlite", target: "lumen-web/data/app.sqlite" },
      {
        name: "db",
        kind: "postgres",
        target: "postgresql://app:local@127.0.0.1:5432/app",
        prepareCommand: "echo prepare",
      },
    ],
  });
  expect(declared.data).toMatchObject({ revision: 2, databases: [{ name: "app" }, { name: "db" }] });
  for (const declaration of [
    { name: "bad", kind: "sqlite", target: "../outside.sqlite" },
    { name: "bad", kind: "sqlite", target: "/tmp/outside.sqlite" },
    { name: "bad", kind: "postgres", target: "postgresql://remote.example/app" },
    { name: "bad", kind: "postgres", target: "postgresql://localhost/app?host=remote.example" },
  ])
    expect(
      (await mutate("declareData", { workspaceId: workspace.id, expectedRevision: 2, databases: [declaration] })).code,
    ).toBe("BAD_REQUEST");
});

it("queues backup and restore durably, restores captured data and reports its timestamp", async () => {
  const body = { ...(workspace.body as Record<string, unknown>), appData: { marker: "saved-app-data" } };
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ status: "stopped", body })
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  const input = { workspaceId: workspace.id, expectedRevision: workspace.revision, idempotencyKey: key() };
  const queued = await mutate("backup", input);
  expect(queued.data).toMatchObject({ status: "pending" });
  expect((await mutate("backup", input)).data.id).toBe(queued.data.id);
  expect((await query("backups", { workspaceId: workspace.id })).data).toHaveLength(1);
  await runDueJobs(ctx.db, jobHandlers);
  const [backup] = (await query("backups", { workspaceId: workspace.id })).data;
  expect(backup.status).toBe("succeeded");
  expect(backup.completedAt).toEqual(expect.any(String));
  expect(backup.bytes).toEqual(expect.any(Number));
  expect(backup.bytes).toBe(Object.values(backup.databaseSizes).reduce((sum: number, size) => sum + Number(size), 0));
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: { ...body, appData: { marker: "lost-change" } } })
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  const restoreInput = {
    workspaceId: workspace.id,
    expectedRevision: workspace.revision + 1,
    backupId: backup.id,
    idempotencyKey: key(),
  };
  const restore = await mutate("restore", restoreInput);
  expect(restore.data).toMatchObject({ status: "pending", backupId: backup.id });
  expect(
    (await mutate("allow", { workspaceId: workspace.id, expectedRevision: 2, hostname: "example.com" })).code,
  ).toBe("CONFLICT");
  expect((await mutate("restore", restoreInput)).data.id).toBe(restore.data.id);
  expect(
    (await mutate("restore", { ...restoreInput, expectedRevision: workspace.revision + 2, idempotencyKey: key() }))
      .code,
  ).toBe("CONFLICT");
  await runDueJobs(ctx.db, jobHandlers);
  const [result] = (await query("restores", { workspaceId: workspace.id })).data;
  expect(result).toMatchObject({ status: "succeeded", report: { dataFrom: backup.completedAt, mock: true } });
  const [restored] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  expect((restored!.body as Record<string, unknown>).appData).toEqual({ marker: "saved-app-data" });
  expect(restored!.status).toBe("done");
  expect((await query("backups", { workspaceId: workspace.id })).data[0].restoredAt).toEqual(expect.any(String));
});

it("keeps declarations, dumps and restore reports private across project members and tenants", async () => {
  for (const who of [sarah, olga]) {
    for (const name of ["settings", "backups", "restores"])
      expect((await query(name, { workspaceId: workspace.id }, who)).code).toBe("NOT_FOUND");
    for (const [name, patch] of [
      ["allow", { hostname: "example.com" }],
      ["declareData", { databases: [] }],
      ["backup", {}],
      ["restore", {}],
    ] as const)
      expect((await mutate(name, { workspaceId: workspace.id, expectedRevision: 0, ...patch }, who)).code).toBe(
        "NOT_FOUND",
      );
    const http = await v1(ctx.app, who, "GET", `/v1/workspaces/${workspace.id}/sandbox/backups`);
    expect(http.status).toBe(404);
  }
});

it("refuses active-agent restores and keeps a resumed job from overwriting newer work", async () => {
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id));
  const queued = await mutate("restore", { workspaceId: workspace.id, expectedRevision: row!.revision });
  expect(queued.data.status).toBe("pending");
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ status: "running" })
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  await runDueJobs(ctx.db, jobHandlers);
  expect((await query("restores", { workspaceId: workspace.id })).data[0]).toMatchObject({ status: "failed" });
  const [running] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  expect((await mutate("restore", { workspaceId: workspace.id, expectedRevision: running!.revision })).code).toBe(
    "BAD_REQUEST",
  );
});

it("fails queued backup requests when live execution is disabled instead of recording simulated success", async () => {
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id));
  const pending = await mutate("backup", { workspaceId: workspace.id, expectedRevision: row!.revision });
  expect(pending.data.status).toBe("pending");
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: { ...(row!.body as object), engine: "live" } })
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  await runDueJobs(ctx.db, jobHandlers);
  expect((await query("backups", { workspaceId: workspace.id })).data[0]).toMatchObject({
    status: "failed",
    error: expect.stringContaining("disabled"),
  });
});

it("reports live compute stop as pending and deletes retained dumps through a separate durable job", async () => {
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id));
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: { ...(row!.body as object), engine: "live" }, status: "done" })
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  expect((await mutate("backup", { workspaceId: workspace.id, expectedRevision: row!.revision })).code).toBe(
    "BAD_REQUEST",
  );
  expect((await mutate("restore", { workspaceId: workspace.id, expectedRevision: row!.revision })).code).toBe(
    "BAD_REQUEST",
  );
  await ctx.db.insert(schema.sandboxes).values({
    workspaceId: workspace.id,
    accountId: row!.accountId,
    ownerUserId: row!.ownerUserId,
    driver: "docker",
    externalId: "unstarted-test-sandbox",
    url: "http://127.0.0.1:1",
    state: "running",
  });
  const stopped = await trpc(ctx.app, pawel, "mutation", "agents.stop", {
    workspaceId: workspace.id,
    expectedRevision: row!.revision,
    idempotencyKey: key(),
  });
  expect(stopped.data.body.live.stopPending).toBe(true);
  expect((await query("settings", { workspaceId: workspace.id })).data).toMatchObject({
    computeState: "running",
    stopPending: true,
  });
  const start = await trpc(ctx.app, pawel, "mutation", "agents.startWorkspace", {
    workspaceId: workspace.id,
    expectedRevision: stopped.data.revision,
    idempotencyKey: key(),
  });
  expect(start.code).toBe("BAD_REQUEST");
  const deleted = await trpc(ctx.app, pawel, "mutation", "agents.delete", {
    workspaceId: workspace.id,
    expectedRevision: stopped.data.revision,
    idempotencyKey: key(),
  });
  expect(deleted.status).toBe(200);
  expect(
    await ctx.db.select().from(schema.sandboxBackups).where(eq(schema.sandboxBackups.workspaceId, workspace.id)),
  ).toEqual([]);
  await runDueJobs(ctx.db, jobHandlers);
  const jobs = await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "sandbox.deleteBackups"));
  expect(jobs).toEqual([expect.objectContaining({ status: "done" })]);
});
