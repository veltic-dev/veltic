import { schema, type Db, type Executor } from "@veltic/db";
import { notFound, type AuthContext } from "@veltic/shared";
import { and, desc, eq, notInArray } from "drizzle-orm";
import type { Row } from "../store.ts";
import { redactWorkspaceData } from "../redaction.ts";
import { workspaceMetadata } from "../workspace-view.ts";

/* Screenshots a live agent took with the browser tool, so the owner sees what it saw. Each
   workspace keeps its most recent ones. */
const { agentShots } = schema;
const KEEP = 40;

export async function saveShot(
  db: Db,
  row: Row,
  shot: { path: string; viewport: string; mimeType: string; data: string },
) {
  const metadata = await redactWorkspaceData(db, row, {
    path: shot.path,
    viewport: shot.viewport,
    mimeType: shot.mimeType,
  });
  const [saved] = await db
    .insert(agentShots)
    .values({
      accountId: row.accountId,
      workspaceId: row.id,
      ownerUserId: row.ownerUserId,
      ...metadata,
      data: shot.data,
    })
    .returning({ id: agentShots.id });
  const recent = db
    .select({ id: agentShots.id })
    .from(agentShots)
    .where(eq(agentShots.workspaceId, row.id))
    .orderBy(desc(agentShots.createdAt))
    .limit(KEEP);
  await db.delete(agentShots).where(and(eq(agentShots.workspaceId, row.id), notInArray(agentShots.id, recent)));
  return saved!.id;
}

export async function liveShot(
  { db, ...ctx }: AuthContext & { db: Executor },
  input: { workspaceId: string; shotId: string },
) {
  const row = await workspaceMetadata(db, ctx, input.workspaceId);
  const [shot] = await db
    .select()
    .from(agentShots)
    .where(and(eq(agentShots.id, input.shotId), eq(agentShots.workspaceId, input.workspaceId)));
  if (!shot) throw notFound("Screenshot");
  const metadata = await redactWorkspaceData(db, row, { path: shot.path, viewport: shot.viewport });
  return {
    path: metadata.path,
    viewport: metadata.viewport,
    src: `data:${shot.mimeType};base64,${shot.data}`,
    createdAt: shot.createdAt.toISOString(),
  };
}
