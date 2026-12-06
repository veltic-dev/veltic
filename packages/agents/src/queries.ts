import { projectAccessCondition, requireAction, requireOwnWorkspace, requireProjectMember, schema } from "@veltic/db";
import { publishedFile, publishedFileManifest } from "@veltic/gitsvc";
import {
  binaryFile,
  orderedPaths,
  notFound,
  type AgentEvent,
  type Workspace,
  type WorkspaceBody,
  type WorkingChange,
} from "@veltic/shared";
import { and, asc, eq, gt } from "drizzle-orm";
import { projectRepos, toWorkspace, type Ctx, type RepoInfo } from "./store.ts";
import { redactWorkspaceData } from "./redaction.ts";
import { workspaceMetadata, workspaceViewColumns } from "./workspace-view.ts";
import { INLINE_FILE_BYTES } from "./file-store.ts";

/* Reads of your private workspaces. Every read is scoped to the caller as owner and still
   requires membership of the workspace's project. */
const { agentWorkspaces, agentEvents } = schema;

/* Working files that differ from project main (app.js changedFiles): by repository, then
   in the order the files were added. */
export function changedFiles(
  body: Pick<
    WorkspaceBody,
    "repos" | "files" | "fileOrder" | "fileWarnings" | "deletedFiles" | "fileManifest" | "fileStorageVersion"
  >,
  repos: RepoInfo[],
): WorkingChange[] {
  return (body.repos ?? []).flatMap((slug) => {
    const main = repos.find((r) => r.slug === slug)?.files ?? {};
    const files = body.files?.[slug] ?? {};
    return [...new Set([...orderedPaths(body, slug), ...(body.deletedFiles?.[slug] ?? [])])]
      .filter(
        (file) =>
          body.deletedFiles?.[slug]?.includes(file) ||
          (body.fileManifest?.[slug]?.[file]
            ? body.fileManifest[slug]![file]!.changed
            : file in files && main[file] !== files[file]),
      )
      .map((file) => ({
        repo: slug,
        file,
        content: files[file] ?? "",
        base: main[file] ?? "",
        ...(body.deletedFiles?.[slug]?.includes(file) ? { deleted: true } : {}),
        binary:
          body.fileManifest?.[slug]?.[file]?.kind !== undefined && body.fileManifest[slug]![file]!.kind !== "text"
            ? { size: body.fileManifest[slug]![file]!.size, mime: null, preview: null }
            : (binaryFile(files[file] ?? "", file) ?? binaryFile(main[file] ?? "", file)),
      }));
  });
}

/* Lists carry a summary body: no file contents, checkpoints or attachments, the last few
   terminal lines, and the number of changed files. Detail reads also omit repository contents. */
function summary(body: WorkspaceBody, changeCount: number): Record<string, unknown> {
  const {
    files: _files,
    checkpoints: _checkpoints,
    context,
    delegation: _delegation,
    previewReports,
    appData: _appData,
    ...rest
  } = body;
  return {
    ...rest,
    terminals: (body.terminals ?? []).map((t) => ({ ...t, lines: t.lines.slice(-4) })),
    ...(context
      ? { context: { instructions: context.instructions, references: context.references, attachments: [] } }
      : {}),
    previewReports: (previewReports ?? []).map((r) => ({ ...r, screenshot: undefined })),
    changeCount,
  };
}

export async function listMine({ db, ...ctx }: Ctx, input: { projectId?: string | undefined }): Promise<Workspace[]> {
  if (input.projectId) await requireProjectMember(db, ctx, input.projectId);
  const rows = await db
    .select(workspaceViewColumns)
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.accountId, ctx.accountId),
        projectAccessCondition(ctx, agentWorkspaces.projectId),
        eq(agentWorkspaces.ownerUserId, ctx.userId),
        input.projectId ? eq(agentWorkspaces.projectId, input.projectId) : undefined,
      ),
    )
    .orderBy(asc(agentWorkspaces.createdAt), asc(agentWorkspaces.id));
  return Promise.all(
    rows.map(async (row) => {
      const body = row.body as unknown as WorkspaceBody;
      return redactWorkspaceData(db, row, {
        ...toWorkspace(row),
        body: summary(
          body,
          Object.values(body.fileManifest ?? {})
            .flatMap((files) => Object.values(files))
            .filter((file) => file.changed).length +
            Object.values(body.deletedFiles ?? {}).reduce((count, paths) => count + paths.length, 0),
        ),
      });
    }),
  );
}

export async function get({ db, ...ctx }: Ctx, input: { workspaceId: string }): Promise<Workspace> {
  await requireAction(db, ctx, "workspace.read", { workspaceId: input.workspaceId });
  const [row] = await db
    .select(workspaceViewColumns)
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.id, input.workspaceId),
        eq(agentWorkspaces.accountId, ctx.accountId),
        eq(agentWorkspaces.ownerUserId, ctx.userId),
      ),
    );
  if (!row) throw notFound("Workspace");
  return redactWorkspaceData(db, row, toWorkspace(row));
}

export async function events(
  { db, ...ctx }: Ctx,
  input: { workspaceId: string; after: number },
): Promise<AgentEvent[]> {
  const row = await workspaceMetadata(db, ctx, input.workspaceId);
  const rows = await db
    .select()
    .from(agentEvents)
    .where(
      and(
        eq(agentEvents.workspaceId, input.workspaceId),
        eq(agentEvents.ownerUserId, ctx.userId),
        gt(agentEvents.seq, input.after),
      ),
    )
    .orderBy(asc(agentEvents.seq))
    .limit(500);
  return redactWorkspaceData(
    db,
    row,
    rows.map((e) => ({
      seq: e.seq,
      kind: e.kind,
      text: e.text,
      data: e.data as Record<string, unknown>,
      createdAt: e.createdAt.toISOString(),
    })),
  );
}

export async function changes({ db, ...ctx }: Ctx, input: { workspaceId: string }) {
  const row = await requireOwnWorkspace(db, ctx, input.workspaceId);
  const body = row.body as unknown as WorkspaceBody;
  const repos = await projectRepos(db, ctx.accountId, row.projectId, body.repos ?? []);
  const changed = changedFiles(body, repos);
  for (const change of changed) {
    const metadata = body.fileManifest?.[change.repo]?.[change.file];
    if (metadata?.kind === "text" && metadata.size > INLINE_FILE_BYTES) {
      change.message = "This text file is too large to display in a diff. Open Files for its metadata.";
      continue;
    }
    if (change.binary || repos.find((repo) => repo.slug === change.repo)?.files[change.file] !== undefined) continue;
    const [repository] = await db
      .select()
      .from(schema.repositories)
      .where(
        and(
          eq(schema.repositories.accountId, ctx.accountId),
          eq(schema.repositories.projectId, row.projectId),
          eq(schema.repositories.slug, change.repo),
        ),
      );
    if (!repository) continue;
    const base = (await publishedFileManifest(repository))[change.file];
    if (base && base.size > INLINE_FILE_BYTES) {
      change.message = "The published version is too large to display in a diff.";
      continue;
    }
    if (base) change.base = (await publishedFile(repository, repository.sha, change.file)) ?? "";
  }
  return redactWorkspaceData(db, row, {
    changes: changed,
    baseSha: Object.fromEntries(repos.map((r) => [r.slug, body.baseSha?.[r.slug] ?? r.sha])),
    warnings: [
      ...(body.fileWarnings ?? []),
      ...repos.flatMap((repo) => (repo.fileWarnings ?? []).map((warning) => ({ repo: repo.slug, ...warning }))),
    ].filter(
      (warning, index, warnings) =>
        warnings.findIndex((other) => other.repo === warning.repo && other.file === warning.file) === index,
    ),
  });
}
