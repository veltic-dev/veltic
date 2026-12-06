import { schema, type Executor } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { decodeBinaryFile, type WorkspaceFileManifest } from "@veltic/shared";

/* A merged slice becomes this workspace's base without replacing its unshared work. */
export async function advanceSourceBase(
  db: Executor,
  source: { accountId: string; projectId: string; authorUserId: string; sourceWorkspaceId: string | null },
  repo: string,
  sha: string,
  changes: Record<string, string | null> = {},
) {
  if (!source.sourceWorkspaceId) return;
  const table = schema.agentWorkspaces;
  const [workspace] = await db
    .select()
    .from(table)
    .where(
      and(
        eq(table.id, source.sourceWorkspaceId),
        eq(table.accountId, source.accountId),
        eq(table.projectId, source.projectId),
        eq(table.ownerUserId, source.authorUserId),
      ),
    )
    .for("update");
  if (!workspace) return;
  const body = structuredClone(workspace.body) as {
    repos?: string[];
    baseSha?: Record<string, string>;
    gitBaseSha?: Record<string, string>;
    files?: Record<string, Record<string, string>>;
    fileManifest?: WorkspaceFileManifest;
    deletedFiles?: Record<string, string[]>;
  };
  if (!body.repos?.includes(repo)) return;
  const previous = body.baseSha?.[repo];
  if (previous === sha) return;
  if (previous) (body.gitBaseSha ??= {})[repo] ??= previous;
  (body.baseSha ??= {})[repo] = sha;
  for (const [file, content] of Object.entries(changes)) {
    if (content === null) {
      if (body.deletedFiles?.[repo]) body.deletedFiles[repo] = body.deletedFiles[repo]!.filter((path) => path !== file);
      continue;
    }
    const binary = decodeBinaryFile(content);
    const bytes = binary === null ? Buffer.from(content) : Buffer.from(binary, "base64");
    const hash = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    const metadata = body.fileManifest?.[repo]?.[file];
    if (metadata?.hash === hash) {
      body.fileManifest![repo]![file] = { ...metadata, changed: false, storage: "git", gitSha: undefined };
    }
    if (body.files?.[repo]?.[file] === content) delete body.files[repo]![file];
  }
  await db
    .update(table)
    .set({ body, revision: workspace.revision + 1, updatedAt: new Date() })
    .where(eq(table.id, workspace.id));
}
