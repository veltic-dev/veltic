import { backfillWorkspaceFiles } from "@veltic/agents";
import { schema } from "@veltic/db";
import { encodeBinaryFile, type WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { cloneDatabase } from "./database.ts";

let ctx: Awaited<ReturnType<typeof cloneDatabase>>;
let workspaceId: string | undefined;
beforeAll(async () => {
  ctx = await cloneDatabase();
  await backfillWorkspaceFiles(ctx.db);
});
afterEach(async () => {
  if (workspaceId) await ctx.db.delete(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspaceId));
  workspaceId = undefined;
});
afterAll(async () => {
  await ctx?.drop();
});

async function missingRepository() {
  const [seed] = await ctx.db.select().from(schema.agentWorkspaces).limit(1);
  if (!seed) throw new Error("Seed workspace missing");
  const body: WorkspaceBody = {
    ...(seed.body as WorkspaceBody),
    repos: ["missing-repository"],
    files: {
      "missing-repository": {
        "small.txt": "preserve me",
        "large.bin": encodeBinaryFile(Buffer.alloc(300_000, 3).toString("base64")),
      },
    },
    baseSha: {},
    fileManifest: undefined,
    fileStorageVersion: undefined,
    fileWarnings: [],
    checkpoints: [],
  };
  const id = crypto.randomUUID();
  const [workspace] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({ ...seed, id, slug: `fallback-${id}`, body })
    .returning();
  if (!workspace) throw new Error("Fallback fixture missing");
  workspaceId = workspace.id;
  return workspace;
}

it("names overflow files when a migration sandbox is unavailable", async () => {
  const workspace = await missingRepository();
  let calls = 0;
  const result = await backfillWorkspaceFiles(ctx.db, 1, {
    checkpointFallback: async (id, repo, files) => {
      calls += 1;
      expect(id).toBe(workspace.id);
      expect(repo).toBe("missing-repository");
      expect(Object.keys(files)).toEqual(["large.bin"]);
      return false;
    },
  });
  expect(result.updated).toBe(1);
  expect(calls).toBe(1);
  const [saved] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id));
  if (!saved) throw new Error("Migrated workspace missing");
  expect((saved.body as WorkspaceBody).files["missing-repository"]).toEqual({ "small.txt": "preserve me" });
  expect((saved.body as WorkspaceBody).fileManifest?.["missing-repository"]?.["large.bin"]).toMatchObject({
    changed: true,
    storage: "sandbox",
  });
  const events = await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, workspace.id));
  expect(
    events.some((event) => event.text.includes("large.bin") && event.text.includes("too large to keep inline")),
  ).toBe(true);
});

it("keeps the entire legacy row when a reachable sandbox cannot make Git retention verifiable", async () => {
  const workspace = await missingRepository();
  let calls = 0;
  await expect(
    backfillWorkspaceFiles(ctx.db, 1, {
      checkpointFallback: async () => {
        calls += 1;
        return true;
      },
    }),
  ).rejects.toThrow("Legacy row contents were kept");
  expect(calls).toBe(1);
  const [saved] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id));
  expect(saved?.body).toEqual(workspace.body);
  const events = await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, workspace.id));
  expect(events).toEqual([]);
});

it("keeps the entire legacy row when a reachable sandbox fails to checkpoint", async () => {
  const workspace = await missingRepository();
  await expect(
    backfillWorkspaceFiles(ctx.db, 1, {
      checkpointFallback: async () => {
        throw new Error("Private Git push failed");
      },
    }),
  ).rejects.toThrow("repair Git connectivity and retry startup");
  const [saved] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id));
  expect(saved?.body).toEqual(workspace.body);
});
