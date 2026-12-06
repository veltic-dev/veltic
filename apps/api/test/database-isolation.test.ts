import { schema } from "@veltic/db";
import { git, gitCommand } from "@veltic/gitsvc";
import { eq } from "drizzle-orm";
import { glob, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { cloneDatabase } from "./database.ts";

it("keeps prepared database rows and private Git objects independent in each clone", async () => {
  const first = await cloneDatabase();
  const firstGit = process.env.VELTIC_GIT_DIR!;
  try {
    const second = await cloneDatabase();
    const secondGit = process.env.VELTIC_GIT_DIR!;
    try {
      const [repo] = await first.db.select().from(schema.repositories).limit(1);
      if (!repo) throw new Error("Seed repository missing");
      await first.db
        .update(schema.repositories)
        .set({ name: "Private clone edit" })
        .where(eq(schema.repositories.id, repo.id));
      const [unchanged] = await second.db.select().from(schema.repositories).where(eq(schema.repositories.id, repo.id));
      expect(unchanged!.name).toBe(repo.name);

      let checked = 0;
      for await (const alternate of glob("private/*/*.git/objects/info/alternates", { cwd: secondGit })) {
        const file = path.join(secondGit, alternate);
        const objects = (await readFile(file, "utf8")).trim();
        expect(objects.startsWith(`${secondGit}${path.sep}published${path.sep}`)).toBe(true);
        await git(path.resolve(file, "../../.."), "cat-file", "-e", "HEAD^{tree}");
        checked++;
      }
      expect(checked).toBeGreaterThan(0);

      const firstRepo = path.join(firstGit, "published", `${repo.id}.git`);
      const secondRepo = path.join(secondGit, "published", `${repo.id}.git`);
      const privateBlob = (
        await gitCommand(["--git-dir", firstRepo, "hash-object", "-w", "--stdin"], { input: "Private clone bytes" })
      )
        .toString()
        .trim();
      await expect(git(secondRepo, "cat-file", "-e", privateBlob)).rejects.toThrow("Git command failed");
    } finally {
      await second.drop();
    }
  } finally {
    await first.drop();
  }
});
