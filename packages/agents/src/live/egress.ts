import { redactSecrets, resolveSecrets, schema, type Db, type Executor } from "@veltic/db";
import type { Agentd, EgressDeniedEvent, EgressPolicy, SecretUseEvent } from "@veltic/sandbox";
import {
  classifyKnownHost,
  hostIdOf,
  isNetworkHousekeeping,
  sandboxEgressPolicy,
  secretHostAllowed,
  type WorkspaceBody,
} from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { liveOf } from "./common.ts";
import { forEngine } from "../store.ts";

type Row = typeof schema.agentWorkspaces.$inferSelect;

function egressNotice(event: EgressDeniedEvent) {
  if (event.kind === "network-error") return `Network error: ${event.reason}`;
  if (!event.destination) return `blocked: ${event.host}`;
  const { protocol, port, address } = event.destination;
  const destination = port === 53 ? `DNS (${protocol} 53)` : `${protocol}${port ? ` ${port}` : ""}`;
  return `Blocked direct ${destination}${address ? ` to ${address}` : ""}${(event.count ?? 1) > 1 ? ` · ${event.count} times` : ""}`;
}

function destinationKey(destination: EgressDeniedEvent["destination"]) {
  return JSON.stringify([destination?.protocol, destination?.port, destination?.address]);
}

function groupDirectEvents(events: EgressDeniedEvent[]) {
  const grouped: EgressDeniedEvent[] = [];
  const direct = new Map<string, EgressDeniedEvent>();
  for (const event of events) {
    if (event.kind !== "network-error" && isNetworkHousekeeping(event.destination)) continue;
    if (!event.destination || event.kind === "network-error") {
      grouped.push(event);
      continue;
    }
    const key = destinationKey(event.destination);
    const previous = direct.get(key);
    if (previous) {
      previous.count = (previous.count ?? 1) + (event.count ?? 1);
      previous.at = event.at;
    } else {
      const notice = { ...event };
      direct.set(key, notice);
      grouped.push(notice);
    }
  }
  return grouped;
}
export async function resolveWorkspaceEgress(
  db: Executor,
  row: Row,
  controlPlaneOrigins: string[],
): Promise<EgressPolicy> {
  const [org] = await db
    .select()
    .from(schema.sandboxPolicies)
    .where(eq(schema.sandboxPolicies.accountId, row.accountId));
  const [workspace] = await db
    .select()
    .from(schema.sandboxWorkspaceSettings)
    .where(
      and(
        eq(schema.sandboxWorkspaceSettings.workspaceId, row.id),
        eq(schema.sandboxWorkspaceSettings.accountId, row.accountId),
        eq(schema.sandboxWorkspaceSettings.ownerUserId, row.ownerUserId),
      ),
    );
  const policy = sandboxEgressPolicy.parse(org?.policy ?? {});
  const secretHosts = (await resolveSecrets(db, { ...row, workspaceId: row.id })).flatMap((secret) =>
    secret.hosts.filter((host) => secretHostAllowed(policy, secret.scope, host)),
  );
  return {
    allowedHosts: [
      ...new Set([
        ...policy.allowedHosts,
        ...(policy.allowWorkspaceExtensions ? (workspace?.allowances ?? []) : []),
        ...secretHosts,
      ]),
    ]
      .filter((host) => !host.startsWith("*."))
      .slice(0, 256),
    organizationAllowedHosts: [...new Set(policy.allowedHosts)],
    controlPlaneOrigins,
  };
}

/* Broker use events share the egress cursor and generation. Older agentd versions omit uses. */
export async function recordSecretUses(tx: Executor, row: Row, events: SecretUseEvent[]) {
  if (!events.length) return;
  const effective = await resolveSecrets(tx, { ...row, workspaceId: row.id });
  const available = new Set(effective.filter((secret) => secret.mode === "brokered").map((secret) => secret.id));
  for (const event of events) {
    if (!available.has(event.secretId)) continue;
    const at = new Date(event.at);
    if (!Number.isFinite(at.getTime()) || !event.host || !["injected", "blocked"].includes(event.outcome)) continue;
    const count = event.count ?? 1;
    if (!Number.isSafeInteger(count) || count < 1) continue;
    const injected = event.outcome === "injected" ? count : 0;
    const blocked = event.outcome === "blocked" ? count : 0;
    await tx
      .insert(schema.secretUses)
      .values({
        secretId: event.secretId,
        accountId: row.accountId,
        day: at.toISOString().slice(0, 10),
        host: redactSecrets(event.host, effective),
        injected,
        blocked,
        lastUsedAt: at,
      })
      .onConflictDoUpdate({
        target: [schema.secretUses.secretId, schema.secretUses.day, schema.secretUses.host],
        set: {
          injected: sql`${schema.secretUses.injected} + ${injected}`,
          blocked: sql`${schema.secretUses.blocked} + ${blocked}`,
          lastUsedAt: sql`greatest(coalesce(${schema.secretUses.lastUsedAt}, ${at}), ${at})`,
        },
      });
    if (injected)
      await tx
        .update(schema.secrets)
        .set({
          lastUsedAt: sql`greatest(coalesce(${schema.secrets.lastUsedAt}, ${at}), ${at})`,
          useCount: sql`${schema.secrets.useCount} + ${injected}`,
        })
        .where(and(eq(schema.secrets.id, event.secretId), eq(schema.secrets.accountId, row.accountId)));
  }
}

export async function syncWorkspaceEgress(db: Db, row: Row, agentd: Agentd, origins: string[]) {
  if (hostIdOf(row.body as WorkspaceBody)) return;
  let policyFailed = false;
  try {
    await agentd.egressPolicy(await resolveWorkspaceEgress(db, row, origins));
  } catch {
    policyFailed = true;
  }
  const state = liveOf(row.body as WorkspaceBody);
  let events = await agentd.egressEvents(state.egressCursor ?? 0);
  if (state.egressGeneration && state.egressGeneration !== events.generation) events = await agentd.egressEvents(0);
  if (
    !policyFailed &&
    !events.events.length &&
    !events.uses?.length &&
    state.egressCursor === events.cursor &&
    state.egressGeneration === events.generation
  )
    return;
  await db.transaction(async (tx) => {
    const draft = await forEngine(tx, row.accountId, row.id);
    if (!draft) return;
    const live = liveOf(draft.body);
    const cursor = live.egressGeneration === events.generation ? (live.egressCursor ?? 0) : 0;
    if (
      policyFailed &&
      !events.events.some((event) => event.kind === "network-error" && event.host === "egress policy")
    )
      draft.event("Network policy update failed. Retry the update before continuing.", "system", {
        networkError: true,
      });
    for (const event of groupDirectEvents(events.events.filter((entry) => entry.seq > cursor))) {
      const networkError = event.kind === "network-error";
      const previous =
        event.destination && !networkError
          ? draft.stored.findLast(
              (notice) =>
                notice.data.networkError !== true &&
                destinationKey(notice.data.destination as EgressDeniedEvent["destination"]) ===
                  destinationKey(event.destination),
            )
          : undefined;
      const count = (event.count ?? 1) + (previous ? Number(previous.data.count ?? 1) : 0);
      const data = {
        egress: !networkError && !event.destination,
        networkError,
        host: event.host,
        ...(classifyKnownHost(event.host) ? { knownHost: classifyKnownHost(event.host) } : {}),
        count,
        reason: event.reason,
        at: event.at,
        ...(event.destination ? { destination: event.destination } : {}),
      };
      const text = egressNotice({ ...event, count });
      if (previous) {
        await tx
          .update(schema.agentEvents)
          .set({ text, data })
          .where(
            and(
              eq(schema.agentEvents.workspaceId, row.id),
              eq(schema.agentEvents.accountId, row.accountId),
              eq(schema.agentEvents.ownerUserId, row.ownerUserId),
              eq(schema.agentEvents.seq, previous.seq),
            ),
          );
      } else draft.event(text, "system", data);
    }
    await recordSecretUses(
      tx,
      row,
      (events.uses ?? []).filter((event) => event.seq > cursor),
    );
    const blockedUses = (events.uses ?? []).filter((event) => event.seq > cursor && event.outcome === "blocked");
    if (blockedUses.length) {
      const secrets = await resolveSecrets(tx, { ...row, workspaceId: row.id });
      for (const event of blockedUses) {
        const secret = secrets.find((candidate) => candidate.id === event.secretId && candidate.mode === "brokered");
        if (!secret) continue;
        const host = redactSecrets(event.host, secrets);
        draft.event(`Blocked a request to ${host} carrying the stand-in for ${secret.name}.`, "system", {
          secretBlocked: { secretId: secret.id, name: secret.name, hosts: secret.hosts, host },
          at: event.at,
        });
      }
    }
    live.egressCursor = Math.max(cursor, events.cursor);
    live.egressGeneration = events.generation;
    draft.body.live = live;
    await draft.commit(tx, { bump: false });
  });
}
