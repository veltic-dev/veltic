import { eq } from "drizzle-orm";
import type { Executor } from "../client.ts";
import * as s from "../schema/index.ts";
import mockup from "./mockup.json" with { type: "json" };
import type { World } from "./world.ts";

/* The board's demo data beyond the core seed (index.ts).
   - Sarah's LUM-19 snapshot comes from the mockups as-is; packages/board fills in its
     version, candidate and checks when it first reads it.
   - Each workspace records the published revision it started from (the mockups' baseSha),
     so a snapshot shared after main moves is reported as stale rather than silently rebased.
   - Aldera gets one merged snapshot of Pawel's, so a published review exists in a project
     Sarah isn't a member of. */
export async function seedBoard(db: Executor, world: World) {
  const shas = new Map(mockup.seed.repositories.map((r) => [r.id, r.sha]));
  for (const id of world.workspaceIds.values()) {
    const [w] = await db.select().from(s.agentWorkspaces).where(eq(s.agentWorkspaces.id, id));
    const body = (w?.body ?? {}) as { repos?: string[]; baseSha?: Record<string, string> };
    if (!w || body.baseSha) continue;
    const baseSha = Object.fromEntries((body.repos ?? []).map((r) => [r, shas.get(r) ?? ""]));
    await db
      .update(s.agentWorkspaces)
      .set({ body: { ...body, baseSha } })
      .where(eq(s.agentWorkspaces.id, id));
  }

  const task = world.taskIds.get("ACU-1");
  const readme = mockup.seed.repositories.find((r) => r.id === "aldera")?.files["README.md"];
  if (!task || !readme) return;
  await db.insert(s.sharedChanges).values({
    accountId: world.accountId,
    projectId: world.project("aldera"),
    taskId: task,
    authorUserId: world.userId("pawel"),
    status: "merged",
    body: {
      checks: { passed: 2, failed: 0 },
      changes: [{ repo: "aldera", file: "README.md", base: "# aldera\n", baseSha: "b17c0de", content: readme }],
      mergeResults: { aldera: { merged: true, sha: "d30c104" } },
    },
  });
}
