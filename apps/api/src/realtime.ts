import { can, notificationClient, schema, type Db } from "@veltic/db";
import { notFound, type AuthContext, type EventInput, type ScopeEvent } from "@veltic/shared";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { IncomingHttpHeaders } from "node:http";
import { resolveAuth, type Auth } from "./auth.ts";
import { authorizeClientOperation } from "./authorization.ts";

export type Wakeup = { scope?: string; access?: string | null; user?: string; resync?: boolean; pending?: boolean };
export const realtimeRetentionMs = 7 * 24 * 60 * 60_000;

export async function pruneRealtimeEvents(db: Db, now = new Date()) {
  const cutoff = new Date(now.getTime() - realtimeRetentionMs);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(1781093441, 1)`);
    // Delete complete prefixes even when timestamps and cursor order differ across transactions.
    const result = await tx.execute(sql`
      with expired as (
        select scope_key, max(cursor) as cursor from realtime_events
        where created_at < ${cutoff} group by scope_key
      ), removed as (
        delete from realtime_events e using expired
        where e.scope_key = expired.scope_key and e.cursor <= expired.cursor returning e.cursor
      ) select count(*)::integer as count from removed
    `);
    const count = Number(result.rows[0]?.count ?? 0);
    if (count) await tx.execute(sql`select pg_notify('veltic_realtime', '{"resync":true}')`);
    return count;
  });
}

export async function createEventSource(db: Db) {
  const callbacks = new Set<(wake: Wakeup) => void>();
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let projectionRetry: ReturnType<typeof setTimeout> | undefined;
  let retentionTimer: ReturnType<typeof setTimeout> | undefined;
  let pruning: Promise<number> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  const wake = (value: Wakeup) => callbacks.forEach((callback) => callback(value));
  let draining: Promise<void> | undefined;
  let drainAgain = false;
  const flush = () => {
    drainAgain = true;
    return (draining ??= (async () => {
      while (drainAgain) {
        if (stopped) return;
        drainAgain = false;
        const result = await db.execute(sql`select realtime_flush() as count`);
        if (Number(result.rows[0]?.count) === 512) drainAgain = true;
      }
    })().finally(() => {
      draining = undefined;
    }));
  };
  const project = () => {
    void flush().catch(() => {
      if (stopped) return;
      clearTimeout(projectionRetry);
      projectionRetry = setTimeout(project, 1000);
    });
  };
  const retain = () => {
    pruning = pruneRealtimeEvents(db);
    void pruning.then(
      () => scheduleRetention(60 * 60_000),
      () => scheduleRetention(60_000),
    );
    return pruning;
  };
  const scheduleRetention = (delay: number) => {
    pruning = undefined;
    if (!stopped) retentionTimer = setTimeout(() => void retain(), delay);
  };
  const connect = async () => {
    const client = notificationClient(db);
    let failed = false;
    const reconnect = () => {
      if (stopped || failed) return;
      failed = true;
      void client.end().catch(() => {});
      retry = setTimeout(() => void connect().catch(reconnect), 1000);
    };
    client.on("error", reconnect);
    client.on("end", reconnect);
    client.on("notification", (message) => {
      if (!message.payload) return;
      try {
        const value = JSON.parse(message.payload) as Wakeup;
        if (value.pending) project();
        else wake(value);
      } catch {
        /* Ignore malformed wakeups. */
      }
    });
    disconnect = () => client.end();
    try {
      await client.connect();
      await client.query("LISTEN veltic_realtime");
      await flush();
      wake({ resync: true });
    } catch (error) {
      reconnect();
      throw error;
    }
  };
  try {
    await connect();
    await retain();
  } catch (error) {
    stopped = true;
    clearTimeout(retry);
    clearTimeout(retentionTimer);
    await disconnect?.().catch(() => {});
    throw error;
  }
  return {
    flush,
    watch(callback: (value: Wakeup) => void) {
      callbacks.add(callback);
      return () => {
        callbacks.delete(callback);
      };
    },
    async close() {
      stopped = true;
      clearTimeout(retry);
      clearTimeout(projectionRetry);
      clearTimeout(retentionTimer);
      wake({ resync: true });
      callbacks.clear();
      await disconnect?.().catch(() => {});
      await draining?.catch(() => {});
      await pruning?.catch(() => {});
    },
    get stopped() {
      return stopped;
    },
  };
}
export type EventSource = Awaited<ReturnType<typeof createEventSource>>;
export type StreamContext = {
  db: Db;
  auth: AuthContext | null;
  events?: EventSource;
  reauthenticate?: () => Promise<AuthContext | null>;
  closeSocket?: () => void;
};
export function streamIdentity(auth: Auth, db: Db, headers: IncomingHttpHeaders) {
  return () => resolveAuth(auth, db, headers);
}
export async function authorizeStream(ctx: StreamContext, input: EventInput) {
  const actor = ctx.reauthenticate ? await ctx.reauthenticate() : ctx.auth;
  if (!actor || actor.userId !== ctx.auth?.userId || actor.accountId !== ctx.auth.accountId) {
    ctx.closeSocket?.();
    throw notFound("Session");
  }
  await authorizeClientOperation({ ...actor, db: ctx.db }, "realtime.events", input);
  const allowed =
    input.scope === "project"
      ? input.projectId && (await can(ctx.db, actor, "project.read", { projectId: input.projectId }))
      : input.scope === "workspace"
        ? input.workspaceId && (await can(ctx.db, actor, "workspace.read", { workspaceId: input.workspaceId }))
        : await can(ctx.db, actor, "account.read");
  if (!allowed) throw notFound("Scope");
  if (input.grantId) {
    const [grant] = await ctx.db
      .select()
      .from(schema.previewGrants)
      .where(
        and(
          eq(schema.previewGrants.id, input.grantId),
          eq(schema.previewGrants.accountId, actor.accountId),
          eq(schema.previewGrants.ownerUserId, actor.userId),
        ),
      );
    if (
      input.scope !== "workspace" ||
      !grant ||
      grant.workspaceId !== input.workspaceId ||
      grant.revokedAt ||
      grant.expiresAt <= new Date()
    )
      throw notFound("Share");
  }
  const id =
    input.scope === "project" ? input.projectId : input.scope === "workspace" ? input.workspaceId : actor.userId;
  return `${actor.accountId}:${input.scope}:${id}`;
}

export async function* scopeEvents(
  ctx: StreamContext,
  input: EventInput,
  signal?: AbortSignal,
): AsyncGenerator<ScopeEvent> {
  if (!ctx.events) throw new Error("Realtime source is unavailable");
  const key = await authorizeStream(ctx, input);
  let dirty = true;
  let accessChanged = false;
  let resume: (() => void) | undefined;
  const wake = () => {
    dirty = true;
    resume?.();
  };
  const unwatch = ctx.events.watch((value) => {
    if (
      value.resync ||
      ("access" in value &&
        (!value.access || value.access === ctx.auth?.accountId) &&
        (!value.user || value.user === ctx.auth?.userId))
    ) {
      accessChanged = true;
      wake();
    } else if (value.scope === key) wake();
  });
  signal?.addEventListener("abort", wake, { once: true });
  const heartbeat = setInterval(() => {
    accessChanged = true;
    wake();
  }, 20_000);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let cursor = BigInt(input.lastEventId ?? "0");
  try {
    if (input.grantId) {
      const [grant] = await ctx.db
        .select()
        .from(schema.previewGrants)
        .where(
          and(eq(schema.previewGrants.id, input.grantId), eq(schema.previewGrants.accountId, ctx.auth!.accountId)),
        );
      if (grant)
        deadline = setTimeout(
          () => {
            accessChanged = true;
            wake();
          },
          Math.min(2_147_483_647, Math.max(1, grant.expiresAt.getTime() - Date.now())),
        );
    }
    await ctx.events.flush();
    if (signal?.aborted || ctx.events.stopped) return;
    if (input.lastEventId == null) {
      const [scope] = await ctx.db.select().from(schema.realtimeScopes).where(eq(schema.realtimeScopes.key, key));
      cursor = scope?.cursor ?? 0n;
      await authorizeStream(ctx, input);
      yield { cursor: String(cursor), topic: "ready", sourceSeq: null };
    }
    while (true) {
      if (signal?.aborted || ctx.events.stopped) return;
      dirty = false;
      await authorizeStream(ctx, input);
      const batch = await ctx.db.transaction(
        async (tx) => {
          const [scope] = await tx.select().from(schema.realtimeScopes).where(eq(schema.realtimeScopes.key, key));
          const current = scope?.cursor ?? 0n;
          if (cursor > current) throw notFound("Cursor");
          const [first] = await tx
            .select({ cursor: schema.realtimeEvents.cursor })
            .from(schema.realtimeEvents)
            .where(eq(schema.realtimeEvents.scopeKey, key))
            .orderBy(asc(schema.realtimeEvents.cursor))
            .limit(1);
          const retainedAfter = first ? first.cursor - 1n : current;
          if (cursor < retainedAfter) return { checkpoint: current, rows: [] };
          const rows = await tx
            .select()
            .from(schema.realtimeEvents)
            .where(
              and(
                eq(schema.realtimeEvents.scopeKey, key),
                eq(schema.realtimeEvents.accountId, ctx.auth!.accountId),
                gt(schema.realtimeEvents.cursor, cursor),
              ),
            )
            .orderBy(asc(schema.realtimeEvents.cursor))
            .limit(256);
          return { checkpoint: null, rows };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
      // Recheck after reading: a queued revocation must prevent yielding the batch.
      accessChanged = false;
      await authorizeStream(ctx, input);
      if (batch.checkpoint !== null) {
        cursor = batch.checkpoint;
        yield { cursor: String(cursor), topic: "resync", sourceSeq: null };
        continue;
      }
      const { rows } = batch;
      for (const row of rows) {
        if (signal?.aborted || ctx.events.stopped) return;
        if (accessChanged) {
          accessChanged = false;
          await authorizeStream(ctx, input);
        }
        cursor = row.cursor;
        yield {
          cursor: String(cursor),
          topic: row.topic,
          sourceSeq: row.sourceSeq == null ? null : String(row.sourceSeq),
        };
      }
      if (rows.length === 256 || dirty) continue;
      await new Promise<void>((resolve) => {
        resume = resolve;
        if (dirty || signal?.aborted || ctx.events?.stopped) resolve();
      });
      resume = undefined;
    }
  } finally {
    clearInterval(heartbeat);
    clearTimeout(deadline);
    signal?.removeEventListener("abort", wake);
    unwatch();
  }
}
