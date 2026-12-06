import { schema, type Db } from "@veltic/db";
import type { WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";

/* Sandbox reconciliation can outlive a model run. Only current persisted intent starts work. */
export async function pendingRun(db: Db, workspaceId: string) {
  const [row] = await db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspaceId));
  const body = row?.body as WorkspaceBody | undefined;
  if (body?.live?.modelCall?.phase === "unavailable" && (body.live.modelCall.retryAt ?? 0) > Date.now()) return null;
  return row?.status === "running" && !body?.importPending && body?.live?.turn === "pending" ? row : null;
}
