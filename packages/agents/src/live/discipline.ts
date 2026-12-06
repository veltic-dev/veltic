import type { PlanItem, Terminal, WorkMode, WorkspaceBody } from "@veltic/shared";
import type { ToolGuard } from "./pi-tools.ts";

/* How Veltic keeps its own agent on track, following what coding harnesses have learned:
   - the plan belongs to one request, with one step in progress, and the plan tool answers
     with the next step;
   - reminders ride on tool results, where the model reads them mid-turn;
   - modes are enforced by refusing tools, not by asking;
   - repeated failures and long stretches without progress get a nudge;
   - every prompt carries the workspace's current state;
   - a run doesn't end with open plan steps unless the agent says why. */
const READ_ONLY = new Set([
  "read",
  "ls",
  "find",
  "grep",
  "browser",
  "simulator",
  /* android */
  "emulator",
  "app_logs",
  "get_task_context",
  "bash",
]);
const CHANGES = new Set(["write", "edit"]);
const BLOCKED: Record<WorkMode, Set<string>> = {
  build: new Set(),
  plan: new Set([
    "write",
    "edit",
    "start_app",
    "serve_static",
    "recommend_preview",
    "xcode_build_run",
    "android_build_run",
  ]),
  discuss: new Set([
    "write",
    "edit",
    "start_app",
    "serve_static",
    "recommend_preview",
    "xcode_build_run",
    "android_build_run",
    "bash",
  ]),
};
const MODE_REFUSAL: Record<WorkMode, string> = {
  build: "",
  plan: "Not in Plan mode: don't change files or start apps. Propose the change in your reply; the owner switches to Build when they want it made.",
  discuss: "Not in Discuss mode: answer from what you can read, without changing files or running commands.",
};
const LIMITS = { identicalFailures: 3, failureStreak: 5, noProgress: 15, planStale: 8, unplannedChanges: 5 };
/* Veltic's writing style has no em dashes, in replies or in what the agent writes into a project. */
const EM_DASH = "—";
const REWRITE = "rewrite with commas, colons, parentheses or separate sentences";

interface Call {
  name: string;
  key: string;
  failed: boolean;
}

export class Discipline implements ToolGuard {
  private calls: Call[] = [];
  private pending: string[] = [];
  private warned = new Set<string>();
  private lastPlanAt = -1;
  private lastProgressAt = 0;
  private plan: PlanItem[] = [];
  private mode: WorkMode = "build";

  /* A new request from the owner: counters start again, the plan is the agent's to rebuild. */
  startRequest(mode: WorkMode, plan: PlanItem[]) {
    this.calls = [];
    this.pending = [];
    this.warned.clear();
    this.lastPlanAt = plan.length ? 0 : -1;
    this.lastProgressAt = 0;
    this.plan = plan;
    this.mode = mode;
  }
  setMode(mode: WorkMode) {
    this.mode = mode;
  }

  /* ---------- ToolGuard ---------- */
  before(name: string, params?: unknown) {
    if ((name === "simulator" || name === "emulator") && this.mode !== "build") {
      const action = (params as { action?: string } | undefined)?.action;
      if (!action || !["screenshot", "describe", "logs"].includes(action)) return MODE_REFUSAL[this.mode];
    }
    return BLOCKED[this.mode].has(name) ? MODE_REFUSAL[this.mode] : null;
  }
  after(name: string, params: unknown, failed: boolean) {
    const key = `${name}:${JSON.stringify(params ?? {}).slice(0, 400)}`;
    this.calls.push({ name, key, failed });
    const at = this.calls.length;
    if (
      !failed &&
      (CHANGES.has(name) ||
        name === "plan" ||
        name === "start_app" ||
        name === "xcode_build_run" ||
        name === "android_build_run")
    )
      this.lastProgressAt = at;
    if (name === "plan" && !failed) this.lastPlanAt = at;
    if (!failed && CHANGES.has(name)) this.style(params);
    this.check(key);
  }
  /* A reply the agent just wrote, checked for the writing style. */
  replied(text: string) {
    if (text.includes(EM_DASH))
      this.once("dash:reply", `Your last reply used em dashes (—). Veltic's style has none: ${REWRITE} from now on.`);
  }
  private style(params: unknown) {
    const p = (params ?? {}) as { path?: string; content?: string; edits?: Array<{ newText?: string }> };
    const written = [p.content ?? "", ...(p.edits ?? []).map((e) => e.newText ?? "")].join("\n");
    if (written.includes(EM_DASH))
      this.once(
        `dash:${p.path}`,
        `${p.path ?? "That file"} now has em dashes (—). Veltic's style has none, in apps and docs as in replies: ${REWRITE}.`,
      );
  }
  reminders() {
    const out = this.pending;
    this.pending = [];
    return out;
  }
  private once(id: string, text: string) {
    if (this.warned.has(id)) return;
    this.warned.add(id);
    this.pending.push(text);
  }
  private check(key: string) {
    const recent = this.calls.slice(-LIMITS.identicalFailures);
    if (recent.length === LIMITS.identicalFailures && recent.every((c) => c.failed && c.key === key))
      this.once(
        `repeat:${key}`,
        `This exact call has failed ${LIMITS.identicalFailures} times. Don't repeat it: read the error, change the approach, or ask the owner with ask_user if you're blocked.`,
      );
    const streak = this.calls.slice(-LIMITS.failureStreak);
    if (streak.length === LIMITS.failureStreak && streak.every((c) => c.failed))
      this.once(
        `streak:${this.calls.length}`,
        `Your last ${LIMITS.failureStreak} calls all failed. Step back: check your assumptions about the files, paths and commands before trying again.`,
      );
    const sinceProgress = this.calls.length - this.lastProgressAt;
    if (
      this.mode === "build" &&
      sinceProgress >= LIMITS.noProgress &&
      this.calls.slice(this.lastProgressAt).every((c) => READ_ONLY.has(c.name))
    )
      this.once(
        `progress:${this.lastProgressAt}`,
        `You've made ${sinceProgress} calls without changing files or updating your plan. If you know enough to act, act now; keep research to what this request needs. If you're blocked, ask the owner.`,
      );
    const open = this.plan.find((i) => i.status === "in_progress" || i.status === "doing");
    if (open && this.lastPlanAt >= 0 && this.calls.length - this.lastPlanAt >= LIMITS.planStale)
      this.once(
        `stale:${this.lastPlanAt}`,
        `Your plan hasn't changed in ${this.calls.length - this.lastPlanAt} calls; the step in progress is "${open.text}". If it's finished, mark it done and set the next one in progress now.`,
      );
    const changes = this.calls.filter((c) => CHANGES.has(c.name) && !c.failed).length;
    if (!this.plan.length && changes >= LIMITS.unplannedChanges)
      this.once(
        "unplanned",
        "This request has grown to several changes without a plan. Write one with the plan tool (what's done, what's next) so the owner can follow along.",
      );
  }

  /* ---------- Plan ---------- */
  /* Normalises the agent's plan and says what to do next. */
  updatePlan(items: PlanItem[]): { plan: PlanItem[]; reply: string } {
    const fixed: string[] = [];
    let current = false;
    const plan = items.map((item) => {
      const status = item.status === "doing" ? "in_progress" : item.status;
      if (status !== "in_progress") return { ...item, status };
      if (current) {
        fixed.push(item.text);
        return { ...item, status: "pending" as const };
      }
      current = true;
      return { ...item, status };
    });
    this.plan = plan;
    const next = plan.find((i) => i.status === "in_progress") ?? plan.find((i) => i.status === "pending");
    const done = plan.filter((i) => i.status === "done").length;
    const dropped = plan.filter((i) => i.status === "dropped").length;
    const lines = [
      `Plan saved: ${done} of ${plan.length} done${dropped ? `, ${dropped} dropped` : ""}.`,
      fixed.length ? `Only one step can be in progress, so these went back to pending: ${fixed.join("; ")}.` : "",
      next
        ? `${next.status === "in_progress" ? "Working on" : "Next"}: ${next.text}.${next.status === "pending" ? " Mark it in_progress when you start it." : ""}`
        : "Every step is done or dropped. Check the result works, then finish with a short summary.",
    ];
    return { plan, reply: lines.filter(Boolean).join(" ") };
  }
  /* Whether this request changed files through the file tools. */
  changedFiles() {
    return this.calls.some((c) => CHANGES.has(c.name) && !c.failed);
  }
  openSteps() {
    return this.plan.filter((i) => i.status === "pending" || i.status === "in_progress" || i.status === "doing");
  }
}

/* The workspace as it is now, leading each prompt, so the agent doesn't guess what's running,
   what changed or how much budget is left. */
export function stateBlock(input: {
  body: WorkspaceBody;
  changedFiles: string[];
  runMinutes: number;
  previousPlan?: PlanItem[] | undefined;
  /* The repositories' files, on a session's first prompt (live/outline.ts). */
  outline?: string | undefined;
}) {
  const { body, changedFiles } = input;
  const apps = body.terminals.filter((t: Terminal) => t.port && t.id.startsWith("app-"));
  const usage = body.usage;
  const plan = input.previousPlan ?? [];
  const unfinished = plan.filter((i) => i.status !== "done" && i.status !== "dropped");
  const money = (n: number) => `$${n.toFixed(2)}`;
  return [
    "<veltic_state>",
    `Mode: ${(body.workMode ?? "build").replace(/^./, (c) => c.toUpperCase())}. Veltic stops a run after ${input.runMinutes} minutes.`,
    `Budget: ${money(usage.model + usage.compute)} of ${money(usage.limit)} used.`,
    `Apps: ${apps.length ? apps.map((t) => `${t.id.replace(/^app-/, "")} on port ${t.port} (${t.status})`).join(", ") : "none running for the preview yet"}.`,
    `Working changes: ${changedFiles.length ? `${changedFiles.length} file${changedFiles.length === 1 ? "" : "s"} (${changedFiles.slice(0, 8).join(", ")}${changedFiles.length > 8 ? ", …" : ""})` : "none"}.`,
    unfinished.length
      ? `Your previous plan stopped with steps left: ${unfinished.map((i) => i.text).join("; ")}. Pick them up only if this request asks you to.`
      : "",
    input.outline
      ? `Repositories, as Veltic tracks them now (don't list them again; read only the files you need):\n${input.outline}`
      : "",
    "</veltic_state>",
  ]
    .filter(Boolean)
    .join("\n");
}
