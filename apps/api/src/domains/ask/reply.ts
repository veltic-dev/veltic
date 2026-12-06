import { randomUUID } from "node:crypto";
import { SOURCES, type AskHandoff, type AskLink, type AskPlan, type TaskStatus } from "@veltic/shared";
import { weeklySuggestionDigest, type AskAgent, type AskData } from "./data.ts";
import { INTENTS, norm, stem, words, type Intent, type Parsed } from "./understand.ts";

/* The replies (mockups-mvp/ask.js builders). Text mentions agents, tasks and projects as
   tokens ([agent:a1], [task:LUM-19], [project:p1]) that the interface links. `live` marks a
   read answer a model may rewrite from the same data in live mode. */
export interface Draft {
  tier: "A" | "B" | "C";
  text: string;
  followups?: Array<{ label: string; q: string; agentId?: string }>;
  plan?: AskPlan;
  handoff?: AskHandoff;
  navigate?: AskLink;
  live?: boolean;
  /* The project a read answer is about, when it narrows the scope. */
  dataScope?: string | null;
}

const COLUMN: Record<TaskStatus, string> = { todo: "To do", doing: "In progress", review: "In review", done: "Done" };
const money = (n: number) => `$${n.toFixed(2)}`;
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const clip = (text: string, max: number) => {
  const s = text.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : s;
};
const firstSentence = (text: string) => clip(text.trim().match(/^.+?[.!?](\s|$)/)?.[0]?.trim() ?? text, 140);
const NUMBERS = ["no", "one", "two", "three", "four", "five", "six"];
const count = (n: number, one: string, many = `${one}s`) => `${NUMBERS[n] ?? n} ${n === 1 ? one : many}`;

export const agentToken = (a: AskAgent) => `[agent:${a.alias}]`;
export const taskToken = (key: string) => `[task:${key}]`;
export const projectToken = (data: AskData, id: string) => `[project:${data.projects.find((p) => p.id === id)?.alias ?? id}]`;

export function agentState(a: AskAgent) {
  if (a.question) return "waiting for your answer";
  if (a.status === "paused" && a.pauseReason === "limit") return "paused at its spending limit";
  return { starting: "starting", running: "working", waiting: "waiting", paused: "paused", stopped: "stopped", done: "done", failed: "stopped by an error" }[a.status];
}

/* What needs the developer: their agents' questions and limits, and reviews waiting. */
export function attention(data: AskData, scope: string | null) {
  const inScope = (projectId: string) => !scope || projectId === scope;
  return [
    ...data.agents.filter((a) => inScope(a.projectId) && a.question).map((a) => ({ kind: "question" as const, agent: a })),
    ...data.agents
      .filter((a) => inScope(a.projectId) && a.status === "paused" && a.pauseReason === "limit")
      .map((a) => ({ kind: "limit" as const, agent: a })),
    ...data.reviews.filter((r) => inScope(r.projectId)).map((r) => ({ kind: "review" as const, review: r })),
  ];
}

export function suggestions(data: AskData, scope: string | null) {
  const waiting = attention(data, scope).length;
  const todo = data.tasks.find((t) => t.status === "todo" && (!scope || t.projectId === scope));
  const working = data.agents.find((a) => a.status === "running" && (!scope || a.projectId === scope));
  return [
    { label: waiting ? "What needs me?" : "What's blocked?", q: waiting ? "What needs me?" : "What's blocked?" },
    { label: "What did my agents do overnight?", q: "What did my agents do overnight?" },
    todo && { label: `Start an agent on ${todo.key}`, q: `Start an agent on ${todo.key}` },
    working && { label: `How is ${working.name} going?`, q: `How is ${working.name} going?` },
  ]
    .filter((s): s is { label: string; q: string } => Boolean(s))
    .slice(0, 4);
}

export function reply(parsed: Parsed, data: AskData, scope: string | null): Draft {
  const tier = INTENTS[parsed.intent].tier;
  const dataScope =
    parsed.intent === "suggestions"
      ? (scope ?? parsed.project?.id ?? null)
      : tier === "A" && parsed.project && !scope && !parsed.agent && !parsed.task
        ? parsed.project.id
        : scope;
  const build: Partial<Record<Intent, () => Omit<Draft, "tier">>> = {
    needs: () => needs(data, dataScope),
    recap: () => recap(data, dataScope),
    suggestions: () => productDigest(data, dataScope),
    status: () => status(parsed, data, dataScope),
    open: () => open(parsed, data, dataScope),
    help: () => help(data, scope),
    other: () => other(parsed, data, scope),
    start: () => planStart(parsed, data, scope),
    instruct: () => planInstruct(parsed, data, scope),
    answer: () => planAnswer(parsed, data, scope),
    pause: () => planPause(parsed, data, scope),
    resume: () => planPause(parsed, data, scope),
    move: () => planMove(parsed, data, scope),
  };
  return { tier, dataScope, ...(build[parsed.intent]?.() ?? handoff(parsed, data, scope)) };
}

function productDigest(data: AskData, scope: string | null): Omit<Draft, "tier"> {
  const digest = weeklySuggestionDigest(data, scope);
  const where = scope ? ` in ${projectToken(data, scope)}` : " across your projects";
  if (!digest.total) return { text: `Project agents found no suggestions${where} in the last 7 days.`, live: true };
  const { counts } = digest;
  const lines = digest.top.map((s) => {
    const task = s.taskId ? data.tasks.find((t) => t.id === s.taskId && t.projectId === s.projectId) : null;
    return `- ${s.severity.toUpperCase()} (${Math.round(s.confidence * 100)}% confidence): ${clip(s.title, 120)} in ${projectToken(data, s.projectId)}. ${s.status}${task ? `, ${taskToken(task.key)}` : ""}.`;
  });
  return {
    text: `Project agents found ${digest.total} ${digest.total === 1 ? "suggestion" : "suggestions"}${where} in the last 7 days: ${counts.new} new, ${counts.accepted} accepted, ${counts.rejected} rejected, ${counts.snoozed} snoozed.\n${lines.join("\n")}`,
    live: true,
  };
}

function needs(data: AskData, scope: string | null): Omit<Draft, "tier"> {
  const items = attention(data, scope);
  const working = data.agents.filter((a) => a.status === "running" && (!scope || a.projectId === scope)).length;
  const where = scope ? ` in ${projectToken(data, scope)}` : "";
  if (!items.length)
    return {
      text: `Nothing needs you${where} right now.${working ? ` ${cap(count(working, "agent is", "agents are"))} working.` : ""}`,
      live: true,
    };
  const lines = items.map((item) =>
    item.kind === "question"
      ? `- ${agentToken(item.agent)} is waiting for your answer: ${clip(item.agent.question!.text, 170)}`
      : item.kind === "limit"
        ? `- ${agentToken(item.agent)} reached its ${money(item.agent.limit)} spending limit. Its app keeps running.`
        : `- ${taskToken(item.review.taskKey)} has a review waiting: ${count(item.review.files, "file")} from ${item.review.authorName}.`,
  );
  const followups = items.flatMap((i) =>
    i.kind === "question"
      ? i.agent.question!.options.slice(0, 2).map((o) => ({ label: o, q: `Answer ${i.agent.name}: ${o}` }))
      : [],
  );
  const intro = items.length === 1 ? "One thing needs you:" : `${cap(count(items.length, "thing"))} need you:`;
  return {
    text: `${intro}\n${lines.join("\n")}${working ? `\n\nEverything else is moving: ${count(working, "agent")} working.` : ""}`,
    followups,
    live: true,
  };
}

function recap(data: AskData, scope: string | null): Omit<Draft, "tier"> {
  const order = ["waiting", "running", "paused", "stopped", "done", "failed", "starting"];
  const agents = data.agents
    .filter((a) => (!scope || a.projectId === scope) && a.recent.length)
    .sort((a, b) => order.indexOf(a.question ? "waiting" : a.status) - order.indexOf(b.question ? "waiting" : b.status))
    .slice(0, 5);
  if (!agents.length) return { text: "Your agents haven't done anything yet. Start one from a project or a task.", live: true };
  const lines = agents.map((a) => {
    const last = [...a.recent].reverse().find((e) => e.kind === "agent" || e.kind === "check") ?? a.recent.at(-1)!;
    return `- ${agentToken(a)}: ${firstSentence(last.text)}`;
  });
  const waiting = agents.filter((a) => a.question);
  return {
    text: `Here's the latest from your agents${scope ? ` in ${projectToken(data, scope)}` : ""}:\n${lines.join("\n")}${
      waiting.length
        ? `\n\n${waiting.map(agentToken).join(" and ")} still ${waiting.length === 1 ? "needs" : "need"} your answer.`
        : ""
    }`,
    live: true,
  };
}

function status(parsed: Parsed, data: AskData, scope: string | null): Omit<Draft, "tier"> {
  if (parsed.person && !parsed.agent) {
    const name = parsed.person.name.split(" ")[0]!;
    const tasks = data.tasks.filter((t) => t.assigneeUserId === parsed.person!.id && t.status !== "done");
    return {
      text: `${name}'s agents are private to ${name}, so I can't see them. On your shared boards, ${name} has:${
        tasks.length ? `\n${tasks.map((t) => `- ${taskToken(t.key)} in ${COLUMN[t.status]}`).join("\n")}` : " no open tasks."
      }`,
      live: true,
    };
  }
  if (parsed.agent) {
    const a = parsed.agent;
    const app = a.app && !["stopped", "starting"].includes(a.status) ? (a.app.running ? ` Its app is running on :${a.app.port}.` : " Its app is stopped.") : "";
    const task = a.taskId ? data.tasks.find((t) => t.id === a.taskId) : undefined;
    return {
      text: `${agentToken(a)} is **${agentState(a)}**${task ? ` on ${taskToken(task.key)}` : ""}.${a.progress ? ` ${cap(a.progress.replace(/\.$/, ""))}.` : ""}${
        a.question ? ` It asked: “${clip(a.question.text, 110)}”` : ""
      }${app} ${money(a.spent)} of its ${money(a.limit)} limit spent.`,
      followups: a.question?.options.map((o) => ({ label: o, q: `Answer ${a.name}: ${o}` })) ?? [],
      live: true,
    };
  }
  if (parsed.task) {
    const t = parsed.task;
    const review = data.reviews.find((r) => r.taskId === t.id);
    const mine = data.agents.filter((a) => a.taskId === t.id);
    const who = t.assigneeUserId === data.userId ? "you" : t.assigneeUserId ? (data.people.get(t.assigneeUserId) ?? "a teammate") : "nobody";
    return {
      text: `${taskToken(t.key)} is **${COLUMN[t.status]}**, assigned to ${who}.${review ? ` A review is waiting: ${count(review.files, "file")} from ${review.authorName}.` : ""}${
        mine.length ? ` Your ${mine.length === 1 ? "agent" : "agents"} ${mine.map(agentToken).join(" and ")} ${mine.length === 1 ? "is" : "are"} on it.` : ""
      }`,
      live: true,
    };
  }
  const target = parsed.project?.id ?? scope;
  const agents = data.agents.filter((a) => !target || a.projectId === target);
  const spent = agents.reduce((sum, a) => sum + a.spent, 0);
  const working = agents.filter((a) => a.status === "running").length;
  const waiting = attention(data, target).length;
  const tasks = data.tasks.filter((t) => !target || t.projectId === target);
  const todo = tasks.filter((t) => t.status === "todo").length;
  const review = tasks.filter((t) => t.status === "review").length;
  return {
    text: `${target ? `${projectToken(data, target)}: ` : ""}${cap(count(working, "agent", "agents"))} working, ${
      waiting ? `**${waiting} ${waiting === 1 ? "needs" : "need"} you**` : "nothing needs you"
    }. ${todo} ${todo === 1 ? "task" : "tasks"} to do and ${review} in review. Your agents have spent ${money(spent)} so far.`,
    live: true,
  };
}

function open(parsed: Parsed, data: AskData, scope: string | null): Omit<Draft, "tier"> {
  const n = norm(parsed.q);
  const project = parsed.project ?? (scope ? data.projects.find((p) => p.id === scope) : undefined);
  if (parsed.task)
    return { text: `Opening ${taskToken(parsed.task.key)}…`, navigate: { kind: "task", projectId: parsed.task.projectId, taskId: parsed.task.id } };
  if (parsed.agent)
    return { text: `Opening ${agentToken(parsed.agent)}…`, navigate: { kind: "workspace", workspaceId: parsed.agent.id, do: null } };
  if (project && /\brepo/.test(n))
    return { text: `Opening repositories in [project:${project.alias}]…`, navigate: { kind: "project", projectId: project.id, view: "repos" } };
  if (/\bmy agents|\ball agents|\bagents\b/.test(n))
    return { text: "Opening your agents…", navigate: { kind: "agents", projectId: project?.id ?? null } };
  if (project) return { text: `Opening the [project:${project.alias}] board…`, navigate: { kind: "project", projectId: project.id, view: "board" } };
  if (/\b(home|projects|launcher)\b/.test(n)) return { text: "Opening your projects…", navigate: { kind: "home" } };
  return other(parsed, data, scope);
}

function help(data: AskData, scope: string | null): Omit<Draft, "tier"> {
  return {
    text: "I can see your projects, your own agents, shared tasks and reviews.\n- Ask what needs you, what happened, or how something is going.\n- Ask me to start, steer, pause or resume an agent, answer its question or move a task. I prepare it and you approve it.\n- Merging, sharing, limits and deleting stay in their own dialogs; I'll take you there.",
    followups: suggestions(data, scope),
  };
}

function other(parsed: Parsed, data: AskData, scope: string | null): Omit<Draft, "tier"> {
  const tokens = new Set(words(parsed.q).map(stem));
  const hit = (label: string) => words(label).filter((w) => tokens.has(stem(w))).length;
  const refs = [
    ...data.agents.filter((a) => hit(a.name)).map(agentToken),
    ...data.tasks.filter((t) => hit(t.title) >= 2).map((t) => taskToken(t.key)),
    ...data.projects.filter((p) => hit(p.name)).map((p) => `[project:${p.alias}]`),
  ].slice(0, 4);
  if (refs.length) return { text: `Here's what matches in your work:\n${refs.map((r) => `- ${r}`).join("\n")}`, live: true };
  return {
    text: "I couldn't match that to your work. I can tell you what needs you, what your agents did, or how an agent, task or project is going, and prepare actions for you to approve.",
    followups: suggestions(data, scope),
    live: true,
  };
}

const clarify = (text: string, followups: Draft["followups"]) => ({ text, followups: (followups ?? []).slice(0, 6) });

/* ---------- Tier B: plans the developer approves ---------- */

function planStart(parsed: Parsed, data: AskData, scope: string | null): Omit<Draft, "tier"> {
  const task = parsed.task;
  const projectId = task?.projectId ?? parsed.project?.id ?? scope;
  if (!projectId)
    return clarify(
      "Which project should the agent start in?",
      data.projects.map((p) => ({ label: p.name, q: `${parsed.q.replace(/[?.!]+$/, "")} in ${p.name}` })),
    );
  const projectRepos = data.repos.filter((r) => r.projectId === projectId);
  const fromTask = task ? projectRepos.filter((r) => task.repos.includes(r.slug)) : [];
  const repos = fromTask.length ? fromTask : parsed.repo?.projectId === projectId ? [parsed.repo] : projectRepos.slice(0, 1);
  if (!repos.length) return { text: `${projectToken(data, projectId)} has no repository yet. Add one first, then I can start an agent there.` };
  const project = data.projects.find((p) => p.id === projectId)!;
  const brief = task
    ? task.title
    : (parsed.instruction || parsed.q.replace(/^(please\s+)?(start|spin up|launch|kick off|create)\s+(an?\s+|new\s+)*agent\s*(on|for|to|in)?\s*/i, ""))
        .replace(new RegExp(`\\s+(in|for)\\s+${project.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[.!?]*$`, "i"), "")
        .replace(/[.!?]+$/, "")
        .trim();
  const already = task ? data.agents.filter((a) => a.taskId === task.id) : [];
  const note = already.length ? ` ${already.map(agentToken).join(" and ")} ${already.length === 1 ? "is" : "are"} already on it.` : "";
  const name = clip(task ? task.title : brief || "New agent", 40).replace(/…$/, "");
  return {
    text: `Here's the plan. Nothing starts until you approve it.${note}`,
    plan: {
      kind: "start",
      id: randomUUID(),
      projectId,
      taskId: task?.id ?? null,
      name: cap(name),
      prompt: task ? `${task.title}${task.description ? `\n\n${task.description}` : ""}` : brief || parsed.q,
      source: "veltic",
      model: SOURCES.veltic?.models[0] ?? data.defaults.model,
      target: "managed",
      limit: 10,
      repoIds: repos.map((r) => r.id),
    },
  };
}

function agentFor(
  parsed: Parsed,
  data: AskData,
  eligible: (a: AskAgent) => boolean,
  say: { none: string; which: string },
  scope: string | null,
) {
  if (parsed.agent) return eligible(parsed.agent) ? { agent: parsed.agent } : { blocked: parsed.agent };
  const onTask = parsed.task ? data.agents.filter((a) => a.taskId === parsed.task!.id && eligible(a)) : [];
  if (onTask.length === 1) return { agent: onTask[0]! };
  const ties = parsed.agentTies.filter(eligible);
  const pool = (onTask.length ? onTask : ties.length ? ties : data.agents.filter((a) => (!scope || a.projectId === scope) && eligible(a))).slice(0, 6);
  if (pool.length === 1 && !onTask.length && !ties.length) return { agent: pool[0]! };
  if (!pool.length) return { reply: { text: say.none } };
  return { reply: clarify(say.which, pool.map((a) => ({ label: a.name, q: parsed.q, agentId: a.id }))) };
}

function planInstruct(parsed: Parsed, data: AskData, scope: string | null): Omit<Draft, "tier"> {
  const found = agentFor(
    parsed,
    data,
    (a) => a.status !== "failed",
    { none: "None of your agents can take an instruction right now.", which: "Which agent should I tell?" },
    scope,
  );
  if ("blocked" in found && found.blocked) return { text: `${agentToken(found.blocked)} can't take instructions right now.` };
  if (!("agent" in found) || !found.agent) return found.reply!;
  const agent = found.agent;
  /* An instruction that picks one of the agent's open options is really its answer. */
  if (agent.question && pickOption(parsed.q, agent.question.options)) return planAnswer({ ...parsed, agent }, data, scope);
  const ready = ["running", "done", "waiting"].includes(agent.status) && !agent.question;
  return {
    text: ready
      ? `Here's the instruction for ${agentToken(agent)}. Edit it if you like, then send it.`
      : `${agentToken(agent)} is ${agentState(agent)}, so this will wait in its queue until you run it.`,
    plan: { kind: "instruct", revision: agent.revision, id: randomUUID(), workspaceId: agent.id, agentName: agent.name, text: parsed.instruction, deliver: ready ? "send" : "queue" },
  };
}

/* The one option a request clearly picks, or "". */
function pickOption(q: string, options: string[]) {
  const tokens = new Set(words(q).map(stem));
  const scored = options.map((o) => ({ o, s: words(o).filter((w) => tokens.has(stem(w))).length })).sort((a, b) => b.s - a.s);
  return scored[0] && scored[0].s > 0 && scored[0].s !== scored[1]?.s ? scored[0].o : "";
}

function planAnswer(parsed: Parsed, data: AskData, scope: string | null): Omit<Draft, "tier"> {
  const waiting = data.agents.filter((a) => (!scope || a.projectId === scope) && a.question);
  const agent = parsed.agent?.question ? parsed.agent : waiting.length === 1 ? waiting[0]! : null;
  if (!agent) {
    if (!waiting.length)
      return { text: parsed.agent ? `${agentToken(parsed.agent)} isn't waiting for an answer.` : "None of your agents are waiting for an answer." };
    return clarify("Which agent are you answering?", waiting.map((a) => ({ label: a.name, q: `Answer ${a.name}`, agentId: a.id })));
  }
  const question = agent.question!;
  const answer = pickOption(parsed.q, question.options);
  return {
    text: `${agentToken(agent)} asked: “${question.text}”`,
    plan: {
      kind: "answer",
      revision: agent.revision,
      id: randomUUID(),
      workspaceId: agent.id,
      agentName: agent.name,
      seq: question.seq,
      question: question.text,
      options: question.options,
      answer,
    },
  };
}

function planPause(parsed: Parsed, data: AskData, scope: string | null): Omit<Draft, "tier"> {
  const resume = parsed.intent === "resume";
  const eligible = resume ? (a: AskAgent) => a.status === "paused" : (a: AskAgent) => ["running", "waiting"].includes(a.status);
  const verb = resume ? "resume" : "pause";
  const found = agentFor(
    parsed,
    data,
    eligible,
    { none: `None of your agents can be ${verb}d right now.`, which: `Which agent should I ${verb}?` },
    scope,
  );
  if ("blocked" in found && found.blocked) {
    const a = found.blocked;
    if (resume && a.pauseReason === "limit") return handoff({ ...parsed, intent: "limit", agent: a }, data, scope);
    return { text: `${agentToken(a)} is ${agentState(a)}, so there's nothing to ${resume ? "resume" : "pause"}.` };
  }
  if (!("agent" in found) || !found.agent) return found.reply!;
  const a = found.agent;
  if (resume && a.limit && a.spent >= a.limit) return handoff({ ...parsed, intent: "limit", agent: a }, data, scope);
  return {
    text: `Here's the plan for ${agentToken(a)}.`,
    plan: { kind: resume ? "resume" : "pause", id: randomUUID(), workspaceId: a.id, agentName: a.name, revision: a.revision },
  };
}

function planMove(parsed: Parsed, data: AskData, scope: string | null): Omit<Draft, "tier"> {
  const task = parsed.task;
  if (!task) {
    const unfinished = data.tasks.filter((t) => (!scope || t.projectId === scope) && t.status !== "done").slice(0, 5);
    return clarify("Which task should move?", unfinished.map((t) => ({ label: t.key, q: `${parsed.q.replace(/[?.!]+$/, "")} ${t.key}` })));
  }
  if (!parsed.column)
    return clarify(
      `Where should ${taskToken(task.key)} go?`,
      (Object.keys(COLUMN) as TaskStatus[]).filter((c) => c !== task.status).map((c) => ({ label: COLUMN[c], q: `Move ${task.key} to ${COLUMN[c]}` })),
    );
  if (parsed.column === task.status) return { text: `${taskToken(task.key)} is already in ${COLUMN[task.status]}.` };
  return {
    text: "Here's the change. It updates the shared board for everyone in the project.",
    plan: { kind: "move", id: randomUUID(), taskId: task.id, projectId: task.projectId, from: task.status, to: parsed.column, revision: task.revision },
  };
}

/* ---------- Tier C: never direct; open the dialog where the decision is made ---------- */

const HANDOFFS = {
  merge: { title: "Merging happens in the review", body: "It publishes code to project main, so it stays a decision you make with the checks and files in front of you.", button: "Open the review" },
  discard: { title: "Discarding is confirmed in the workspace", body: "The confirmation lists every file that would be reset, and a checkpoint is saved first.", button: "Review what would be discarded", do: "discard" },
  delete: { title: "Deleting is confirmed in the workspace", body: "It removes the workspace, its app data and its links. Shared snapshots stay on their tasks.", button: "Open the delete confirmation", do: "delete" },
  limit: { title: "Spending limits change in Usage", body: "You'll see what has been spent and what a higher limit covers before anything changes.", button: "Open usage", do: "usage" },
  share: { title: "Sharing starts from the workspace", body: "You choose who can open it and for how long, and you can revoke the link at any time.", button: "Open Share app", do: "share-app" },
  shareChanges: { title: "Sharing changes starts from the workspace", body: "You pick the task and the exact files to publish for review.", button: "Choose what to share", do: "share-changes" },
  stop: { title: "Stopping compute is in the Workspace menu", body: "Files and app data are kept, and compute stops costing. Pausing the agent is the lighter option.", button: "Open the Workspace menu", do: "workspace" },
  sync: { title: "GitHub sync is confirmed per repository", body: "Only published code is pushed, and you see the state of both sides first.", button: "Open GitHub sync" },
} as const;
const LEAD = "That's a decision I leave to you. Here's where to make it:";

function handoff(parsed: Parsed, data: AskData, scope: string | null): Omit<Draft, "tier"> {
  const intent = parsed.intent;
  if (intent === "merge") {
    const reviews = data.reviews.filter((r) => (parsed.task ? r.taskId === parsed.task.id : !scope || r.projectId === scope));
    if (!reviews.length) return { text: parsed.task ? `No review is waiting on ${taskToken(parsed.task.key)}.` : "No review is waiting for you right now." };
    if (reviews.length > 1 && !parsed.task) return clarify("Which review?", reviews.map((r) => ({ label: r.taskKey, q: `Merge ${r.taskKey}` })));
    const r = reviews[0]!;
    return {
      text: LEAD,
      handoff: { ...HANDOFFS.merge, button: `Open the ${r.taskKey} review`, link: { kind: "task", projectId: r.projectId, taskId: r.taskId } },
    };
  }
  if (intent === "sync") {
    const repos = data.repos.filter((r) => !scope || r.projectId === scope);
    const repo = parsed.repo ?? (repos.length === 1 ? repos[0]! : null);
    if (!repo) return clarify("Which repository?", repos.slice(0, 6).map((r) => ({ label: r.name, q: `Sync ${r.name} to GitHub` })));
    return { text: LEAD, handoff: { ...HANDOFFS.sync, link: { kind: "repo", repoId: repo.id, do: "sync" } } };
  }
  const kind = intent === "share" && /\b(changes|review|diff|code)\b/.test(norm(parsed.q)) ? "shareChanges" : intent;
  if (!(kind in HANDOFFS)) return other(parsed, data, scope);
  const spec = HANDOFFS[kind as Exclude<keyof typeof HANDOFFS, "merge" | "sync">];
  const onTask = parsed.task ? data.agents.filter((a) => a.taskId === parsed.task!.id) : [];
  const agent = parsed.agent ?? (onTask.length === 1 ? onTask[0]! : null);
  if (!agent) {
    const verb = { discard: "Discard changes in", delete: "Delete", limit: "Raise the limit for", share: "Share the app from", shareChanges: "Share changes from", stop: "Stop the workspace of" }[
      kind as "discard"
    ];
    return clarify(
      "Which of your agents?",
      data.agents.filter((a) => !scope || a.projectId === scope).slice(0, 6).map((a) => ({ label: a.name, q: `${verb} ${a.name}`, agentId: a.id })),
    );
  }
  if (kind === "share" && !agent.app) return { text: `${agentToken(agent)} has no app to share. Its work shows up in Changes instead.` };
  return { text: LEAD, handoff: { title: spec.title, body: spec.body, button: spec.button, link: { kind: "workspace", workspaceId: agent.id, do: spec.do } } };
}
