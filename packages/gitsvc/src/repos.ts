import { randomUUID } from "node:crypto";
import { can, requireProjectMember, schedule, schema } from "@veltic/db";
import { hydrateRepository, publishedBaseFiles } from "./hosted.ts";
import { importFromGithub, liveGithub } from "./live.ts";
import { resolveGithubRepositoryCredential } from "./github-app.ts";
import {
  SETUP_PROFILES,
  VelticError,
  type CodeExport,
  type Repository,
  type RepositoryWithFiles,
  type SetupProfileId,
} from "@veltic/shared";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { tar } from "./archive.ts";
import { requireCurrentRepo, requireRepo, revisionOf, toRepo, updateRepo, type Ctx } from "./common.ts";
import { SYNC_JOB, SYNC_DELAY } from "./github.ts";
import { applyProfile } from "./setup.ts";
import { starterFiles } from "./starter.ts";
import { detectedStack } from "./stack.ts";

/* Published Git is authoritative. Database file maps and SHAs are compatibility caches. */
const { repositories } = schema;

export async function listRepos({ db, ...ctx }: Ctx, input: { projectId: string }): Promise<Repository[]> {
  await requireProjectMember(db, ctx, input.projectId);
  const rows = await db
    .select()
    .from(repositories)
    .where(and(eq(repositories.projectId, input.projectId), eq(repositories.accountId, ctx.accountId)))
    .orderBy(asc(repositories.createdAt), asc(repositories.id));
  return Promise.all(
    rows.map(async (row) =>
      toRepo(await hydrateRepository(db, row), await can(db, ctx, "project.admin", { projectId: row.projectId })),
    ),
  );
}

export async function getRepo({ db, ...ctx }: Ctx, input: { repoId: string }): Promise<RepositoryWithFiles> {
  const row = await hydrateRepository(db, await requireRepo(db, ctx, input.repoId));
  return {
    ...toRepo(row, await can(db, ctx, "project.admin", { projectId: row.projectId })),
    files: row.files as Record<string, string>,
  };
}

const duplicateName = () =>
  new VelticError("BAD_REQUEST", "A repository with that name already exists in this project.");

async function uniqueSlug(db: Ctx["db"], accountId: string, name: string) {
  const taken = new Set(
    (await db.select({ slug: repositories.slug }).from(repositories).where(eq(repositories.accountId, accountId))).map(
      (r) => r.slug,
    ),
  );
  const base = name.toLowerCase();
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

export async function createRepo(
  { db, ...ctx }: Ctx,
  input: {
    projectId: string;
    source: "new" | "github" | "starter";
    name?: string | undefined;
    remote?: string | undefined;
    stack: string;
    template?: SetupProfileId | undefined;
  },
): Promise<Repository> {
  await requireProjectMember(db, ctx, input.projectId);
  const github = input.source === "github" ? input.remote : undefined;
  const name = github ? github.split("/").pop() : input.name;
  if (!name) throw new VelticError("BAD_REQUEST", "Give the repository a name.");
  /* Creations in one account take turns, so names and slugs are checked against each other. */
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${ctx.accountId}::text || ':repositories', 0))`);
  const [clash] = await db
    .select({ id: repositories.id })
    .from(repositories)
    .where(and(eq(repositories.projectId, input.projectId), eq(repositories.name, name)));
  if (clash) throw duplicateName();
  const template = input.source === "starter" ? (input.template ?? "starter") : input.template;
  /* Live mode imports the real repository now, with this machine's gh login. */
  const repoId = randomUUID();
  const credential =
    github && liveGithub() ? await resolveGithubRepositoryCredential(db, ctx.accountId, github) : undefined;
  const imported = github && liveGithub() ? await importFromGithub(github, repoId, credential) : null;
  const files = imported
    ? imported.files
    : {
        "README.md": github
          ? `# ${name}\n\nImported from ${github}. Veltic hosts this copy; sync back to GitHub is optional.\n`
          : `# ${name}\n\nHosted in Veltic.\n`,
        ...(template ? starterFiles(name, template) : {}),
      };
  const [row] = await db
    .insert(repositories)
    .values({
      id: repoId,
      accountId: ctx.accountId,
      projectId: input.projectId,
      slug: await uniqueSlug(db, ctx.accountId, name),
      name,
      description: github
        ? "Imported from GitHub"
        : input.source === "starter"
          ? "Sample starter app"
          : "Project repository",
      stack: imported ? detectedStack(imported.files) : template ? SETUP_PROFILES[template].stack : input.stack,
      branch: imported?.branch ?? "main",
      sha: imported ? imported.sha.slice(0, 7) : revisionOf(files),
      github: github ?? null,
      sync: imported ? "synced" : github ? "syncing" : "none",
      files,
      ...(imported
        ? {
            settings: {
              ...(credential && !credential.operatorFallback
                ? {
                    githubApp: {
                      installationId: credential.installationId,
                      repositoryId: credential.githubRepositoryId,
                    },
                  }
                : {}),
              lastSync: {
                ref: imported.branch,
                sha: imported.sha.slice(0, 7),
                at: new Date().toISOString(),
                remoteSha: imported.sha,
                paths: Object.keys(imported.files),
              },
              ...(imported.skipped.length ? { skippedOnImport: imported.skipped.slice(0, 200) } : {}),
            },
          }
        : {}),
    })
    .returning();
  if (!row) throw new VelticError("BAD_REQUEST", "The repository wasn't created.");
  if (github && !imported)
    await schedule(db, {
      accountId: ctx.accountId,
      kind: SYNC_JOB,
      payload: { repoId: row.id, revision: row.revision },
      delayMs: SYNC_DELAY.import,
    });
  if (template) await applyProfile(db, ctx, row.id, template);
  return toRepo(await hydrateRepository(db, row), await can(db, ctx, "project.admin", { projectId: row.projectId }));
}

export async function updateRepoDetails(
  { db, ...ctx }: Ctx,
  input: { repoId: string; name: string; description: string; expectedRevision: number },
): Promise<Repository> {
  const row = await requireCurrentRepo(db, ctx, input.repoId, input.expectedRevision);
  const [clash] = await db
    .select({ id: repositories.id })
    .from(repositories)
    .where(
      and(eq(repositories.projectId, row.projectId), eq(repositories.name, input.name), ne(repositories.id, row.id)),
    );
  if (clash) throw duplicateName();
  return toRepo(
    await updateRepo(db, row, { name: input.name, description: input.description }),
    await can(db, ctx, "project.admin", { projectId: row.projectId }),
  );
}

/* Published source only: private working changes, conversations, secrets and app data
   never leave Veltic this way. */
export async function exportCode({ db, ...ctx }: Ctx, input: { repoId: string }): Promise<CodeExport> {
  const row = await hydrateRepository(db, await requireRepo(db, ctx, input.repoId));
  const published = Object.entries(await publishedBaseFiles(row, row.sha)).filter(
    ([path]) => !path.startsWith("/") && !path.split("/").includes(".."),
  );
  const files = Object.fromEntries(published.map(([path, content]) => [`${row.name}/${path}`, content]));
  files[`${row.name}/VELTIC_EXPORT.md`] =
    `# Published source export\n\nRepository: ${row.name}\nBranch: ${row.branch}\nRevision: ${row.sha}\n\nContains published source only.\n\nInstall project dependencies, configure environment values on your host, and run the project's build/start commands. Provision app data separately.\n`;
  return {
    repoId: row.id,
    fileName: `${row.name}-${row.sha}.tar`,
    branch: row.branch,
    sha: row.sha,
    fileCount: published.length,
    archive: tar(files).toString("base64"),
  };
}
