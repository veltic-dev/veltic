import { effectiveSecrets, resolveSecrets, schema } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";
import { recordSecretUses } from "../../../packages/agents/src/live/egress.ts";
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let accountId: string, pawelId: string, sarahId: string;
const VALUE = "fixture-real-secret-123456789";
const set = (who: Session, input: object) =>
  trpc(ctx.app, who, "mutation", "secrets.set", {
    scope: "personal",
    name: "TEST_KEY",
    value: VALUE,
    mode: "app",
    hosts: [],
    idempotencyKey: key(),
    ...input,
  });
const list = (who: Session, projectId?: string) =>
  trpc(ctx.app, who, "query", "secrets.list", projectId ? { projectId } : {});
const assertSafe = (data: unknown) => {
  const json = JSON.stringify(data, (_key, value) => (typeof value === "bigint" ? value.toString() : value));
  expect(json).not.toContain(VALUE);
  expect(json).not.toContain('"ciphertext"');
  expect(json).not.toContain('"iv"');
  expect(json).not.toContain('"tag"');
};
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  const members = await ctx.db.select().from(schema.accountMembers);
  const users = await ctx.db.select().from(schema.user);
  pawelId = users.find((r) => r.name === "Pawel")!.id;
  sarahId = users.find((r) => r.name === "Sarah")!.id;
  accountId = members.find((r) => r.userId === pawelId)!.accountId;
});
afterAll(() => ctx?.stop());

describe("write-only secrets and the operation ledger", () => {
  it("preserves exact latest host-use timestamps through out-of-order aggregated events and legacy rows", async () => {
    const saved = await set(pawel, { name: "TIMED_HOST_USES", mode: "brokered", hosts: ["api.timing.example"] });
    expect(saved.status, saved.message).toBe(200);
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
    const day = new Date().toISOString().slice(0, 10);
    const latest = `${day}T12:34:56.000Z`;
    const earlier = `${day}T06:07:08.000Z`;
    await ctx.db
      .insert(schema.secretUses)
      .values({ secretId: saved.data.id, accountId, host: "legacy.timing.example", day, injected: 3 });
    await recordSecretUses(ctx.db, workspace!, [
      { seq: 1, secretId: saved.data.id, host: "api.timing.example", at: latest, outcome: "injected", count: 5 },
      { seq: 2, secretId: saved.data.id, host: "api.timing.example", at: earlier, outcome: "blocked", count: 2 },
      { seq: 3, secretId: saved.data.id, host: "api.timing.example", at: earlier, outcome: "injected", count: 3 },
    ]);
    const response = await trpc(ctx.app, pawel, "query", "secrets.uses", { id: saved.data.id });
    expect(response.status, response.message).toBe(200);
    expect(response.data).toEqual(
      expect.arrayContaining([
        { day, host: "api.timing.example", injected: 8, blocked: 2, lastUsedAt: latest },
        { day, host: "legacy.timing.example", injected: 3, blocked: 0, lastUsedAt: null },
      ]),
    );
    const [stored] = await ctx.db
      .select()
      .from(schema.secretUses)
      .where(and(eq(schema.secretUses.secretId, saved.data.id), eq(schema.secretUses.host, "api.timing.example")));
    expect(stored?.lastUsedAt).toEqual(new Date(latest));
    const transport = await v1(ctx.app, pawel, "GET", `/v1/secrets/${saved.data.id}/uses`);
    expect(transport.status).toBe(200);
    expect(transport.body).toEqual(response.data);
    assertSafe(response);
  });
  it("counts effective device-unavailable secrets without disclosing names or another owner's overrides", async () => {
    const summary = (session: Session, projectId = ids.lumen) =>
      trpc(ctx.app, session, "query", "secrets.deviceSummary", { projectId });
    const pawelBefore = (await summary(pawel)).data.unavailableOnDevices as number;
    const sarahBefore = (await summary(sarah)).data.unavailableOnDevices as number;
    const hostInput = { mode: "brokered", hosts: ["api.devices.example"] };
    for (const input of [
      { scope: "organization", name: "DEVICE_INHERITED", ...hostInput },
      { scope: "project", projectId: ids.lumen, name: "DEVICE_INHERITED", mode: "app", hosts: [] },
      { scope: "organization", name: "DEVICE_ORG_ONLY", ...hostInput },
      { scope: "project", projectId: ids.lumen, name: "DEVICE_PROJECT_ONLY", ...hostInput },
      { scope: "personal", projectId: ids.lumen, name: "DEVICE_PROJECT_ONLY", mode: "app", hosts: [] },
      { scope: "personal", name: "DEVICE_PRIVATE_ONLY", ...hostInput },
      { scope: "personal", projectId: ids.lumen, name: "DEVICE_PRIVATE_ONLY", mode: "app", hosts: [] },
      { scope: "personal", projectId: ids.ferryman, name: "DEVICE_ELSEWHERE", ...hostInput },
    ])
      expect((await set(pawel, input)).status).toBe(200);
    expect(
      (await set(sarah, { scope: "personal", projectId: ids.lumen, name: "DEVICE_SARAH_ONLY", ...hostInput })).status,
    ).toBe(200);
    const mine = await summary(pawel);
    const hers = await summary(sarah);
    expect(mine.data).toEqual({ unavailableOnDevices: pawelBefore + 1 });
    expect(hers.data).toEqual({ unavailableOnDevices: sarahBefore + 3 });
    assertSafe(mine);
    assertSafe(hers);
    expect(JSON.stringify(hers.data)).not.toContain("DEVICE_");
    expect((await summary(olga)).code).toBe("NOT_FOUND");
    expect((await summary(sarah, ids.ferryman)).code).toBe("NOT_FOUND");
    const teams = await ctx.db
      .select()
      .from(schema.teamMembers)
      .where(and(eq(schema.teamMembers.accountId, accountId), eq(schema.teamMembers.userId, sarahId)));
    await ctx.db
      .delete(schema.teamMembers)
      .where(and(eq(schema.teamMembers.accountId, accountId), eq(schema.teamMembers.userId, sarahId)));
    await ctx.db
      .update(schema.projectMembers)
      .set({ role: "viewer" })
      .where(and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, sarahId)));
    try {
      expect((await summary(sarah)).code).toBe("NOT_FOUND");
    } finally {
      if (teams.length) await ctx.db.insert(schema.teamMembers).values(teams);
      await ctx.db
        .update(schema.projectMembers)
        .set({ role: "member" })
        .where(and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, sarahId)));
    }
  });
  it("shows only runtime names and modes to the owner of that workspace", async () => {
    const saved = await set(pawel, {
      scope: "organization",
      name: "RUNTIME_ORG_KEY",
      mode: "brokered",
      hosts: ["api.runtime.example"],
    });
    expect(saved.status, saved.message).toBe(200);
    const settings = await list(sarah, ids.lumen);
    const settingsSecret = settings.data.find((item: { name: string }) => item.name === "RUNTIME_ORG_KEY");
    expect(settingsSecret).not.toHaveProperty("mode");
    expect(settingsSecret).not.toHaveProperty("hosts");
    const runtime = await trpc(ctx.app, sarah, "query", "secrets.list", {
      workspaceId: ids.sarahLumen,
      projectId: ids.ferryman,
    });
    expect(runtime.status, runtime.message).toBe(200);
    const runtimeSecret = runtime.data.find((item: { name: string }) => item.name === "RUNTIME_ORG_KEY");
    expect(runtimeSecret).toMatchObject({ mode: "brokered", hosts: ["api.runtime.example"], canManage: false });
    for (const field of ["hint", "createdBy", "updatedBy", "useCount", "lastUsedAt"])
      expect(runtimeSecret).not.toHaveProperty(field);
    for (const [session, workspaceId] of [
      [pawel, ids.sarahLumen],
      [sarah, ids.pawelLumen],
      [olga, ids.sarahLumen],
    ] as const)
      expect((await trpc(ctx.app, session, "query", "secrets.list", { workspaceId })).code).toBe("NOT_FOUND");
    assertSafe(runtime);
  });
  it("encrypts at rest, never returns plaintext/ciphertext on either transport, and keeps omitted values", async () => {
    const input = { name: "PRIVATE_KEY", projectId: ids.lumen };
    const first = await set(pawel, input);
    expect(first.code).toBeUndefined();
    expect(first.data).toMatchObject({ hint: VALUE.slice(-4), revision: 0 });
    assertSafe(first);
    const row = (await ctx.db.select().from(schema.secrets).where(eq(schema.secrets.name, "PRIVATE_KEY")))[0]!;
    expect(row.ciphertext).not.toContain(VALUE);
    expect(row.iv).toBeTruthy();
    expect((await set(pawel, { ...input, value: undefined, expectedRevision: 0 })).data).toMatchObject({
      revision: 1,
      hint: VALUE.slice(-4),
    });
    const actual = await resolveSecrets(ctx.db, { accountId, ownerUserId: pawelId, projectId: ids.lumen });
    expect(actual.find((r) => r.name === "PRIVATE_KEY")?.value).toBe(VALUE);
    assertSafe(await list(pawel, ids.lumen));
    const overV1 = await v1(ctx.app, pawel, "GET", `/v1/secrets?projectId=${ids.lumen}`);
    expect(overV1.status).toBe(200);
    assertSafe(overV1);
    const v1Set = await v1(ctx.app, pawel, "POST", "/v1/secrets/set", {
      headers: { "idempotency-key": key() },
      body: { scope: "personal", name: "V1_KEY", value: VALUE, mode: "app", hosts: [] },
    });
    expect(v1Set.status).toBe(200);
    assertSafe(v1Set);
    const ledger = await ctx.db.select().from(schema.operations).where(eq(schema.operations.name, "secrets.set"));
    assertSafe(ledger);
    expect(JSON.stringify(ledger)).not.toContain(row.ciphertext);
  });
  it("replays idempotently and enforces revisions and atomic batches", async () => {
    const idempotencyKey = key();
    const input = { scope: "personal", name: "IDEMPOTENT", value: VALUE, mode: "app", hosts: [], idempotencyKey };
    const first = await trpc(ctx.app, pawel, "mutation", "secrets.set", input);
    expect((await trpc(ctx.app, pawel, "mutation", "secrets.set", input)).data).toEqual(first.data);
    expect((await trpc(ctx.app, pawel, "mutation", "secrets.set", { ...input, value: "different" })).code).toBe(
      "UNPROCESSABLE_CONTENT",
    );
    expect((await set(pawel, { name: "IDEMPOTENT" })).code).toBe("PRECONDITION_FAILED");
    const batch = await trpc(ctx.app, pawel, "mutation", "secrets.setMany", {
      scope: "personal",
      items: [
        { name: "ATOMIC_NEW", value: VALUE, mode: "app", hosts: [] },
        { name: "IDEMPOTENT", value: VALUE, mode: "app", hosts: [], expectedRevision: 99 },
      ],
      idempotencyKey: key(),
    });
    expect(batch.code).toBe("PRECONDITION_FAILED");
    expect((await list(pawel)).data).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "ATOMIC_NEW" })]),
    );
    const deletion = { id: first.data.id, expectedRevision: 0, idempotencyKey: key() };
    const deleted = await trpc(ctx.app, pawel, "mutation", "secrets.delete", deletion);
    expect(deleted.code).toBeUndefined();
    expect((await trpc(ctx.app, pawel, "mutation", "secrets.delete", deletion)).data).toEqual(deleted.data);
  });
  it("imports suggestions only, never persists text, and rejects never-brokered destinations", async () => {
    const before = await ctx.db.select().from(schema.secrets);
    const result = await trpc(ctx.app, pawel, "mutation", "secrets.importEnv", {
      scope: "personal",
      text: `OPENROUTER_API_KEY=${VALUE}\nDATABASE_URL='${VALUE}'\n`,
      idempotencyKey: key(),
    });
    expect(result.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "OPENROUTER_API_KEY", mode: "brokered", hosts: ["openrouter.ai"] }),
        expect.objectContaining({ name: "DATABASE_URL", mode: "app" }),
      ]),
    );
    assertSafe(result);
    expect(await ctx.db.select().from(schema.secrets)).toHaveLength(before.length);
    assertSafe(await ctx.db.select().from(schema.operations).where(eq(schema.operations.name, "secrets.importEnv")));
    expect((await set(pawel, { name: "BAD_HOST", mode: "brokered", hosts: ["*.openai.com"] })).message).toContain(
      "app mode",
    );
    expect((await set(pawel, { name: "BAD_HOST", mode: "brokered", hosts: [] })).code).toBe("BAD_REQUEST");
    const short = await set(pawel, { name: "SHORT", value: "short" });
    expect(short.data.hint).toBeNull();
    expect((await set(pawel, { name: "EMPTY_CONFIG", value: "" })).code).toBeUndefined();
    expect(
      (await set(pawel, { name: "EMPTY_TOKEN", value: "", mode: "brokered", hosts: ["api.example.com"] })).code,
    ).toBe("BAD_REQUEST");
  });
});

describe("scope authorization", () => {
  it("hides personal secrets from project admins and the organization owner, and across accounts", async () => {
    const saved = await set(sarah, { name: "SARAHS_PRIVATE", projectId: ids.lumen });
    expect(saved.code).toBeUndefined();
    expect((await list(pawel, ids.lumen)).data).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "SARAHS_PRIVATE" })]),
    );
    for (const session of [pawel, olga]) {
      expect((await trpc(ctx.app, session, "query", "secrets.uses", { id: saved.data.id })).code).toBe("NOT_FOUND");
      expect(
        (
          await trpc(ctx.app, session, "mutation", "secrets.delete", {
            id: saved.data.id,
            expectedRevision: 0,
            idempotencyKey: key(),
          })
        ).code,
      ).toBe("NOT_FOUND");
    }
    expect((await list(olga)).data).toEqual([]);
    expect((await list(olga, ids.lumen)).code).toBe("NOT_FOUND");
  });
  it("allows only project admins to manage project values and org owners/admins to manage org values", async () => {
    expect((await set(sarah, { scope: "organization", name: "ORG_FORBIDDEN" })).code).toBe("NOT_FOUND");
    expect((await set(sarah, { scope: "project", projectId: ids.lumen, name: "PROJECT_FORBIDDEN" })).code).toBe(
      "NOT_FOUND",
    );
    const org = await set(pawel, { scope: "organization", name: "ORG_SHARED" });
    const project = await set(pawel, { scope: "project", projectId: ids.lumen, name: "PROJECT_SHARED" });
    expect(org.code).toBeUndefined();
    expect(project.code).toBeUndefined();
    const member = (await list(sarah, ids.lumen)).data;
    expect(member).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "ORG_SHARED", canManage: false }),
        expect.objectContaining({ name: "PROJECT_SHARED", mode: "app", canManage: false }),
      ]),
    );
    expect(member.find((s: { name: string }) => s.name === "ORG_SHARED").hint).toBeUndefined();
    assertSafe(member);
    expect((await trpc(ctx.app, sarah, "query", "secrets.uses", { id: org.data.id })).code).toBe("NOT_FOUND");
    expect((await trpc(ctx.app, sarah, "query", "secrets.uses", { id: project.data.id })).code).toBeUndefined();
    await ctx.db
      .update(schema.projectMembers)
      .set({ role: "admin" })
      .where(and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, sarahId)));
    expect(
      (await set(sarah, { scope: "project", projectId: ids.lumen, name: "PROJECT_ADMIN_ALLOWED" })).code,
    ).toBeUndefined();
    expect((await set(sarah, { scope: "organization", name: "STILL_FORBIDDEN" })).code).toBe("NOT_FOUND");
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "admin" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, sarahId)));
    expect((await set(sarah, { scope: "organization", name: "ORG_ADMIN_ALLOWED" })).code).toBeUndefined();
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "member" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, sarahId)));
    await ctx.db
      .update(schema.projectMembers)
      .set({ role: "member" })
      .where(and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, sarahId)));
    expect((await set(sarah, { projectId: ids.ferryman, name: "NONMEMBER_PERSONAL" })).code).toBe("NOT_FOUND");
    expect(
      (
        await trpc(ctx.app, sarah, "mutation", "secrets.delete", {
          id: project.data.id,
          expectedRevision: 0,
          idempotencyKey: key(),
        })
      ).code,
    ).toBe("NOT_FOUND");
  });
});
it("resolves precedence per owner and excludes personal secrets from project agents", async () => {
  for (const target of [
    { scope: "organization" },
    { scope: "project", projectId: ids.lumen },
    { scope: "personal" },
    { scope: "personal", projectId: ids.lumen },
  ])
    expect((await set(pawel, { ...target, name: "PRECEDENCE" })).code).toBeUndefined();
  const mine = await resolveSecrets(ctx.db, { accountId, projectId: ids.lumen, ownerUserId: pawelId });
  expect(mine.find((s) => s.name === "PRECEDENCE")).toMatchObject({ scope: "personal", projectId: ids.lumen });
  const product = await resolveSecrets(ctx.db, {
    accountId,
    projectId: ids.lumen,
    ownerUserId: pawelId,
    projectAgent: true,
  });
  expect(product.find((s) => s.name === "PRECEDENCE")).toMatchObject({ scope: "project" });
  expect(product.every((s) => s.scope !== "personal")).toBe(true);
  const rows = (await list(pawel, ids.lumen)).data.filter((s: { name: string }) => s.name === "PRECEDENCE");
  expect(rows.filter((s: { effective: boolean }) => s.effective)).toHaveLength(1);
  expect(
    rows
      .filter((s: { effective: boolean }) => !s.effective)
      .every((s: { precedenceNote: string }) => s.precedenceNote === "Overridden by your personal value"),
  ).toBe(true);
  expect(effectiveSecrets(mine).length).toBe(mine.length);
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  expect(workspace!.secretsVersion).toBeGreaterThan(0);
});

it("keeps every secrets response value-free across the /v1 operation surfaces", async () => {
  const call = (path: string, body: object, revision?: number) =>
    v1(ctx.app, pawel, "POST", `/v1${path}`, {
      body,
      headers: { "idempotency-key": key(), ...(revision === undefined ? {} : { "if-match": String(revision) }) },
    });
  const imported = await call("/secrets/import-env", { scope: "personal", text: `TRANSPORT_TOKEN=${VALUE}` });
  expect(imported.status).toBe(200);
  assertSafe(imported);
  const batch = await call("/secrets/set-many", {
    scope: "personal",
    items: [{ name: "TRANSPORT_TOKEN", value: VALUE, mode: "brokered", hosts: ["api.example.com"] }],
  });
  expect(batch.status).toBe(200);
  assertSafe(batch);
  const id = batch.body[0].id;
  const uses = await v1(ctx.app, pawel, "GET", `/v1/secrets/${id}/uses`);
  expect(uses.status).toBe(200);
  assertSafe(uses);
  const failure = await call("/secrets/set", {
    scope: "personal",
    name: "FAILURE_TOKEN",
    value: VALUE,
    mode: "brokered",
    hosts: ["api.openai.com"],
  });
  expect(failure.status).toBe(400);
  assertSafe(failure);
  const deleted = await call(`/secrets/${id}/delete`, {}, 0);
  expect(deleted.status).toBe(200);
  assertSafe(deleted);
});

it("includes shared secret names/scopes in audit while keeping personal operations private", async () => {
  const result = await trpc(ctx.app, pawel, "query", "teams.audit", { kind: "secrets.set", limit: 100 });
  expect(result.code).toBeUndefined();
  assertSafe(result);
  expect(result.data.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ scope: "account", secretNames: ["ORG_SHARED"] }),
      expect.objectContaining({ scope: "project", projectId: ids.lumen, secretNames: ["PROJECT_SHARED"] }),
    ]),
  );
  expect(
    result.data.items.some(
      (item: { secretNames: string[] }) =>
        item.secretNames.includes("PRIVATE_KEY") || item.secretNames.includes("SARAHS_PRIVATE"),
    ),
  ).toBe(false);
});

it("routes secret wakeups by scope without personal project events or secret payloads", async () => {
  const { encryptSecret } = await import("@veltic/db");
  for (const scope of ["personal", "project", "organization"] as const) {
    const pending = await ctx.db.transaction(async (tx) => {
      await tx.delete(schema.realtimePending);
      const id = crypto.randomUUID();
      await tx.insert(schema.secrets).values({
        id,
        accountId,
        projectId: scope === "organization" ? null : ids.lumen,
        ownerUserId: scope === "personal" ? pawelId : null,
        scope,
        name: `WAKE_${scope.toUpperCase()}`,
        mode: "app",
        hosts: [],
        createdBy: pawelId,
        updatedBy: pawelId,
        ...encryptSecret(VALUE, { id, accountId }),
      });
      return tx.select().from(schema.realtimePending).where(eq(schema.realtimePending.topic, "secrets"));
    });
    assertSafe(pending);
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.some((event) => event.scopeKey === `${accountId}:project:${ids.lumen}`)).toBe(scope === "project");
    expect(pending.some((event) => event.ownerUserId === sarahId)).toBe(scope !== "personal");
    expect(pending.every((event) => event.ownerUserId === pawelId)).toBe(scope === "personal");
    expect(pending.every((event) => event.scopeKey.includes(":account:"))).toBe(scope !== "project");
  }
});
