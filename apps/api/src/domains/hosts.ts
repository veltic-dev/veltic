import { projectAccessCondition, schema, type Executor } from "@veltic/db";
import { contracts, notFound, staleRevision, VelticError, type HostView } from "@veltic/shared";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { getHostHub } from "../hosts/hub.ts";
import { hostHash } from "../hosts/listener.ts";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";

const { hosts, hostPairings, agentWorkspaces } = schema;
type Row = typeof hosts.$inferSelect;
export /* cleanup area: workspaces placed on a device, by the one compute-target reference
   (the legacy hostId shape counts until the backfill has rewritten it). */
const placedOnHost = (hostId: string) =>
  sql`(${agentWorkspaces.body}->'computeTarget'->>'id' = ${hostId} and ${agentWorkspaces.body}->'computeTarget'->>'kind' = 'host' or ${agentWorkspaces.body}->>'hostId' = ${hostId})`;

async function hostViews(db: Executor, accountId: string, ownerUserId: string): Promise<HostView[]> {
  const rows = await db
    .select()
    .from(hosts)
    .where(and(eq(hosts.accountId, accountId), eq(hosts.ownerUserId, ownerUserId)))
    .orderBy(asc(hosts.createdAt));
  return Promise.all(rows.map((row) => hostView(db, row)));
}
async function hostView(db: Executor, row: Row): Promise<HostView> {
  const live = getHostHub()?.state(row.id);
  const placed = await db
    .select({
      id: agentWorkspaces.id,
      name: agentWorkspaces.name,
      slug: agentWorkspaces.slug,
      projectId: agentWorkspaces.projectId,
      status: agentWorkspaces.status,
    })
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.accountId, row.accountId),
        eq(agentWorkspaces.ownerUserId, row.ownerUserId),
        projectAccessCondition({ accountId: row.accountId, userId: row.ownerUserId }, agentWorkspaces.projectId),
        placedOnHost(row.id),
      ),
    );
  return {
    id: row.id,
    name: row.name,
    kind: "machine",
    provider: "Veltic Host",
    os: row.os,
    arch: row.arch,
    osVersion: row.osVersion,
    version: row.version,
    status: row.revokedAt ? "revoked" : !live ? "offline" : live.paused ? "paused" : "online",
    capabilities: live?.capabilities ?? row.capabilities,
    readings: live?.readings ?? row.readings,
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    revision: row.revision,
    workspaces: placed,
  };
}
async function owned(ctx: OpCtx, hostId: string, expectedRevision: number) {
  const [row] = await ctx.db
    .select()
    .from(hosts)
    .where(
      and(
        eq(hosts.id, hostId),
        eq(hosts.accountId, ctx.accountId),
        eq(hosts.ownerUserId, ctx.userId),
        isNull(hosts.revokedAt),
      ),
    )
    .for("update");
  if (!row) throw notFound("Device");
  if (row.revision !== expectedRevision) throw staleRevision("Device");
  return row;
}
async function pause(ctx: OpCtx, input: { hostId: string; expectedRevision: number }, paused: boolean) {
  const row = await owned(ctx, input.hostId, input.expectedRevision);
  const hub = getHostHub();
  if (!hub?.online(row.id))
    throw new VelticError(
      "BAD_REQUEST",
      `${row.name} is offline. Open Veltic Host on it to ${paused ? "pause" : "resume"} hosting.`,
    );
  const result = await hub
    .request(row.id, { method: paused ? "host.pause" : "host.resume", params: {} })
    .catch((error: unknown) => {
      throw new VelticError(
        "BAD_REQUEST",
        error instanceof Error ? error.message : "The device did not answer. Try again.",
      );
    });
  if (result.paused !== paused)
    throw new VelticError("BAD_REQUEST", "The device did not change its hosting state. Try again.");
  const [changed] = await ctx.db
    .update(hosts)
    .set({ paused, revision: row.revision + 1 })
    .where(eq(hosts.id, row.id))
    .returning();
  return { ...(await hostView(ctx.db, changed!)), status: paused ? ("paused" as const) : ("online" as const) };
}
export const hostOps = {
  // Hosted Host
  connection: op(
    contracts.hostConnection,
    async () => getHostHub()?.connection ?? { enabled: false, serverAddress: "" },
  ),
  createPairing: op(contracts.createHostPairing, async (ctx) => {
    if (getHostHub()?.connection.enabled === false)
      throw new VelticError("BAD_REQUEST", "Devices are not enabled on this instance.");
    const expiresAt = new Date(Date.now() + 10 * 60_000);
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    while (true) {
      const letters = [...randomBytes(8)].map((b) => alphabet[b % alphabet.length]).join("");
      const code = `${letters.slice(0, 4)}-${letters.slice(4)}`;
      const [row] = await ctx.db
        .insert(hostPairings)
        .values({ accountId: ctx.accountId, ownerUserId: ctx.userId, codeHash: hostHash(code), expiresAt })
        .onConflictDoNothing()
        .returning({ id: hostPairings.id });
      if (row) return { code, expiresAt: expiresAt.toISOString() };
    }
  }),
  list: op(contracts.listHosts, (ctx) => hostViews(ctx.db, ctx.accountId, ctx.userId)),
  rename: op(contracts.renameHost, async (ctx, input) => {
    const row = await owned(ctx, input.hostId, input.expectedRevision);
    const [changed] = await ctx.db
      .update(hosts)
      .set({ name: input.name, revision: row.revision + 1 })
      .where(eq(hosts.id, row.id))
      .returning();
    await ctx.db
      .update(agentWorkspaces)
      .set({ body: sql`jsonb_set(${agentWorkspaces.body}, '{hostName}', to_jsonb(${input.name}::text))` })
      .where(
        and(
          eq(agentWorkspaces.accountId, ctx.accountId),
          eq(agentWorkspaces.ownerUserId, ctx.userId),
          placedOnHost(row.id),
        ),
      );
    return hostView(ctx.db, changed!);
  }),
  pause: op(contracts.pauseHost, (ctx, input) => pause(ctx, input, true)),
  resume: op(contracts.resumeHost, (ctx, input) => pause(ctx, input, false)),
  remove: op(contracts.removeHost, async (ctx, input) => {
    const row = await owned(ctx, input.hostId, input.expectedRevision);
    const [changed] = await ctx.db
      .update(hosts)
      .set({ tokenHash: null, revokedAt: new Date(), revision: row.revision + 1 })
      .where(eq(hosts.id, row.id))
      .returning();
    return hostView(ctx.db, changed!);
  }),
};
export const hostsRouter = t.router({
  // Hosted Host
  connection: asQuery(hostOps.connection),
  list: asQuery(hostOps.list),
  createPairing: asMutation(hostOps.createPairing),
  rename: asMutation(hostOps.rename),
  pause: asMutation(hostOps.pause),
  resume: asMutation(hostOps.resume),
  remove: asMutation(hostOps.remove),
});
