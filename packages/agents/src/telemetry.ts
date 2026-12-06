import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { chat } from "@veltic/gateway";
import type { PlanItem } from "@veltic/shared";

export type AgentTelemetryAttributes = Record<string, string | number | boolean | string[] | number[] | boolean[]>;
export interface AgentTelemetrySpan {
  setAttribute(name: string, value: string | number | boolean | string[] | number[] | boolean[]): void;
  setAttributes(attributes: AgentTelemetryAttributes): void;
}
export interface AgentTelemetryScope {
  accountId: string;
  projectId?: string;
  workspaceId?: string;
  deskId?: string;
  runId?: string;
  deskScope?: "personal" | "project" | "organization";
  redact?: (text: string) => string;
}
type ModelInput = Parameters<typeof chat>[0];
export interface AgentTelemetry {
  span<T>(
    name: string,
    attributes: AgentTelemetryAttributes,
    work: (span: AgentTelemetrySpan) => Promise<T>,
    options?: { root?: boolean },
  ): Promise<T>;
  modelCall<T extends ModelInput>(input: T, call: (input: T) => ReturnType<typeof chat>): ReturnType<typeof chat>;
  scope<T>(scope: AgentTelemetryScope, work: () => Promise<T>): Promise<T>;
}
let telemetry: AgentTelemetry | undefined;
const scopes = new AsyncLocalStorage<AgentTelemetryScope>();
const activeWorkspaces = new Map<string, ReturnType<typeof AsyncLocalStorage.snapshot>>();
const noopSpan: AgentTelemetrySpan = { setAttribute: () => undefined, setAttributes: () => undefined };
export function setAgentTelemetry(value: AgentTelemetry | undefined) {
  telemetry = value;
}
export function agentTelemetrySpan<T>(
  name: string,
  attributes: AgentTelemetryAttributes,
  work: (span: AgentTelemetrySpan) => Promise<T>,
  options?: { root?: boolean },
) {
  const scoped = async (span: AgentTelemetrySpan) => {
    const workspaceId = name === "invoke_agent" ? scopes.getStore()?.workspaceId : undefined;
    if (!workspaceId) return work(span);
    const resume = AsyncLocalStorage.snapshot();
    activeWorkspaces.set(workspaceId, resume);
    try {
      return await work(span);
    } finally {
      if (activeWorkspaces.get(workspaceId) === resume) activeWorkspaces.delete(workspaceId);
    }
  };
  return telemetry ? telemetry.span(name, attributes, scoped, options) : scoped(noopSpan);
}
export function agentTelemetryModelCall<T extends ModelInput>(input: T, call: (input: T) => ReturnType<typeof chat>) {
  return telemetry ? telemetry.modelCall(input, call) : call(input);
}
export function withAgentTelemetryScope<T>(scope: AgentTelemetryScope, work: () => Promise<T>) {
  return scopes.run(scope, () => (telemetry ? telemetry.scope(scope, work) : work()));
}
export function withAgentWorkspaceTelemetry<T>(workspaceId: string, work: () => Promise<T>) {
  const resume = activeWorkspaces.get(workspaceId);
  return resume ? resume(work) : work();
}

interface OpenSpan {
  span: AgentTelemetrySpan;
  run<T>(work: () => Promise<T>): Promise<T>;
  end(attributes?: AgentTelemetryAttributes): Promise<void>;
}
async function beginSpan(name: string, attributes: AgentTelemetryAttributes): Promise<OpenSpan> {
  let close!: () => void;
  let ready!: (span: OpenSpan) => void;
  const ended = new Promise<void>((resolve) => {
    close = resolve;
  });
  const started = new Promise<OpenSpan>((resolve) => {
    ready = resolve;
  });
  const completed = agentTelemetrySpan(name, attributes, async (span) => {
    const resume = AsyncLocalStorage.snapshot();
    const startedAt = performance.now();
    ready({
      span,
      run: (work) => resume(work),
      end: async (values = {}) => {
        span.setAttributes({ "veltic.duration_ms": performance.now() - startedAt, ...values });
        close();
        await completed;
      },
    });
    await ended;
  });
  return started;
}

/* Event streams carry text chosen by the harness. Only Veltic's fixed tool vocabulary
   reaches telemetry; extension and integration names collapse to one stable label. */
const TOOLS = new Set([
  "read",
  "write",
  "edit",
  "bash",
  "grep",
  "find",
  "ls",
  "read_file",
  "write_file",
  "list_files",
  "search",
  "shell",
  "exec",
  "terminal",
  "web_search",
  "fetch",
  "hn_search",
  "github_public",
  "code_read",
  "board_read",
  "set_plan",
  "update_plan",
  "ask_question",
  "request_secret",
  "request_secrets",
  "app_setup",
  "start_app",
  "stop_app",
  "screenshot",
  "browser",
  "check",
  "apply_patch",
]);
export const telemetryToolName = (name: string) => (TOOLS.has(name) ? name : "extension");
export const telemetryStepId = (id: string) =>
  /^step-\d+$/.test(id) ? id : createHash("sha256").update(id).digest("hex").slice(0, 16);

export class AgentExecutionTrace {
  private plans = new Map<string, OpenSpan>();
  private tools = new Map<string, OpenSpan>();
  private completedPlans = new Set<string>();

  async plan(items: PlanItem[]) {
    for (const [index, item] of items.entries()) {
      const id = item.id ?? `step-${index + 1}`;
      if (this.completedPlans.has(id) && ["done", "dropped"].includes(item.status)) continue;
      this.completedPlans.delete(id);
      let span = this.plans.get(id);
      if (!span && item.status !== "pending") {
        span = await beginSpan("veltic.plan.step", { "veltic.step.id": telemetryStepId(id) });
        this.plans.set(id, span);
      }
      if (span && ["done", "dropped"].includes(item.status)) {
        await span.end({ "veltic.step.status": item.status });
        this.plans.delete(id);
        this.completedPlans.add(id);
      }
    }
  }
  async tool(id: string, name: string, stepId?: string | null, kind = "function") {
    const begin = () =>
      beginSpan(`execute_tool ${telemetryToolName(name)}`, {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": telemetryToolName(name),
        "gen_ai.tool.type": kind,
        ...(stepId ? { "veltic.step.id": telemetryStepId(stepId) } : {}),
      });
    const parent = stepId ? this.plans.get(stepId) : undefined;
    this.tools.set(id, await (parent ? parent.run(begin) : begin()));
  }
  async toolEnd(id: string, failed = false, exitCode?: number) {
    const span = this.tools.get(id);
    if (!span) return;
    this.tools.delete(id);
    await span.end({
      "veltic.tool.status": failed ? "error" : "completed",
      ...(failed ? { "error.type": "ToolError" } : {}),
      ...(exitCode === undefined ? {} : { "veltic.tool.exit_code": exitCode }),
    });
  }
  async close() {
    await Promise.all([...this.tools.values()].map((span) => span.end({ "veltic.tool.status": "interrupted" })));
    await Promise.all([...this.plans.values()].map((span) => span.end({ "veltic.step.status": "interrupted" })));
    this.tools.clear();
    this.plans.clear();
    this.completedPlans.clear();
  }
}
