import { deviceAuthContracts, contracts, setupPublicContracts } from "@veltic/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allSubscriptions, allOps } from "../src/registry.ts";
// Sign-in
import { publicAuthContracts } from "../src/registry.ts";
import { appRouter } from "../src/trpc.ts";
import { loadFixtures, loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

/* Phase 0 gate: two seeded users can't reach each other's private resources through any
   implemented transport. Foreign-user checks are generated from the registry, so a new
   operation without a fixture fails this file. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let fixtures: Record<string, Record<string, unknown>>;

const trpcPath = (name: string) => name;
const v1Url = (path: string, input: Record<string, unknown>, query = false) => {
  const url = path.replace(/:(\w+)/g, (_, k: string) => String(input[k]));
  const rest = Object.entries(input).filter(([k]) => !path.includes(`:${k}`));
  return `/v1${url}${query && rest.length ? `?${new URLSearchParams(rest.map(([k, v]): [string, string] => [k, String(v)]))}` : ""}`;
};
/* On /v1 the idempotency key and expected revision travel as headers, the rest in the body. */
const v1Body = (path: string, input: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(input).filter(
      ([k]) => !path.includes(`:${k}`) && k !== "idempotencyKey" && k !== "expectedRevision",
    ),
  );
const v1Headers = (input: Record<string, unknown>) => ({
  "idempotency-key": key(),
  ...("expectedRevision" in input ? { "if-match": String(input.expectedRevision) } : {}),
});

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  fixtures = await loadFixtures({ app: ctx.app, db: ctx.db, pawel, ids });
});
/* A fresh idempotency key per call, so one fixture can be sent more than once. */
const fixture = (name: string) => {
  const input = fixtures[name];
  return input && "idempotencyKey" in input ? { ...input, idempotencyKey: key() } : input;
};
afterAll(() => ctx?.stop());

describe("signed-out callers", () => {
  it("every operation has a fixture", () => {
    expect(allOps.map((o) => o.contract.name).filter((name) => !fixture(name))).toEqual([]);
  });

  it("get 401 from every operation on both surfaces", async () => {
    for (const { contract } of allOps) {
      const input = fixture(contract.name) ?? {};
      expect((await trpc(ctx.app, null, contract.kind, trpcPath(contract.name), input)).code, contract.name).toBe(
        "UNAUTHORIZED",
      );
      const res = await v1(ctx.app, null, contract.method, v1Url(contract.path, input, contract.kind === "query"), {
        ...(contract.kind === "mutation" ? { body: v1Body(contract.path, input), headers: v1Headers(input) } : {}),
      });
      expect(res.status, contract.name).toBe(401);
    }
  });
});

describe("membership and ownership", () => {
  it("lists only projects you are a member of", async () => {
    const names = async (s: Session) =>
      ((await trpc(ctx.app, s, "query", "projects.list", {})).data as Array<{ name: string }>).map((p) => p.name);
    expect(await names(pawel)).toEqual(["Lumen", "Ferryman", "Kava", "Aldera", "BugNest"]);
    expect(await names(sarah)).toEqual(["Lumen"]);
    expect(await names(olga)).toEqual(["Orbit"]);
  });

  it("lists only your own workspaces, even in a shared project", async () => {
    const lumen = await trpc(ctx.app, sarah, "query", "agents.listMine", { projectId: ids.lumen });
    expect((lumen.data as Array<{ id: string }>).map((w) => w.id)).toEqual([ids.sarahLumen]);
    const ferryman = await trpc(ctx.app, sarah, "query", "agents.listMine", { projectId: ids.ferryman });
    expect(ferryman.code).toBe("NOT_FOUND");
  });

  /* Pawel's resources (see test/fixtures), addressed by someone in the same account who isn't
     a member or owner (Sarah) and by someone in another account (Olga). */
  it("hides other people's private resources on tRPC and /v1, inside and across accounts", async () => {
    for (const { contract } of allOps.filter((o) => o.contract.scope !== "account")) {
      for (const [who, session] of [
        ["sarah", sarah],
        ["olga", olga],
      ] as const) {
        const input = fixture(contract.name)!;
        const viaTrpc = await trpc(ctx.app, session, contract.kind, contract.name, input);
        expect(viaTrpc.code, `${contract.name} as ${who} over tRPC`).toBe("NOT_FOUND");
        const viaV1 = await v1(
          ctx.app,
          session,
          contract.method,
          v1Url(contract.path, input, contract.kind === "query"),
          contract.kind === "mutation" ? { body: v1Body(contract.path, input), headers: v1Headers(input) } : {},
        );
        expect(viaV1.status, `${contract.name} as ${who} over /v1`).toBe(404);
      }
    }
  });

  it("never returns another developer's events, even with a valid workspace id from a shared project", async () => {
    const res = await trpc(ctx.app, sarah, "query", "agents.events", { workspaceId: ids.pawelLumen, after: 0 });
    expect(res.code).toBe("NOT_FOUND");
    expect(res.data).toBeUndefined();
  });
});

describe("mutations", () => {
  it("moves a shared task, bumps its revision and refuses a stale one on both surfaces", async () => {
    const moved = await trpc(ctx.app, sarah, "mutation", "board.moveTask", {
      taskId: ids.lum24,
      to: "doing",
      expectedRevision: 0,
      idempotencyKey: key(),
    });
    expect(moved.data).toMatchObject({ status: "doing", revision: 1 });
    const stale = await trpc(ctx.app, pawel, "mutation", "board.moveTask", {
      taskId: ids.lum24,
      to: "done",
      expectedRevision: 0,
      idempotencyKey: key(),
    });
    expect(stale.code).toBe("PRECONDITION_FAILED");
    const staleV1 = await v1(ctx.app, pawel, "POST", `/v1/tasks/${ids.lum24}/move`, {
      body: { to: "done" },
      headers: { "idempotency-key": key(), "if-match": '"0"' },
    });
    expect(staleV1.status).toBe(412);
    expect(staleV1.body.error.code).toBe("STALE_REVISION");
    const fresh = await v1(ctx.app, pawel, "POST", `/v1/tasks/${ids.lum24}/move`, {
      body: { to: "review" },
      headers: { "idempotency-key": key(), "if-match": "1" },
    });
    expect(fresh.status).toBe(200);
    expect(fresh.body).toMatchObject({ status: "review", revision: 2 });
  });

  it("replays an idempotent retry and refuses a reused key with a different payload", async () => {
    const k = key();
    const first = await trpc(ctx.app, pawel, "mutation", "agents.pause", {
      workspaceId: ids.pawelFerryman,
      expectedRevision: 0,
      idempotencyKey: k,
    });
    expect(first.data).toMatchObject({ status: "paused", revision: 1 });
    const retry = await trpc(ctx.app, pawel, "mutation", "agents.pause", {
      workspaceId: ids.pawelFerryman,
      expectedRevision: 0,
      idempotencyKey: k,
    });
    expect(retry.data).toEqual(first.data);
    const events = (await trpc(ctx.app, pawel, "query", "agents.events", { workspaceId: ids.pawelFerryman, after: 0 }))
      .data as Array<{ kind: string }>;
    expect(events.filter((e) => e.kind === "system")).toHaveLength(1);
    const misuse = await trpc(ctx.app, pawel, "mutation", "agents.pause", {
      workspaceId: ids.pawelLumen,
      expectedRevision: 0,
      idempotencyKey: k,
    });
    expect(misuse.code).toBe("UNPROCESSABLE_CONTENT");
  });
});

describe("sessions", () => {
  it("accept the session token as a bearer header on /v1, the iOS path", async () => {
    const res = await v1(ctx.app, { token: sarah.token }, "GET", "/v1/me");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: "Sarah", accountName: "Larkspur" });
  });

  it("stop working everywhere after sign-out", async () => {
    const session = await signIn(ctx.app, "sarah");
    const out = await ctx.app.inject({
      method: "POST",
      url: "/api/auth/sign-out",
      headers: { cookie: session.cookie, origin: "http://localhost:5180" },
    });
    expect(out.statusCode).toBe(200);
    expect((await trpc(ctx.app, session, "query", "account.me", {})).code).toBe("UNAUTHORIZED");
    expect((await v1(ctx.app, { token: session.token }, "GET", "/v1/me")).status).toBe(401);
  });
});

describe("registry", () => {
  it("tRPC exposes exactly the registry's operations", () => {
    const procedures = Object.keys(appRouter._def.procedures).sort();
    expect(procedures).toEqual(
      [...Object.values(contracts), ...allSubscriptions, ...Object.values(setupPublicContracts)]
        .map((c) => c.name)
        .sort(),
    );
  });

  it("the /v1 OpenAPI 3.1 document describes every operation", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/v1/openapi.json" });
    const doc = res.json();
    expect(doc.openapi).toBe("3.1.0");
    const documented = Object.values(doc.paths).flatMap((p) =>
      Object.values(p as Record<string, { operationId: string }>).map((o) => o.operationId),
    );
    expect(documented.sort()).toEqual(
      [
        ...allOps.map((o) => o.contract.name),
        ...allSubscriptions.map((c) => c.name),
        // Sign-in
        ...Object.values(publicAuthContracts).map((c) => c.name),
        ...Object.values(deviceAuthContracts).map((c) => c.name),
      ].sort(),
    );
  });
});

describe("preferences", () => {
  it("patch top-level keys under a revision, privately per developer", async () => {
    const before = (await trpc(ctx.app, sarah, "query", "account.me", {})).data as { prefsRevision: number };
    const saved = await trpc(ctx.app, sarah, "mutation", "account.updatePrefs", {
      patch: { today: [ids.lumen], appearance: { theme: "light" } },
      expectedRevision: before.prefsRevision,
      idempotencyKey: key(),
    });
    expect(saved.data).toMatchObject({
      prefs: { today: [ids.lumen], appearance: { theme: "light" } },
      revision: before.prefsRevision + 1,
    });
    const stale = await trpc(ctx.app, sarah, "mutation", "account.updatePrefs", {
      patch: { today: [] },
      expectedRevision: before.prefsRevision,
      idempotencyKey: key(),
    });
    expect(stale.code).toBe("PRECONDITION_FAILED");
    const pawelsPrefs = (
      (await trpc(ctx.app, pawel, "query", "account.me", {})).data as { prefs: Record<string, unknown> }
    ).prefs;
    expect(pawelsPrefs.appearance).toBeUndefined();
  });
});
