import type { ToolCall, ToolSpec } from "@veltic/gateway";
import type { Agentd } from "@veltic/sandbox";
import {
  proposedTasks,
  proposedTasksJsonSchema,
  toolDescription,
  requestSecretInput,
  requestSecretInputJsonSchema,
  requestSecretsInput,
  requestSecretsInputJsonSchema,
  secretQuestionText,
  type SecretRequest,
} from "@veltic/shared";
import { detectWorkspaceConfiguration } from "./configuration.ts";
import { appProcessName, relativePath } from "./common.ts";
import { SUGGESTED_TASKS_REPLY } from "./task-proposals.ts";

/* What a live agent can do in its workspace. Every tool runs through agentd;
   nothing here can reach the control plane's credentials. */
const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolSpec => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});
const str = (description: string) => ({ type: "string", description });

export function toolsFor(root = "/workspace"): ToolSpec[] {
  return [
    fn(
      "list_files",
      `List files under a directory (relative to ${root}), skipping node_modules and .git.`,
      { path: str("Directory, e.g. a repository directory. Defaults to all repositories.") },
      [],
    ),
    fn("read_file", "Read a text file.", { path: str(`Path relative to ${root}`) }, ["path"]),
    fn(
      "write_file",
      "Create or replace a file with the given content.",
      { path: str(`Path relative to ${root}`), content: str("The whole file content") },
      ["path", "content"],
    ),
    fn(
      "edit_file",
      "Replace one exact occurrence of old_string with new_string in a file. old_string must match exactly, including whitespace, and be unique unless replace_all is true.",
      {
        path: str(`Path relative to ${root}`),
        old_string: str("Exact text to replace"),
        new_string: str("Replacement text"),
        replace_all: { type: "boolean", description: "Replace every occurrence" },
      },
      ["path", "old_string", "new_string"],
    ),
    fn("delete_file", "Delete a file.", { path: str(`Path relative to ${root}`) }, ["path"]),
    fn(
      "run",
      "Run a shell command (bash) and wait for it, up to the timeout. Use it for installs, tests, builds and git. Don't use it for servers that keep running; use start_app.",
      {
        command: str("The command"),
        description: { type: "string", minLength: 1, maxLength: 80, description: "Short plain description" },
        cwd: str(`Directory relative to ${root}; defaults to the first repository`),
        timeout_seconds: { type: "number", description: "Default 180, at most 600" },
      },
      ["command", "description"],
    ),
    fn(
      "start_app",
      "Start or restart a long-running app process (a dev server) and show it in the owner's preview. Keep the repository's command and declared port. Any app port and loopback binding are supported.",
      {
        name: str("Short process name, e.g. site or mockups"),
        description: { type: "string", minLength: 1, maxLength: 80 },
        recommended: { type: "boolean" },
        repo: str("Repository slug"),
        command: str("The repository's own start command, e.g. pnpm dev"),
        cwd: str(`Repository directory relative to ${root}`),
        port: { type: "number", description: "The port it listens on" },
        service: { type: "string", enum: ["web", "api"], description: "web for the frontend, api for a backend" },
        restartPolicy: { type: "string", enum: ["never", "on-failure-once"] },
      },
      ["name", "command", "cwd", "port", "service", "description"],
    ),
    fn(
      "serve_static",
      "Serve static HTML on a free preview port without installing a server.",
      {
        repo: str("Repository slug"),
        dir: str("Directory relative to the repository"),
        name: str("Service name"),
        description: { type: "string", minLength: 1, maxLength: 80 },
        recommended: { type: "boolean" },
      },
      ["repo", "dir", "name", "description"],
    ),
    fn("recommend_preview", "Choose the preview the owner should open first.", { name: str("Running service name") }, [
      "name",
    ]),
    fn(
      "plan",
      "Update the checklist with stable step ids and exactly one in_progress step.",
      {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: str("Stable step id"),
              text: str("Plan step"),
              status: { type: "string", enum: ["pending", "in_progress", "done", "dropped"] },
              note: str("Result"),
            },
            required: ["id", "text", "status"],
          },
        },
      },
      ["items"],
    ),
    fn(
      "app_logs",
      "Read the latest output of an app process started with start_app.",
      { name: str("The process name") },
      ["name"],
    ),
    fn(
      "detect_configuration",
      "After reading a repository, find required and optional environment variables, their source locations, suggested modes and hosts, and local platform bindings. Never returns values.",
      { repository: str("Repository directory relative to the workspace") },
      ["repository"],
    ),
    {
      type: "function",
      function: {
        name: "request_secrets",
        description:
          "Ask for all missing keys at once in Veltic's secure Keys panel. Include where each name was found. Keep installing, building and doing work that does not need them while the owner responds. Repeating updates one open question. Never request values in chat.",
        parameters: requestSecretsInputJsonSchema,
      },
    },
    {
      type: "function",
      function: {
        name: "request_secret",
        description:
          "Ask for one key securely. Prefer request_secrets for all missing keys at once. Keep working on steps that do not need it while the owner responds.",
        parameters: requestSecretInputJsonSchema,
      },
    },
    {
      type: "function",
      function: {
        name: "suggest_tasks",
        description:
          "Propose one to five tasks for the project's shared board. The owner picks which to add; nothing reaches the board until they accept, so don't wait for an answer. Not for the steps of the current request; use plan for those.",
        parameters: proposedTasksJsonSchema,
      },
    },
    fn(
      "ask_user",
      "Ask the owner a question and wait for the answer. For API keys or other secrets, use request_secrets instead. Offer two to four short options when the choice is clear.",
      { question: str("The question"), options: { type: "array", items: { type: "string" } } },
      ["question"],
    ),
  ];
}
export const TOOLS = toolsFor();

export interface ToolEffect {
  /* What the model reads back. */
  result: string;
  /* A one-line note for the conversation and the Agent terminal. */
  note: string;
  changedFiles?: boolean;
  ask?: {
    question: string;
    options: string[];
    secret?: SecretRequest;
    secrets?: SecretRequest[];
    network?: import("@veltic/shared").NetworkRequest[];
  };
  app?: import("./common.ts").AppProcess;
  plan?: import("@veltic/shared").PlanItem[];
  recommend?: string;
  suggest?: import("@veltic/shared").ProposedTask[];
}

const tail = (text: string, max = 6000) => (text.length > max ? `…${text.slice(-max)}` : text);
export async function runTool(
  agentd: Agentd,
  call: ToolCall,
  repos: string[],
  root = "/workspace",
  sanitize: (text: string) => string = (text) => text,
  existingNames: string[] = [],
): Promise<ToolEffect> {
  const clean = (path: string) => {
    const relative = relativePath(String(path ?? ""), root);
    return root === "/workspace" ? relative.replace(/^workspace\//, "").replace(/^\/+/, "") : relative;
  };
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
  } catch {
    return { result: "Error: the tool arguments weren't valid JSON.", note: `Invalid ${call.function.name} call` };
  }
  const path = clean(String(args.path ?? ""));
  const firstRepo = repos[0] ?? ".";
  try {
    switch (call.function.name) {
      case "list_files": {
        const dir = path || ".";
        const out = await agentd.exec(
          `find ${JSON.stringify(dir)} -type f -not -path '*/node_modules/*' -not -path '*/.git/*' -not -path '*/dist/*' | sed 's#^\\./##' | sort | head -400`,
          { timeoutMs: 30_000 },
        );
        return {
          result: out.stdout || out.stderr || "(no files)",
          note: `Listed ${dir === "." ? "the workspace" : dir}`,
        };
      }
      case "read_file": {
        const file = await agentd.readFile(path);
        if (file.content === null)
          return {
            result: file.missing ? `Error: ${path} doesn't exist.` : `${path} isn't a text file.`,
            note: `Read ${path}`,
          };
        return { result: tail(sanitize(file.content), 60_000), note: `Read ${path}` };
      }
      case "write_file":
        await agentd.writeFiles({ [path]: String(args.content ?? "") });
        return { result: `Wrote ${path}.`, note: `Wrote ${path}`, changedFiles: true };
      case "edit_file": {
        const file = await agentd.readFile(path);
        if (file.content === null) return { result: `Error: ${path} doesn't exist.`, note: `Couldn't edit ${path}` };
        const from = String(args.old_string ?? "");
        const to = String(args.new_string ?? "");
        const count = from ? file.content.split(from).length - 1 : 0;
        if (!count) return { result: `Error: old_string wasn't found in ${path}.`, note: `Couldn't edit ${path}` };
        if (count > 1 && !args.replace_all)
          return {
            result: `Error: old_string appears ${count} times in ${path}. Add more context or set replace_all.`,
            note: `Couldn't edit ${path}`,
          };
        await agentd.writeFiles({
          [path]: args.replace_all ? file.content.split(from).join(to) : file.content.replace(from, to),
        });
        return { result: `Edited ${path}.`, note: `Edited ${path}`, changedFiles: true };
      }
      case "delete_file":
        await agentd.deleteFiles([path]);
        return { result: `Deleted ${path}.`, note: `Deleted ${path}`, changedFiles: true };
      case "run": {
        toolDescription.parse(args.description);
        const command = String(args.command ?? "");
        const cwd = clean(String(args.cwd ?? firstRepo)) || firstRepo;
        const timeoutMs = Math.min(600, Math.max(5, Number(args.timeout_seconds ?? 180))) * 1000;
        const out = await agentd.exec(command, { cwd, timeoutMs });
        const output = sanitize([out.stdout, out.stderr].filter(Boolean).join("\n"));
        const safeCommand = sanitize(command);
        return {
          result: `Exit code ${out.code}${out.timedOut ? " (timed out)" : ""}\n${tail(output)}`,
          note: `Ran ${safeCommand.length > 80 ? `${safeCommand.slice(0, 80)}…` : safeCommand} · exit ${out.code}`,
          changedFiles: true,
        };
      }
      case "start_app": {
        toolDescription.parse(args.description);
        const app = {
          name: appProcessName(clean(String(args.cwd ?? firstRepo)).split("/")[0]!, String(args.name ?? "site")),
          displayName: String(args.name ?? "site"),
          repo: typeof args.repo === "string" ? args.repo : clean(String(args.cwd ?? firstRepo)).split("/")[0],
          recommended: args.recommended === true,
          command: String(args.command ?? ""),
          cwd: clean(String(args.cwd ?? firstRepo)) || firstRepo,
          port: Number(args.port),
          restartPolicy: (args.restartPolicy === "on-failure-once" ? "on-failure-once" : "never") as
            "never" | "on-failure-once",
          service: (args.service === "api" ? "api" : "web") as "web" | "api",
        };
        if (!app.repo || !repos.includes(app.repo) || !(app.cwd === app.repo || app.cwd.startsWith(`${app.repo}/`)))
          throw new Error("Start apps inside a repository in this workspace.");
        const occupied = (await agentd.processes()).find(
          (process) =>
            process.port === app.port && process.status === "running" && process.repo && process.repo !== app.repo,
        );
        if (occupied) throw new Error(`Port ${app.port} is used by ${occupied.repo}. Choose a distinct runtime port.`);
        await agentd.freePort(app.port).catch(() => undefined);
        await agentd.startProcess({
          name: app.name,
          displayName: app.displayName,
          repo: app.repo,
          recommended: app.recommended,
          command: app.command,
          cwd: app.cwd,
          port: app.port,
          restartPolicy: app.restartPolicy,
        });
        await new Promise((r) => setTimeout(r, 4000));
        const logs = await agentd.logs(app.name);
        return {
          result: `Started ${app.name} (${logs.status}). Recent output:\n${tail(sanitize(logs.lines.map((l) => l.text).join("\n")), 3000)}`,
          note: `Started ${app.name} on port ${app.port}`,
          app: { ...app, status: logs.status === "running" ? "running" : "stopped" },
        };
      }
      case "serve_static": {
        toolDescription.parse(args.description);
        const repo = String(args.repo ?? "");
        if (!repos.includes(repo)) throw new Error("Select a repository in this workspace.");
        const process = await agentd.serveStatic({
          repo,
          dir: String(args.dir ?? "."),
          name: appProcessName(repo, String(args.name ?? "mockups")),
          displayName: String(args.name ?? "mockups"),
          recommended: args.recommended === true,
        });
        return {
          result: `${process.name}: ${process.status} on port ${process.port}.`,
          note: String(args.description),
          app: {
            ...process,
            repo,
            port: process.port!,
            service: "web",
            status: process.status === "running" ? "running" : "stopped",
          },
        };
      }
      case "recommend_preview": {
        const name = String(args.name ?? "");
        if (
          !(await agentd.processes()).some(
            (process) => process.name === name && process.port && process.status === "running",
          )
        )
          throw new Error("Choose a running preview app.");
        return { result: `Recommended ${name}.`, note: "Recommended preview", recommend: name };
      }
      case "plan": {
        if (
          !Array.isArray(args.items) ||
          args.items.some(
            (item) =>
              !item ||
              typeof item.text !== "string" ||
              !["pending", "in_progress", "done", "dropped"].includes(item.status),
          )
        )
          throw new Error("Use valid plan steps.");
        return { result: "Plan updated.", note: "", plan: args.items as import("@veltic/shared").PlanItem[] };
      }
      case "app_logs": {
        const logs = await agentd.logs(String(args.name ?? "web"));
        return {
          result: `${logs.status}\n${tail(sanitize(logs.lines.map((l) => l.text).join("\n")), 6000)}`,
          note: `Read ${String(args.name ?? "web")} output`,
        };
      }
      case "ask_user": {
        const question = String(args.question ?? "").trim() || "How should I continue?";
        const options = Array.isArray(args.options) ? args.options.map(String).filter(Boolean).slice(0, 4) : [];
        return {
          result: "Asked the owner. Their answer will follow.",
          note: "Asked you a question",
          ask: { question, options },
        };
      }
      case "suggest_tasks": {
        const { tasks } = proposedTasks.parse(args);
        return { result: SUGGESTED_TASKS_REPLY(tasks.length), note: `Suggested ${tasks.length} tasks`, suggest: tasks };
      }
      case "detect_configuration": {
        const repository = clean(String(args.repository ?? firstRepo));
        if (!repos.includes(repository)) throw new Error("Select a repository in this workspace.");
        const result = await detectWorkspaceConfiguration(agentd, repository, existingNames);
        return { result: JSON.stringify(result), note: `Checked ${repository} configuration` };
      }
      case "request_secrets": {
        const request = requestSecretsInput.parse(args);
        return {
          result:
            "The owner sees all missing keys in the secure Keys panel. Continue installing, building and other work that does not need them. A names-only confirmation will follow.",
          note: `Requested ${request.secrets.length} keys`,
          ask: {
            question: secretQuestionText(request.secrets, request.network),
            options: [],
            secrets: request.secrets,
            network: request.network,
          },
        };
      }
      case "request_secret": {
        const request = requestSecretInput.parse(args);
        return {
          result:
            "Requested the secret through Veltic's secure field. Continue work that does not need it; a names-only confirmation will follow.",
          note: `Requested ${request.name}`,
          ask: { question: secretQuestionText(request), options: [], secret: request },
        };
      }
      default:
        return {
          result: `Error: there's no tool called ${call.function.name}.`,
          note: `Unknown tool ${call.function.name}`,
        };
    }
  } catch (error) {
    return {
      result: `Error: ${error instanceof Error ? error.message : String(error)}`,
      note: `${call.function.name} failed`,
    };
  }
}
