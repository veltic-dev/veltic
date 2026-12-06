import { requireProjectMember, schema } from "@veltic/db";
import { notFound, VelticError, type AgentNote } from "@veltic/shared";
import { and, asc, eq } from "drizzle-orm";
import type { Ctx } from "./store.ts";
import { redactWorkspaceData } from "./redaction.ts";

/* Private project notes: decisions a developer pins for their own agents in one project
   (continuity.js). Teammates never see them; new approaches capture the included ones. */
const { agentNotes } = schema;
const toNote = (n: typeof agentNotes.$inferSelect): AgentNote => ({
  id: n.id,
  projectId: n.projectId,
  title: n.title,
  body: n.body,
  source: n.source,
  include: n.include,
  updatedAt: n.updatedAt.toISOString(),
});
const mine = (ctx: Omit<Ctx, "db">, projectId: string) =>
  and(
    eq(agentNotes.accountId, ctx.accountId),
    eq(agentNotes.ownerUserId, ctx.userId),
    eq(agentNotes.projectId, projectId),
  );

export async function notes({ db, ...ctx }: Ctx, input: { projectId: string }): Promise<AgentNote[]> {
  await requireProjectMember(db, ctx, input.projectId);
  const rows = await db.select().from(agentNotes).where(mine(ctx, input.projectId)).orderBy(asc(agentNotes.createdAt));
  return redactWorkspaceData(
    db,
    { accountId: ctx.accountId, projectId: input.projectId, ownerUserId: ctx.userId },
    rows.map(toNote),
  );
}

export async function saveNote(
  { db, ...ctx }: Ctx,
  input: {
    projectId: string;
    noteId?: string | undefined;
    title: string;
    body: string;
    source: string;
    include: boolean;
  },
): Promise<AgentNote> {
  await requireProjectMember(db, ctx, input.projectId);
  const values = await redactWorkspaceData(
    db,
    { accountId: ctx.accountId, projectId: input.projectId, ownerUserId: ctx.userId },
    {
      title: input.title,
      body: input.body,
      source: input.source,
      include: input.include,
      updatedAt: new Date(),
    },
  );
  if (input.noteId) {
    const [row] = await db
      .update(agentNotes)
      .set(values)
      .where(and(mine(ctx, input.projectId), eq(agentNotes.id, input.noteId)))
      .returning();
    if (!row) throw notFound("Note");
    return toNote(row);
  }
  const existing = await db.select({ id: agentNotes.id }).from(agentNotes).where(mine(ctx, input.projectId));
  if (existing.length >= 20)
    throw new VelticError("BAD_REQUEST", "Keep up to 20 private notes per project. Edit or remove a note first.");
  const [row] = await db
    .insert(agentNotes)
    .values({ accountId: ctx.accountId, projectId: input.projectId, ownerUserId: ctx.userId, ...values })
    .returning();
  return toNote(row!);
}

export async function removeNote({ db, ...ctx }: Ctx, input: { noteId: string }) {
  const [note] = await db
    .select()
    .from(agentNotes)
    .where(
      and(
        eq(agentNotes.id, input.noteId),
        eq(agentNotes.accountId, ctx.accountId),
        eq(agentNotes.ownerUserId, ctx.userId),
      ),
    );
  if (!note) throw notFound("Note");
  await requireProjectMember(db, ctx, note.projectId);
  await db.delete(agentNotes).where(eq(agentNotes.id, note.id));
  return { id: note.id };
}
