import type { CodingCli, PlanItem } from "@veltic/shared";

/* Each CLI's JSON event stream, one line at a time, in one shape for the conversation:
   - Claude Code: `claude -p --output-format stream-json --verbose --include-partial-messages`
   - Codex: `codex exec --json`
   - Grok Build: `grok --output-format streaming-json` (ACP session updates)
   - Muse Code: `muse exec --json` (MSP record envelopes)
   Formats as captured from Claude Code 2.1.293, Codex 0.159.3 and Grok Build 1.0.50
   (fixtures/). Anything unrecognised is skipped. */
export type CliEvent =
  | { type: "session"; id: string }
  /* Text as it streams; a "message" with the whole text follows. */
  | { type: "delta"; text: string }
  | { type: "message"; text: string }
  | { type: "tool"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_end"; id: string; failed: boolean }
  | { type: "plan"; items: PlanItem[] }
  | { type: "usage"; input: number; output: number; cacheRead: number }
  | { type: "unmetered"; note: string }
  /* The plan's limits as fractions used (Claude Code reports them). */
  | { type: "limits"; fiveHour?: number; week?: number; resetsAt?: number }
  | { type: "error"; message: string }
  | { type: "end"; ok: boolean; message?: string };

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/* A checklist from a CLI's todo tool: Claude's TodoWrite, Grok's todo_write. */
function todos(list: unknown): PlanItem[] | null {
  if (!Array.isArray(list)) return null;
  const status = (s: string): PlanItem["status"] =>
    s === "completed" || s === "done"
      ? "done"
      : s === "in_progress"
        ? "in_progress"
        : s === "cancelled"
          ? "dropped"
          : "pending";
  return list
    .map((t) => obj(t))
    .map((t) => ({ text: str(t.content) || str(t.text) || str(t.title), status: status(str(t.status)) }))
    .filter((t) => t.text);
}

export interface CliParser {
  line(text: string): CliEvent[];
  /* Whatever is still buffered when the stream ends. */
  flush(): CliEvent[];
}

function claude(): CliParser {
  return {
    line(text) {
      const e = JSON.parse(text) as Json;
      const out: CliEvent[] = [];
      /* Work inside a subagent belongs to its Task call, shown as that one step. */
      if (e.parent_tool_use_id) return out;
      switch (e.type) {
        case "system":
          if (e.subtype === "init" && str(e.session_id)) out.push({ type: "session", id: str(e.session_id) });
          break;
        case "stream_event": {
          const ev = obj(e.event);
          const delta = obj(ev.delta);
          if (ev.type === "content_block_delta" && delta.type === "text_delta" && str(delta.text))
            out.push({ type: "delta", text: str(delta.text) });
          break;
        }
        case "assistant":
          for (const block of (obj(e.message).content as unknown[] | undefined) ?? []) {
            const b = obj(block);
            if (b.type === "text" && str(b.text).trim()) out.push({ type: "message", text: str(b.text) });
            if (b.type === "tool_use") {
              const input = obj(b.input);
              out.push({ type: "tool", id: str(b.id), name: str(b.name), input });
              const plan = b.name === "TodoWrite" ? todos(input.todos) : null;
              if (plan) out.push({ type: "plan", items: plan });
            }
          }
          break;
        case "user":
          for (const block of (obj(e.message).content as unknown[] | undefined) ?? []) {
            const b = obj(block);
            if (b.type === "tool_result")
              out.push({ type: "tool_end", id: str(b.tool_use_id), failed: b.is_error === true });
          }
          break;
        case "rate_limit_event": {
          const info = obj(e.rate_limit_info);
          const windows = obj(info.unifiedWindows);
          const fiveHour = obj(windows.five_hour);
          const week = obj(windows.seven_day);
          out.push({
            type: "limits",
            ...(typeof fiveHour.utilization === "number" ? { fiveHour: fiveHour.utilization } : {}),
            ...(typeof week.utilization === "number" ? { week: week.utilization } : {}),
            ...(num(info.resetsAt) ? { resetsAt: num(info.resetsAt) } : {}),
          });
          break;
        }
        case "result": {
          const usage = obj(e.usage);
          out.push({
            type: "usage",
            input: num(usage.input_tokens) + num(usage.cache_creation_input_tokens),
            output: num(usage.output_tokens),
            cacheRead: num(usage.cache_read_input_tokens),
          });
          const failed = e.is_error === true || (str(e.subtype) !== "success" && str(e.subtype) !== "");
          out.push(
            failed ? { type: "end", ok: false, message: str(e.result) || str(e.subtype) } : { type: "end", ok: true },
          );
          break;
        }
      }
      return out;
    },
    flush: () => [],
  };
}

/* Codex wraps commands as /bin/bash -lc "…"; the conversation shows the command itself. */
const unwrap = (command: string) => /^\/bin\/(?:ba)?sh -l?c (["'])([\s\S]*)\1$/.exec(command)?.[2] ?? command;

function codex(): CliParser {
  const started = new Set<string>();
  const item = (it: Json, done: boolean): CliEvent[] => {
    const id = str(it.id);
    const out: CliEvent[] = [];
    const tool = (name: string, input: Json) => {
      if (!started.has(id)) {
        started.add(id);
        out.push({ type: "tool", id, name, input });
      }
      if (done)
        out.push({
          type: "tool_end",
          id,
          failed:
            it.status === "failed" ||
            (typeof it.exit_code === "number" && it.exit_code !== 0) ||
            Boolean(it.error) ||
            obj(it.result).isError === true,
        });
    };
    switch (it.type) {
      case "agent_message":
        if (done && str(it.text).trim()) out.push({ type: "message", text: str(it.text) });
        break;
      case "command_execution":
        tool("shell", { command: unwrap(str(it.command)) });
        break;
      case "file_change": {
        const changes = ((it.changes as unknown[] | undefined) ?? []).map((c) => obj(c));
        tool("edit", { path: changes.map((c) => str(c.path)).join(", "), kind: str(changes[0]?.kind) });
        break;
      }
      case "mcp_tool_call":
        tool(`mcp__${str(it.server)}__${str(it.tool)}`, obj(it.arguments));
        break;
      case "web_search":
        tool("web_search", { query: str(it.query) });
        break;
      case "todo_list": {
        const items = ((it.items as unknown[] | undefined) ?? []).map((t) => obj(t));
        const open = items.findIndex((t) => t.completed !== true);
        out.push({
          type: "plan",
          items: items.map((t, i) => ({
            text: str(t.text),
            status: t.completed === true ? "done" : i === open ? "in_progress" : "pending",
          })),
        });
        break;
      }
      case "error":
        out.push({ type: "error", message: str(it.message) });
        break;
    }
    return out;
  };
  return {
    line(text) {
      const e = JSON.parse(text) as Json;
      switch (e.type) {
        case "thread.started":
          return str(e.thread_id) ? [{ type: "session", id: str(e.thread_id) }] : [];
        case "item.started":
        case "item.updated":
          return item(obj(e.item), false);
        case "item.completed":
          return item(obj(e.item), true);
        case "turn.completed": {
          const usage = obj(e.usage);
          return [
            {
              type: "usage",
              input: num(usage.input_tokens) - num(usage.cached_input_tokens),
              output: num(usage.output_tokens),
              cacheRead: num(usage.cached_input_tokens),
            },
            { type: "end", ok: true },
          ];
        }
        case "turn.failed":
          return [{ type: "end", ok: false, message: str(obj(e.error).message) || "The turn failed" }];
        case "error":
          return [{ type: "error", message: str(e.message) }];
        default:
          return [];
      }
    },
    flush: () => [],
  };
}

function grok(): CliParser {
  /* Grok streams text in small chunks; a message ends where a tool call or the run starts. */
  let text = "";
  const message = (): CliEvent[] => {
    const whole = text.trim();
    text = "";
    return whole ? [{ type: "message", text: whole }] : [];
  };
  return {
    line(raw) {
      const e = JSON.parse(raw) as Json;
      switch (e.type) {
        case "text":
          text += str(e.data);
          return str(e.data) ? [{ type: "delta", text: str(e.data) }] : [];
        case "tool_call": {
          const input = obj(e.rawInput);
          const name = str(e.toolName) || str(e.title);
          const plan = name === "todo_write" ? todos(input.todos) : null;
          return [
            ...message(),
            { type: "tool", id: str(e.toolCallId), name, input },
            ...(plan ? [{ type: "plan" as const, items: plan }] : []),
          ];
        }
        case "tool_call_update":
          return e.status === "completed" || e.status === "failed"
            ? [{ type: "tool_end", id: str(e.toolCallId), failed: e.status === "failed" }]
            : [];
        case "error":
          return [...message(), { type: "error", message: str(e.message) || str(e.data) }];
        case "end": {
          const usage = obj(e.usage);
          return [
            ...message(),
            ...(str(e.sessionId) ? [{ type: "session" as const, id: str(e.sessionId) }] : []),
            {
              type: "usage",
              input: num(usage.input_tokens) + num(usage.cache_creation_input_tokens),
              output: num(usage.output_tokens),
              cacheRead: num(usage.cache_read_input_tokens),
            },
            str(e.stopReason) === "end_turn" || !str(e.stopReason)
              ? { type: "end", ok: true }
              : { type: "end", ok: str(e.stopReason) !== "error", message: str(e.stopReason) },
          ];
        }
        default:
          return [];
      }
    },
    flush: () => message(),
  };
}

export const MUSE_UNMETERED =
  "Muse Code did not report token usage or cost. This run is unmetered; Veltic cannot enforce a provider spending limit. Run time limits still apply.";

/* Muse 1.4.10-R6427.1 emits MSP record envelopes. Its headless projection exposes
   tool results and edit facts, but no invocation arguments or token/cost totals. */
function muse(): CliParser {
  let session = "";
  let text = "";
  let terminal = false;
  const message = (final = text): CliEvent[] => {
    text = "";
    return final.trim() ? [{ type: "message", text: final }] : [];
  };
  return {
    line(raw) {
      const e = JSON.parse(raw) as Json;
      if (e.schema_version !== 1) return [];
      const stream = obj(e.stream);
      if (stream.kind !== "session") return [];
      const out: CliEvent[] = [];
      if (str(stream.id) && session !== stream.id) {
        session = str(stream.id);
        out.push({ type: "session", id: session });
      }
      const payload = obj(e.payload);
      switch (e.payload_type) {
        case "run.output.delta":
          text += str(payload.text);
          if (str(payload.text)) out.push({ type: "delta", text: str(payload.text) });
          break;
        case "tool.result": {
          const facts = obj(payload.correlation_facts);
          const edit = obj(payload.edit_facts);
          const name = str(facts.tool_name) || str(edit.tool_name);
          if (!name) break;
          const id = str(payload.call_id);
          out.push(
            ...message(),
            { type: "tool", id, name, input: str(edit.path) ? { path: str(edit.path) } : {} },
            { type: "tool_end", id, failed: Boolean(facts.outcome && facts.outcome !== "success") },
          );
          break;
        }
        case "run.terminal.completed":
        case "run.terminal.failed":
        case "run.terminal.cancelled": {
          terminal = true;
          const reason = str(payload.reason);
          const ok = payload.terminal === "completed";
          out.push(
            ...message(str(payload.text) || text),
            { type: "unmetered", note: MUSE_UNMETERED },
            { type: "end", ok, ...(!ok ? { message: reason || `Muse run ${str(payload.terminal)}` } : {}) },
          );
          break;
        }
      }
      return out;
    },
    flush: () => [...message(), ...(!terminal ? [{ type: "unmetered" as const, note: MUSE_UNMETERED }] : [])],
  };
}

export const parserFor = (cli: CodingCli): CliParser => ({ claude, codex, grok, muse })[cli]();

/* Lines that aren't JSON (a warning a CLI printed to stdout) are skipped, not fatal. */
export function parseLines(parser: CliParser, text: string) {
  const events: CliEvent[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(...parser.line(line));
    } catch {
      /* not an event */
    }
  }
  return events;
}

/* Tools that can change working files: after one, Veltic reads the files again. */
const CHANGES =
  /^(write|write_file|edit|edit_file|multiedit|notebookedit|bash|run_command|shell|exec_command|write_stdin|search_replace|run_terminal_command|apply_patch|delete_file)$/i;
export const changesFiles = (name: string) => CHANGES.test(name.replace(/^mcp__[^_]+__/, ""));

/* A short label for a tool call, for the conversation and the agent terminal, whichever CLI
   made it. Veltic's own MCP tools read like Veltic's agent's. */
export function toolLabel(name: string, input: Record<string, unknown>, root = "/workspace") {
  const short = (value: unknown, max = 80) => {
    const s = String(value ?? "")
      .replace(/\s+/g, " ")
      .trim();
    return s.length > max ? `${s.slice(0, max)}…` : s;
  };
  const file = (value: unknown) => {
    const path = String(value ?? "");
    return short(path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path);
  };
  const path = input.file_path ?? input.path ?? input.target_file ?? input.notebook_path ?? input.filePath;
  const veltic = /^mcp__veltic__(\w+)$/.exec(name)?.[1];
  switch (veltic ?? name.toLowerCase()) {
    case "read":
    case "read_file":
      return path ? `Read ${file(path)}` : "Read a file";
    case "write":
    case "write_file":
      return `Wrote ${file(path)}`;
    case "edit":
    case "edit_file":
    case "multiedit":
    case "search_replace":
    case "notebookedit":
    case "apply_patch":
      return `Edited ${file(path)}`;
    case "bash":
    case "shell":
    case "run_terminal_command":
    case "exec_command":
      return input.command ? `Ran ${short(input.command)}` : "Ran a command";
    case "glob":
    case "list_dir":
    case "ls":
      return `Listed ${file(input.pattern ?? path ?? ".")}`;
    case "grep":
      return `Searched for ${short(input.pattern ?? input.query, 50)}`;
    case "webfetch":
    case "web_fetch":
      return `Read ${short(input.url, 60)}`;
    case "websearch":
    case "web_search":
      return `Searched the web for ${short(input.query, 50)}`;
    case "todowrite":
    case "todo_write":
      return "Updated the plan";
    case "task":
    case "agent":
    case "spawn_subagent":
      return `Delegated: ${short(input.description ?? input.prompt, 60)}`;
    case "start_app":
      return `Started ${short(input.name, 20)} on port ${String(input.port ?? "")}`;
    case "app_logs":
      return `Read ${short(input.name, 20)} output`;
    case "browser":
      return `Looked at ${short(input.path ?? "/", 50)}${input.viewport && input.viewport !== "desktop" ? ` on ${String(input.viewport)}` : ""}`;
    case "xcode_build_run":
      return `Build and run ${short(input.scheme ?? "the app", 40)} for ${input.platform === "macos" ? "macOS" : "iOS"}`;
    case "simulator":
      return `Simulator: ${short(input.action, 40)}`;
    /* android */
    case "android_build_run":
      return `Build and run ${short(input.scheme ?? "the app", 40)} for Android`;
    case "emulator":
      return `Emulator: ${short(input.action, 40)}`;
    case "ask_user":
      return "Asked you a question";
    default:
      return name.replace(/^mcp__(\w+)__/, "$1: ");
  }
}
