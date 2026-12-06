import { schema, type Executor } from "@veltic/db";
import {
  computeTargetOf,
  computeTargetRef,
  type ComputeTargetRef,
  type LegacyTargetBody,
  type WorkspaceBody,
} from "@veltic/shared";
import { and, asc, eq, isNull, or } from "drizzle-orm";

/* cleanup area: resolution and backfill for the one compute-target reference
   (WorkspaceBody.computeTarget). Veltic Cloud is the built-in id "managed"; cloud and
   machine runs record their targets row id; a Veltic Host device records its hosts row
   id with kind "host". The body is JSONB, so this needs no DDL migration: the backfill
   below is the data migration, and it is safe to run any number of times. */
const { agentWorkspaces, targets } = schema;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* The earliest of the owner's (or an account-shared) targets of a kind. */
export async function earliestTarget(
  db: Executor,
  accountId: string,
  ownerUserId: string,
  kind: "cloud" | "machine",
) {
  const [row] = await db
    .select({ id: targets.id, kind: targets.kind })
    .from(targets)
    .where(
      and(
        eq(targets.accountId, accountId),
        eq(targets.kind, kind),
        or(eq(targets.ownerUserId, ownerUserId), isNull(targets.ownerUserId)),
      ),
    )
    .orderBy(asc(targets.createdAt), asc(targets.id))
    .limit(1);
  return row ?? null;
}

export async function targetById(db: Executor, accountId: string, ownerUserId: string, targetId: string) {
  if (!UUID.test(targetId)) return null;
  const [row] = await db
    .select({ id: targets.id, kind: targets.kind })
    .from(targets)
    .where(
      and(
        eq(targets.id, targetId),
        eq(targets.accountId, accountId),
        or(eq(targets.ownerUserId, ownerUserId), isNull(targets.ownerUserId)),
      ),
    );
  return row ?? null;
}

const asKind = (value: string) => (value === "cloud" || value === "machine" ? value : null);

/* Resolves the stored reference for a legacy body, consulting the targets table where
   the body only kept an id or only a kind. Nothing is dropped: an id whose row is gone
   is kept verbatim, and a kind with no connected target keeps the kind as its id. */
export async function resolveLegacyTarget(
  db: Executor,
  scope: { accountId: string; ownerUserId: string },
  body: LegacyTargetBody,
): Promise<ComputeTargetRef> {
  const ref = computeTargetOf(body);
  if (ref.kind === "managed" || ref.kind === "host") return ref;
  if (ref.id !== ref.kind) {
    const row = await targetById(db, scope.accountId, scope.ownerUserId, ref.id);
    const kind = row ? asKind(row.kind) : null;
    return kind ? { kind, id: ref.id } : ref;
  }
  const row = await earliestTarget(db, scope.accountId, scope.ownerUserId, ref.kind);
  return row ? { kind: ref.kind, id: row.id } : ref;
}

const hasLegacy = (body: WorkspaceBody) =>
  body.target !== undefined || body.infrastructureTarget !== undefined || body.hostId !== undefined;

/* Rewrites every workspace body to carry only computeTarget. The update leaves the
   revision untouched (this is not a user edit) and only lands where the revision still
   matches, so a concurrent write is never clobbered; the next run picks that row up.
   Rows that already carry the unified reference and no legacy fields are skipped, so a
   second run writes nothing. */
export async function backfillComputeTargets(db: Executor) {
  const rows = await db
    .select({
      id: agentWorkspaces.id,
      accountId: agentWorkspaces.accountId,
      ownerUserId: agentWorkspaces.ownerUserId,
      body: agentWorkspaces.body,
      revision: agentWorkspaces.revision,
    })
    .from(agentWorkspaces);
  let updated = 0;
  for (const row of rows) {
    const body = (row.body ?? {}) as WorkspaceBody;
    if (computeTargetRef.safeParse(body.computeTarget).success && !hasLegacy(body)) continue;
    const computeTarget =
      computeTargetRef.safeParse(body.computeTarget).data ??
      (await resolveLegacyTarget(db, row, body));
    const { target: _kind, infrastructureTarget: _infra, hostId: _host, ...rest } = body;
    const saved = await db
      .update(agentWorkspaces)
      .set({ body: { ...rest, computeTarget } })
      .where(and(eq(agentWorkspaces.id, row.id), eq(agentWorkspaces.revision, row.revision)))
      .returning({ id: agentWorkspaces.id });
    if (saved.length) updated += 1;
  }
  return { updated };
}
