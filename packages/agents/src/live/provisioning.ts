import { schema, type Db, type Executor } from "@veltic/db";
import type { WorkspaceBody } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import type { Row } from "../store.ts";

/* Deletion first takes the exclusive lock, then marks and enumerates project resources. */
export async function withWorkspaceProvisioning<T>(
  db: Db,
  row: Row,
  retired: Set<string>,
  provision: (tx: Executor, current: Row) => Promise<T>,
): Promise<T | null> {
  if (retired.has(row.id)) return null;
  return db.transaction(async (tx) => {
    const lock = await tx.execute<{ acquired: boolean }>(
      sql`select pg_try_advisory_xact_lock_shared(hashtextextended(${row.projectId}::text || ':project-deletion', 0)) as acquired`,
    );
    if (!lock.rows[0]?.acquired || retired.has(row.id)) return null;
    const [project] = await tx
      .select()
      .from(schema.projects)
      .where(and(eq(schema.projects.accountId, row.accountId), eq(schema.projects.id, row.projectId)));
    if (!project || (project.settings as { deletion?: unknown }).deletion) return null;
    const [current] = await tx
      .select()
      .from(schema.agentWorkspaces)
      .where(
        and(
          eq(schema.agentWorkspaces.id, row.id),
          eq(schema.agentWorkspaces.accountId, row.accountId),
          eq(schema.agentWorkspaces.projectId, row.projectId),
          eq(schema.agentWorkspaces.ownerUserId, row.ownerUserId),
        ),
      );
    if (
      !current ||
      current.status === "stopped" ||
      (current.body as WorkspaceBody).projectDeletion ||
      retired.has(row.id)
    )
      return null;
    return provision(tx, current);
  });
}
