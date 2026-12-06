import { schema } from "@veltic/db";
import type { SavedAppSetup, Workspace, WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

type AgentWorkspace = Omit<Workspace, "body"> & { body: WorkspaceBody };

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

async function fixture(source: "private" | "project" | "detected" = "private", live = false) {
  const [project] = await ctx.db.select().from(schema.projects).where(eq(schema.projects.id, ids.lumen));
  const slug = `service-${randomUUID().slice(0, 8)}`;
  const config: SavedAppSetup = {
    installCommand: "pnpm install",
    processes: [{ name: "web", command: "pnpm run web", cwd: "apps/web", port: 4137, readinessPath: "/ready" }],
    envFile: ".env.local",
    checks: ["pnpm test"],
    installTimeoutSeconds: 900,
    checkTimeoutSeconds: 600,
  };
  const [repo] = await ctx.db
    .insert(schema.repositories)
    .values({
      accountId: project!.accountId,
      projectId: ids.lumen,
      slug,
      name: slug,
      sha: "d00d123",
      files: {
        "package.json": JSON.stringify({ packageManager: "pnpm@10.29.3", scripts: { dev: "vite --port 4137" } }),
      },
      settings: source === "project" ? { sharedAppSetup: config } : {},
    })
    .returning();
  if (source === "private")
    await ctx.db.insert(schema.appSetups).values({
      accountId: project!.accountId,
      ownerUserId: "user_pawel",
      repositoryId: repo!.id,
      body: config,
      stage: "ready",
      revision: 1,
    });
  const workspaceBody: WorkspaceBody = {
    repos: [slug],
    branch: "private",
    collaborators: [],
    progress: "",
    files: {},
    terminals: [],
    usage: { limit: 10, model: 0, compute: 0 },
    ...(live ? { engine: "live" as const } : {}),
  };
  const [workspace] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({
      accountId: project!.accountId,
      projectId: ids.lumen,
      ownerUserId: "user_pawel",
      name: "Service start regression",
      slug,
      status: "done",
      body: workspaceBody,
    })
    .returning();
  return {
    repo: repo!,
    workspace: workspace!,
    config,
    input: {
      workspaceId: workspace!.id,
      expectedRevision: 0,
      repoId: repo!.id,
      processName: "web",
      expectedSetupRevision: source === "private" ? 1 : 0,
      idempotencyKey: key(),
    },
  };
}

const start = (input: Awaited<ReturnType<typeof fixture>>["input"], session = pawel) =>
  trpc(ctx.app, session, "mutation", "agents.startService", input);

describe("starting declared preview services", () => {
  it.each(["private", "project", "detected"] as const)("starts from %s setup without a terminal", async (source) => {
    const f = await fixture(source);
    const result = await start(f.input);
    expect(result.code, result.message).toBeUndefined();
    const workspace = result.data as AgentWorkspace;
    expect(workspace.status).toBe("done");
    expect(workspace.body.terminals).toMatchObject([
      { id: `app-${f.repo.slug}-web`, name: "web", repo: f.repo.slug, port: 4137, status: "running" },
    ]);
    expect(workspace.body.live?.processes).toMatchObject([
      {
        name: `${f.repo.slug}-web`,
        command: source === "detected" ? "pnpm run dev" : "pnpm run web",
        cwd: source === "detected" ? f.repo.slug : `${f.repo.slug}/apps/web`,
      },
    ]);
    expect(workspace.body.live?.queue).toBeUndefined();
    const replay = await start(f.input);
    expect(replay.data).toEqual(result.data);
  });

  it("records a durable live start without reporting that the process is running", async () => {
    const f = await fixture("private", true);
    const result = await start(f.input);
    expect(result.code, result.message).toBeUndefined();
    const workspace = result.data as AgentWorkspace;
    expect(workspace.body.terminals[0]?.status).toBe("starting");
    expect(workspace.body.live?.processes?.[0]?.status).toBe("stopped");
    expect(workspace.body.live?.queue).toMatchObject([
      { type: "process", action: "start", terminalId: `app-${f.repo.slug}-web` },
    ]);
    const replay = await start(f.input);
    expect(replay.data).toEqual(result.data);
  });

  it("ignores another developer's private setup", async () => {
    const f = await fixture("detected");
    await ctx.db.insert(schema.appSetups).values({
      accountId: f.workspace.accountId,
      ownerUserId: "user_sarah",
      repositoryId: f.repo.id,
      body: { ...f.config, processes: [{ ...f.config.processes[0]!, command: "pnpm sarah-private" }] },
    });
    const result = await start(f.input);
    expect(result.code, result.message).toBeUndefined();
    expect((result.data as AgentWorkspace).body.terminals[0]?.command).toBe("pnpm run dev");
  });

  it("refuses another owner's workspace and a repository outside the workspace", async () => {
    const f = await fixture();
    expect((await start(f.input, sarah)).code).toBe("NOT_FOUND");
    expect((await start({ ...f.input, repoId: ids.ferrymanRepo })).code).toBe("NOT_FOUND");
    const other = await fixture();
    expect((await start({ ...f.input, repoId: other.repo.id })).code).toBe("NOT_FOUND");
  });

  it("refuses stale workspace or setup revisions and undeclared process names", async () => {
    const f = await fixture();
    expect((await start({ ...f.input, expectedRevision: 1 })).code).toBe("PRECONDITION_FAILED");
    expect((await start({ ...f.input, expectedSetupRevision: 0 })).code).toBe("PRECONDITION_FAILED");
    expect((await start({ ...f.input, processName: "undeclared" })).code).toBe("BAD_REQUEST");
  });

  it("refuses a stopped workspace and preserves another repository's assigned port", async () => {
    const f = await fixture();
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ status: "stopped" })
      .where(eq(schema.agentWorkspaces.id, f.workspace.id));
    expect((await start(f.input)).code).toBe("BAD_REQUEST");
    const initial = f.workspace.body as WorkspaceBody;
    const collision = {
      id: "app-other-web",
      name: "web",
      repo: "other",
      command: "pnpm dev",
      status: "running",
      port: 4137,
      lines: [],
    };
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ status: "done", body: { ...initial, terminals: [collision] } })
      .where(eq(schema.agentWorkspaces.id, f.workspace.id));
    expect((await start(f.input)).code).toBe("BAD_REQUEST");
    const [unchanged] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, f.workspace.id));
    expect((unchanged!.body as WorkspaceBody).terminals).toEqual([collision]);
  });
});
