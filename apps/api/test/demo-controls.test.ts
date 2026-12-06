import { runDueJobs, schema } from "@veltic/db";
import { noteGithubPush } from "@veltic/gitsvc";
import { SAMPLE_ISSUE, type Automation, type Workspace } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

/* Demonstration controls stay in mock mode and are refused in live mode, where they would
   write made-up state into real repositories, reviews and workspaces. Their real
   counterparts: checking GitHub for changes, and automations created from Start agent. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
interface Repo {
  id: string;
  slug: string;
  github: string | null;
  sync: string;
  revision: number;
  settings: { githubCheck?: { state: string; moved?: boolean }; lastSync?: { remoteSha?: string } };
}

beforeAll(async () => {
  ctx = await startApp();
  const sarah = await signIn(ctx.app, "sarah");
  pawel = await signIn(ctx.app, "pawel");
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());
afterEach(() => vi.unstubAllEnvs());

const m = (name: string, input: object) => trpc(ctx.app, pawel, "mutation", name, { ...input, idempotencyKey: key() });
const q = async <T>(name: string, input: object) => (await trpc(ctx.app, pawel, "query", name, input)).data as T;
const runJobs = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 30_000), 100);
const lumenWeb = async () =>
  (await q<Repo[]>("repos.list", { projectId: ids.lumen })).find((repo) => repo.slug === "lumen-web")!;
const agent = {
  projectId: "",
  name: "Weekday dependency check",
  prompt: "Check dependencies against main. Last run: {{last_run}}.",
  source: "veltic",
  model: "GPT-6 Astra",
  workMode: "build",
  limit: 10,
  target: "managed",
};

describe("checking GitHub for changes", () => {
  it("runs as a durable job and reports what it found", async () => {
    const repo = (await q<Repo[]>("repos.list", { projectId: ids.lumen })).find(
      (r) => r.github && ["synced", "ahead"].includes(r.sync),
    )!;
    const started = await m("repos.checkGithub", { repoId: repo.id, expectedRevision: repo.revision });
    expect(started.code).toBeUndefined();
    expect((started.data as Repo).settings.githubCheck?.state).toBe("checking");
    const again = await m("repos.checkGithub", { repoId: repo.id, expectedRevision: repo.revision });
    expect(again.code).toBe("PRECONDITION_FAILED");
    await runJobs();
    const checked = await q<Repo>("repos.get", { repoId: repo.id });
    expect(checked.sync).toBe(repo.sync);
    expect(checked.settings.githubCheck).toMatchObject({ state: "done", moved: false });
  });

  it("schedules a check only for someone else's push in live mode", async () => {
    const repo = (await q<Repo[]>("repos.list", { projectId: ids.lumen })).find(
      (r) => r.github && ["synced", "ahead"].includes(r.sync),
    )!;
    const [row] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, repo.id));
    const sha = "a".repeat(40);
    expect(await noteGithubPush(ctx.db, row!.accountId, repo.id, sha)).toBe(false);
    vi.stubEnv("MODEL_MODE", "live");
    await ctx.db
      .update(schema.repositories)
      .set({
        settings: { ...(row!.settings as object), lastSync: { ref: "main", sha: row!.sha, at: "", remoteSha: sha } },
      })
      .where(eq(schema.repositories.id, repo.id));
    expect(await noteGithubPush(ctx.db, row!.accountId, repo.id, sha)).toBe(false);
    expect(await noteGithubPush(ctx.db, row!.accountId, repo.id, "b".repeat(40))).toBe(true);
    const jobs = await ctx.db
      .select()
      .from(schema.jobs)
      .where(and(eq(schema.jobs.kind, "repos.checkGithub"), eq(schema.jobs.accountId, row!.accountId)));
    expect(jobs.some((job) => (job.payload as { after?: string }).after === "b".repeat(40))).toBe(true);
    await ctx.db.delete(schema.jobs).where(eq(schema.jobs.kind, "repos.checkGithub"));
    await ctx.db
      .update(schema.repositories)
      .set({ settings: row!.settings })
      .where(eq(schema.repositories.id, repo.id));
  });
});

describe("demonstration controls in live mode", () => {
  it("refuse to write simulated state", async () => {
    const repo = await lumenWeb();
    const shares = await q<Array<{ id: string }>>("board.listSharedChanges", { projectId: ids.lumen });
    const automations = await q<Automation[]>("settings.listAutomations", {});
    vi.stubEnv("MODEL_MODE", "live");
    const attempts = [
      m("repos.simulateGithubPush", { repoId: repo.id, expectedRevision: repo.revision }),
      m("repos.simulateIdle", { workspaceId: ids.pawelLumen }),
      ...(shares[0] ? [m("board.interruptMerge", { shareId: shares[0].id })] : []),
      m("settings.automationAction", { automationId: automations[0]!.id, action: "simulate" }),
      m("agents.interrupt", { workspaceId: ids.pawelLumen, expectedRevision: 0 }),
      m("agents.recover", { workspaceId: ids.pawelLumen, expectedRevision: 0 }),
      m("repos.connect", { projectId: ids.lumen, repoId: repo.id, scope: "issues", expectedRevision: 0 }),
      m("repos.setConnectionStatus", { projectId: ids.lumen, status: "expired", expectedRevision: 0 }),
      m("repos.importIssue", { projectId: ids.lumen }),
      m("repos.sendGuide", { projectId: ids.lumen, workspaceId: ids.pawelLumen }),
    ];
    for (const result of await Promise.all(attempts)) {
      expect(result.code).toBe("BAD_REQUEST");
      expect(result.message).toMatch(/isn't available in live mode/);
    }
    vi.unstubAllEnvs();
    expect((await lumenWeb()).sync).toBe(repo.sync);
  });

  it("refuse the sample connection and worker interruption over /v1 too", async () => {
    const repo = await lumenWeb();
    vi.stubEnv("MODEL_MODE", "live");
    const post = (url: string, body: object, revision?: number) =>
      v1(ctx.app, pawel, "POST", url, {
        body,
        headers: { "idempotency-key": key(), ...(revision === undefined ? {} : { "if-match": String(revision) }) },
      });
    const attempts = [
      post(`/v1/projects/${ids.lumen}/connection`, { repoId: repo.id, scope: "issues" }, 0),
      post(`/v1/projects/${ids.lumen}/connection/status`, { status: "expired" }, 0),
      post(`/v1/projects/${ids.lumen}/connection/import-issue`, {}),
      post(`/v1/projects/${ids.lumen}/connection/send-guide`, { workspaceId: ids.pawelLumen }),
      post(`/v1/workspaces/${ids.pawelLumen}/interrupt`, {}, 0),
      post(`/v1/workspaces/${ids.pawelLumen}/recover`, {}, 0),
    ];
    for (const result of await Promise.all(attempts)) {
      expect(result.status, JSON.stringify(result.body)).toBe(400);
      expect(result.body.error.message).toMatch(/isn't available in live mode/);
    }
    vi.unstubAllEnvs();
    const tasks = await q<Array<{ title: string }>>("board.listTasks", { projectId: ids.lumen });
    expect(tasks.some((task) => task.title === SAMPLE_ISSUE.title)).toBe(false);
  });

  it("still run in mock mode", async () => {
    const repo = await lumenWeb();
    const pushed = await m("repos.simulateGithubPush", { repoId: repo.id, expectedRevision: repo.revision });
    expect(pushed.code).toBeUndefined();
    expect((pushed.data as Repo).sync).toBe("conflict");
  });

  it("refuses a repository that already diverged", async () => {
    const diverged = (await q<Repo[]>("repos.list", { projectId: ids.lumen })).find((r) => r.sync === "conflict")!;
    const result = await m("repos.checkGithub", { repoId: diverged.id, expectedRevision: diverged.revision });
    expect(result.code).toBe("BAD_REQUEST");
  });
});

describe("starting an agent on a schedule or trigger", () => {
  it("creates a waiting agent and its automation together", async () => {
    const repo = await lumenWeb();
    const result = await m("settings.startAutomation", {
      ...agent,
      projectId: ids.lumen,
      repoIds: [repo.id],
      automation: {
        when: { kind: "schedule", every: "weekdays", time: "09:00", tz: "Europe/Warsaw" },
        perRun: 1,
        cap: 20,
        report: "attention",
      },
    });
    expect(result.code, result.message).toBeUndefined();
    const { workspace, automation } = result.data as { workspace: Workspace; automation: Automation };
    expect(workspace.status).toBe("stopped");
    expect(workspace.body.pending).toBeUndefined();
    expect(workspace.body.progress).toMatch(/^Waiting for its first run · Every weekday at 9:00/);
    expect(automation).toMatchObject({
      workspaceId: workspace.id,
      prompt: agent.prompt,
      status: "active",
      when: { kind: "schedule", every: "weekdays", time: "09:00" },
    });
    expect(automation.nextRun).not.toBeNull();
    const events = await ctx.db
      .select()
      .from(schema.agentEvents)
      .where(eq(schema.agentEvents.workspaceId, workspace.id));
    expect(events.some((event) => event.kind === "user")).toBe(false);
    expect(events.map((event) => event.text).join("\n")).toMatch(/Automation set up · Every weekday at 9:00/);

    const run = await m("settings.automationAction", { automationId: automation.id, action: "run-now" });
    expect(run.code, run.message).toBeUndefined();
    const [started] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, workspace.id));
    expect(started!.status).not.toBe("stopped");
  });

  it("creates a GitHub trigger on a synced repository", async () => {
    const repo = await lumenWeb();
    const result = await m("settings.startAutomation", {
      ...agent,
      name: "Labelled issues",
      prompt: "Investigate GitHub issue {{issue.number}}: {{issue.title}}.",
      projectId: ids.lumen,
      repoIds: [repo.id],
      automation: {
        when: { kind: "trigger", event: "github.issue", repo: repo.id, label: "bug", hook: "" },
        perRun: 0.5,
        cap: 5,
        report: "quiet",
      },
    });
    expect(result.code, result.message).toBeUndefined();
    expect((result.data as { automation: Automation }).automation.when).toMatchObject({
      kind: "trigger",
      event: "github.issue",
      repo: repo.id,
      label: "bug",
    });
  });

  it("creates nothing when the automation is invalid", async () => {
    const repo = await lumenWeb();
    const before = await q<Workspace[]>("agents.listMine", { projectId: ids.lumen });
    const unsynced = (await q<Repo[]>("repos.list", { projectId: ids.lumen })).find((r) => !r.github);
    const attempts = [
      {
        when: { kind: "trigger", event: "github.push", repo: unsynced?.id ?? "", label: "", hook: "" },
        perRun: 1,
        cap: 20,
        report: "attention",
      },
      { when: { kind: "schedule", every: "daily", time: "09:00", tz: "UTC" }, perRun: 5, cap: 2, report: "attention" },
    ];
    for (const automation of attempts) {
      const result = await m("settings.startAutomation", {
        ...agent,
        projectId: ids.lumen,
        repoIds: [repo.id],
        automation,
      });
      expect(result.code).toBe("BAD_REQUEST");
    }
    expect(await q<Workspace[]>("agents.listMine", { projectId: ids.lumen })).toHaveLength(before.length);
  });

  it("refuses events nothing sends in live mode", async () => {
    const repo = await lumenWeb();
    vi.stubEnv("MODEL_MODE", "live");
    const result = await m("settings.startAutomation", {
      ...agent,
      projectId: ids.lumen,
      repoIds: [repo.id],
      automation: {
        when: { kind: "trigger", event: "webhook", repo: "", label: "", hook: "abc" },
        perRun: 1,
        cap: 20,
        report: "attention",
      },
    });
    expect(result.code).toBe("BAD_REQUEST");
    expect(result.message).toMatch(/Nothing sends that event yet/);
  });
});
