import { runDueJobs } from "@veltic/db";
import type { ExploreSource, FirstRun, Project, ProjectOverview, Workspace } from "@veltic/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

/* The launcher's server side: the overview, New project with its simulated first run, and
   Explore → Build. Jobs run with a clock an hour ahead, so the whole first run settles in one
   call and the test never sleeps. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
const settle = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 3_600_000), 60);
const query = async <T>(s: Session, name: string, input: object) => {
  const res = await trpc(ctx.app, s, "query", name, input);
  expect(res.code, name).toBeUndefined();
  return res.data as T;
};
const mutate = (s: Session, name: string, input: object) =>
  trpc(ctx.app, s, "mutation", name, { ...input, idempotencyKey: key() });
const workspace = (s: Session, workspaceId: string) => query<Workspace>(s, "agents.get", { workspaceId });
const setupOf = async (s: Session, workspaceId: string) => (await workspace(s, workspaceId)).body.setup as FirstRun;
const events = (s: Session, workspaceId: string) =>
  query<Array<{ kind: string; text: string; data: Record<string, unknown> }>>(s, "agents.events", {
    workspaceId,
    after: 0,
  });
const create = async (s: Session, input: Record<string, unknown>) => {
  const res = await mutate(s, "projects.create", { source: "veltic", model: "GPT-6 Astra", ...input });
  expect(res.code, JSON.stringify(res)).toBeUndefined();
  return res.data as { project: Project; workspaceId: string; taskId: string };
};

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
});
afterAll(() => ctx?.stop());

describe("overview", () => {
  it("counts repositories and open tasks in the projects you're a member of", async () => {
    const projects = await query<Project[]>(pawel, "projects.list", {});
    const lumen = projects.find((p) => p.slug === "lumen")!;
    const mine = await query<ProjectOverview[]>(pawel, "projects.overview", {});
    expect(mine.map((o) => o.projectId)).toEqual(projects.map((p) => p.id));
    expect(mine.find((o) => o.projectId === lumen.id)).toEqual({ projectId: lumen.id, repositories: 2, openTasks: 5 });
    const hers = await query<ProjectOverview[]>(sarah, "projects.overview", {});
    expect(hers.map((o) => o.projectId)).toEqual([lumen.id]);
  });

  it("gives the organisation's mark and Pawel's Today pins", async () => {
    const me = await query<{ accountSlug: string; accountMark: { color: string }; prefs: { today?: string[] } }>(
      pawel,
      "account.me",
      {},
    );
    expect(me.accountSlug).toBe("larkspur");
    expect(me.accountMark.color).toBe("slate");
    const projects = await query<Project[]>(pawel, "projects.list", {});
    expect(me.prefs.today).toEqual(["lumen", "ferryman"].map((s) => projects.find((p) => p.slug === s)!.id));
  });
});

describe("new project", () => {
  it("creates a private project with its repository, first task and agent, then sets it up", async () => {
    const created = await create(pawel, {
      name: "Yoga Studio",
      prompt: "A booking page for a yoga studio with a weekly schedule",
      preset: "fullstack",
      icon: "🧘",
      color: "teal",
      limit: 20,
    });
    expect(created.project).toMatchObject({
      name: "Yoga Studio",
      key: "YOG",
      stage: "build",
      icon: "🧘",
      color: "teal",
    });
    expect(created.project.memberIds).toEqual(["user_pawel"]);
    expect((await query<Project[]>(sarah, "projects.list", {})).map((p) => p.name)).not.toContain("Yoga Studio");
    const hidden = await trpc(ctx.app, sarah, "query", "board.listTasks", { projectId: created.project.id });
    expect(hidden.code).toBe("NOT_FOUND");

    const started = await workspace(pawel, created.workspaceId);
    expect(started).toMatchObject({ name: "First version", status: "starting", model: "GPT-6 Astra" });
    expect(started.body.usage).toMatchObject({ limit: 20 });
    const tasks = await query<Array<{ key: string; status: string; title: string }>>(pawel, "board.listTasks", {
      projectId: created.project.id,
    });
    expect(tasks).toEqual([
      expect.objectContaining({
        key: "YOG-1",
        status: "doing",
        title: "A booking page for a yoga studio with a weekly schedule",
      }),
    ]);

    await settle();
    const setup = await setupOf(pawel, created.workspaceId);
    expect(setup.done).toBe(true);
    expect(Object.values(setup.steps).every((s) => s.done)).toBe(true);
    expect(setup.suggestions).toBe("open");
    expect(setup.tasks.map((t) => t.title)).toEqual([
      "Build booking page for a yoga studio",
      "Add sign-in",
      "Add weekly schedule",
      "Add a smoke test for the main flow",
    ]);
    const ready = await workspace(pawel, created.workspaceId);
    expect(ready.status).toBe("running");
    expect(ready.body.progress).toBe("Ready for your next instruction");
    const kinds = (await events(pawel, created.workspaceId)).map((e) => e.kind);
    expect(kinds).toEqual(["user", "system", "agent", "agent", "suggestions", "next"]);
  });

  it("adds the suggested tasks you pick to the shared board once", async () => {
    const created = await create(pawel, { name: "Reading List", prompt: "A reading list with tags", preset: "custom" });
    await settle();
    const added = await mutate(pawel, "projects.addSuggestedTasks", {
      workspaceId: created.workspaceId,
      selected: [0, 2],
    });
    expect((added.data as FirstRun).added).toEqual(["REA-2", "REA-3"]);
    const tasks = await query<Array<{ key: string; status: string }>>(pawel, "board.listTasks", {
      projectId: created.project.id,
    });
    expect(tasks.map((t) => [t.key, t.status])).toEqual([
      ["REA-1", "doing"],
      ["REA-2", "todo"],
      ["REA-3", "todo"],
    ]);
    const again = await mutate(pawel, "projects.addSuggestedTasks", {
      workspaceId: created.workspaceId,
      selected: [1],
    });
    expect(again.code).toBe("BAD_REQUEST");
    const dismiss = await mutate(pawel, "projects.dismissSuggestedTasks", { workspaceId: created.workspaceId });
    expect(dismiss.code).toBe("BAD_REQUEST");
  });

  it("asks about the database when an imported repository needs one, and continues after the answer", async () => {
    const created = await create(pawel, {
      name: "Shop",
      prompt: "https://github.com/acme/shop-front",
      preset: "repo",
    });
    expect(created.project.description).toBe("Imported from acme/shop-front");
    await settle();
    const waiting = await workspace(pawel, created.workspaceId);
    expect(waiting.status).toBe("waiting");
    expect((waiting.body.setup as FirstRun).blocked).toBe("secret");
    const question = (await events(pawel, created.workspaceId)).find((e) => e.kind === "question");
    expect(question?.text).toContain("DATABASE_URL");

    const notYours = await mutate(sarah, "projects.answerSetup", { workspaceId: created.workspaceId, choice: "later" });
    expect(notYours.code).toBe("NOT_FOUND");
    const answered = await mutate(pawel, "projects.answerSetup", { workspaceId: created.workspaceId, choice: "later" });
    expect(answered.data).toMatchObject({ databaseChoice: "later", blocked: null });
    await settle();
    const done = await workspace(pawel, created.workspaceId);
    expect((done.body.setup as FirstRun).done).toBe(true);
    const api = (done.body.terminals as Array<{ service?: string; status: string }>).find((t) => t.service === "api");
    expect(api?.status).toBe("failed");
    expect(done.body.files).toEqual({});
    const file = await query<{ content: string }>(pawel, "agents.file", {
      workspaceId: created.workspaceId,
      repo: "shop-front",
      path: "package.json",
    });
    expect(JSON.parse(file.content).scripts.build).toBe("vite build");
  });

  it("waits for AI access instead of switching to paid AI", async () => {
    const created = await create(sarah, {
      name: "Habits",
      prompt: "A habit tracker with streaks",
      preset: "custom",
      source: "claude",
      model: "Claude Opus 5.5",
    });
    await settle();
    const paused = await workspace(sarah, created.workspaceId);
    expect(paused.status).toBe("paused");
    expect((paused.body.setup as FirstRun).blocked).toBe("ai");
    const me = await query<{ prefsRevision: number }>(sarah, "account.me", {});
    await mutate(sarah, "account.updatePrefs", {
      patch: { aiConnections: { claude: { status: "connected", label: "Sarah’s Claude" } } },
      expectedRevision: me.prefsRevision,
    });
    await settle();
    const ready = await workspace(sarah, created.workspaceId);
    expect(ready.status).toBe("running");
    expect((ready.body.setup as FirstRun).done).toBe(true);
  });

  it("refuses an invalid brief and replays an idempotent retry", async () => {
    const bad = await mutate(pawel, "projects.create", {
      name: "X",
      prompt: "",
      preset: "fullstack",
      source: "veltic",
      model: "GPT-6 Astra",
    });
    expect(bad.code).toBe("BAD_REQUEST");
    const k = key();
    const input = {
      name: "Twice",
      prompt: "An internal tool",
      preset: "custom",
      source: "veltic",
      model: "GPT-6 Astra",
    };
    const first = await trpc(ctx.app, pawel, "mutation", "projects.create", { ...input, idempotencyKey: k });
    const retry = await trpc(ctx.app, pawel, "mutation", "projects.create", { ...input, idempotencyKey: k });
    expect(retry.data).toEqual(first.data);
    const names = (await query<Project[]>(pawel, "projects.list", {})).filter((p) => p.name === "Twice");
    expect(names).toHaveLength(1);
  });

  it("gives projects created at the same moment their own slugs, keys and repositories", async () => {
    const input = { name: "Twin", prompt: "A twin project", preset: "custom" };
    const [a, b] = await Promise.all([create(pawel, input), create(sarah, input)]);
    expect(new Set([a.project.slug, b.project.slug]).size).toBe(2);
    expect(new Set([a.project.key, b.project.key]).size).toBe(2);
  });

  it("is reachable on /v1", async () => {
    const res = await v1(ctx.app, { token: pawel.token }, "POST", "/v1/projects", {
      body: {
        name: "Api Made",
        prompt: "A command-line tool with tests",
        preset: "custom",
        source: "veltic",
        model: "GPT-6 Astra",
      },
      headers: { "idempotency-key": key() },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.project).toMatchObject({ name: "Api Made", slug: "api-made" });
  });
});

describe("explore to build", () => {
  it("publishes your drafted mockups, then converts the project with screen and decision tasks", async () => {
    const created = await create(pawel, {
      name: "Habit Garden",
      prompt: "Mockups for a habit tracker with streaks and reminders",
      preset: "explore",
    });
    expect(created.project.stage).toBe("explore");
    await settle();
    const before = await query<ExploreSource>(pawel, "projects.exploreSource", { projectId: created.project.id });
    expect(before.screens).toEqual([]);
    expect(before.unpublished.map((u) => u.file).sort()).toEqual([
      "mockups/index.html",
      "mockups/reminders.html",
      "mockups/streaks.html",
    ]);
    expect(before.questions).toEqual(["Who is the first user?", "What should the first version leave out?"]);

    const published = (await mutate(pawel, "projects.publishExplore", { projectId: created.project.id }))
      .data as ExploreSource;
    expect(published.unpublished).toEqual([]);
    expect(published.screens.map((s) => s.title)).toEqual(["Home", "Reminders", "Streaks"]);
    expect(published.repo.sha).not.toBe(before.repo.sha);

    const stale = await mutate(pawel, "projects.startBuilding", {
      projectId: created.project.id,
      stack: "fullstack",
      screens: ["mockups/index.html"],
      questions: [],
      brief: "",
      expectedRevision: published.revision + 1,
    });
    expect(stale.code).toBe("PRECONDITION_FAILED");
    const built = await mutate(pawel, "projects.startBuilding", {
      projectId: created.project.id,
      stack: "fullstack",
      screens: ["mockups/index.html", "mockups/streaks.html"],
      questions: [0],
      brief: "",
      expectedRevision: published.revision,
    });
    expect(built.code).toBeUndefined();
    const result = built.data as { project: Project; taskKeys: string[] };
    expect(result.project.stage).toBe("build");
    expect(result.project.settings.explore).toMatchObject({ repoName: "habit-garden", sha: published.repo.sha });
    expect(result.taskKeys).toEqual([2, 3, 4].map((n) => `${result.project.key}-${n}`));
    const tasks = await query<Array<{ key: string; title: string; repos: string[]; extras: Record<string, unknown> }>>(
      pawel,
      "board.listTasks",
      { projectId: created.project.id },
    );
    expect(tasks.slice(1).map((t) => t.title)).toEqual([
      "Build the Home screen",
      "Build the Streaks screen",
      "Decide: Who is the first user?",
    ]);
    expect(tasks[1]!.repos).toEqual(["habit-garden-app"]);
    expect(tasks[3]!.extras).toEqual({ decision: true });
    const repos = await query<Array<{ name: string }>>(pawel, "repos.list", { projectId: created.project.id });
    expect(repos.map((r) => r.name)).toEqual(["habit-garden", "habit-garden-app"]);
    const again = await trpc(ctx.app, pawel, "query", "projects.exploreSource", { projectId: created.project.id });
    expect(again.code).toBe("BAD_REQUEST");
  });
});
