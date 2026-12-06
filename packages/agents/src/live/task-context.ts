import { schema, type Executor } from "@veltic/db";
import type { TaskRubric } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import type { Row } from "../store.ts";

export function formatTaskContext(task: {
  key: string;
  title: string;
  status: string;
  description: string;
  rubric: TaskRubric | null;
}) {
  return [
    `Task ${task.key}: ${task.title} (status: ${task.status})`,
    task.description,
    task.rubric?.length
      ? `Done when (definition of done):\n${task.rubric.map((criterion) => `- ${criterion}`).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function sharedTaskContext(db: Executor, row: Pick<Row, "accountId" | "projectId" | "taskId">) {
  if (!row.taskId) return "";
  const { tasks } = schema;
  const [task] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, row.taskId), eq(tasks.accountId, row.accountId), eq(tasks.projectId, row.projectId)));
  return task ? formatTaskContext(task) : "";
}
