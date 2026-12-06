import { schema, type Executor } from "@veltic/db";
import {
  checkpointWorkspaceFiles,
  publishedFileManifest,
  publishedFile,
  privateWorkspaceFile,
  retainWorkspaceGitFiles,
} from "@veltic/gitsvc";
import { binaryFile, decodeBinaryFile, VelticError, type WorkspaceBody, type WorkspaceFile } from "@veltic/shared";
import { and, eq, inArray } from "drizzle-orm";
import { createHash } from "node:crypto";

export const INLINE_FILE_BYTES = 256 * 1024;
export const INLINE_TOTAL_BYTES = 2 * 1024 * 1024;
export const WORKSPACE_BODY_BYTES = 4 * 1024 * 1024;
export const FILE_STORAGE_VERSION = 1;
type Scope = { id: string; accountId: string; projectId: string };
type Warning = NonNullable<WorkspaceBody["fileWarnings"]>[number];

export function fileMetadata(content: string, path: string): WorkspaceFile {
  const binary = decodeBinaryFile(content);
  const bytes = binary === null ? Buffer.from(content) : Buffer.from(binary, "base64");
  const image = binaryFile(content, path)?.mime;
  return {
    size: bytes.length,
    kind: image ? "image" : binary !== null ? "binary" : "text",
    hash: createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"),
    changed: true,
  };
}

export function assertWorkspaceBudget(body: unknown) {
  const size = Buffer.byteLength(JSON.stringify(body));
  if (size > WORKSPACE_BODY_BYTES)
    throw new VelticError(
      "BAD_REQUEST",
      `Workspace record exceeds the 4 MiB size budget (${size} bytes). Store file content in Git or the sandbox.`,
    );
}

/* All paths in the manifest, only changed text in files. A failed checkpoint refuses a
   normal write; the startup migration records omissions explicitly before removing bytes. */
export async function compactWorkspaceFiles(
  db: Executor,
  scope: Scope,
  body: WorkspaceBody,
  options: {
    migration?: boolean;
    event?: (text: string, data: Record<string, unknown>) => void;
    checkpointFallback?: (repo: string, files: Record<string, string | null>) => Promise<boolean>;
  } = {},
) {
  const repos = body.repos ?? [];
  const rows = repos.length
    ? await db
        .select()
        .from(schema.repositories)
        .where(
          and(
            eq(schema.repositories.accountId, scope.accountId),
            eq(schema.repositories.projectId, scope.projectId),
            inArray(schema.repositories.slug, repos),
          ),
        )
    : [];
  const baselines = new Map<string, Record<string, WorkspaceFile>>();
  for (const row of rows) {
    if ((row.settings as { importPending?: boolean }).importPending) continue;
    try {
      const manifest = await publishedFileManifest(row, body.baseSha?.[row.slug] ?? row.sha);
      baselines.set(
        row.slug,
        Object.fromEntries(Object.entries(manifest).map(([p, m]) => [p, { ...m, changed: false }])),
      );
    } catch (error) {
      if (!options.migration) throw error;
      baselines.set(row.slug, {});
    }
  }
  let inlineBytes = 0;
  const warnings: Warning[] = [...(body.fileWarnings ?? []).filter((w) => !w.reason.startsWith("Inline storage:"))];
  const compact = async (
    target: Pick<WorkspaceBody, "files" | "fileManifest" | "deletedFiles">,
    checkpoint = false,
    bases = baselines,
  ) => {
    const inline: WorkspaceBody["files"] = {};
    const manifests: NonNullable<WorkspaceBody["fileManifest"]> = {};
    for (const slug of new Set([...repos, ...Object.keys(target.files ?? {})])) {
      const baseline = bases.get(slug) ?? {};
      const manifest = {
        ...baseline,
        ...Object.fromEntries(Object.entries(target.fileManifest?.[slug] ?? {}).filter(([, file]) => file.changed)),
      };
      for (const [path, metadata] of Object.entries(manifest))
        if (metadata.changed && metadata.hash === baseline[path]?.hash) manifest[path] = baseline[path]!;
      const changed: Record<string, string | null> = {};
      const oversized: string[] = [];
      inline[slug] = {};
      for (const [path, content] of Object.entries(target.files?.[slug] ?? {})) {
        const metadata = fileMetadata(content, path);
        if (metadata.hash === baseline[path]?.hash) {
          manifest[path] = baseline[path]!;
          continue;
        }
        const previous = target.fileManifest?.[slug]?.[path];
        manifest[path] = { ...metadata, storage: "sandbox" };
        const canInline =
          !checkpoint &&
          metadata.kind === "text" &&
          metadata.size <= INLINE_FILE_BYTES &&
          inlineBytes + metadata.size <= INLINE_TOTAL_BYTES;
        if (canInline) {
          inline[slug]![path] = content;
          inlineBytes += metadata.size;
        }
        if (!canInline) {
          if (previous?.hash === metadata.hash && previous.storage === "git" && previous.gitSha)
            manifest[path] = previous;
          else changed[path] = content;
          oversized.push(path);
        }
      }
      for (const path of target.deletedFiles?.[slug] ?? []) {
        delete manifest[path];
      }
      if (Object.keys(changed).length) {
        for (const path of target.deletedFiles?.[slug] ?? []) changed[path] = null;
        const row = rows.find((r) => r.slug === slug);
        const retain = async () => {
          if (!row) throw new Error("Repository is unavailable");
          const retained = await checkpointWorkspaceFiles(row, scope.id, changed);
          for (const path of Object.keys(changed))
            if (manifest[path]) manifest[path] = { ...manifest[path]!, storage: "git", gitSha: retained.sha };
        };
        try {
          await retain();
        } catch (error) {
          if (!options.migration) throw error;
          let checkpointed = false;
          try {
            checkpointed = (await options.checkpointFallback?.(slug, changed)) ?? false;
            if (checkpointed) await retain();
          } catch {
            throw new VelticError(
              "BAD_REQUEST",
              `File storage migration stopped for ${scope.id}/${slug}: a sandbox checkpoint or Git retention could not be verified. Legacy row contents were kept; repair Git connectivity and retry startup.`,
            );
          }
          if (!checkpointed)
            options.event?.(
              `File storage migration: too large to keep inline; still in the sandbox and Git where available: ${slug}: ${oversized.join(", ")}`,
              { repo: slug, files: oversized, reason: error instanceof Error ? error.message : String(error) },
            );
        }
      }
      const row = rows.find((r) => r.slug === slug);
      const pending = Object.fromEntries(
        Object.entries(manifest)
          .filter(([path, metadata]) => metadata.changed && !metadata.gitSha && inline[slug]![path] === undefined)
          .map(([path, metadata]) => [path, metadata.hash]),
      );
      if (row && Object.keys(pending).length) {
        const retained = await retainWorkspaceGitFiles(row, scope.id, pending);
        for (const [path, metadata] of Object.entries(retained))
          manifest[path] = { ...manifest[path]!, storage: "git", gitSha: metadata.gitSha };
      }
      if (!checkpoint)
        for (const [path, metadata] of Object.entries(manifest)) {
          if (!metadata.changed || metadata.storage === "git" || inline[slug]![path] !== undefined) continue;
          warnings.push({
            repo: slug,
            file: path,
            size: metadata.size,
            limit: INLINE_FILE_BYTES,
            reason: "Inline storage: too large to keep inline; still in the sandbox and Git where available.",
          });
        }
      manifests[slug] = manifest;
    }
    target.files = inline;
    target.fileManifest = manifests;
  };
  await compact(body);
  for (const cp of body.checkpoints ?? []) {
    if (!Object.values(cp.files ?? {}).some((files) => Object.keys(files).length)) continue;
    const cpBases = new Map<string, Record<string, WorkspaceFile>>();
    for (const row of rows) {
      try {
        const manifest = await publishedFileManifest(row, cp.baseSha?.[row.slug] ?? row.sha);
        cpBases.set(
          row.slug,
          Object.fromEntries(Object.entries(manifest).map(([p, m]) => [p, { ...m, changed: false }])),
        );
      } catch {
        cpBases.set(row.slug, {});
      }
    }
    await compact(cp, true, cpBases);
  }
  const legacy = body as unknown as Record<string, unknown>;
  delete legacy.publishedBaseFiles;
  for (const packet of body.delegation?.packets ?? []) {
    if (!Array.isArray(packet.artifacts)) continue;
    const artifacts = packet.artifacts as Array<Record<string, unknown>>;
    const snapshot = {
      files: {} as WorkspaceBody["files"],
      fileManifest: {} as NonNullable<WorkspaceBody["fileManifest"]>,
    };
    for (const artifact of artifacts) {
      if (
        typeof artifact.content !== "string" ||
        !artifact.content ||
        typeof artifact.repo !== "string" ||
        typeof artifact.file !== "string"
      )
        continue;
      (snapshot.files[artifact.repo] ??= {})[artifact.file] = artifact.content;
    }
    if (Object.keys(snapshot.files).length) await compact(snapshot, true);
    for (const artifact of artifacts) {
      const metadata =
        typeof artifact.repo === "string" && typeof artifact.file === "string"
          ? snapshot.fileManifest[artifact.repo]?.[artifact.file]
          : undefined;
      if (metadata) artifact.fileMetadata = metadata;
      delete artifact.content;
    }
  }
  body.fileWarnings = warnings.filter(
    (warning) => body.fileManifest?.[warning.repo]?.[warning.file]?.storage !== "git",
  );
  body.fileStorageVersion = FILE_STORAGE_VERSION;
  assertWorkspaceBudget(body);
}

export async function workingFileContent(
  db: Executor,
  scope: Scope,
  body: Pick<WorkspaceBody, "files" | "fileManifest" | "baseSha" | "deletedFiles">,
  slug: string,
  path: string,
) {
  if (body.deletedFiles?.[slug]?.includes(path)) return null;
  if (body.files?.[slug]?.[path] !== undefined) return body.files[slug]![path]!;
  const [row] = await db
    .select()
    .from(schema.repositories)
    .where(
      and(
        eq(schema.repositories.accountId, scope.accountId),
        eq(schema.repositories.projectId, scope.projectId),
        eq(schema.repositories.slug, slug),
      ),
    );
  if (!row) return null;
  const metadata = body.fileManifest?.[slug]?.[path];
  if (metadata?.changed)
    return metadata.storage === "git" && metadata.gitSha
      ? privateWorkspaceFile(row, scope.id, path, metadata.gitSha)
      : null;
  return publishedFile(row, body.baseSha?.[slug] ?? row.sha, path);
}
