import { jsonText, schema, secretsLiveSecret, type Db, type Executor } from "@veltic/db";
import { agentdFor } from "@veltic/sandbox";
import type { WorkspaceBody } from "@veltic/shared";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { compactWorkspaceFiles, FILE_STORAGE_VERSION } from "./file-store.ts";
import { redactWorkspaceData } from "./redaction.ts";

type CheckpointFallback = (workspaceId: string, repo: string, files: Record<string, string | null>) => Promise<boolean>;

async function checkpointSandbox(
  db: Executor,
  workspace: { id: string; accountId: string; ownerUserId: string },
  repo: string,
) {
  const [box] = await db
    .select()
    .from(schema.sandboxes)
    .where(
      and(
        eq(schema.sandboxes.workspaceId, workspace.id),
        eq(schema.sandboxes.accountId, workspace.accountId),
        eq(schema.sandboxes.ownerUserId, workspace.ownerUserId),
      ),
    );
  if (box?.state !== "running") return false;
  const agentd = agentdFor(
    { ...box, headers: box.headers as Record<string, string> },
    workspace.id,
    secretsLiveSecret(),
  );
  const health = await agentd.health().catch(() => null);
  if (!health?.ok) return false;
  await agentd.syncGit(repo);
  return true;
}

/* A bounded, locked data migration. Git writes precede removing row content, so a crash
   leaves either the old row or a durable private checkpoint. Immutable commits may be retried. */
export async function backfillWorkspaceFiles(
  db: Db,
  batchSize = 10,
  options: { checkpointFallback?: CheckpointFallback } = {},
) {
  const { agentWorkspaces, agentEvents, agentTranscripts } = schema;
  let cursor: string | undefined;
  let updated = 0;
  for (;;) {
    const batch = await db
      .select({ id: agentWorkspaces.id })
      .from(agentWorkspaces)
      .where(
        and(
          sql`coalesce(${agentWorkspaces.body}->>'fileStorageVersion', '0') <> ${String(FILE_STORAGE_VERSION)}`,
          cursor ? gt(agentWorkspaces.id, cursor) : undefined,
        ),
      )
      .orderBy(asc(agentWorkspaces.id))
      .limit(batchSize);
    if (!batch.length) break;
    for (const item of batch)
      await db.transaction(async (tx) => {
        const [row] = await tx.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, item.id)).for("update");
        if (!row || (row.body as WorkspaceBody).fileStorageVersion === FILE_STORAGE_VERSION) return;
        const body = await redactWorkspaceData(tx, row, structuredClone(row.body as WorkspaceBody));
        const events: Array<{ text: string; data: Record<string, unknown> }> = [];
        await compactWorkspaceFiles(tx, row, body, {
          migration: true,
          event: (text, data) => events.push({ text, data }),
          checkpointFallback: (repo, files) =>
            options.checkpointFallback
              ? options.checkpointFallback(row.id, repo, files)
              : checkpointSandbox(tx, row, repo),
        });
        const retained = Object.entries(body.fileManifest ?? {}).flatMap(([repo, files]) =>
          Object.entries(files)
            .filter(([, file]) => file.changed && file.storage === "git")
            .map(([path]) => `${repo}/${path}`),
        );
        if (retained.length)
          events.push({
            text: `File storage migration retained working changes in private Git: ${retained.join(", ")}`,
            data: { files: retained },
          });
        await tx.update(agentWorkspaces).set({ body }).where(eq(agentWorkspaces.id, row.id));
        // Legacy transcript bases were another repository-content cache; the live runner
        // now asks agentd for changed files and does not need these bytes.
        await tx.update(agentTranscripts).set({ base: {} }).where(eq(agentTranscripts.workspaceId, row.id));
        if (events.length) {
          const [last] = await tx
            .select({ seq: sql<number>`coalesce(max(${agentEvents.seq}), 0)` })
            .from(agentEvents)
            .where(eq(agentEvents.workspaceId, row.id));
          await tx.insert(agentEvents).values(
            events.map((event, index) => ({
              accountId: row.accountId,
              ownerUserId: row.ownerUserId,
              workspaceId: row.id,
              seq: Number(last?.seq ?? 0) + index + 1,
              kind: "system",
              text: event.text,
              data: sql`${jsonText(event.data)}::jsonb`,
            })),
          );
        }
        updated += 1;
      });
    cursor = batch.at(-1)!.id;
  }
  return { updated };
}
