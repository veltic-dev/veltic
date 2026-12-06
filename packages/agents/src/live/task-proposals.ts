import type { Db } from "@veltic/db";
import { liveFirstRun, proposedTasks, type ProposedTask } from "@veltic/shared";
import type { Draft, Row } from "../store.ts";
import { update } from "./common.ts";

/* suggest_tasks: a live agent proposes tasks for the shared board. They land in the owner's
   private conversation as a "suggestions" card; only the owner's accept
   (projects.acceptProposedTasks) creates board tasks, through packages/board. */
export const SUGGESTED_TASKS_REPLY = (count: number) =>
  `The owner sees ${count === 1 ? "this task" : `these ${count} tasks`} as suggestions and picks which to add to the board. Nothing is added until they accept, so don't wait for an answer or create them yourself.`;

export function addProposal(d: Draft, tasks: ProposedTask[]) {
  return d.event(tasks.length === 1 ? "Suggested a task" : `Suggested ${tasks.length} tasks`, "suggestions", {
    proposal: true,
    tasks,
  });
}

export async function proposeTasks(db: Db, row: Pick<Row, "id" | "accountId">, input: unknown) {
  const { tasks } = proposedTasks.parse(input);
  const saved = await update(db, row, (d) => {
    addProposal(d, tasks);
  });
  if (!saved) throw new Error("This workspace no longer exists.");
  return SUGGESTED_TASKS_REPLY(tasks.length);
}

/* A live project's first agent gets its Next steps card once, after its first finished turn. */
export function firstRunNextSteps(d: Draft) {
  if (!liveFirstRun.safeParse((d.body as { liveFirstRun?: unknown }).liveFirstRun).success) return false;
  if ([...d.stored, ...d.events].some((event) => event.kind === "next")) return false;
  d.event("Next steps", "next", { live: true });
  return true;
}
