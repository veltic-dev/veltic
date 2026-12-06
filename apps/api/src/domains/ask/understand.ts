import type { Repository, Task, TaskStatus } from "@veltic/shared";
import type { AskAgent, AskData, AskProject } from "./data.ts";

/* Working out what a question asks for (mockups-mvp/ask.js). Tier A reads and navigates,
   tier B prepares a plan to approve, tier C opens the dialog where that decision is made.
   This is the scripted understanding, deterministic for mock mode and the fallback in live
   mode, where a model call can refine it. */
export const INTENTS = {
  needs: { tier: "A", describe: "Asks what needs their attention: questions from agents, blockers, spending limits or reviews waiting" },
  recap: { tier: "A", describe: "Asks what happened or what their agents did recently, overnight or today; wants a summary or catch-up" },
  suggestions: { tier: "A", describe: "Asks what project or product agents found this week: suggestions, findings, opportunities or the weekly digest" },
  status: { tier: "A", describe: "Asks about the state, progress or cost of a specific agent, task, project, app or teammate, or of everything" },
  open: { tier: "A", describe: "Wants to open or go to a project, agent, task, board or page" },
  help: { tier: "A", describe: "Greets, or asks what Ask Veltic can do" },
  other: { tier: "A", describe: "Any other question about their work" },
  start: { tier: "B", describe: "Wants a new agent started, created or spun up, optionally on a task" },
  instruct: { tier: "B", describe: "Wants one of their existing agents to do new work: tell, ask or get an agent to do something, change what it is doing, or queue an instruction" },
  answer: { tier: "B", describe: "Wants to answer an agent's pending question or pick one of its options" },
  pause: { tier: "B", describe: "Wants to pause an agent's model work" },
  resume: { tier: "B", describe: "Wants to resume or continue a paused agent" },
  move: { tier: "B", describe: "Wants to move a task to another board column or mark it done" },
  merge: { tier: "C", describe: "Wants to merge, ship, land, approve or accept a review or shared changes into the main branch" },
  discard: { tier: "C", describe: "Wants to discard, throw away or reset working changes" },
  delete: { tier: "C", describe: "Wants to delete a workspace, agent or project" },
  limit: { tier: "C", describe: "Wants to raise or change a spending limit or budget" },
  share: { tier: "C", describe: "Wants to share an app, a preview link or changes with someone" },
  stop: { tier: "C", describe: "Wants to stop or shut down a workspace's compute" },
  sync: { tier: "C", describe: "Wants to sync or push a repository to GitHub" },
} as const;
export type Intent = keyof typeof INTENTS;
export const isIntent = (value: unknown): value is Intent => typeof value === "string" && value in INTENTS;

/* A request that starts with a verb says what it wants more reliably than its keywords. */
const LEAD: Array<[RegExp, Intent]> = [
  [/^(show me|give me|summari[sz]e)\b.*\b(suggestions?|findings?|weekly digest)\b/, "suggestions"],
  [/^(tell|ask|have|get|instruct|remind|steer)\b/, "instruct"],
  [/^(start|spin up|launch|kick off|begin)\b/, "start"],
  [/^(answer|reply|respond)\b/, "answer"],
  [/^(pause|hold)\b/, "pause"],
  [/^(resume|unpause|continue)\b/, "resume"],
  [/^(move|mark)\b/, "move"],
  [/^(open|go to|goto|take me to|jump to|navigate to|bring up|show me)\b/, "open"],
  [/^(merge|approve|ship|land)\b/, "merge"],
  [/^(discard|revert)\b/, "discard"],
  [/^(delete|remove|destroy)\b/, "delete"],
  [/^share\b/, "share"],
  [/^(sync|push)\b/, "sync"],
  [/^stop\b.*\b(workspace|compute|everything)\b/, "stop"],
  [/^stop\b/, "pause"],
];
const RULES: Array<[Intent, RegExp]> = [
  ["merge", /\b(merge|approve)\b/],
  ["discard", /\b(discard|throw away|throw out)\b/],
  ["delete", /\bdelete\b/],
  ["limit", /\b(limit|budget)\b.*\b(raise|increase|bump|higher|more|change|double)\b|\b(raise|increase|bump|change|double)\b.*\b(limit|budget)\b/],
  ["sync", /\bsync\b|\bpush\b.*\bgithub\b/],
  ["share", /\bshare\b/],
  ["stop", /\bstop\b.*\b(workspace|compute)\b|\bshut (it )?down\b/],
  ["start", /\b(start|spin up|launch|kick off|create)\b.*\bagent\b/],
  ["pause", /\bpause\b/],
  ["resume", /\b(resume|unpause)\b/],
  ["move", /\bmove\b.*\bto\b/],
  [
    "suggestions",
    /\b(suggestions?|findings?|weekly digest|product agents?|project agents?)\b|\bagents?\b.*\b(find|found|discover|discovered)\b|\b(find|found|discover|discovered)\b.*\bagents?\b/,
  ],
  ["needs", /\bneeds? (me|my|you|attention|input|an answer|answers|approval)\b|\bblock(ed|ing|ers?)\b|\bstuck\b|\bwaiting (on|for) (me|my)\b|\battention\b|\bwhat should i\b|\bpending\b|\bdecisions?\b/],
  ["recap", /\bovernight\b|\bhappen(ed|ing)?\b|\brecap\b|\bcatch me up\b|\bsummar|\bwhat did\b|\bwhile i was\b|\bsince\b|\btoday\b|\byesterday\b|\blast night\b|\bupdates?\b|\bnews\b/],
  ["status", /\bstatus\b|\bhow('s| is| are| much)\b|\bwhere (is|are)\b|\bprogress\b|\bdoing\b|\brunning\b|\bworking on\b|\bdone\b|\bready\b|\bspen[dt]\b|\bcosts?\b/],
  ["help", /^(hi|hello|hey|help|what can you|who are you)\b/],
];
const COLUMNS: Array<[TaskStatus, RegExp]> = [
  ["todo", /\b(to ?do|backlog|not started)\b/],
  ["doing", /\b(in progress|doing|started|working)\b/],
  ["review", /\breview\b/],
  ["done", /\b(done|finished|complete(d)?|closed)\b/],
];
const STOP = new Set(
  "a an the to on in of for and or add with new as is it its my me i this that at from by about into be agent agents".split(" "),
);

export const norm = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
export const words = (text: string) =>
  norm(text)
    .split(/[^a-z0-9$]+/)
    .filter((t) => t && !STOP.has(t));
export const stem = (word: string) => (word.length > 5 ? word.slice(0, 5) : word);
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface Parsed {
  q: string;
  intent: Intent;
  task: Task | null;
  taskById: boolean;
  agent: AskAgent | null;
  agentTies: AskAgent[];
  project: AskProject | null;
  person: { id: string; name: string } | null;
  column: TaskStatus | null;
  repo: Repository | null;
  instruction: string;
  live: boolean;
}

function best<T>(items: T[], label: (item: T) => string, tokens: string[], min: number, inScope: (item: T) => boolean) {
  const stems = new Set(tokens.map(stem));
  const scored = items
    .map((item) => ({ item, score: words(label(item)).filter((w) => stems.has(stem(w))).length }))
    .filter((s) => s.score >= min)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return { best: null, ties: [] as T[] };
  const top = scored.filter((s) => s.score === scored[0]!.score).map((s) => s.item);
  const preferred = top.filter(inScope);
  if (top.length === 1) return { best: top[0]!, ties: top };
  if (preferred.length === 1) return { best: preferred[0]!, ties: top };
  return { best: null, ties: top };
}

export function intentOf(q: string): Intent {
  const n = norm(q).replace(/^(please|hey veltic|veltic|can you|could you|would you)[,\s]+/, "");
  return LEAD.find(([re]) => re.test(n))?.[1] ?? RULES.find(([, re]) => re.test(n))?.[0] ?? "other";
}

/* The instruction in "tell X to …", "X: …" or "queue …". */
export function instructionOf(q: string) {
  const text = q.trim().replace(/^(please|can you|could you|would you)[,\s]+/i, "");
  const tell = text.match(/^(?:please\s+)?(?:tell|ask|have|get|instruct|remind|steer)\s+(.+?)\s+to\s+(.+)$/i);
  const colon = text.match(/[:–]\s*(.+)$/);
  const queue = text.match(/^(?:please\s+)?queue\s+(?:an?\s+instruction\s+)?(?:for\s+.+?\s*[:,]\s*)?(.+)$/i);
  const clean = (tell?.[2] ?? colon?.[1] ?? queue?.[1] ?? "").replace(/[.\s]+$/, "").trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : "";
}

export function parse(q: string, data: AskData, scope: string | null): Parsed {
  const n = norm(q);
  const tokens = words(q);
  const inScope = (projectId: string) => !scope || projectId === scope;
  const key = q.match(/\b([A-Za-z]{2,6})-(\d{1,5})\b/);
  const byKey = key ? data.tasks.find((t) => t.key.toUpperCase() === `${key[1]!.toUpperCase()}-${key[2]}`) : undefined;
  const byTitle = byKey ? null : best(data.tasks, (t) => t.title, tokens, 2, (t) => inScope(t.projectId)).best;
  const agents = best(data.agents, (a) => a.name, tokens, 1, (a) => inScope(a.projectId));
  const project = data.projects.find((p) => new RegExp(`\\b${escape(p.name.toLowerCase())}\\b`).test(n)) ?? null;
  const person =
    [...data.people.entries()]
      .filter(([id]) => id !== data.userId)
      .map(([id, name]) => ({ id, name }))
      .find((p) => new RegExp(`\\b${escape(p.name.split(" ")[0]!.toLowerCase())}('s)?\\b`).test(n)) ?? null;
  const tail = n.match(/\b(?:to|into|as)\s+(.+)$/)?.[1] ?? n;
  const column = COLUMNS.find(([, re]) => re.test(tail))?.[0] ?? null;
  const repo = data.repos.find((r) => n.includes(r.name.toLowerCase()) || n.includes(r.slug.toLowerCase())) ?? null;
  return {
    q,
    intent: intentOf(q),
    task: byKey ?? byTitle ?? null,
    taskById: Boolean(byKey),
    agent: agents.best,
    agentTies: agents.ties,
    project,
    person,
    column,
    repo,
    instruction: instructionOf(q),
    live: false,
  };
}
