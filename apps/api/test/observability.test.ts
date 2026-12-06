import { schema } from "@veltic/db";
import type { ObservabilityTestResult } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { observabilityOps } from "../src/domains/observability.ts";
import {
  loadObservabilityConfig,
  listObservabilityConfigs,
  observabilityExportError,
  recordObservabilityExport,
  setObservabilityChangedListener,
  setObservabilityTestSender,
  type ObservabilityConfig,
} from "../src/observability-store.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

const HEADER_VALUE = "fixture-collector-write-only-credential-123456";
const ENDPOINT = "https://93.184.216.34/v1/traces";
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let accountId: string, sarahId: string;
const sender = vi.fn<(config: ObservabilityConfig) => Promise<ObservabilityTestResult>>(async () => ({
  delivered: true,
  durationMs: 1,
  error: null,
}));
const changed = vi.fn<(accountId: string) => void>();
const get = (who: Session = pawel) => trpc(ctx.app, who, "query", "observability.get", {});
const update = (patch: object = {}, who: Session = pawel) =>
  trpc(ctx.app, who, "mutation", "observability.update", {
    endpoint: ENDPOINT,
    protocol: "http/json",
    headers: [{ name: "Authorization", value: HEADER_VALUE }],
    captureContent: false,
    expectedRevision: 0,
    idempotencyKey: key(),
    ...patch,
  });
const mutation = (name: string, input: object = {}, who: Session = pawel) =>
  trpc(ctx.app, who, "mutation", `observability.${name}`, {
    expectedRevision: 1,
    idempotencyKey: key(),
    ...input,
  });
const safe = (value: unknown) => {
  const text = JSON.stringify(value);
  expect(text).not.toContain(HEADER_VALUE);
  for (const property of ["ciphertext", "iv", "tag", "encryptedHeaders"]) expect(text).not.toContain(`"${property}"`);
};
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  const me = await trpc(ctx.app, pawel, "query", "account.me", {});
  accountId = me.data.accountId;
  sarahId = (await trpc(ctx.app, sarah, "query", "account.me", {})).data.userId;
  setObservabilityTestSender(sender);
  setObservabilityChangedListener(changed);
});
beforeEach(async () => {
  await ctx.db.delete(schema.observabilitySettings).where(eq(schema.observabilitySettings.accountId, accountId));
  await ctx.db
    .delete(schema.signinRateLimits)
    .where(eq(schema.signinRateLimits.key, `observability-test:${accountId}`));
  sender.mockReset();
  sender.mockResolvedValue({ delivered: true, durationMs: 1, error: null });
  changed.mockClear();
});
afterAll(async () => {
  setObservabilityTestSender(null);
  setObservabilityChangedListener(null);
  await ctx?.stop();
});

describe("organization observability settings", () => {
  it("starts disabled, encrypts write-only headers, preserves saved values and deletes them on disable", async () => {
    expect((await get()).data).toEqual({
      enabled: false,
      endpoint: null,
      protocol: "http/json",
      headerNames: [],
      captureContent: false,
      revision: 0,
      status: { lastExportAt: null, spanCount: 0, lastError: null },
    });
    const saved = await update();
    expect(saved.status, saved.message).toBe(200);
    expect(saved.data).toMatchObject({ enabled: true, headerNames: ["authorization"], revision: 1 });
    safe(saved);
    const [stored] = await ctx.db.select().from(schema.observabilitySettings);
    expect(stored!.encryptedHeaders?.ciphertext).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain(HEADER_VALUE);
    const config = await loadObservabilityConfig(ctx.db, accountId);
    expect(config?.headers).toEqual({ authorization: HEADER_VALUE });
    expect(await listObservabilityConfigs(ctx.db)).toEqual([config]);
    const preserved = await update({ headers: [{ name: "AUTHORIZATION" }], expectedRevision: 1, captureContent: true });
    expect(preserved.data).toMatchObject({ revision: 2, captureContent: true });
    expect((await loadObservabilityConfig(ctx.db, accountId))?.headers.authorization).toBe(HEADER_VALUE);
    safe(await get());
    const overV1 = await v1(ctx.app, pawel, "GET", "/v1/organization/observability");
    expect(overV1.body).toEqual(preserved.data);
    safe(overV1);
    const disabled = await mutation("disable", { expectedRevision: 2 });
    expect(disabled.data).toMatchObject({ enabled: false, headerNames: [], captureContent: false, revision: 3 });
    expect(await loadObservabilityConfig(ctx.db, accountId)).toBeNull();
    expect((await ctx.db.select().from(schema.observabilitySettings))[0]?.encryptedHeaders).toBeNull();
    safe(await ctx.db.select().from(schema.operations));
    expect(changed.mock.calls).toEqual([[accountId], [accountId], [accountId]]);
  });

  it("revision-checks mutations and replays identical requests without duplicating effects", async () => {
    const idempotencyKey = key();
    const first = await update({ idempotencyKey });
    expect((await update({ idempotencyKey })).data).toEqual(first.data);
    expect((await update({ idempotencyKey, captureContent: true })).code).toBe("UNPROCESSABLE_CONTENT");
    expect((await update()).code).toBe("PRECONDITION_FAILED");
    expect((await mutation("disable", { expectedRevision: 0 })).code).toBe("PRECONDITION_FAILED");
    expect((await mutation("test", { expectedRevision: 0 })).code).toBe("PRECONDITION_FAILED");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("notifies only after commit and keeps a committed operation successful when notification fails", async () => {
    const original = observabilityOps.observabilityUpdate.afterCommit;
    let observed: ObservabilityConfig | null | undefined;
    let notifications = 0;
    observabilityOps.observabilityUpdate.afterCommit = async ({ db, accountId: changedAccountId }) => {
      notifications++;
      observed = await loadObservabilityConfig(db, changedAccountId);
      throw new Error(HEADER_VALUE);
    };
    try {
      const idempotencyKey = key();
      const saved = await update({ idempotencyKey });
      expect(saved.status, saved.message).toBe(200);
      expect(observed).toMatchObject({ accountId, endpoint: ENDPOINT, revision: 1 });
      safe(saved);
      expect((await get()).data).toMatchObject({ enabled: true, revision: 1 });
      expect((await update({ idempotencyKey })).data).toEqual(saved.data);
      expect((await update()).code).toBe("PRECONDITION_FAILED");
      expect(notifications).toBe(1);
    } finally {
      observabilityOps.observabilityUpdate.afterCommit = original;
    }
  });

  it("allows owners and admins only, including when replaying a result after permission is revoked", async () => {
    for (const role of ["member", "billing", "viewer"] as const) {
      await ctx.db
        .update(schema.accountMembers)
        .set({ role })
        .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, sarahId)));
      expect((await get(sarah)).code, role).toBe("NOT_FOUND");
      expect((await update({}, sarah)).code, role).toBe("NOT_FOUND");
      expect((await mutation("disable", {}, sarah)).code, role).toBe("NOT_FOUND");
      expect((await mutation("test", {}, sarah)).code, role).toBe("NOT_FOUND");
    }
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "admin" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, sarahId)));
    expect((await get(sarah)).status).toBe(200);
    const idempotencyKey = key();
    expect((await update({ idempotencyKey }, sarah)).status).toBe(200);
    expect((await get(olga)).data).toMatchObject({ enabled: false, endpoint: null, headerNames: [] });
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "member" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, sarahId)));
    expect((await update({ idempotencyKey }, sarah)).code).toBe("NOT_FOUND");
  });

  it("tests saved configuration once, reports status and keeps reflected credentials out of failures", async () => {
    expect((await mutation("test", { expectedRevision: 0 })).code).toBe("BAD_REQUEST");
    await update();
    const idempotencyKey = key();
    const delivered = await mutation("test", { idempotencyKey });
    expect(delivered.data).toMatchObject({ delivered: true, error: null });
    expect(delivered.data.durationMs).toBeGreaterThanOrEqual(0);
    expect((await mutation("test", { idempotencyKey })).data).toEqual(delivered.data);
    expect(sender).toHaveBeenCalledTimes(1);
    expect(sender.mock.calls[0]?.[0]).toMatchObject({ endpoint: ENDPOINT, headers: { authorization: HEADER_VALUE } });
    expect((await get()).data.status).toMatchObject({ spanCount: 1, lastError: null });
    sender.mockResolvedValueOnce({ delivered: false, durationMs: 1, error: `Rejected token ${HEADER_VALUE}` });
    const failure = await mutation("test");
    expect(failure.data).toMatchObject({ delivered: false, error: observabilityExportError });
    safe(failure);
    expect((await get()).data.status).toMatchObject({ spanCount: 1, lastError: observabilityExportError });
    sender.mockRejectedValueOnce(new Error(HEADER_VALUE));
    safe(await mutation("test"));
    safe(await ctx.db.select().from(schema.operations));
  });

  it("ignores stale exporter status updates and refuses unsafe endpoints and invalid header changes", async () => {
    const privateEndpoint = await update({ endpoint: "https://169.254.169.254/v1/traces" });
    expect(privateEndpoint.code).toBe("BAD_REQUEST");
    expect((await update({ headers: [{ name: "authorization" }] })).code).toBe("BAD_REQUEST");
    expect((await update({ headers: [{ name: "Host", value: "metadata.internal" }] })).code).toBe("BAD_REQUEST");
    expect(
      (
        await update({
          headers: [
            { name: "Authorization", value: HEADER_VALUE },
            { name: "AUTHORIZATION", value: HEADER_VALUE },
          ],
        })
      ).code,
    ).toBe("BAD_REQUEST");
    await update();
    await update({ expectedRevision: 1, headers: [] });
    await recordObservabilityExport(ctx.db, accountId, { revision: 1, spanCount: 500, error: HEADER_VALUE });
    expect((await get()).data.status).toEqual({ lastExportAt: null, spanCount: 0, lastError: null });
    await recordObservabilityExport(ctx.db, accountId, { revision: 2, spanCount: 4 });
    expect((await get()).data.status).toMatchObject({ spanCount: 4, lastError: null });
    expect((await loadObservabilityConfig(ctx.db, accountId))?.headers).toEqual({});
  });
  it("requires fresh header values when an admin retargets the collector origin", async () => {
    await update();
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "admin" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, sarahId)));
    const patch = { endpoint: "https://8.8.8.8/v1/traces", headers: [{ name: "Authorization" }], expectedRevision: 1 };
    const moved = await update(patch, sarah);
    expect(moved.code).toBe("BAD_REQUEST");
    expect(moved.message).toBe("Re-enter header values for the new endpoint");
    expect((await loadObservabilityConfig(ctx.db, accountId))?.endpoint).toBe(ENDPOINT);
    expect((await mutation("test", {}, sarah)).status).toBe(200);
    expect(sender.mock.calls.at(-1)?.[0]).toMatchObject({
      endpoint: ENDPOINT,
      headers: { authorization: HEADER_VALUE },
    });
    expect(
      (await update({ ...patch, headers: [{ name: "Authorization", value: "new-origin-secret" }] }, sarah)).status,
    ).toBe(200);
    expect((await mutation("test", { expectedRevision: 2 }, sarah)).status).toBe(200);
    expect(sender.mock.calls.at(-1)?.[0]).toMatchObject({
      endpoint: patch.endpoint,
      headers: { authorization: "new-origin-secret" },
    });
  });

  it("limits test sends to five per minute for the entire organization", async () => {
    await update();
    for (let n = 0; n < 5; n++) expect((await mutation("test")).status).toBe(200);
    expect((await mutation("test", {}, sarah)).code).toBe("BAD_REQUEST");
    expect(sender).toHaveBeenCalledTimes(5);
  });

  it("refuses private organization collectors despite the operator opt-in", async () => {
    vi.stubEnv("OTEL_ALLOW_PRIVATE_ENDPOINTS", "1");
    try {
      expect((await update({ endpoint: "https://10.0.0.1/v1/traces" })).code).toBe("BAD_REQUEST");
      expect((await update({ endpoint: "http://127.0.0.1:4318/v1/traces" })).code).toBe("BAD_REQUEST");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
