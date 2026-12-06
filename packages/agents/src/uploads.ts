import { requireAction, schema, type Executor } from "@veltic/db";
import { notFound, type AuthContext } from "@veltic/shared";
import { and, eq, inArray } from "drizzle-orm";
import type { Draft } from "./store.ts";

/* Images the owner sends with a message: stored apart from the conversation, which refers to
   them by id, so event lists stay small. */
const { agentUploads } = schema;
export interface ImageInput {
  name: string;
  type: string;
  data: string;
}

export async function saveUploads(db: Executor, d: Draft, images: ImageInput[]) {
  if (!images.length) return [];
  const rows = await db
    .insert(agentUploads)
    .values(
      images.map((image, i) => ({
        accountId: d.accountId,
        workspaceId: d.row.id,
        ownerUserId: d.ownerUserId,
        name: image.name || `image-${i + 1}`,
        mimeType: image.type,
        data: image.data,
      })),
    )
    .returning({ id: agentUploads.id });
  return rows.map((r) => r.id);
}

/* The images themselves, for the agent's prompt. */
export async function loadUploads(db: Executor, workspaceId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await db
    .select()
    .from(agentUploads)
    .where(and(eq(agentUploads.workspaceId, workspaceId), inArray(agentUploads.id, ids)));
  return ids.flatMap((id) => rows.filter((r) => r.id === id));
}

export async function upload(
  { db, ...ctx }: AuthContext & { db: Executor },
  input: { workspaceId: string; uploadId: string },
) {
  await requireAction(db, ctx, "workspace.read", { workspaceId: input.workspaceId });
  const [row] = await loadUploads(db, input.workspaceId, [input.uploadId]);
  if (!row) throw notFound("Image");
  return { name: row.name, src: `data:${row.mimeType};base64,${row.data}` };
}
