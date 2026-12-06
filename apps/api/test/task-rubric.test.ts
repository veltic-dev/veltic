import { CliRun } from "@veltic/agents";
import { schema } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import type { Task, WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { velticPrompt } from "../../../packages/agents/src/live/prompt.ts";
import { PiRun } from "../../../packages/agents/src/live/pi-run.ts";
import { velticTools, type VelticToolHost } from "../../../packages/agents/src/live/pi-tools.ts";
import { sharedTaskContext } from "../../../packages/agents/src/live/task-context.ts";
import { loadIds } from "./fixtures/env.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, viewer: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, viewer, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "viewer"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

const mutate = (who: Session, name: string, input: object) =>
  trpc(ctx.app, who, "mutation", name, { ...input, idempotencyKey: key() });
const create = async (rubric: string[] | null) => {
  const response = await mutate(pawel, "board.createTask", {
    projectId: ids.lumen,
    title: "Export progress",
    description: "Show progress while exporting the selected date range.",
    repos: ["lumen-web"],
    rubric,
  });
  expect(response.status, response.message).toBe(200);
  return response.data as Task;
};
const changes = (task: Task) => ({
  taskId: task.id,
  title: task.title,
  description: task.description,
  status: task.status,
  assigneeUserId: task.assigneeUserId,
  priority: task.priority,
  repos: task.repos,
  blockedBy: null,
  expectedRevision: task.revision,
});

describe("shared task Done when rubric", () => {
  it("trims and bounds criteria in the task contracts", async () => {
    const created = await create(["  Export shows progress  ", "The date range stays selected."]);
    expect(created.rubric).toEqual(["Export shows progress", "The date range stays selected."]);
    const largest = await create(Array.from({ length: 8 }, () => "x".repeat(200)));
    expect(largest.rubric).toHaveLength(8);
    for (const rubric of [[], ["   "], ["x".repeat(201)], Array.from({ length: 9 }, () => "Criterion")]) {
      const response = await mutate(pawel, "board.createTask", {
        projectId: ids.lumen,
        title: "Invalid rubric",
        repos: [],
        rubric,
      });
      expect(response.code).toBe("BAD_REQUEST");
      const update = await mutate(pawel, "board.updateTask", { ...changes(created), rubric });
      expect(update.code).toBe("BAD_REQUEST");
    }
    expect((await create(null)).rubric).toBeNull();
  });

  it("checks task revisions atomically, preserves an omitted rubric and accepts removal", async () => {
    const original = await create(["The export completes."]);
    const edits = await Promise.all([
      mutate(pawel, "board.updateTask", { ...changes(original), rubric: ["The export includes all rows."] }),
      mutate(sarah, "board.updateTask", { ...changes(original), rubric: ["The export is downloadable."] }),
    ]);
    expect(edits.filter((response) => response.status === 200)).toHaveLength(1);
    expect(edits.find((response) => response.status !== 200)?.code).toBe("PRECONDITION_FAILED");
    const edited = edits.find((response) => response.status === 200)!.data as Task;
    expect(edited.revision).toBe(original.revision + 1);
    const renamed = await mutate(pawel, "board.updateTask", { ...changes(edited), title: "Export is clear" });
    expect(renamed.data.rubric).toEqual(edited.rubric);
    const removed = await mutate(pawel, "board.updateTask", { ...changes(renamed.data as Task), rubric: null });
    expect(removed.data.rubric).toBeNull();
    const events = await ctx.db.select().from(schema.taskEvents).where(eq(schema.taskEvents.taskId, original.id));
    expect(events.filter((event) => event.kind === "updated").map((event) => event.data)).toEqual([
      { fields: ["rubric"] },
      { fields: ["title"] },
      { fields: ["rubric"] },
    ]);
  });

  it("lets viewers read criteria while preventing edits and foreign task access", async () => {
    const task = await create(["The selected date range appears in the report."]);
    const read = await trpc(ctx.app, viewer, "query", "board.getTask", { taskId: task.id });
    expect(read.data.task.rubric).toEqual(task.rubric);
    const edit = await mutate(viewer, "board.updateTask", { ...changes(task), rubric: ["Changed by a viewer."] });
    expect(edit.code).toBe("NOT_FOUND");
    const added = await mutate(viewer, "board.createTask", {
      projectId: ids.lumen,
      title: "Viewer task",
      repos: [],
      rubric: ["Changed by a viewer."],
    });
    expect(added.code).toBe("NOT_FOUND");
    expect((await trpc(ctx.app, olga, "query", "board.getTask", { taskId: task.id })).code).toBe("NOT_FOUND");
    expect((await trpc(ctx.app, sarah, "query", "board.getTask", { taskId: ids.fry12 })).code).toBe("NOT_FOUND");
  });

  it("puts the definition of done in get_task_context, pi instructions and each CLI context", async () => {
    const task = await create(["Progress is announced to screen readers.", "The selected date range stays visible."]);
    const [original] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
    const row = { ...original!, taskId: task.id };
    const expected =
      "Done when (definition of done):\n- Progress is announced to screen readers.\n- The selected date range stays visible.";
    expect(await sharedTaskContext(ctx.db, row)).toContain(expected);
    expect(await sharedTaskContext(ctx.db, { ...row, projectId: ids.ferryman })).toBe("");
    expect(await velticPrompt(ctx.db, row)).toContain(expected);
    const agentd = {} as Agentd;
    const pi = new PiRun({ db: ctx.db, secret: "test", gatewayUrl: "http://gateway", log: () => {} }, row, agentd);
    const host = (pi as unknown as { host(): VelticToolHost }).host();
    const tool = velticTools(host).find((entry) => entry.name === "get_task_context")!;
    const result = await tool.execute("rubric", {}, undefined, undefined, {} as Parameters<typeof tool.execute>[4]);
    expect(result.content).toMatchObject([{ type: "text", text: expect.stringContaining(expected) }]);
    for (const source of ["claude", "codex", "grok", "muse"] as const) {
      const written: Record<string, string> = {};
      const cli = new CliRun(
        { db: ctx.db, secret: "test", log: () => {} },
        { ...row, body: row.body as WorkspaceBody },
        { writeFiles: async (files: Record<string, string>) => Object.assign(written, files) } as unknown as Agentd,
        source,
      );
      const exposed = cli as unknown as { state(first: boolean): Promise<string>; configure(): Promise<void> };
      expect(await exposed.state(false)).toContain(expected);
      await exposed.configure();
      expect(Object.values(written).join("\n").includes(expected)).toBe(source !== "muse");
      expect(Object.values(written).join("\n")).not.toContain("You are a rubric grader");
    }
  });
});
