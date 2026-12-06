import { backfillComputeTargets, backupWorkspace, restoreWorkspaceData } from "@veltic/agents";
import type { Agentd } from "@veltic/sandbox";
import { schema } from "@veltic/db";
import { computeTargetOf, type WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { syncWorkspaceEgress } from "../../../packages/agents/src/live/egress.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

/* cleanup area: the one compute-target reference. Pure derivation first, then the
   idempotent backfill and the Start agent / Settings writers against real Postgres. */
describe("computeTargetOf", () => {
  it("prefers the unified reference, then infrastructureTarget, hostId, then kind", () => {
    expect(computeTargetOf({ computeTarget: { kind: "cloud", id: "t1" }, target: "managed" })).toEqual({
      kind: "cloud",
      id: "t1",
    });
    expect(computeTargetOf({ infrastructureTarget: "managed", target: "machine", hostId: "h1" })).toEqual({
      kind: "managed",
      id: "managed",
    });
    expect(computeTargetOf({ infrastructureTarget: "t2", target: "cloud" })).toEqual({ kind: "cloud", id: "t2" });
    expect(computeTargetOf({ hostId: "h1", target: "machine" })).toEqual({ kind: "host", id: "h1" });
    expect(computeTargetOf({ target: "cloud" })).toEqual({ kind: "cloud", id: "cloud" });
    expect(computeTargetOf({})).toEqual({ kind: "managed", id: "managed" });
    expect(computeTargetOf(null)).toEqual({ kind: "managed", id: "managed" });
  });
});

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
const { agentWorkspaces, targets } = schema;

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

const rowOf = async (id: string) => (await ctx.db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, id)))[0]!;
const setBody = async (id: string, patch: Record<string, unknown>, drop: string[] = []) => {
  const row = await rowOf(id);
  const body = { ...(row.body as Record<string, unknown>), ...patch };
  for (const field of drop) delete body[field];
  await ctx.db.update(agentWorkspaces).set({ body }).where(eq(agentWorkspaces.id, id));
  return rowOf(id);
};

async function addTarget(kind: "cloud" | "machine", owner: "pawel" | "sarah") {
  const ws = await rowOf(ids.pawelLumen);
  const users = await ctx.db.select().from(schema.user);
  const ownerId = users.find((u) => u.email.startsWith(owner))!.id;
  const [row] = await ctx.db
    .insert(targets)
    .values({
      accountId: ws.accountId,
      ownerUserId: ownerId,
      kind,
      name: `${owner} ${kind}`,
      body: { status: "online" },
    })
    .returning();
  return row!;
}

describe("compute target backfill", () => {
  it("rewrites every legacy shape, keeps ids, and writes nothing the second time", async () => {
    const cloud = await addTarget("cloud", "pawel");
    const hostId = randomUUID();
    const cases: Array<{ body: Record<string, unknown>; want: unknown }> = [
      { body: { target: "cloud" }, want: { kind: "cloud", id: cloud.id } },
      {
        body: { infrastructureTarget: cloud.id, target: "managed", hostId },
        want: { kind: "cloud", id: cloud.id },
      },
      { body: { hostId, target: "machine" }, want: { kind: "host", id: hostId } },
      { body: { infrastructureTarget: "managed", target: "machine" }, want: { kind: "managed", id: "managed" } },
      { body: { infrastructureTarget: "gone-target" }, want: { kind: "machine", id: "gone-target" } },
    ];
    for (const { body, want } of cases) {
      const before = await setBody(ids.pawelLumen, body, ["computeTarget"]);
      const first = await backfillComputeTargets(ctx.db);
      expect(first.updated).toBeGreaterThan(0);
      const after = await rowOf(ids.pawelLumen);
      const stored = after.body as WorkspaceBody;
      expect(stored.computeTarget).toEqual(want);
      expect(stored.target).toBeUndefined();
      expect(stored.infrastructureTarget).toBeUndefined();
      expect(stored.hostId).toBeUndefined();
      expect(after.revision).toBe(before.revision);
      const second = await backfillComputeTargets(ctx.db);
      expect(second.updated).toBe(0);
      expect((await rowOf(ids.pawelLumen)).body).toEqual(after.body);
    }
  });

  it("start records the chosen target row and refuses another developer's target", async () => {
    const cloud = await addTarget("cloud", "pawel");
    const foreign = await addTarget("cloud", "sarah");
    const repos = (await trpc(ctx.app, pawel, "query", "repos.list", { projectId: ids.lumen })).data as Array<{
      id: string;
    }>;
    const start = (targetId: string, session = pawel) =>
      trpc(ctx.app, session, "mutation", "agents.start", {
        projectId: ids.lumen,
        name: "Target check",
        prompt: "Check the target reference.",
        source: "veltic",
        model: "GPT-6 Astra",
        repoIds: [repos[0]!.id],
        workMode: "build",
        limit: 10,
        target: "cloud",
        targetId,
        idempotencyKey: key(),
      });
    const started = await start(cloud.id);
    expect(started.status, started.message).toBe(200);
    expect((started.data.body as WorkspaceBody).computeTarget).toEqual({ kind: "cloud", id: cloud.id });
    expect((started.data.body as WorkspaceBody).target).toBeUndefined();
    const refused = await start(foreign.id);
    expect(refused.code).toBe("NOT_FOUND");
  });

  it("moving a stopped workspace in settings writes kind plus id", async () => {
    const machine = await addTarget("machine", "pawel");
    await setBody(ids.pawelLumen, { computeTarget: { kind: "managed", id: "managed" }, hostName: "Old Mac" });
    await ctx.db.update(agentWorkspaces).set({ status: "stopped" }).where(eq(agentWorkspaces.id, ids.pawelLumen));
    const before = await rowOf(ids.pawelLumen);
    const moved = await trpc(ctx.app, pawel, "mutation", "settings.moveAgentTarget", {
      workspaceId: ids.pawelLumen,
      targetId: machine.id,
      expectedRevision: before.revision,
      idempotencyKey: key(),
    });
    expect(moved.status, moved.message).toBe(200);
    expect(moved.data.target).toBe(machine.id);
    const stored = (await rowOf(ids.pawelLumen)).body as WorkspaceBody;
    expect(stored.computeTarget).toEqual({ kind: "machine", id: machine.id });
    expect(stored.hostName).toBeUndefined();
    const asSarah = await trpc(ctx.app, sarah, "mutation", "settings.moveAgentTarget", {
      workspaceId: ids.pawelLumen,
      targetId: "managed",
      expectedRevision: before.revision + 1,
      idempotencyKey: key(),
    });
    expect(asSarah.code).toBe("NOT_FOUND");
  });

  it("keeps unified Host targets outside managed sandbox backups, restores and egress", async () => {
    const row = await setBody(ids.pawelLumen, { computeTarget: { kind: "host", id: randomUUID() } });
    expect((row.body as WorkspaceBody).hostId).toBeUndefined();
    const client = {
      egressPolicy: vi.fn<Agentd["egressPolicy"]>(),
      egressEvents: vi.fn<Agentd["egressEvents"]>(),
    } as unknown as Agentd;
    await syncWorkspaceEgress(ctx.db, row, client, []);
    expect(client.egressPolicy).not.toHaveBeenCalled();
    expect(client.egressEvents).not.toHaveBeenCalled();
    await expect(backupWorkspace(ctx.db, row, client, "manual")).rejects.toThrow("device workspaces");
    await expect(restoreWorkspaceData(ctx.db, row, client)).rejects.toThrow("device workspaces");
    for (const [name, input] of [
      ["allow", { hostname: "example.com", expectedRevision: 0 }],
      ["declareData", { databases: [], expectedRevision: 0 }],
      ["backup", { expectedRevision: row.revision }],
      ["restore", { expectedRevision: row.revision }],
    ] as const) {
      const result = await trpc(ctx.app, pawel, "mutation", `sandboxes.${name}`, {
        workspaceId: row.id,
        idempotencyKey: key(),
        ...input,
      });
      expect(result.code, name).toBe("BAD_REQUEST");
      expect(result.message).toContain("device");
    }
    expect(
      await ctx.db.select().from(schema.sandboxBackups).where(eq(schema.sandboxBackups.workspaceId, row.id)),
    ).toEqual([]);
    await setBody(row.id, { engine: "live", live: { turn: "idle", steps: 0 } });
    await ctx.db.update(agentWorkspaces).set({ status: "done" }).where(eq(agentWorkspaces.id, row.id));
    const stopped = await trpc(ctx.app, pawel, "mutation", "agents.stop", {
      workspaceId: row.id,
      expectedRevision: row.revision,
      idempotencyKey: key(),
    });
    expect(stopped.status, stopped.message).toBe(200);
    expect(stopped.data.body.live.stopPending).toBeUndefined();
    expect(stopped.data.body.progress).toContain("Stopped");
    const restarted = await trpc(ctx.app, pawel, "mutation", "agents.startWorkspace", {
      workspaceId: row.id,
      expectedRevision: stopped.data.revision,
      idempotencyKey: key(),
    });
    expect(restarted.code).toBe("BAD_REQUEST");
    expect(restarted.message).toContain("device is no longer connected");
  });
});
