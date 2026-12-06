import { schema, type Executor } from "@veltic/db";
import { deskDefinition, notFound, VelticError, type DeskDefinition } from "@veltic/shared";
import { and, desc, eq } from "drizzle-orm";
import { legacyDefinition } from "./templates.ts";
import type { DeskRow } from "./access.ts";
export const versionView = (row: typeof schema.deskVersions.$inferSelect) => ({
  ...row,
  definition: deskDefinition.parse(row.definition),
  createdAt: row.createdAt.toISOString(),
});
export const deskView = (row: DeskRow) => ({
  ...row,
  nextRunAt: row.nextRunAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});
export async function ensureDeskVersion(db: Executor, row: DeskRow, authorUserId = row.serviceUserId) {
  if (row.activeVersionId) return getVersion(db, row, row.activeVersionId);
  if (!row.projectId) throw new Error("Desk needs an active version.");
  const definition = legacyDefinition(row.kind, row.settings, row.projectId);
  const [version] = await db
    .insert(schema.deskVersions)
    .values({
      accountId: row.accountId,
      deskId: row.id,
      number: 1,
      definition,
      authorUserId,
      note: "Preserved project agent configuration",
    })
    .onConflictDoNothing()
    .returning();
  const current =
    version ??
    (
      await db
        .select()
        .from(schema.deskVersions)
        .where(and(eq(schema.deskVersions.deskId, row.id), eq(schema.deskVersions.number, 1)))
    )[0]!;
  await db
    .update(schema.productAgents)
    .set({ activeVersionId: current.id, coverage: definition.coverage })
    .where(eq(schema.productAgents.id, row.id));
  return { ...current, definition: deskDefinition.parse(current.definition) };
}
export async function getVersion(db: Executor, row: DeskRow, versionId: string) {
  const [version] = await db
    .select()
    .from(schema.deskVersions)
    .where(
      and(
        eq(schema.deskVersions.id, versionId),
        eq(schema.deskVersions.deskId, row.id),
        eq(schema.deskVersions.accountId, row.accountId),
      ),
    );
  if (!version) throw notFound("Desk version");
  return { ...version, definition: deskDefinition.parse(version.definition) };
}
export async function newDeskVersion(
  db: Executor,
  row: DeskRow,
  definition: DeskDefinition,
  authorUserId: string,
  note?: string,
  proposalId?: string,
) {
  const [last] = await db
    .select({ number: schema.deskVersions.number })
    .from(schema.deskVersions)
    .where(eq(schema.deskVersions.deskId, row.id))
    .orderBy(desc(schema.deskVersions.number))
    .limit(1);
  const [version] = await db
    .insert(schema.deskVersions)
    .values({
      accountId: row.accountId,
      deskId: row.id,
      number: (last?.number ?? 0) + 1,
      definition: deskDefinition.parse(definition),
      authorUserId,
      note,
      proposalId,
    })
    .returning();
  return version!;
}
export async function checkVersionBudget(db: Executor, row: DeskRow, definition: DeskDefinition) {
  const { scorecard } = await import("../product/store.ts");
  const card = await scorecard(db, row);
  if (definition.settings.monthlyCap + 1e-9 < card.monthlySpentUsd + card.monthlyReservedUsd)
    throw new VelticError("BAD_REQUEST", "The monthly cap must cover spend and existing reservations.");
  const runs = await db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.agentId, row.id));
  if (
    runs.some(
      (r) => ["queued", "running", "uncertain"].includes(r.status) && r.reservedUsd > definition.settings.perRun + 1e-9,
    )
  )
    throw new VelticError("BAD_REQUEST", "The per-run limit must cover existing reservations.");
}
export function diffDefinitions(
  before: unknown,
  after: unknown,
  field = "",
): Array<{ field: string; before: unknown; after: unknown }> {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (
    before &&
    after &&
    typeof before === "object" &&
    typeof after === "object" &&
    !Array.isArray(before) &&
    !Array.isArray(after)
  ) {
    const a = before as Record<string, unknown>,
      b = after as Record<string, unknown>;
    return [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .sort()
      .flatMap((key) => diffDefinitions(a[key] ?? null, b[key] ?? null, field ? `${field}.${key}` : key));
  }
  return [{ field, before: before ?? null, after: after ?? null }];
}
