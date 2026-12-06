import { toolActivity, type AgentEvent, type ToolActivity } from "@veltic/shared";
import { useEffect, useState } from "react";
import { Icon } from "../../../lib/icons.tsx";
import { RedactedText } from "../../secrets/redaction.tsx";
import "./tool-activity.css";

export function activityOf(event: AgentEvent): { tool: ToolActivity; legacy: boolean } | null {
  const parsed = toolActivity.safeParse(event.data.tool);
  if (parsed.success)
    return {
      tool: {
        ...parsed.data,
        stepId: parsed.data.stepId ?? (typeof event.data.stepId === "string" ? event.data.stepId : null),
      },
      legacy: false,
    };
  if (event.kind !== "command" || typeof event.data.command !== "string") return null;
  return {
    legacy: true,
    tool: {
      stepId: null,
      description: "Run command",
      repo: null,
      kind: "command",
      id: `legacy-${event.seq}`,
      name: "bash",
      label: event.data.command,
      input: event.data.command,
      status: "completed",
      startedAt: event.createdAt,
      output: "",
    },
  };
}

export function toolDescription(tool: ToolActivity) {
  if (tool.description?.trim()) return tool.description.trim().replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
  if (tool.kind === "browse" || /browser|browse|screenshot/.test(tool.name)) return "Check the app in the browser";
  if (tool.kind === "start" || tool.name === "start_app") return "Start the app service";
  if (tool.kind === "read" || tool.name === "read") return "Read the file";
  if (tool.kind === "edit" || /edit|write|patch/.test(tool.name)) return "Update the file";
  if (/install|npm ci/.test(tool.input)) return "Install dependencies";
  if (/(?:^|\s)(?:test|typecheck|lint|check)(?:\s|$)/.test(tool.input)) return "Run the checks";
  if (/cat .*package\.json/.test(tool.input)) return "Read the package scripts";
  return tool.name === "bash" || tool.kind === "command" ? "Run a command" : "Run the tool";
}

function rawToolLabel(tool: ToolActivity) {
  if (tool.kind === "command" || tool.name === "bash") return tool.input || tool.label;
  try {
    const input = JSON.parse(tool.input) as Record<string, unknown>;
    const value = input.path ?? input.command ?? input.url;
    if (typeof value === "string") return value;
  } catch {
    /* Older events may carry plain input rather than JSON. */
  }
  return tool.label;
}

const duration = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`);

export function ToolActivityRow({
  activity,
  disclosure,
  children,
}: {
  activity: NonNullable<ReturnType<typeof activityOf>>;
  disclosure: Record<string, unknown>;
  children?: React.ReactNode;
}) {
  const { tool, legacy } = activity;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (tool.status !== "running") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [tool.status]);
  const elapsed =
    tool.durationMs ?? (tool.status === "running" ? Math.max(0, now - Date.parse(tool.startedAt)) : undefined);
  const status = legacy
    ? "Recorded"
    : tool.status === "running"
      ? "Running"
      : tool.status === "interrupted"
        ? "Interrupted"
        : tool.exitCode !== undefined
          ? `Exit ${tool.exitCode}`
          : tool.status === "failed"
            ? "Failed"
            : "Done";
  return (
    <div className="chat-tool-entry">
      <details
        className="chat-event chat-tool"
        data-testid="tool-activity"
        data-tool-id={tool.id}
        data-status={tool.status}
        {...disclosure}
      >
        <summary title={tool.input}>
          <Icon name={tool.name === "bash" ? "terminal" : "file"} size={13} />
          <span className="chat-tool-label">
            <span>
              <RedactedText text={toolDescription(tool)} />
            </span>
            <code>
              <RedactedText text={rawToolLabel(tool)} />
            </code>
          </span>
          <small className="chat-tool-status">
            {status}
            {elapsed !== undefined && <span aria-live="off"> · {duration(elapsed)}</span>}
          </small>
          <Icon name="chevronD" size={11} />
        </summary>
        <div className="chat-event-detail">
          <pre className="chat-tool-input">
            <RedactedText text={tool.input} />
          </pre>
          <pre className="chat-tool-output" aria-label="Tool output">
            <RedactedText
              text={
                tool.output ||
                (legacy
                  ? "Output was not recorded for this command."
                  : tool.status === "running"
                    ? "Waiting for output…"
                    : "No text output.")
              }
            />
          </pre>
          {tool.kind !== "browse" && children}
        </div>
      </details>
      {tool.kind === "browse" && tool.shots?.length ? <div className="tool-browse-thumbnail">{children}</div> : null}
    </div>
  );
}
