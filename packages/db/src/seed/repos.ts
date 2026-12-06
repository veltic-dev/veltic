import { eq } from "drizzle-orm";
import type { Executor } from "../client.ts";
import { repositories } from "../schema/repos.ts";
import type { World } from "./world.ts";

/* Each repository's AGENTS.md on its published branch (mockups-mvp/memory.js
   MEM_REPO_SEEDS): agent instructions live in Git and change through review. */
const AGENTS_MD: Record<string, string> = {
  "lumen-web":
    "# Agent instructions for lumen-web\n\n- Start the web app with `pnpm dev`; it serves on port 3000.\n- Install dependencies with `npm install`.\n- Reuse components in src/components before adding new ones.\n",
  "lumen-api":
    "# Agent instructions for lumen-api\n\n- The API serves on port 4000 and needs DATABASE_URL.\n- Add a route test for every new endpoint.\n",
  "ferryman-core":
    "# Agent instructions for ferryman-core\n\n- Keep CSV parsing streaming; files can be larger than 1 GB.\n",
};

/* This area's demo data beyond the core seed (index.ts). */
export async function seedRepos(db: Executor, world: World) {
  for (const [slug, text] of Object.entries(AGENTS_MD)) {
    const id = world.repoIds.get(slug);
    if (!id) continue;
    const [repo] = await db.select({ files: repositories.files }).from(repositories).where(eq(repositories.id, id));
    const files = (repo?.files ?? {}) as Record<string, string>;
    if (!("AGENTS.md" in files))
      await db
        .update(repositories)
        .set({ files: { ...files, "AGENTS.md": text } })
        .where(eq(repositories.id, id));
  }
}
