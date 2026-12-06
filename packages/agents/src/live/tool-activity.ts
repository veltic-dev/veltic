import { schema, type Db } from "@veltic/db";
import { toolActivity, type ToolActivity, type PlanItem } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { redactWorkspaceData } from "../redaction.ts";
import { forEngine, type Row } from "../store.ts";
import { relativePath } from "./common.ts";

const OUTPUT_LIMIT = 24_000;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

export function toolStarted(
  id: string,
  name: string,
  args: unknown,
  root = "/workspace",
  now = Date.now(),
  context: {
    stepId?: string | null;
    repos?: string[];
    processes?: Array<{ name: string; repo?: string; port?: number }>;
  } = {},
): ToolActivity {
  name = name.replace(/^mcp__[^_]+__/, "");
  const a = record(args);
  const filePath = a.path ?? a.file_path ?? a.filePath;
  const path = relativePath(String(filePath ?? "."), root);
  const labels: Record<string, string> = {
    read: `Read ${path}`,
    write: `Write ${path}`,
    edit: `Edit ${path}`,
    ls: `List ${path}`,
    find: `Find ${String(a.pattern ?? "files")}`,
    grep: `Search ${String(a.pattern ?? "files")}`,
    browser: `Open ${String(a.path ?? "/")}`,
    start_app: `Start ${String(a.name ?? "app")}`,
    app_logs: `Read ${String(a.name ?? "app")} output`,
    plan: "Update plan",
    ask_user: "Ask a question",
    request_secret: "Request a secret",
    get_task_context: "Read task context",
    record_decision: `Record ${String(a.title ?? "decision")}`,
    suggest_tasks: "Suggest tasks for the board",
  };
  const repo = activityRepo(a, root, context.repos ?? [], context.processes ?? []);
  const kind = activityKind(name);
  const derived =
    kind === "browse"
      ? `Looked at ${repo ? `${repo}'s ` : ""}${String(a.path ?? "/") === "/" ? "home page" : String(a.path)}`
      : kind === "read" && filePath
        ? `Read ${path}`
        : kind === "edit" && filePath
          ? `${/write|create/i.test(name) ? "Wrote" : "Edited"} ${path}`
          : (labels[name] ?? name.replaceAll("_", " "));
  const supplied = typeof a.description === "string" ? a.description.trim().replace(/\s+/g, " ") : "";
  return {
    stepId: context.stepId ?? null,
    description: (supplied || derived).slice(0, 80),
    repo,
    kind,
    id,
    name,
    label: kind === "command" ? String(a.command ?? "Shell command") : (labels[name] ?? name.replaceAll("_", " ")),
    input:
      typeof a.command === "string" && (kind === "command" || kind === "start")
        ? a.command
        : filePath
          ? path
          : name === "serve_static"
            ? `${String(a.repo ?? "")}/${String(a.dir ?? ".")}`
            : JSON.stringify(a, null, 2),
    status: "running",
    startedAt: new Date(now).toISOString(),
    output: "",
  };
}

/* Pi updates contain the cumulative output, including its final truncation notice. Never
   persist image bytes here; browser screenshots keep using the private shot endpoint. */
export function toolUpdated(activity: ToolActivity, result: unknown): ToolActivity {
  const content = record(result).content;
  const output = Array.isArray(content)
    ? content
        .map(record)
        .filter((part) => part.type === "text")
        .map((part) => String(part.text ?? ""))
        .join("\n")
    : "";
  if (!output) return activity;
  return {
    ...activity,
    output: output.length <= OUTPUT_LIMIT ? output : `[Earlier output omitted]\n${output.slice(-OUTPUT_LIMIT)}`,
  };
}

export function toolFinished(
  activity: ToolActivity,
  result: unknown,
  failed: boolean,
  durationMs?: number,
  now = Date.now(),
): ToolActivity {
  const exitCode = record(record(result).structuredContent).exit_code;
  return {
    ...toolUpdated(activity, result),
    status:
      failed || record(result).isError === true || (typeof exitCode === "number" && exitCode !== 0)
        ? "failed"
        : "completed",
    durationMs: Math.max(0, durationMs ?? now - Date.parse(activity.startedAt)),
    ...(typeof exitCode === "number" && Number.isInteger(exitCode) ? { exitCode } : {}),
  };
}

/* Updating the original sequence emits the existing owner-only realtime notification.
   Redact every version before it reaches persistence, including partial output. */
export async function saveToolActivity(
  db: Db,
  row: Pick<Row, "id" | "accountId" | "projectId" | "ownerUserId">,
  activity: ToolActivity,
) {
  await db.transaction(async (tx) => {
    const draft = await forEngine(tx, row.accountId, row.id);
    const event = draft?.stored.findLast(
      (entry) => record(entry.data.tool).id === activity.id && record(entry.data.tool).startedAt === activity.startedAt,
    );
    if (!draft || !event) return;
    const safe = await redactWorkspaceData(tx, row, activity);
    await tx
      .update(schema.agentEvents)
      .set({ text: safe.description, data: { ...event.data, tool: safe } })
      .where(
        and(
          eq(schema.agentEvents.workspaceId, row.id),
          eq(schema.agentEvents.accountId, row.accountId),
          eq(schema.agentEvents.ownerUserId, row.ownerUserId),
          eq(schema.agentEvents.seq, event.seq),
        ),
      );
  });
}

export async function interruptToolActivities(db: Db, row: Pick<Row, "id" | "accountId" | "ownerUserId">) {
  await db.transaction(async (tx) => {
    const draft = await forEngine(tx, row.accountId, row.id);
    for (const event of draft?.stored ?? []) {
      const parsed = toolActivity.safeParse(event.data.tool);
      if (!parsed.success || parsed.data.status !== "running") continue;
      const tool = {
        ...parsed.data,
        status: "interrupted",
        durationMs: Math.max(0, Date.now() - Date.parse(parsed.data.startedAt)),
      };
      await tx
        .update(schema.agentEvents)
        .set({ data: { ...event.data, tool } })
        .where(
          and(
            eq(schema.agentEvents.workspaceId, row.id),
            eq(schema.agentEvents.accountId, row.accountId),
            eq(schema.agentEvents.ownerUserId, row.ownerUserId),
            eq(schema.agentEvents.seq, event.seq),
          ),
        );
    }
  });
}

export const activeStepId = (plan: PlanItem[] | undefined) => {
  const index = plan?.findIndex((step) => step.status === "in_progress" || step.status === "doing") ?? -1;
  return index < 0 ? null : (plan![index]!.id ?? `step-${index + 1}`);
};

export const isPlanTool = (name: string) =>
  /^(plan|update_plan|todowrite|todo_write)$/i.test(name.replace(/^mcp__[^_]+__/, ""));

function activityKind(name: string): ToolActivity["kind"] {
  if (/^(bash|run|exec|exec_command|shell|shell_command|commandexecution|run_command)$/i.test(name)) return "command";
  if (/^(read|read_file|ls|list_files|find|glob|grep|search|app_logs)$/i.test(name)) return "read";
  if (/^(write|write_file|edit|edit_file|delete_file|apply_patch|str_replace_editor)$/i.test(name)) return "edit";
  if (name === "browser") return "browse";
  if (["start_app", "serve_static", "xcode_build_run", "android_build_run"].includes(name)) return "start";
  return "other";
}
function activityRepo(
  args: Record<string, unknown>,
  root: string,
  repos: string[],
  processes: Array<{ name: string; repo?: string; port?: number }>,
) {
  const app = processes.find((process) => process.name === args.app || (args.port && process.port === args.port));
  if (app?.repo) return app.repo;
  for (const value of [args.repo, args.repository, args.cwd, args.path, args.file_path]) {
    if (typeof value !== "string") continue;
    const relative = relativePath(value, root).replace(/^\.\//, "");
    const candidate = relative.split("/")[0];
    if (candidate && (repos.includes(candidate) || (!repos.length && relative !== "." && !relative.startsWith("/"))))
      return candidate;
  }
  const command = String(args.command ?? "");
  const mentioned = repos.filter(
    (repo) =>
      command.includes(`${root}/${repo}`) ||
      new RegExp(`(?:cd\\s+['"]?)(?:\\./)?${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[/\\s'"]|$)`).test(command),
  );
  return mentioned.length === 1 ? mentioned[0]! : repos.length === 1 ? repos[0]! : null;
}
