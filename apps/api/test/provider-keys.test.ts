import { availableProviderKeys, decryptSecret, resolveProviderKey, resolveSecrets, schema } from "@veltic/db";
import type { ProviderKey } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let pawelId: string, sarahId: string, accountId: string;
let ids: Awaited<ReturnType<typeof loadIds>>;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  const me = (await trpc(ctx.app, pawel, "query", "account.me", {})).data as { userId: string; accountId: string };
  pawelId = me.userId;
  accountId = me.accountId;
  sarahId = ((await trpc(ctx.app, sarah, "query", "account.me", {})).data as { userId: string }).userId;
});
afterAll(() => ctx?.stop());
const mutation = (session: Session, name: string, input: object) =>
  trpc(ctx.app, session, "mutation", name, { ...input, idempotencyKey: key() });
const list = (session: Session) => trpc(ctx.app, session, "query", "settings.providerKeys", {});
const reference = async (session: Session, provider: string, scope: "personal" | "organization" = "personal") => {
  const view = (await list(session)).data as { personal: ProviderKey[]; organization: ProviderKey[] };
  const row = view[scope].find((item) => item.provider === provider)!;
  return { expectedKeyId: row.id, expectedRevision: row.revision };
};

describe("write-only model provider keys", () => {
  it("blocks Start agent without the owner's Anthropic key before creating a workspace", async () => {
    const input = {
      projectId: ids.ferryman,
      repoIds: [ids.ferrymanRepo],
      name: "Missing Anthropic key",
      prompt: "Build a useful screen",
      source: "anthropic",
      model: "Claude Sonnet 5.5",
      limit: 10,
    };
    const before = await ctx.db
      .select({ id: schema.agentWorkspaces.id })
      .from(schema.agentWorkspaces)
      .where(and(eq(schema.agentWorkspaces.accountId, accountId), eq(schema.agentWorkspaces.ownerUserId, pawelId)));
    const refused = await mutation(pawel, "agents.start", input);
    expect(refused).toMatchObject({ code: "BAD_REQUEST", message: "Add your Anthropic key in Personal → API keys" });
    const after = await ctx.db
      .select({ id: schema.agentWorkspaces.id })
      .from(schema.agentWorkspaces)
      .where(and(eq(schema.agentWorkspaces.accountId, accountId), eq(schema.agentWorkspaces.ownerUserId, pawelId)));
    expect(after).toEqual(before);
  });

  it("encrypts every provider, returns only last4 and keeps keys out of preferences, ledger and sandbox delivery", async () => {
    for (const provider of ["anthropic", "openai", "google", "openrouter", "fireworks"] as const) {
      const value = `fake-${provider}-private-1234`;
      const input = { provider, key: value, expectedRevision: 0, idempotencyKey: key() };
      const saved = await trpc(ctx.app, pawel, "mutation", "settings.saveProviderKey", input);
      expect(saved.data).toMatchObject({
        provider,
        scope: "personal",
        keyHint: "•••• 1234",
        enabled: true,
        checkStatus: "unchecked",
        revision: 1,
      });
      expect((await trpc(ctx.app, pawel, "mutation", "settings.saveProviderKey", input)).data).toEqual(saved.data);
      const [stored] = await ctx.db
        .select()
        .from(schema.providerKeys)
        .where(
          and(
            eq(schema.providerKeys.accountId, accountId),
            eq(schema.providerKeys.ownerUserId, pawelId),
            eq(schema.providerKeys.provider, provider),
          ),
        );
      expect(stored!.ciphertext).not.toContain(value);
      expect(decryptSecret(stored!)).toBe(value);
      const prefs = (await trpc(ctx.app, pawel, "query", "account.me", {})).data;
      const ledger = await ctx.db.select().from(schema.operations).where(eq(schema.operations.accountId, accountId));
      expect(JSON.stringify([saved.data, prefs, ledger])).not.toContain(value);
    }
    const secrets = await resolveSecrets(ctx.db, { accountId, ownerUserId: pawelId, projectId: ids.lumen });
    expect(secrets.some((secret) => secret.value.includes("private-1234"))).toBe(false);
  });

  it("uses only the workspace owner's personal key and never another member's or account's key", async () => {
    const owner = await resolveProviderKey(ctx.db, { accountId, ownerUserId: pawelId, provider: "anthropic" });
    expect(owner).toEqual({ key: "fake-anthropic-private-1234", source: "personal" });
    expect(await resolveProviderKey(ctx.db, { accountId, ownerUserId: sarahId, provider: "anthropic" })).toBeNull();
    expect((await list(sarah)).data).toMatchObject({ personal: [], organization: [], availableProviders: [] });
    expect((await list(olga)).data).toMatchObject({ personal: [], organization: [], availableProviders: [] });
    const saved = await mutation(sarah, "settings.saveProviderKey", {
      provider: "anthropic",
      key: "fake-sarah-private-5678",
      expectedRevision: 0,
    });
    expect(saved.data).toMatchObject({ keyHint: "•••• 5678" });
    expect(await resolveProviderKey(ctx.db, { accountId, ownerUserId: sarahId, provider: "anthropic" })).toEqual({
      key: "fake-sarah-private-5678",
      source: "personal",
    });
    expect((await list(pawel)).data).not.toEqual(
      expect.objectContaining({
        personal: expect.arrayContaining([expect.objectContaining({ keyHint: "•••• 5678" })]),
      }),
    );
    expect(
      await resolveProviderKey(ctx.db, { accountId, ownerUserId: "not-a-member", provider: "anthropic" }),
    ).toBeNull();
  });

  it("checks fake keys deterministically, checks revisions, and never includes a key in the error", async () => {
    const checked = await mutation(pawel, "settings.checkProviderKey", {
      provider: "anthropic",
      ...(await reference(pawel, "anthropic")),
    });
    expect(checked.data).toMatchObject({ checkStatus: "ok", checkMessage: "API key works.", revision: 2 });
    expect(
      (
        await mutation(pawel, "settings.saveProviderKey", {
          provider: "anthropic",
          key: "fake-replacement-1234",
          expectedRevision: 0,
        })
      ).code,
    ).toBe("PRECONDITION_FAILED");
    const invalid = await mutation(sarah, "settings.saveProviderKey", {
      provider: "google",
      key: "invalid-fake-provider-secret",
      expectedRevision: 0,
    });
    expect(invalid.status).toBe(200);
    const rejected = await mutation(sarah, "settings.checkProviderKey", {
      provider: "google",
      ...(await reference(sarah, "google")),
    });
    expect(rejected.data).toMatchObject({
      checkStatus: "error",
      checkMessage: "The provider rejected this API key. Check the key and try again.",
    });
    expect(JSON.stringify(rejected)).not.toContain("invalid-fake-provider-secret");
  });

  it("requires Owner or Admin for organization keys and makes member use opt-in, with personal keys preferred", async () => {
    const denied = await mutation(sarah, "settings.saveProviderKey", {
      provider: "openai",
      scope: "organization",
      key: "fake-org-key-disabled",
      expectedRevision: 0,
    });
    expect(denied.code).toBe("NOT_FOUND");
    const saved = await mutation(pawel, "settings.saveProviderKey", {
      provider: "openai",
      scope: "organization",
      key: "fake-org-key-disabled",
      expectedRevision: 0,
    });
    expect(saved.data).toMatchObject({ enabled: false, revision: 1 });
    expect(await resolveProviderKey(ctx.db, { accountId, ownerUserId: sarahId, provider: "openai" })).toBeNull();
    const enabled = await mutation(pawel, "settings.saveProviderKey", {
      provider: "openai",
      scope: "organization",
      enabled: true,
      ...(await reference(pawel, "openai", "organization")),
    });
    expect(enabled.data).toMatchObject({ enabled: true, revision: 2 });
    expect(await resolveProviderKey(ctx.db, { accountId, ownerUserId: sarahId, provider: "openai" })).toEqual({
      key: "fake-org-key-disabled",
      source: "organization",
    });
    expect(await resolveProviderKey(ctx.db, { accountId, ownerUserId: pawelId, provider: "openai" })).toEqual({
      key: "fake-openai-private-1234",
      source: "personal",
    });
    expect(await availableProviderKeys(ctx.db, { accountId, ownerUserId: sarahId })).toContain("openai");
    expect((await list(sarah)).data).toMatchObject({
      organization: [],
      availableProviders: expect.arrayContaining(["openai"]),
      canManageOrganization: false,
    });
    expect(
      (
        await mutation(sarah, "settings.checkProviderKey", {
          provider: "openai",
          scope: "organization",
          ...(await reference(pawel, "openai", "organization")),
        })
      ).code,
    ).toBe("NOT_FOUND");
    expect(
      (
        await mutation(sarah, "settings.deleteProviderKey", {
          provider: "openai",
          scope: "organization",
          ...(await reference(pawel, "openai", "organization")),
        })
      ).code,
    ).toBe("NOT_FOUND");
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "admin" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, sarahId)));
    const checkInput = {
      provider: "openai",
      scope: "organization",
      ...(await reference(pawel, "openai", "organization")),
      idempotencyKey: key(),
    };
    const checked = await trpc(ctx.app, sarah, "mutation", "settings.checkProviderKey", checkInput);
    expect(checked.data).toMatchObject({ revision: 3, checkStatus: "ok" });
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "member" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, sarahId)));
    expect((await trpc(ctx.app, sarah, "mutation", "settings.checkProviderKey", checkInput)).code).toBe("NOT_FOUND");
  });

  it("uses organization keys when creating projects and setting a default, and blocks missing keys before any workspace is created", async () => {
    const input = {
      name: "Missing key project",
      prompt: "A small static site",
      preset: "explore",
      source: "openrouter",
      model: "Claude Sonnet 5.5",
    };
    const missing = await mutation(sarah, "projects.create", input);
    expect(missing).toMatchObject({ code: "BAD_REQUEST", message: "Add your OpenRouter key in Personal → API keys" });
    expect(await ctx.db.select().from(schema.projects).where(eq(schema.projects.name, input.name))).toHaveLength(0);
    const preferred = await mutation(sarah, "settings.setAiDefault", { source: "openai", model: "GPT-6 Luna" });
    expect(preferred.data).toMatchObject({ prefs: { aiDefault: { source: "openai", model: "GPT-6 Luna" } } });
    const created = await mutation(sarah, "projects.create", {
      ...input,
      name: "Organization key project",
      source: "openai",
      model: "GPT-6 Luna",
    });
    expect(created.status).toBe(200);
    const workspaceId = (created.data as { workspaceId: string }).workspaceId;
    const settings = await trpc(ctx.app, sarah, "query", "settings.agentSettings", { workspaceId });
    expect(settings.data).toMatchObject({ source: "openai", model: "GPT-6 Luna" });
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, workspaceId));
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ body: { ...(workspace!.body as object), aiSource: "openrouter" } })
      .where(eq(schema.agentWorkspaces.id, workspaceId));
    const changed = await mutation(sarah, "settings.updateAgentSettings", {
      workspaceId,
      patch: { model: "Claude Sonnet 5.5" },
      expectedRevision: workspace!.revision,
    });
    expect(changed).toMatchObject({ code: "BAD_REQUEST", message: "Add your OpenRouter key in Personal → API keys" });
  });

  it("refuses competing creates and legacy writes without a key revision", async () => {
    const results = await Promise.all([
      mutation(olga, "settings.saveProviderKey", {
        provider: "google",
        key: "fake-first-create-1234",
        expectedRevision: 0,
      }),
      mutation(olga, "settings.saveProviderKey", {
        provider: "google",
        key: "fake-other-create-5678",
        expectedRevision: 0,
      }),
    ]);
    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(results.filter((result) => result.code === "PRECONDITION_FAILED")).toHaveLength(1);
    const row = results.find((result) => result.status === 200)!.data as ProviderKey;
    expect(row).toMatchObject({ id: expect.any(String), revision: 1 });
    const legacySave = await mutation(olga, "settings.connectAi", {
      source: "google",
      key: "fake-legacy-overwrite-9999",
    });
    expect(legacySave).toMatchObject({ code: "BAD_REQUEST", message: "Manage this key in Personal → API keys" });
    const legacyDelete = await mutation(olga, "settings.setAiConnection", { source: "google", status: "disconnected" });
    expect(legacyDelete).toMatchObject({ code: "BAD_REQUEST", message: "Manage this key in Personal → API keys" });
  });

  it("refuses stale key identities after deletion and recreation at the same revision", async () => {
    const old = await reference(olga, "google");
    const removed = await mutation(olga, "settings.deleteProviderKey", { provider: "google", ...old });
    expect(removed.status).toBe(200);
    const recreated = await mutation(olga, "settings.saveProviderKey", {
      provider: "google",
      key: "fake-recreated-key-0000",
      expectedRevision: 0,
    });
    const current = recreated.data as ProviderKey;
    expect(current.revision).toBe(old.expectedRevision);
    expect(current.id).not.toBe(old.expectedKeyId);
    for (const operation of ["saveProviderKey", "checkProviderKey", "deleteProviderKey"]) {
      const stale = await mutation(olga, `settings.${operation}`, {
        provider: "google",
        ...old,
        ...(operation === "saveProviderKey" ? { key: "fake-stale-replacement-9999" } : {}),
      });
      expect(stale.code, operation).toBe("PRECONDITION_FAILED");
    }
    expect(await reference(olga, "google")).toEqual({ expectedKeyId: current.id, expectedRevision: current.revision });
    const keylessUpdate = await mutation(olga, "settings.saveProviderKey", {
      provider: "google",
      key: "fake-keyless-replacement-9999",
      expectedRevision: current.revision,
    });
    expect(keylessUpdate.code).toBe("PRECONDITION_FAILED");
  });

  it("removes a key under revision and immediately removes the owner's ability to use it", async () => {
    const removed = await mutation(pawel, "settings.deleteProviderKey", {
      provider: "anthropic",
      ...(await reference(pawel, "anthropic")),
    });
    expect(removed.data).toMatchObject({ provider: "anthropic" });
    expect(await resolveProviderKey(ctx.db, { accountId, ownerUserId: pawelId, provider: "anthropic" })).toBeNull();
    const metadata = (await list(pawel)).data as { personal: ProviderKey[] };
    expect(metadata.personal.some((row) => row.provider === "anthropic")).toBe(false);
  });
});
