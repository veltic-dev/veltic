import { schema } from "@veltic/db";
import type { AppSetup, Repository } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";
import { publishCommit } from "../../../packages/gitsvc/src/hosted.ts";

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

const process = (command: string, port = 12000) => ({
  name: "web",
  command,
  cwd: "apps/web",
  port,
  readinessPath: "/health",
});
const save = (session: Session, repoId: string, input: Record<string, unknown>) =>
  trpc(ctx.app, session, "mutation", "repos.saveStartupCommands", { repoId, idempotencyKey: key(), ...input });
async function setup(session: Session, repoId: string) {
  const result = await trpc(ctx.app, session, "query", "repos.appSetup", { repoId });
  expect(result.code, result.message).toBeUndefined();
  return result.data as AppSetup;
}
async function repository() {
  const result = await trpc(ctx.app, pawel, "mutation", "repos.create", {
    projectId: ids.lumen,
    source: "new",
    name: `setup-${key().slice(-12)}`,
    idempotencyKey: key(),
  });
  expect(result.code, result.message).toBeUndefined();
  return result.data as Repository;
}

describe("saved repository app setup", () => {
  it("returns repository configuration names and locations, excluding only the caller's effective secrets", async () => {
    const repo = await repository();
    const [stored] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, repo.id));
    await publishCommit(
      stored!,
      {
        ".env.example":
          "DETECTED_SETUP_KEY=template-only-value\nNEXT_PUBLIC_SETUP_URL=\n# Optional feature\nOPTIONAL_SETUP_KEY=",
        "server.ts":
          "const key = process.env.DETECTED_SETUP_KEY; const publicUrl = process.env.NEXT_PUBLIC_SETUP_URL; const optional = process.env.OPTIONAL_SETUP_KEY ?? 'disabled';",
        "wrangler.toml": '[[d1_databases]]\nbinding = "DB"\ndatabase_name = "local"',
      },
      {},
    );
    const detected = await setup(pawel, repo.id);
    expect(detected.configuration?.secrets.map(({ name, required }) => [name, required])).toEqual([
      ["DETECTED_SETUP_KEY", true],
      ["NEXT_PUBLIC_SETUP_URL", true],
      ["OPTIONAL_SETUP_KEY", false],
    ]);
    expect(detected.configuration?.secrets[0]?.foundIn).toContainEqual({
      path: ".env.example",
      line: 1,
      kind: "env-template",
    });
    expect(detected.configuration?.secrets[1]).toMatchObject({
      mode: "app",
      hosts: [],
      reason: "Built into the browser app.",
    });
    expect(detected.configuration?.bindings[0]).toMatchObject({ name: "DB", type: "D1" });
    expect(JSON.stringify(detected.configuration)).not.toContain("template-only-value");
    const value = `detected-secret-${key()}`;
    const saved = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
      scope: "personal",
      projectId: ids.lumen,
      name: "DETECTED_SETUP_KEY",
      value,
      mode: "app",
      hosts: [],
      idempotencyKey: key(),
    });
    expect(saved.status, saved.message).toBe(200);
    const owner = await setup(pawel, repo.id);
    const teammate = await setup(sarah, repo.id);
    expect(owner.configuration?.secrets.map(({ name }) => name)).not.toContain("DETECTED_SETUP_KEY");
    expect(teammate.configuration?.secrets.map(({ name }) => name)).toContain("DETECTED_SETUP_KEY");
    expect(JSON.stringify([owner, teammate])).not.toContain(value);
  });

  it("rejects known secret values in private and shared command fields without partial writes", async () => {
    const repo = await repository();
    const value = `setup-private-${key()}`;
    const known = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
      scope: "personal",
      projectId: ids.lumen,
      name: "APP_SETUP_PRIVATE_KEY",
      value,
      mode: "app",
      hosts: [],
      idempotencyKey: key(),
    });
    expect(known.status, known.message).toBe(200);
    const cases = [
      { installCommand: `APP_KEY=${value} pnpm install` },
      { processes: [process(`APP_KEY=${value} pnpm dev`)] },
      { processes: [{ ...process("pnpm dev"), readinessPath: `/health?key=${value}` }] },
      { checks: [`APP_KEY=${value} pnpm test`] },
      { web: `APP_KEY=${value} pnpm dev`, processes: [process("pnpm dev")] },
      { api: `APP_KEY=${value} pnpm api` },
      { requiredChecks: [`APP_KEY=${value} pnpm test`] },
    ];
    for (const shareWithProject of [false, true])
      for (const commands of cases) {
        const result = await save(pawel, repo.id, {
          expectedRevision: 0,
          expectedRepositoryRevision: repo.revision,
          shareWithProject,
          ...commands,
        });
        expect(result.code, result.message).toBe("BAD_REQUEST");
        expect(result.message).toContain("Read them from environment variables");
        expect(JSON.stringify(result)).not.toContain(value);
      }
    expect(await ctx.db.select().from(schema.appSetups).where(eq(schema.appSetups.repositoryId, repo.id))).toEqual([]);
    const [stored] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, repo.id));
    expect(stored!.revision).toBe(repo.revision);
    expect(JSON.stringify(stored!.settings)).not.toContain(value);
    const reference = await save(pawel, repo.id, {
      expectedRevision: 0,
      processes: [process('APP_KEY="$APP_SETUP_PRIVATE_KEY" pnpm dev')],
    });
    expect(reference.status, reference.message).toBe(200);
  });

  it("guards shadowed and short secrets while keeping another member's personal values out of scope", async () => {
    const repo = await repository();
    const inherited = `setup-inherited-${key()}`;
    const other = `setup-other-owner-${key()}`;
    for (const [session, input] of [
      [pawel, { scope: "project", name: "APP_SETUP_SHADOWED_KEY", value: inherited }],
      [pawel, { scope: "personal", name: "APP_SETUP_SHADOWED_KEY", value: `override-${key()}` }],
      [pawel, { scope: "personal", name: "APP_SETUP_SHORT_KEY", value: "xy!7" }],
      [sarah, { scope: "personal", name: "APP_SETUP_OTHER_OWNER_KEY", value: other }],
    ] as const) {
      const result = await trpc(ctx.app, session, "mutation", "secrets.set", {
        ...input,
        projectId: ids.lumen,
        mode: "app",
        hosts: [],
        idempotencyKey: key(),
      });
      expect(result.status, result.message).toBe(200);
    }
    for (const value of [inherited, "xy!7"])
      expect(
        (await save(pawel, repo.id, { expectedRevision: 0, installCommand: `APP_KEY='${value}' pnpm install` })).code,
      ).toBe("BAD_REQUEST");
    const unrelated = await save(pawel, repo.id, {
      expectedRevision: 0,
      checks: [`echo '${other}'`],
    });
    expect(unrelated.status, unrelated.message).toBe(200);
  });

  it("keeps an owner's commands private until explicitly shared with the project", async () => {
    const repo = await repository();
    const result = await save(pawel, repo.id, {
      expectedRevision: 0,
      installCommand: "pnpm install --frozen-lockfile",
      processes: [process("pnpm dev:private")],
      checks: ["pnpm typecheck", "pnpm lint", "pnpm test"],
      envFile: ".env.local",
      installTimeoutSeconds: 900,
      checkTimeoutSeconds: 600,
    });
    expect(result.code, result.message).toBeUndefined();
    expect(await setup(pawel, repo.id)).toMatchObject({
      source: "private",
      shared: false,
      processes: [process("pnpm dev:private")],
      installCommand: "pnpm install --frozen-lockfile",
      checks: ["pnpm typecheck", "pnpm lint", "pnpm test"],
    });
    const teammate = await setup(sarah, repo.id);
    expect(teammate.revision).toBe(0);
    expect(JSON.stringify(teammate)).not.toContain("pnpm dev:private");
    const published = await trpc(ctx.app, sarah, "query", "repos.get", { repoId: repo.id });
    expect(JSON.stringify(published.data)).not.toContain("pnpm dev:private");
  });

  it("uses the project default until the caller saves their own setup", async () => {
    const repo = await repository();
    const shared = await save(pawel, repo.id, {
      expectedRevision: 0,
      expectedRepositoryRevision: repo.revision,
      shareWithProject: true,
      installCommand: "pnpm install",
      processes: [process("pnpm dev:shared")],
      checks: ["pnpm test"],
    });
    expect(shared.code, shared.message).toBeUndefined();
    expect(await setup(sarah, repo.id)).toMatchObject({
      source: "project",
      shared: true,
      revision: 0,
      processes: [process("pnpm dev:shared")],
      checks: ["pnpm test"],
    });
    const privateSaved = await save(sarah, repo.id, {
      expectedRevision: 0,
      processes: [process("pnpm dev:sarah", 12001)],
    });
    expect(privateSaved.code, privateSaved.message).toBeUndefined();
    expect(await setup(sarah, repo.id)).toMatchObject({
      source: "private",
      shared: true,
      processes: [process("pnpm dev:sarah", 12001)],
      checks: ["pnpm test"],
    });
    const current = await setup(pawel, repo.id);
    expect(
      (
        await save(pawel, repo.id, {
          expectedRevision: current.revision,
          expectedRepositoryRevision: current.repositoryRevision,
          shareWithProject: true,
          processes: [process("pnpm dev:shared-v2")],
        })
      ).code,
    ).toBeUndefined();
    expect((await setup(sarah, repo.id)).processes).toEqual([process("pnpm dev:sarah", 12001)]);
    expect((await setup(pawel, repo.id)).processes).toEqual([process("pnpm dev:shared-v2")]);
  });

  it("stores only setup fields when publishing a project default", async () => {
    const repo = await repository();
    const result = await save(pawel, repo.id, {
      expectedRevision: 0,
      expectedRepositoryRevision: repo.revision,
      shareWithProject: true,
      processes: [{ ...process("pnpm dev"), env: { SAMPLE_API_KEY: "must-not-publish" } }],
      env: { SAMPLE_API_KEY: "must-not-publish" },
      secrets: { SAMPLE_API_KEY: "must-not-publish" },
    });
    expect(result.code, result.message).toBeUndefined();
    const [stored] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, repo.id));
    expect(JSON.stringify(stored!.settings)).not.toContain("must-not-publish");
    expect(stored!.settings).toMatchObject({
      sharedAppSetup: { processes: [process("pnpm dev")], envFile: ".env.local" },
    });
    const privateRows = await ctx.db.select().from(schema.appSetups).where(eq(schema.appSetups.repositoryId, repo.id));
    expect(JSON.stringify(privateRows)).not.toContain("must-not-publish");
  });

  it("replays a confirmed save without creating another private or project revision", async () => {
    const repo = await repository();
    const input = {
      repoId: repo.id,
      expectedRevision: 0,
      expectedRepositoryRevision: repo.revision,
      shareWithProject: true,
      processes: [process("pnpm dev")],
      idempotencyKey: key(),
    };
    const first = await trpc(ctx.app, pawel, "mutation", "repos.saveStartupCommands", input);
    expect(first.code, first.message).toBeUndefined();
    const replay = await trpc(ctx.app, pawel, "mutation", "repos.saveStartupCommands", input);
    expect(replay.code, replay.message).toBeUndefined();
    expect(replay.data).toEqual(first.data);
    expect(await setup(pawel, repo.id)).toMatchObject({ revision: 1, repositoryRevision: repo.revision + 1 });
    expect(await ctx.db.select().from(schema.appSetups).where(eq(schema.appSetups.repositoryId, repo.id))).toHaveLength(
      1,
    );
  });

  it("lets project Admins choose required checks while Members can edit only their setup", async () => {
    const repo = await repository();
    expect(await setup(pawel, repo.id)).toMatchObject({ requiredChecks: null, canManageRequiredChecks: true });
    expect(await setup(sarah, repo.id)).toMatchObject({ requiredChecks: null, canManageRequiredChecks: false });
    const denied = await save(sarah, repo.id, {
      expectedRevision: 0,
      expectedRepositoryRevision: repo.revision,
      requiredChecks: ["pnpm typecheck"],
      processes: [process("pnpm dev:denied")],
    });
    expect(denied.code).toBe("NOT_FOUND");
    expect((await setup(sarah, repo.id)).revision).toBe(0);
    const approved = await save(pawel, repo.id, {
      expectedRevision: 0,
      expectedRepositoryRevision: repo.revision,
      requiredChecks: ["pnpm typecheck"],
    });
    expect(approved.code, approved.message).toBeUndefined();
    expect((await setup(sarah, repo.id)).requiredChecks).toEqual(["pnpm typecheck"]);
    const current = await setup(pawel, repo.id);
    const restored = await save(pawel, repo.id, {
      expectedRevision: current.revision,
      expectedRepositoryRevision: current.repositoryRevision,
      requiredChecks: null,
    });
    expect(restored.code, restored.message).toBeUndefined();
    expect((await setup(sarah, repo.id)).requiredChecks).toBeNull();
  });

  it("serializes simultaneous private saves and rejects stale project defaults without partial writes", async () => {
    const repo = await repository();
    const results = await Promise.all(
      ["first", "second"].map((name) =>
        save(pawel, repo.id, {
          expectedRevision: 0,
          processes: [process(`pnpm dev:${name}`)],
        }),
      ),
    );
    expect(results.map((result) => result.code ?? "ok").sort()).toEqual(["PRECONDITION_FAILED", "ok"]);
    const before = await setup(pawel, repo.id);
    expect(before.revision).toBe(1);
    expect(
      (
        await save(pawel, repo.id, {
          expectedRevision: before.revision,
          expectedRepositoryRevision: repo.revision,
          shareWithProject: true,
        })
      ).code,
    ).toBeUndefined();
    const shared = await setup(pawel, repo.id);
    expect(
      (
        await save(pawel, repo.id, {
          expectedRevision: shared.revision,
          expectedRepositoryRevision: repo.revision,
          shareWithProject: false,
          processes: [process("pnpm dev:stale")],
        })
      ).code,
    ).toBe("PRECONDITION_FAILED");
    expect(await setup(pawel, repo.id)).toEqual(shared);
  });

  it("requires project membership on direct setup reads and writes across both transports", async () => {
    const repo = await repository();
    for (const [session, repoId] of [
      [sarah, ids.ferrymanRepo],
      [olga, repo.id],
    ] as const) {
      expect((await trpc(ctx.app, session, "query", "repos.appSetup", { repoId })).code).toBe("NOT_FOUND");
      expect((await save(session, repoId, { expectedRevision: 0, processes: [process("pnpm dev")] })).code).toBe(
        "NOT_FOUND",
      );
      expect((await v1(ctx.app, session, "GET", `/v1/repositories/${repoId}/app-setup`)).status).toBe(404);
      expect(
        (
          await v1(ctx.app, session, "POST", `/v1/repositories/${repoId}/app-setup/commands`, {
            headers: { "if-match": "0", "idempotency-key": key() },
            body: { processes: [process("pnpm dev")] },
          })
        ).status,
      ).toBe(404);
    }
    expect((await v1(ctx.app, null, "GET", `/v1/repositories/${repo.id}/app-setup`)).status).toBe(401);
  });

  it("rejects setup paths escaping the repository and conflicting process ports", async () => {
    const repo = await repository();
    for (const input of [
      { envFile: "../.env.local" },
      { processes: [{ ...process("pnpm dev"), cwd: "../other-repo" }] },
      { processes: [process("pnpm dev"), { ...process("pnpm api"), name: "api" }] },
      { processes: [{ ...process("pnpm dev"), port: 0 }] },
    ])
      expect((await save(pawel, repo.id, { expectedRevision: 0, ...input })).code).toBe("BAD_REQUEST");
    expect((await setup(pawel, repo.id)).revision).toBe(0);
  });
});
