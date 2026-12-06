import { schema } from "@veltic/db";
import { recordSpend } from "@veltic/agents";
import { DEFAULT_MODEL_BACKUP, FIREWORKS_BACKUP_MODELS, type OrganizationSettings } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";
import { loadIds } from "./fixtures/index.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let owner: Session, member: Session, foreign: Session;
beforeAll(async () => {
  ctx = await startApp();
  [owner, member, foreign] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
});
afterAll(() => ctx?.stop());

const settings = async (session: Session) =>
  (await trpc(ctx.app, session, "query", "settings.orgSettings", {})).data as OrganizationSettings;
const save = (session: Session, input: object) =>
  trpc(ctx.app, session, "mutation", "settings.updateOrgSettings", input);

describe("organization model backup", () => {
  it("defaults off and lets only the owner opt into a supported model, idempotently", async () => {
    const initial = await settings(owner);
    expect(initial.modelBackup).toEqual(DEFAULT_MODEL_BACKUP);
    const input = {
      patch: { modelBackup: { enabled: true, model: FIREWORKS_BACKUP_MODELS[1]!.id } },
      expectedRevision: initial.revision,
      idempotencyKey: key(),
    };
    expect((await save(member, input)).code).toBe("NOT_FOUND");
    expect((await save(owner, input)).data).toMatchObject({
      modelBackup: input.patch.modelBackup,
      revision: initial.revision + 1,
    });
    expect((await save(owner, input)).data).toMatchObject({ revision: initial.revision + 1 });
    expect((await save(owner, { ...input, idempotencyKey: key() })).code).toBe("PRECONDITION_FAILED");
    expect((await settings(member)).modelBackup).toEqual(input.patch.modelBackup);
    expect((await settings(foreign)).modelBackup).toEqual(DEFAULT_MODEL_BACKUP);
  });

  it("refuses unsupported or policy-blocked backups and lets the owner turn it off", async () => {
    const current = await settings(owner);
    const patch = (value: object) =>
      save(owner, {
        patch: value,
        expectedRevision: current.revision,
        idempotencyKey: key(),
      });
    expect((await patch({ modelBackup: { enabled: true, model: "Unserved model" } })).code).toBe("BAD_REQUEST");
    expect(
      (
        await patch({
          models: { kindsOff: [], labsOff: ["zai"] },
          modelBackup: { enabled: true, model: "GLM-5.3 Flash" },
        })
      ).code,
    ).toBe("BAD_REQUEST");
    const disabled = await patch({ modelBackup: { enabled: false, model: "GLM-5.3 Flash" } });
    expect(disabled.data).toMatchObject({ modelBackup: DEFAULT_MODEL_BACKUP });
  });

  it("does not let an organization admin authorize a model switch", async () => {
    const current = await settings(owner);
    const sarah = current.members.find((entry) => entry.email === "sarah@example.com")!;
    await ctx.db.update(schema.accountMembers).set({ role: "admin" }).where(eq(schema.accountMembers.userId, sarah.id));
    const result = await save(member, {
      patch: { modelBackup: { enabled: true, model: "GLM-5.3 Flash" } },
      expectedRevision: current.revision,
      idempotencyKey: key(),
    });
    expect(result.code).toBe("NOT_FOUND");
    expect((await settings(owner)).modelBackup.enabled).toBe(false);
  });

  it("keeps serving-deployment usage private even from a project member and organization admin", async () => {
    const ids = await loadIds(ctx.app, owner, member);
    await recordSpend(ctx.db, ids.pawelLumen, {
      input: 100,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      costUsd: 0.00004,
      served: "DeepSeek V4.1 Flash",
      deployment: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
    });
    const own = await trpc(ctx.app, owner, "query", "agents.events", { workspaceId: ids.pawelLumen });
    expect(JSON.stringify(own.data)).toContain("deepseek-v4p1-flash-1017");
    for (const session of [member, foreign, null]) {
      const response = await trpc(ctx.app, session, "query", "agents.events", { workspaceId: ids.pawelLumen });
      expect(response.code).toBe(session ? "NOT_FOUND" : "UNAUTHORIZED");
      expect(JSON.stringify(response.data ?? null)).not.toContain("deepseek-v4p1-flash-1017");
    }
  });
});
