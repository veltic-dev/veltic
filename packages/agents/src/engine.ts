import type { Executor } from "@veltic/db";
import { computeTargetOf, orderedPaths, SOURCES, type Checkpoint, type Product, type WorkMode } from "@veltic/shared";
import { randomUUID } from "node:crypto";
import { scenarioFor, SCENARIOS, workflowChecks, writeCode } from "./scenarios.ts";
import { clone, Draft, forEngine, round } from "./store.ts";
import { agentTelemetrySpan, withAgentTelemetryScope } from "./telemetry.ts";

/* The simulated agent (MODEL_MODE=mock). It follows the mockups' scripted workflow
   (mockups-mvp/workflows.js, lifecycle.js, app.js): prepare the workspace, read, propose an
   approach with one question, build a first version that fails a check, then fix it. Steps
   that take time are jobs; each carries the workspace's generation, so stopping or starting
   new work supersedes anything still scheduled. Nothing calls a model. */

export const money = (value: number) => `$${Number(value || 0).toFixed(2)}`;
const uid = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;

/* Delays between engine steps, in milliseconds. */
export const STEP_DELAY = { boot: 1800, read: 900, plan: 900, build: 1500, recover: 1500 };

export const usageOf = (d: Draft) => {
  const u = d.body.usage;
  return { model: u.model, compute: u.compute, limit: u.limit, total: round(u.model + u.compute) };
};
/* Whether new model work can run now (wfReady). */
export const ready = (d: Draft) =>
  !d.body.automationBudget?.stopped && !["stopped", "starting", "paused", "failed"].includes(d.status);

function setAgentTerminal(d: Draft, status: string) {
  const term = d.terminal("agent");
  if (term) term.status = status;
}
function agentLine(d: Draft, line: string) {
  d.terminal("agent")?.lines.push(line);
}

export function pauseForLimit(d: Draft) {
  d.status = "paused";
  d.body.pauseReason = "limit";
  delete d.body.limitShortfall;
  d.body.progress = "Paused · spending limit reached";
  const term = d.terminal("agent");
  if (term) {
    term.status = "paused";
    term.lines.push(`Spending limit ${money(d.body.usage.limit)} reached. Agent paused.`);
  }
  d.event(
    `Spending limit of ${money(d.body.usage.limit)} reached. The agent is paused; app processes keep running.`,
    "system",
  );
}

/* A run limit stops its model work while leaving the owner's agent available. */
export function automationSpend(d: Draft, amount: number) {
  const budget = d.body.automationBudget;
  if (!budget) return amount;
  const billed = Math.min(amount, Math.max(0, budget.limit - budget.spent));
  budget.spent = Math.round((budget.spent + billed) * 1_000_000) / 1_000_000;
  if (!budget.stopped && budget.spent >= budget.limit) {
    budget.stopped = true;
    d.supersede();
    if (d.body.live) d.body.live.turn = "idle";
    d.body.progress = "Stopped at limit";
    if (["running", "waiting"].includes(d.status)) d.status = "done";
    d.event(
      `Automation stopped at its ${money(budget.limit)} run limit.${budget.reason ? ` ${budget.reason}` : ""}`,
      "system",
    );
  }
  return billed;
}

/* Mock API usage follows the same spending limits for Veltic AI and provider-paid keys.
   Official subscriptions retain their own usage path. */
export function meterSpend(d: Draft, amount: number) {
  const source = d.body.aiAccess?.source ?? "veltic";
  if (source === "veltic" || SOURCES[source]?.kind === "api") {
    const room = Math.max(0, d.body.usage.limit - usageOf(d).total);
    d.body.usage.model = round(d.body.usage.model + automationSpend(d, Math.min(amount, room)));
  }
  if (["running", "waiting"].includes(d.status) && usageOf(d).total >= d.body.usage.limit) pauseForLimit(d);
}
/* Workspace compute while the engine works on Veltic Cloud. */
function meterCompute(d: Draft, amount = 0.01) {
  if (computeTargetOf(d.body).kind !== "managed") return;
  d.body.usage.compute = round(d.body.usage.compute + automationSpend(d, amount));
  if (["running", "waiting"].includes(d.status) && usageOf(d).total >= d.body.usage.limit) pauseForLimit(d);
}

export function openQuestion(d: Draft) {
  const answered = d.body.answered ?? {};
  const all = [
    ...d.stored,
    ...d.events.map((e, i) => ({
      seq: (d.stored.at(-1)?.seq ?? 0) + i + 1,
      kind: e.kind,
      text: e.text,
      data: e.data ?? {},
    })),
  ];
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i]!;
    if (e.kind === "question" && !(String(e.seq) in answered)) return e;
  }
  return undefined;
}
function resolve(d: Draft, seq: number, value: string) {
  d.body.answered = { ...d.body.answered, [String(seq)]: value };
  refreshQuestion(d);
}
/* Keeps body.question (read by attention lists) in step with the open question. */
export function refreshQuestion(d: Draft) {
  const open = openQuestion(d);
  if (open) d.body.question = open.text;
  else delete d.body.question;
}
function ask(d: Draft, text: string, options: string[], workflow = true) {
  const seq = d.event(text, "question", { options, workflow });
  d.body.question = text;
  return seq;
}

export function checkpoint(d: Draft, label: string): Checkpoint {
  const cp: Checkpoint = {
    id: uid("checkpoint"),
    label,
    time: new Date().toISOString(),
    files: clone(d.body.files),
    fileManifest: clone(d.body.fileManifest ?? {}),
    deletedFiles: clone(d.body.deletedFiles ?? {}),
    baseSha: clone(d.body.baseSha ?? {}),
    product: d.body.product ? clone(d.body.product) : null,
    appData: clone(d.body.appData ?? { records: [], filters: {} }),
  };
  const list = (d.body.checkpoints ??= []);
  list.push(cp);
  if (list.length > 16) list.shift();
  return cp;
}

/* Starts a plan: an approach and one question (wfStart). */
type PinnedNotes = NonNullable<NonNullable<Product["context"]>["pinnedNotes"]>;
export function startPlan(d: Draft, prompt: string, scenarioId?: string, notes: PinnedNotes = []) {
  const id = scenarioId && SCENARIOS[scenarioId] ? scenarioId : scenarioFor(prompt);
  const example = SCENARIOS[id]!;
  if (!ready(d)) {
    (d.body.instructionQueue ??= []).push({ id: uid("instruction"), text: prompt || example.prompt, mode: "plan" });
    d.event("Revision request queued. Start or resume the workspace before planning.", "system");
    return;
  }
  checkpoint(d, `Before ${(prompt || example.title).slice(0, 70)}`);
  d.supersede();
  for (const q of d.stored.filter((e) => e.kind === "question" && e.data.workflow))
    if (!(String(q.seq) in (d.body.answered ?? {}))) d.body.answered = { ...d.body.answered, [String(q.seq)]: "" };
  const before = d.body.product;
  const previous = before && ["plan", "building"].includes(before.phase) ? before.previewBefore : before;
  d.body.product = {
    scenario: id,
    phase: "plan",
    revision: before?.revision ?? 0,
    choice: example.choices[0]!,
    prompt: prompt || example.prompt,
    steps: [...example.steps],
    startMode: d.body.workMode ?? "build",
    previewBefore: previous
      ? { scenario: previous.scenario, phase: previous.phase, revision: previous.revision, choice: previous.choice }
      : null,
    context: {
      project: "",
      personal: d.body.context?.instructions ?? "",
      references: [...(d.body.context?.references ?? [])],
      attachments: (d.body.context?.attachments ?? []).map((a) => a.name),
      pinnedNotes: notes,
    },
  };
  d.body.appData ??= { records: [], filters: {} };
  d.event(
    `I’ll work on “${d.body.product.prompt}”. Here is a short approach you can adjust before I change the app.`,
    "agent",
    { plan: [...example.steps], simulated: true },
  );
  ask(d, example.question, example.options);
  d.status = "waiting";
  d.body.progress = example.requiresApproval
    ? "Review the plan before work starts"
    : "Choose an approach before building";
  setAgentTerminal(d, "waiting");
  agentLine(d, `? ${example.question}`);
}

/* Queues the build of the proposed approach (wfQueueBuild). */
export function queueBuild(d: Draft) {
  const p = d.body.product;
  if (!p || !ready(d)) return false;
  if (d.body.pending?.step === "build" || p.phase === "building") return true;
  for (const q of d.stored.filter((e) => e.kind === "question" && e.data.workflow))
    if (!(String(q.seq) in (d.body.answered ?? {}))) resolve(d, q.seq, "Use the proposed default");
  p.phase = "building";
  d.status = "running";
  d.body.progress = "Updating the app and running checks";
  setAgentTerminal(d, "running");
  agentLine(d, `Building revision ${p.revision + 1}…`);
  d.event("Starting the implementation. You can steer this work or queue another instruction.", "system");
  d.schedule("build", STEP_DELAY.build);
  return true;
}

function logRevision(d: Draft, line: string) {
  agentLine(d, line);
  d.body.terminals
    .find((t) => t.service === "web" || t.port === 3000)
    ?.lines.push(`[vite] app updated · revision ${d.body.product?.revision ?? 1}`);
}

function recordMockChecks(d: Draft) {
  const appCheck = workflowChecks(d.body.product)[1]!;
  d.event("Simulated typecheck command.", "command", { command: "tsc --noEmit", simulated: true });
  d.event("Simulated application check.", "command", { command: `mock:check ${appCheck.name}`, simulated: true });
  d.event("Typecheck passed (simulated).", "check", {
    checkName: "Typecheck",
    checkStatus: "passed",
    revision: d.body.product?.revision ?? 0,
    simulated: true,
  });
  return appCheck;
}

/* The first implementation: files change and one check fails (wfApply). */
export function applyBuild(d: Draft) {
  const p = d.body.product;
  if (!p) return;
  checkpoint(d, "Before first implementation");
  writeCode(d.body, p, false);
  p.phase = "failed";
  p.revision++;
  d.status = "running";
  d.body.progress = "App updated · one check needs a correction";
  setAgentTerminal(d, "running");
  d.event(
    "The first implementation is ready to try in Preview. One check found a problem; open the output or ask me to fix it.",
  );
  const appCheck = recordMockChecks(d);
  d.event(SCENARIOS[p.scenario]!.failure, "check", {
    checkName: appCheck.name,
    checkStatus: "failed",
    revision: p.revision,
    simulated: true,
  });
  logRevision(d, "Build complete. 1 check passed, 1 failed. Working files saved.");
  meterSpend(d, 0.18);
}

/* The correction: files change again and both checks pass (wfFix). */
export function applyFix(d: Draft) {
  const p = d.body.product;
  if (!p || !ready(d)) return false;
  const scenario = SCENARIOS[p.scenario]!;
  checkpoint(d, `Before correcting ${scenario.check}`);
  writeCode(d.body, p, true);
  p.phase = "ready";
  p.revision++;
  d.body.progress = "Checks passed · ready for your review";
  d.event(
    "Fixed the failing interaction and checked the updated revision. Try the app, then share selected changes for review.",
  );
  recordMockChecks(d);
  d.event(`2 checks passed. Typecheck and ${scenario.check}.`, "check", {
    checkName: scenario.check,
    checkStatus: "passed",
    revision: p.revision,
    simulated: true,
  });
  logRevision(d, `✓ 2 checks passed at working revision ${p.revision}.`);
  meterSpend(d, 0.09);
  return true;
}

export function rerunChecks(d: Draft) {
  const passed = workflowChecks(d.body.product).filter((c) => c.status === "passed").length;
  const appCheck = recordMockChecks(d);
  d.event(`${passed} checks passed for the current working revision.`, "check", {
    checkName: appCheck.name,
    checkStatus: appCheck.status,
    revision: d.body.product?.revision ?? 0,
    simulated: true,
  });
  agentLine(d, `✓ ${passed} checks passed`);
}

export function discuss(d: Draft) {
  const repos = d.body.repos.join(" and ");
  d.event(
    `I’d start with a small first version in ${repos} and compare it with a broader change before touching files. Tell me which trade-off matters most, or switch to Plan when you want a concrete approach. No files have changed.`,
  );
}

function approvalAnswer(d: Draft, text: string) {
  const product = d.body.product!;
  if (/^(?:go ahead|yes|approved|proceed)[.!]?$/i.test(text.trim())) {
    d.event(
      product.startMode === "build"
        ? "The plan is approved. I will carry out the work now."
        : "The plan is ready. This workspace's read-only mode keeps files and apps unchanged.",
    );
    d.status = "running";
    setAgentTerminal(d, "running");
    d.body.progress =
      product.startMode === "build" ? "Plan approved · ready to build" : "Plan ready · read-only mode retained";
    if (product.startMode === "build") queueBuild(d);
    return;
  }
  if (/^change the plan[.!]?$/i.test(text.trim())) {
    d.event("Tell me what you would like to change in the plan. No files have changed.");
    ask(d, "What would you like to change in the plan?", []);
    d.body.progress = "Waiting for plan changes";
  } else {
    product.steps = [`Include the owner's changes: ${text}`, ...SCENARIOS[product.scenario]!.steps];
    d.event("I have updated the plan. No files have changed.", "agent", {
      plan: [...product.steps],
      simulated: true,
    });
    ask(d, "Ready to go ahead?", ["Go ahead", "Change the plan"]);
    d.body.progress = "Review the updated plan before work starts";
  }
  d.status = "waiting";
  setAgentTerminal(d, "waiting");
}

/* Answers a question by sequence number: a workflow choice, or an ordinary question
   (answerQuestion). The answer is your message bound to that question. */
export function answer(d: Draft, seq: number, text: string) {
  const q = d.stored.find((e) => e.seq === seq && e.kind === "question");
  if (!q || String(seq) in (d.body.answered ?? {})) return false;
  resolve(d, seq, text);
  d.event(text, "user", { answers: seq });
  if (q.data.workflow && d.body.product) {
    const scenario = SCENARIOS[d.body.product.scenario]!;
    if (scenario.requiresApproval) {
      approvalAnswer(d, text);
      meterSpend(d, 0.04);
      return true;
    }
    const options = (q.data.options as string[] | undefined) ?? scenario.options;
    const index =
      options.indexOf(text) >= 0 ? options.indexOf(text) : /password|reject|session|on for/i.test(text) ? 1 : 0;
    d.body.product.choice = scenario.choices[Math.max(0, index)] ?? scenario.choices[0]!;
    d.event(`Understood: ${text}. I’ll carry on from there and let you know if anything else needs a decision.`);
    if (d.status === "waiting") d.status = "running";
    setAgentTerminal(d, "running");
    d.body.progress = "Approach chosen · ready to build";
    meterSpend(d, 0.04);
    if (d.body.product.startMode === "build" && d.status === "running") queueBuild(d);
    return true;
  }
  d.event(`Understood: ${text}. I’ll carry on from there and let you know if anything else needs a decision.`);
  if (d.status === "waiting") {
    d.status = "running";
    setAgentTerminal(d, "running");
  }
  d.body.progress = "Continuing after your answer";
  meterSpend(d, 0.04);
  return true;
}

/* A message from the composer (app.js message-form and wfSubmit). */
export function message(
  d: Draft,
  text: string,
  mode: WorkMode,
  timing: "now" | "next" = "now",
  extra: Record<string, unknown> = {},
) {
  const question = openQuestion(d);
  if (question && !question.data.workflow && question.data.kind !== "secret") {
    resolve(d, question.seq, text);
    d.event(text, "user", { ...extra, answers: question.seq });
    if (extra.deliverWhenReady) {
      (d.body.instructionQueue ??= []).push({ id: uid("instruction"), text, mode, deliverWhenReady: true });
      return;
    }
    d.event(
      d.status === "stopped"
        ? "Your message is queued until the workspace starts."
        : d.status === "paused"
          ? "Your message is queued until you resume this agent."
          : `Got it: ${text}. I’ll apply that and continue with the current step.`,
    );
    if (d.status === "waiting") {
      d.status = "running";
      setAgentTerminal(d, "running");
      d.body.progress = "Continuing after your answer";
    }
    if (["running", "waiting"].includes(d.status)) meterSpend(d, 0.04);
    return;
  }
  d.event(text, "user", extra);
  d.body.workMode = mode;
  const queued = !ready(d) || timing === "next";
  if (queued) {
    (d.body.instructionQueue ??= []).push({
      id: uid("instruction"),
      text,
      mode,
      ...(extra.deliverWhenReady ? { deliverWhenReady: true } : {}),
    });
    if (!extra.deliverWhenReady)
      d.event(
        d.status === "paused"
          ? "Your message is queued until you resume this agent."
          : "Instruction queued. You can run it when the agent is ready or cancel it from the queue.",
        "system",
      );
    return;
  }
  if (mode === "discuss") discuss(d);
  else if (question?.data.workflow && d.body.product) {
    resolve(d, question.seq, text);
    const scenario = SCENARIOS[d.body.product.scenario]!;
    if (scenario.requiresApproval) approvalAnswer(d, text);
    else {
      d.body.product.choice = scenario.choices[/password|reject|session|on for/i.test(text) ? 1 : 0]!;
      d.status = "running";
      setAgentTerminal(d, "running");
      d.body.progress = "Approach chosen · ready to build";
      d.event("I’ve updated the choice. Review the approach, then start the build.");
      if (d.body.product.startMode === "build") queueBuild(d);
    }
  } else if (d.body.product?.phase === "failed" && /fix|correct|repair|recheck/i.test(text) && mode === "build")
    applyFix(d);
  else startPlan(d, text);
  meterSpend(d, 0.04);
}

/* A worker interruption, and recovery from retained storage (wf-crash, wf-recover). */
export function interrupt(d: Draft) {
  checkpoint(d, "Before worker restart");
  d.supersede();
  d.body.recovery = "interrupted";
  d.body.recoveryStatus = d.status;
  if (d.body.product?.phase === "building") d.body.pending = { step: "build" };
  d.status = "failed";
  for (const t of d.body.terminals) {
    t.beforeRecovery = t.status;
    if (!t.nativeTarget) t.status = "stopped";
  }
  d.event("Worker interrupted. Files and app data were retained; the pending operation has not completed.", "system");
}
export function recover(d: Draft) {
  if (d.status === "stopped") {
    delete d.body.recovery;
    delete d.body.recoveryStatus;
    return;
  }
  delete d.body.recovery;
  const previous = d.body.recoveryStatus;
  delete d.body.recoveryStatus;
  d.status = previous === "waiting" ? "waiting" : previous === "paused" ? "paused" : "running";
  for (const t of d.body.terminals) {
    if (!t.nativeTarget) t.status = t.beforeRecovery ?? "running";
    delete t.beforeRecovery;
  }
  d.body.progress = "Worker restored · files and app data recovered";
  d.event("Worker restored from retained storage. Pending work can continue from the last saved state.", "system");
  continuePending(d);
}

/* Schedules work that waited for the agent to be able to run. */
export function continuePending(d: Draft) {
  if (!ready(d)) return;
  const queued = d.body.instructionQueue?.filter((item) => item.deliverWhenReady) ?? [];
  if (queued.length) {
    d.body.instructionQueue = d.body.instructionQueue?.filter((item) => !item.deliverWhenReady);
    const mode = queued.at(-1)!.mode;
    d.body.workMode = mode;
    if (mode === "discuss") discuss(d);
    else startPlan(d, queued.map((item) => item.text).join("\n\n"));
    meterSpend(d, 0.04);
    return;
  }
  const pending = d.body.pending;
  if (!pending) return;
  delete d.body.pending;
  d.schedule(pending.step, pending.step === "build" ? STEP_DELAY.build : 400);
}

/* The workspace becomes ready after starting or restoring (settleOperations "start"). */
function boot(d: Draft) {
  if (d.status !== "starting") return;
  const restored = Boolean(d.body.restoring);
  delete d.body.restoring;
  d.status = d.body.pauseReason ? "paused" : "running";
  d.body.progress =
    d.status === "paused"
      ? "Workspace ready · resume the agent when ready"
      : restored
        ? "Workspace restored. Waiting for your next message."
        : "Working on your request";
  for (const t of d.body.terminals) {
    if (t.nativeTarget) continue;
    t.status = t.id === "agent" ? d.status : "running";
    t.lines.push(t.port ? `✓ Ready on port ${t.port}` : "✓ Workspace ready");
  }
  meterCompute(d);
  d.event(
    d.body.mobileTargets?.length
      ? "Workspace ready. Native previews are UI concepts; build runners are not connected."
      : restored
        ? "Workspace restored from retained files and app data. App services are running again in their own terminals."
        : "Workspace ready. Supported app services are running in their own terminals.",
    "system",
  );
  continuePending(d);
}

/* Reading the repositories before proposing an approach. */
function read(d: Draft) {
  d.body.progress = `Reading ${d.body.repos.join(" and ")}`;
  const files = d.body.repos.flatMap((repo) => orderedPaths(d.body, repo).map((f) => `${repo}/${f}`));
  for (const file of files.slice(0, 3)) agentLine(d, `Reading ${file}`);
  meterCompute(d);
  meterSpend(d, 0.02);
  if (ready(d)) d.schedule("plan", STEP_DELAY.plan);
  else d.body.pending = { step: "plan" };
}

function plan(d: Draft) {
  const prompt = String(d.body.firstPrompt ?? "");
  const scenario = d.body.workflow;
  delete d.body.firstPrompt;
  delete d.body.workflow;
  startPlan(d, prompt, scenario);
  meterSpend(d, 0.03);
}

/* Runs one scheduled step if it still belongs to the workspace's current work. Progress isn't
   an edit, so it leaves the revision alone: your next action isn't refused because the agent
   kept working, and each action still checks the state it needs. */
export async function runStep(db: Executor, accountId: string, payload: Record<string, unknown>) {
  const d = await forEngine(db, accountId, String(payload.workspaceId));
  if (!d || d.body.automationBudget?.stopped || (d.body.generation ?? 0) !== Number(payload.generation ?? 0)) return;
  const step = String(payload.step);
  if (!["boot", "recover", "read", "plan", "build"].includes(step)) return;
  await withAgentTelemetryScope({ accountId, projectId: d.row.projectId, workspaceId: d.row.id }, () =>
    agentTelemetrySpan(
      "invoke_agent",
      { "gen_ai.operation.name": "invoke_agent", "veltic.harness.kind": "loop", "veltic.simulated": true },
      async (turn) => {
        await agentTelemetrySpan("veltic.plan.step", { "veltic.step.id": step }, async (span) => {
          if (step === "boot") boot(d);
          else if (step === "recover") {
            if (d.body.recovery !== "pending") return;
            recover(d);
          } else if (!ready(d)) d.body.pending = { step };
          else if (step === "read")
            await agentTelemetrySpan(
              "execute_tool read",
              { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "read", "gen_ai.tool.type": "function" },
              async () => {
                read(d);
              },
            );
          else if (step === "plan") plan(d);
          else if (step === "build") {
            if (d.body.product?.phase !== "building") return;
            await agentTelemetrySpan(
              "execute_tool write",
              { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "write", "gen_ai.tool.type": "function" },
              async () => {
                applyBuild(d);
              },
            );
            await agentTelemetrySpan(
              "execute_tool check",
              {
                "gen_ai.operation.name": "execute_tool",
                "gen_ai.tool.name": "check",
                "gen_ai.tool.type": "function",
                "veltic.tool.exit_code": 1,
                "veltic.tool.status": "error",
                "error.type": "CheckFailure",
              },
              async () => undefined,
            );
          } else return;
          await d.commit(db, { bump: false });
          span.setAttribute("veltic.step.status", "completed");
        });
        turn.setAttribute("veltic.turn.outcome", d.status);
      },
      { root: true },
    ),
  );
}
