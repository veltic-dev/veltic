import { runDueJobs, schema } from "@veltic/db";
import type { Prefs, UsageSummary, Workspace } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { settingsJobs } from "../src/domains/settings.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

const query = async <T>(session: Session, name: string, input: object = {}) => {
  const result = await trpc(ctx.app, session, "query", name, input);
  expect(result.code, result.message).toBeUndefined();
  return result.data as T;
};
const mutate = (session: Session, name: string, input: object) =>
  trpc(ctx.app, session, "mutation", name, { ...input, idempotencyKey: key() });
const prefs = async (session: Session) => (await query<{ prefs: Prefs }>(session, "account.me")).prefs;
async function mode<T>(value: "mock" | "live", action: () => Promise<T>) {
  const before = process.env.MODEL_MODE;
  process.env.MODEL_MODE = value;
  try {
    return await action();
  } finally {
    if (before === undefined) delete process.env.MODEL_MODE;
    else process.env.MODEL_MODE = before;
  }
}

describe("subscription connection mode", () => {
  it("explains real workspace sign-in without recording a simulated live connection", async () => {
    const before = await prefs(sarah);
    const existingJobs = await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "settings.aiConnect"));
    await mode("live", async () => {
      const refused = await mutate(sarah, "settings.connectAi", { source: "codex" });
      expect(refused.code).toBe("BAD_REQUEST");
      expect(refused.message).toContain("Sign in to Codex when you first run an agent in a workspace");
      expect((await prefs(sarah)).aiConnections).toEqual(before.aiConnections);
      expect(await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "settings.aiConnect"))).toHaveLength(
        existingJobs.length,
      );
      const providerKey = await mutate(sarah, "settings.connectAi", {
        source: "openai",
        key: "fake-provider-key-live-storage",
      });
      expect(providerKey.code, providerKey.message).toBeUndefined();
      expect((await prefs(sarah)).aiConnections).toMatchObject({
        openai: { status: "connected", keyHint: "•••• rage" },
      });
      expect(JSON.stringify(providerKey.data)).not.toContain("fake-provider-key-live-storage");
    });
  });

  it("cannot complete a queued mock connection or simulate reconnecting while live", async () => {
    const pending = await mode("mock", () => mutate(sarah, "settings.connectAi", { source: "codex" }));
    expect(pending.code, pending.message).toBeUndefined();
    expect((await prefs(sarah)).aiConnections).toMatchObject({ codex: { status: "pending" } });
    const [job] = await ctx.db
      .select()
      .from(schema.jobs)
      .where(
        and(
          eq(schema.jobs.kind, "settings.aiConnect"),
          eq(
            schema.jobs.accountId,
            (await ctx.db.select().from(schema.userPrefs).where(eq(schema.userPrefs.userId, "user_sarah")))[0]!
              .accountId,
          ),
        ),
      );
    expect(job).toBeDefined();
    await mode("live", async () => {
      await settingsJobs["settings.aiConnect"]!(ctx.db, {
        accountId: job!.accountId,
        payload: job!.payload as Record<string, unknown>,
      });
      expect((await prefs(sarah)).aiConnections).toMatchObject({ codex: { status: "pending" } });
      const refused = await mutate(sarah, "settings.setAiConnection", { source: "codex", status: "connected" });
      expect(refused.code).toBe("BAD_REQUEST");
      expect((await prefs(sarah)).aiConnections).toMatchObject({ codex: { status: "pending" } });
    });
    await mode("mock", () => runDueJobs(ctx.db, settingsJobs, new Date(Date.now() + 60_000)));
    expect((await prefs(sarah)).aiConnections).toMatchObject({ codex: { status: "connected" } });
  });
});

describe("custom agent limits", () => {
  it("persists non-preset settings and raised limits with matching server bounds", async () => {
    const before = await query<{ revision: number }>(pawel, "settings.agentSettings", { workspaceId: ids.pawelLumen });
    const saved = await mutate(pawel, "settings.updateAgentSettings", {
      workspaceId: ids.pawelLumen,
      patch: { limit: 32.75 },
      expectedRevision: before.revision,
    });
    expect(saved.code, saved.message).toBeUndefined();
    expect(saved.data.limit).toBe(32.75);
    const raised = await mutate(pawel, "agents.setLimit", {
      workspaceId: ids.pawelLumen,
      limit: 42.25,
      expectedRevision: saved.data.revision,
    });
    expect(raised.code, raised.message).toBeUndefined();
    expect((raised.data as Workspace).body.usage).toMatchObject({ limit: 42.25 });
    for (const limit of [0, -1, 1000.01]) {
      const refused = await mutate(pawel, "agents.setLimit", {
        workspaceId: ids.pawelLumen,
        limit,
        expectedRevision: raised.data.revision,
      });
      expect(refused.code).toBe("BAD_REQUEST");
    }
    expect((await query<Workspace>(pawel, "agents.get", { workspaceId: ids.pawelLumen })).body.usage).toMatchObject({
      limit: 42.25,
    });
  });
});

describe("first task from a long brief", () => {
  it("stores a short title and the entire brief as its description", async () => {
    const brief = (
      "Build an iPhone companion for managing several projects with private conversations, workspaces and native previews.\n" +
      "Keep the project context separate, reuse the existing API, and verify each workflow on the phone. ".repeat(12)
    ).trim();
    const created = await mutate(pawel, "projects.create", {
      name: "Companion regression",
      prompt: brief,
      preset: "custom",
      source: "veltic",
      model: "GPT-6 Astra",
      limit: 7.25,
    });
    expect(created.code, created.message).toBeUndefined();
    const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, created.data.taskId));
    expect(task!.title.length).toBeLessThanOrEqual(80);
    expect(task!.title).toContain("Build an iPhone companion");
    expect(task!.description).toBe(brief);
    expect(
      (await query<Workspace>(pawel, "agents.get", { workspaceId: created.data.workspaceId })).body.usage,
    ).toMatchObject({ limit: 7.25 });
  });
});

describe("Host names in private account usage", () => {
  it("resolves your device name and never resolves another developer's or account's device", async () => {
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
    const original = workspace!.body as Record<string, unknown>;
    const [otherAccount] = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(eq(schema.accountMembers.userId, "user_olga"));
    const host = async (ownerUserId: string, accountId: string, name: string) => {
      const [device] = await ctx.db
        .insert(schema.hosts)
        .values({ ownerUserId, accountId, name, os: "macos", arch: "arm64", osVersion: "15", version: "0.1" })
        .returning();
      return device!;
    };
    const own = await host("user_pawel", workspace!.accountId, "Pawel's Mac");
    const teammate = await host("user_sarah", workspace!.accountId, "Sarah's private Mac");
    const foreign = await host("user_pawel", otherAccount!.accountId, "Other organization's private Mac");
    try {
      for (const [device, expected] of [
        [own, own.name],
        [teammate, "External target unavailable"],
        [foreign, "External target unavailable"],
      ] as const) {
        await ctx.db
          .update(schema.agentWorkspaces)
          .set({ body: { ...original, computeTarget: { kind: "host", id: device.id } } })
          .where(eq(schema.agentWorkspaces.id, workspace!.id));
        const mine = await query<UsageSummary>(pawel, "repos.usage");
        expect(mine.workspaces.find((item) => item.workspaceId === workspace!.id)).toMatchObject({
          source: expected,
          external: true,
          hourly: 0,
        });
        expect(JSON.stringify(mine)).not.toContain(teammate.name);
        expect(JSON.stringify(mine)).not.toContain(foreign.name);
      }
      for (const session of [sarah, olga])
        expect(
          (await query<UsageSummary>(session, "repos.usage")).workspaces.map((item) => item.workspaceId),
        ).not.toContain(workspace!.id);
    } finally {
      await ctx.db
        .update(schema.agentWorkspaces)
        .set({ body: original })
        .where(eq(schema.agentWorkspaces.id, workspace!.id));
    }
  });
});
