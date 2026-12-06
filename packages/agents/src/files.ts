import { requireAction, schema, type Executor } from "@veltic/db";
import { publishedFile, publishedFileManifest, privateWorkspaceFile } from "@veltic/gitsvc";
import { agentdFor } from "@veltic/sandbox";
import { binaryFile, decodeBinaryFile, encodeBinaryFile, notFound, type AuthContext } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { fileMetadata } from "./file-store.ts";
import { redactWorkspaceData } from "./redaction.ts";

type FileInfo = {
  size: number;
  kind: "text" | "image" | "binary";
  hash: string;
  changed: boolean;
  storage?: "git" | "sandbox";
  gitSha?: string;
};
type FileCtx = AuthContext & { db: Executor; secret?: string };
const TEXT_LIMIT = 256 * 1024;
const IMAGE_LIMIT = 10_000_000;

/* Authorize before fetching file metadata or contacting Git or the sandbox. */
async function source({ db, ...ctx }: FileCtx, workspaceId: string, repo: string, checkpointId?: string) {
  await requireAction(db, ctx, "workspace.read", { workspaceId });
  const [workspace] = await db
    .select({
      id: schema.agentWorkspaces.id,
      accountId: schema.agentWorkspaces.accountId,
      ownerUserId: schema.agentWorkspaces.ownerUserId,
      projectId: schema.agentWorkspaces.projectId,
      repos: sql<string[]>`${schema.agentWorkspaces.body}->'repos'`,
      engine: sql<string>`${schema.agentWorkspaces.body}->>'engine'`,
      baseSha: sql<Record<string, string>>`${schema.agentWorkspaces.body}->'baseSha'`,
      checkpoints: checkpointId
        ? sql<
            Array<{
              id: string;
              baseSha: Record<string, string>;
              fileManifest?: Record<string, Record<string, FileInfo>>;
            }>
          >`(select jsonb_agg(checkpoint - 'files') from jsonb_array_elements(coalesce(${schema.agentWorkspaces.body}->'checkpoints', '[]'::jsonb)) checkpoint where checkpoint->>'id' = ${checkpointId})`
        : sql<null>`null`,
      manifest: sql<Record<string, FileInfo>>`${schema.agentWorkspaces.body}->'fileManifest'->${repo}`,
      deleted: sql<string[]>`${schema.agentWorkspaces.body}->'deletedFiles'->${repo}`,
      projectDeletion: sql<boolean>`${schema.agentWorkspaces.body}->'projectDeletion'`,
    })
    .from(schema.agentWorkspaces)
    .where(
      and(
        eq(schema.agentWorkspaces.id, workspaceId),
        eq(schema.agentWorkspaces.accountId, ctx.accountId),
        eq(schema.agentWorkspaces.ownerUserId, ctx.userId),
      ),
    );
  if (!workspace || workspace.projectDeletion || !workspace.repos?.includes(repo)) throw notFound("Repository");
  const [repository] = await db
    .select()
    .from(schema.repositories)
    .where(
      and(
        eq(schema.repositories.accountId, ctx.accountId),
        eq(schema.repositories.projectId, workspace.projectId),
        eq(schema.repositories.slug, repo),
      ),
    );
  if (!repository) throw notFound("Repository");
  const checkpoint = checkpointId ? workspace.checkpoints?.find((item) => item.id === checkpointId) : null;
  if (checkpointId && !checkpoint) throw notFound("Checkpoint");
  if (checkpoint) {
    workspace.baseSha = checkpoint.baseSha;
    workspace.manifest = checkpoint.fileManifest?.[repo] ?? {};
    workspace.deleted = [];
  }
  const manifest: Record<string, FileInfo> =
    workspace.manifest ??
    Object.fromEntries(
      Object.entries(await publishedFileManifest(repository, workspace.baseSha?.[repo] ?? repository.sha)).map(
        ([path, info]) => [path, { ...info, changed: false }],
      ),
    );
  for (const deleted of workspace.deleted ?? []) delete manifest[deleted];
  return { workspace, repository, manifest };
}

export async function listFiles(
  ctx: FileCtx,
  input: { workspaceId: string; repo: string; cursor?: string | undefined; limit: number },
) {
  const { workspace, manifest } = await source(ctx, input.workspaceId, input.repo);
  const paths = Object.keys(manifest)
    .sort()
    .filter((path) => !input.cursor || path > input.cursor);
  const page = paths.slice(0, input.limit);
  return redactWorkspaceData(ctx.db, workspace, {
    entries: page.map((path) => ({ path, ...manifest[path]! })),
    nextCursor: paths.length > input.limit ? page.at(-1)! : null,
  });
}

function validPath(path: string) {
  return (
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    path.split("/").every((part) => part && part !== "." && part !== ".." && part !== ".git")
  );
}

export async function readFile(
  ctx: FileCtx,
  input: { workspaceId: string; repo: string; path: string; checkpointId?: string | undefined },
) {
  const { workspace, repository, manifest } = await source(ctx, input.workspaceId, input.repo, input.checkpointId);
  if (!validPath(input.path)) throw notFound("File");
  const info = manifest[input.path];
  if (!info) throw notFound("File");
  const metadata = await redactWorkspaceData(ctx.db, workspace, {
    path: input.path,
    size: info.size,
    kind: info.kind,
    hash: info.hash,
    changed: info.changed,
  });
  if (info.kind === "binary") return metadata;
  const limit = info.kind === "image" ? IMAGE_LIMIT : TEXT_LIMIT;
  if (info.size > limit)
    return { ...metadata, message: `This file is too large to display (${info.size} bytes; limit ${limit} bytes).` };
  let content: string | null = null;
  if (!input.checkpointId && workspace.engine === "live" && ctx.secret) {
    const [box] = await ctx.db
      .select()
      .from(schema.sandboxes)
      .where(
        and(
          eq(schema.sandboxes.workspaceId, workspace.id),
          eq(schema.sandboxes.accountId, ctx.accountId),
          eq(schema.sandboxes.ownerUserId, ctx.userId),
        ),
      );
    if (box?.state === "running") {
      const file = await agentdFor({ ...box, headers: box.headers as Record<string, string> }, workspace.id, ctx.secret)
        .readFile(`${input.repo}/${input.path}`, { binary: info.kind === "image" })
        .catch(() => null);
      if (file && !file.missing) content = file.content ?? (file.base64 ? encodeBinaryFile(file.base64) : null);
    }
  }
  if (content === null && info.changed) {
    const [inline] = input.checkpointId
      ? []
      : await ctx.db
          .select({
            content: sql<string | null>`${schema.agentWorkspaces.body}->'files'->${input.repo}->>${input.path}`,
          })
          .from(schema.agentWorkspaces)
          .where(eq(schema.agentWorkspaces.id, workspace.id));
    content =
      inline?.content ??
      (info.storage === "git" && info.gitSha
        ? await privateWorkspaceFile(repository, workspace.id, input.path, info.gitSha)
        : null);
  }
  if (content === null && !info.changed)
    content = await publishedFile(repository, workspace.baseSha?.[input.repo] ?? repository.sha, input.path);
  if (content === null)
    return { ...metadata, message: "This working file is retained in the sandbox. Start the workspace to read it." };
  const raw = decodeBinaryFile(content);
  const bytes = raw === null ? Buffer.byteLength(content) : Buffer.from(raw, "base64").length;
  if (bytes > limit) return { ...metadata, size: bytes, message: "This file is too large to display." };
  const binary = binaryFile(content, input.path);
  if (binary) {
    const safeText = raw === null ? await redactWorkspaceData(ctx.db, workspace, content) : content;
    const src = binary.mime
      ? raw === null
        ? `data:${binary.mime},${encodeURIComponent(safeText)}`
        : `data:${binary.mime};base64,${raw}`
      : undefined;
    return redactWorkspaceData(ctx.db, workspace, { ...metadata, size: bytes, ...(src ? { src } : {}) });
  }
  return redactWorkspaceData(ctx.db, workspace, {
    ...metadata,
    size: bytes,
    content,
    hash: fileMetadata(content, input.path).hash,
  });
}
