import { z } from "zod";
import { taskStatus } from "./board.ts";
import { id, revision } from "./common.ts";
import { targetKind } from "./agents.ts";

/* Ask Veltic (PRODUCT.md "Ask Veltic and Today", DESIGN.md): an assistant that reads and
   navigates Veltic and prepares actions for the developer to approve. It sees only what the
   developer may see and never touches code, files or terminals. The server answers; the
   client renders the answer and, once the developer approves a plan, applies it through the
   same operations as the interface, with the revisions the plan was made against. */
export const ASK_QUESTION_MAX = 400;
export const ASK_HISTORY = 4;

/* Answers mention agents, tasks and projects as tokens ([agent:a1], [task:LUM-19],
   [project:p1]). `refs` maps each token the developer may see to what it links to; any other
   token renders as plain text. */
export const askRef = z.object({
  kind: z.enum(["agent", "task", "project"]),
  id,
  label: z.string(),
  /* Agent status, task column, or null for a project. */
  status: z.string().nullable(),
  projectId: id,
  /* A task's key (LUM-19). */
  key: z.string().nullable(),
});
export type AskRef = z.infer<typeof askRef>;

/* Where a link in an answer, a handoff or a navigation goes. The client maps it to a route;
   `do` opens that dialog once on arrival. */
export const askLink = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("home") }),
  z.object({ kind: z.literal("agents"), projectId: id.nullable() }),
  z.object({ kind: z.literal("project"), projectId: id, view: z.enum(["board", "repos"]) }),
  z.object({ kind: z.literal("task"), projectId: id, taskId: id }),
  z.object({
    kind: z.literal("workspace"),
    workspaceId: id,
    do: z.enum(["discard", "delete", "usage", "share-app", "share-changes", "workspace"]).nullable(),
  }),
  z.object({ kind: z.literal("repo"), repoId: id, do: z.enum(["sync"]).nullable() }),
]);
export type AskLink = z.infer<typeof askLink>;

const agentName = z.string();
export const askPlan = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("start"),
    id: z.string(),
    projectId: id,
    taskId: id.nullable(),
    name: z.string().max(70),
    prompt: z.string().max(5000),
    source: z.string(),
    model: z.string(),
    target: targetKind,
    limit: z.number().positive(),
    repoIds: z.array(id).min(1),
  }),
  z.object({
    kind: z.literal("instruct"),
    revision: revision.optional(),
    id: z.string(),
    workspaceId: id,
    agentName,
    text: z.string().max(600),
    /* Sends now when the agent can take it, otherwise waits in its queue. */
    deliver: z.enum(["send", "queue"]),
  }),
  z.object({
    kind: z.literal("answer"),
    revision: revision.optional(),
    id: z.string(),
    workspaceId: id,
    agentName,
    /* The question's event, so a replaced question isn't answered. */
    seq: z.number().int().positive(),
    question: z.string(),
    options: z.array(z.string()),
    answer: z.string(),
  }),
  z.object({ kind: z.literal("pause"), id: z.string(), workspaceId: id, agentName, revision }),
  z.object({ kind: z.literal("resume"), id: z.string(), workspaceId: id, agentName, revision }),
  z.object({
    kind: z.literal("move"),
    id: z.string(),
    taskId: id,
    projectId: id,
    from: taskStatus,
    to: taskStatus,
    revision,
  }),
]);
export type AskPlan = z.infer<typeof askPlan>;

/* Decisions Ask never makes: it opens the dialog where they are made. */
export const askHandoff = z.object({
  title: z.string(),
  body: z.string(),
  button: z.string(),
  link: askLink,
});
export type AskHandoff = z.infer<typeof askHandoff>;

export const askFollowup = z.object({ label: z.string(), q: z.string(), agentId: id.optional() });
export const askReply = z.object({
  text: z.string(),
  refs: z.record(z.string(), askRef),
  followups: z.array(askFollowup).max(6),
  plan: askPlan.nullable(),
  handoff: askHandoff.nullable(),
  navigate: askLink.nullable(),
  /* A model wrote the answer (live mode), and how long it took. */
  live: z.boolean(),
  ms: z.number().int().nonnegative(),
});
export type AskReply = z.infer<typeof askReply>;

export const askInput = z.object({
  question: z.string().trim().min(1).max(ASK_QUESTION_MAX),
  /* The project tab's scope, or null for all of the developer's projects. */
  projectId: id.nullable(),
  /* The last turns of this conversation, oldest first. */
  history: z.array(z.object({ q: z.string().max(ASK_QUESTION_MAX), a: z.string().max(4000) })).max(ASK_HISTORY),
  /* A clarifying chip picked this agent. */
  agentId: id.optional(),
});
export type AskInput = z.infer<typeof askInput>;

// Ask's classifier and SSE transport share these schemas with the API and browser.
export const AskIntent = z.object({
  intent: z.enum([
    "needs",
    "recap",
    "suggestions",
    "status",
    "open",
    "help",
    "other",
    "start",
    "instruct",
    "answer",
    "pause",
    "resume",
    "move",
    "merge",
    "discard",
    "delete",
    "limit",
    "share",
    "stop",
    "sync",
  ]),
  agent: z.string().nullable(),
  task: z.string().nullable(),
  project: z.string().nullable(),
  column: taskStatus.nullable(),
  instruction: z.string().max(600),
});
export type AskIntent = z.infer<typeof AskIntent>;

export const askChatInput = z.looseObject({
  threadId: z.string().min(1).max(128),
  runId: z.string().min(1).max(128),
  messages: z
    .array(z.looseObject({ role: z.string(), content: z.unknown().optional() }))
    .min(1)
    .max(40),
  forwardedProps: askInput.omit({ question: true }),
});
