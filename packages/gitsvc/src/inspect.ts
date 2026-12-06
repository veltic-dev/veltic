import { notFound } from "@veltic/shared";
import { requireRepo, type Ctx } from "./common.ts";
import { hydrateRepository } from "./hosted.ts";
import { git, gitCommand, publishedPath, validPath } from "./storage.ts";

export async function inspectGit(
  { db, ...ctx }: Ctx,
  input: {
    repoId: string;
    kind: "file" | "diff" | "blame";
    file: string;
    revision?: string;
    from?: string;
  },
) {
  const row = await hydrateRepository(db, await requireRepo(db, ctx, input.repoId));
  if (!validPath(input.file)) throw notFound("File");
  const dir = publishedPath(row.id);
  const sha = input.revision ?? row.sha;
  for (const revision of [sha, ...(input.from ? [input.from] : [])]) {
    if (!/^[0-9a-f]{40}$/.test(revision)) throw notFound("Revision");
    await git(dir, "merge-base", "--is-ancestor", revision, row.sha).catch(() => {
      throw notFound("Revision");
    });
  }
  const args =
    input.kind === "file"
      ? ["show", `${sha}:${input.file}`]
      : input.kind === "blame"
        ? ["blame", "--line-porcelain", sha, "--", input.file]
        : ["diff", "--no-ext-diff", "--no-textconv", input.from ?? sha, sha, "--", input.file];
  const bytes = await gitCommand(["--git-dir", dir, ...args]).catch(() => {
    throw notFound("File");
  });
  const text = bytes.toString("utf8");
  return { sha, text: text.slice(0, 256_000) };
}
