import { requireAction, schema, type Executor } from "@veltic/db";
import { notFound, type AuthContext, type WorkspaceBody } from "@veltic/shared";
import { and, eq, getTableColumns, sql } from "drizzle-orm";

/* Workspace reads and mutation responses never carry repository file bytes. */
export function workspaceViewBody(value: Record<string, unknown>): Record<string, unknown> {
  const { files: _files, publishedBaseFiles: _base, ...body } = value;
  const checkpoints = body.checkpoints as WorkspaceBody["checkpoints"];
  return {
    ...body,
    files: {},
    ...(checkpoints
      ? { checkpoints: checkpoints.map(({ files: _snapshot, ...checkpoint }) => ({ ...checkpoint, files: {} })) }
      : {}),
  };
}

const body = schema.agentWorkspaces.body;
export const workspaceViewColumns = {
  ...getTableColumns(schema.agentWorkspaces),
  body: sql<
    Record<string, unknown>
  >`(${body} - 'files' - 'publishedBaseFiles' - 'checkpoints') || jsonb_build_object('files', '{}'::jsonb, 'checkpoints', coalesce((select jsonb_agg(checkpoint - 'files') from jsonb_array_elements(coalesce(${body}->'checkpoints', '[]'::jsonb)) checkpoint), '[]'::jsonb))`,
};

export async function workspaceMetadata(db: Executor, ctx: AuthContext, workspaceId: string) {
  await requireAction(db, ctx, "workspace.read", { workspaceId });
  const workspace = schema.agentWorkspaces;
  const [row] = await db
    .select({
      id: workspace.id,
      accountId: workspace.accountId,
      ownerUserId: workspace.ownerUserId,
      projectId: workspace.projectId,
      engine: sql<string>`${workspace.body}->>'engine'`,
      nativeBuildRequest: sql<WorkspaceBody["nativeBuildRequest"]>`${workspace.body}->'nativeBuildRequest'`,
      projectDeletion: sql<boolean>`${workspace.body}->'projectDeletion'`,
    })
    .from(workspace)
    .where(
      and(eq(workspace.id, workspaceId), eq(workspace.accountId, ctx.accountId), eq(workspace.ownerUserId, ctx.userId)),
    );
  if (!row || row.projectDeletion) throw notFound("Workspace");
  return row;
}
