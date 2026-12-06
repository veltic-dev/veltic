import { z } from "zod";
import { id, json, revision, timestamp } from "./common.ts";
import { spendingLimit } from "./limits.ts";
import { binaryFileInfo, fileWarning } from "./board.ts";

/* Private agent workspaces. A workspace's body is a JSON document shaped by WorkspaceBody
   below (mockups-mvp/data.js agents); the relational columns carry what authorization and
   lists need. Everything here is private to the owner. */
export const workspaceStatus = z.enum(["starting", "running", "waiting", "paused", "stopped", "done", "failed"]);
export const workspace = z.object({
  id,
  projectId: id,
  taskId: id.nullable(),
  slug: z.string(),
  name: z.string(),
  status: workspaceStatus,
  model: z.string(),
  body: json,
  revision,
  updatedAt: timestamp,
});
export const agentEvent = z.object({
  seq: z.number().int().positive(),
  kind: z.string(),
  text: z.string(),
  data: json,
  createdAt: timestamp,
});
export type Workspace = z.infer<typeof workspace>;
export type WorkspaceStatus = z.infer<typeof workspaceStatus>;
export type AgentEvent = z.infer<typeof agentEvent>;

/* Setup behaviour event contract. Defaults read historical events safely. */
export const toolKind = z.enum(["command", "read", "edit", "browse", "start", "other"]);
export const toolDescription = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((text) => !/[\r\n]/.test(text), "Use one short line.");
export const startupProgress = z.object({
  stage: z.enum(["machine_created", "volume_attached", "repositories_cloned", "agent_ready"]),
  at: timestamp,
  status: z.enum(["completed", "failed"]),
});
export type StartupProgress = z.infer<typeof startupProgress>;
export const runningService = z.object({
  repo: z.string(),
  name: z.string().nullable(),
  port: z.number().int().nullable(),
  status: z.enum(["running", "stopped", "nothing running", "unknown"]),
  previewUrl: z.string().nullable(),
  recommended: z.boolean(),
});
export const runningNow = z.object({
  checkedAt: timestamp,
  services: z.array(runningService),
  missingKeys: z.array(z.object({ name: z.string(), repo: z.string().optional(), path: z.string().optional() })),
});
export type RunningNow = z.infer<typeof runningNow>;
export const agentMessageContext = z.object({ stepId: z.string().nullable() });
export type AgentMessageContext = z.infer<typeof agentMessageContext>;
export const toolActivity = z.object({
  stepId: z.string().nullable().default(null),
  description: toolDescription.default("Run tool"),
  repo: z.string().nullable().default(null),
  kind: toolKind.default("other"),
  id: z.string(),
  name: z.string(),
  label: z.string(),
  input: z.string(),
  status: z.enum(["running", "completed", "failed", "interrupted"]),
  startedAt: timestamp,
  durationMs: z.number().nonnegative().optional(),
  exitCode: z.number().int().optional(),
  output: z.string(),
  shots: z.array(z.string()).optional(),
});
export type ToolActivity = z.infer<typeof toolActivity>;

export const workMode = z.enum(["build", "plan", "discuss"]);
export const targetKind = z.enum(["managed", "cloud", "machine"]);
/* The one compute-target reference (cleanup area): a kind plus the id of the row it names.
   Veltic Cloud is the built-in id "managed"; cloud and machine targets use their targets
   row id; a Veltic Host device uses its hosts row id with kind "host". Older workspace
   bodies stored the kind (target), the id (infrastructureTarget) or the device (hostId)
   in separate fields; computeTargetOf reads those until the backfill rewrites them. */
export const computeTargetKind = z.enum(["managed", "cloud", "machine", "host"]);
export const computeTargetRef = z.object({
  kind: computeTargetKind,
  id: z.string().min(1).max(80),
});
export type ComputeTargetRef = z.infer<typeof computeTargetRef>;
export const MANAGED_TARGET: ComputeTargetRef = { kind: "managed", id: "managed" };
export interface LegacyTargetBody {
  computeTarget?: unknown;
  target?: unknown;
  infrastructureTarget?: unknown;
  hostId?: unknown;
}
export function computeTargetOf(body: LegacyTargetBody | null | undefined): ComputeTargetRef {
  const current = computeTargetRef.safeParse(body?.computeTarget);
  if (current.success) return current.data;
  /* infrastructureTarget was written by Settings move and new-project, so it is the most
     recent word when present; the kind-only target from Start agent may be stale. */
  const infra = typeof body?.infrastructureTarget === "string" ? body.infrastructureTarget : "";
  const kind = body?.target === "cloud" || body?.target === "machine" ? body.target : null;
  if (infra === "managed") return MANAGED_TARGET;
  if (infra === "cloud" || infra === "machine") return { kind: infra, id: infra };
  if (infra) return { kind: kind ?? "machine", id: infra };
  if (typeof body?.hostId === "string" && body.hostId) return { kind: "host", id: body.hostId };
  if (kind) return { kind, id: kind };
  return MANAGED_TARGET;
}
export const hostIdOf = (body: LegacyTargetBody | null | undefined) => {
  const ref = computeTargetOf(body);
  return ref.kind === "host" ? ref.id : undefined;
};
export const previewAudience = z.enum(["project", "public"]);
export const previewMode = z.enum(["live", "pinned"]);
export const handoffStatus = z.enum(["pending", "accepted", "cancelled"]);
export type WorkMode = z.infer<typeof workMode>;
export type TargetKind = z.infer<typeof targetKind>;

/* A named process or shell inside the workspace: the agent's own output, app services
   (web :3000, API :4000) and extra shells. Native build terminals never claim success. */
export interface Terminal {
  id: string;
  name: string;
  repo: string;
  command: string;
  status: string;
  lines: string[];
  port?: number;
  service?: "web" | "api";
  recommended?: boolean;
  nativeTarget?: "ios" | "android";
  beforeRecovery?: string;
}
export interface Usage {
  model: number;
  compute: number;
  limit: number;
}
/* The scripted work in progress (mockups-mvp/workflows.js product): a plan, a build with a
   failing check, a fix, then ready for review. */
export interface Product {
  scenario: string;
  phase: "plan" | "building" | "failed" | "ready";
  revision: number;
  choice: string;
  prompt: string;
  steps: string[];
  startMode: WorkMode;
  previewBefore: { scenario: string; phase: string; revision: number; choice: string } | null;
  context?: {
    project: string;
    personal: string;
    references: string[];
    attachments: string[];
    pinnedNotes?: Array<{ title: string; body: string; source: string; updatedAt: string }>;
  };
  feedback?: Array<{ id: string; body: string; revision: number }>;
}
export interface Checkpoint {
  id: string;
  label: string;
  time: string;
  files: Record<string, Record<string, string>>;
  fileManifest?: WorkspaceFileManifest;
  deletedFiles?: Record<string, string[]>;
  baseSha: Record<string, string>;
  product: Product | null;
  appData: AppData;
}
/* Workspace files: content lives in Git or the sandbox; only bounded changed text is inline. */
export interface WorkspaceFile {
  size: number;
  kind: "text" | "image" | "binary";
  hash: string;
  changed: boolean;
  storage?: "git" | "sandbox";
  gitSha?: string;
}
export type WorkspaceFileManifest = Record<string, Record<string, WorkspaceFile>>;
export interface AppData {
  records?: Array<{ name: string; email: string }>;
  filters?: Record<string, string>;
  notes?: string[];
}
export interface Attachment {
  name: string;
  type: string;
  data: string;
}
export interface PreviewReport {
  id: string;
  author: string;
  body: string;
  target: string;
  revision: number;
  share: string | null;
  createdAt: string;
  sent?: boolean;
  task?: string;
  screenshot?: { name: string; type: string; data: string };
}
export interface RoleSnapshot {
  id: string;
  name: string;
  icon: string;
  color: string;
  scope: string;
  v: number;
  /* The project a shared role belongs to, and the role as this agent started with it
     (mockups-mvp/roles.js roCreated): later edits reach new agents only. */
  project?: string | null;
  snapshot?: {
    purpose: string;
    model: { mode: string; source?: string; id?: string };
    rules: Array<{ text: string }>;
    tools: string[];
    skills: string[];
    mode: string;
    limit: number | null;
    target: string;
  };
}
export interface WorkspaceBody {
  importPending?: boolean;
  /* Only whole-project deletion may tear down workspaces belonging to other members. */
  projectDeletion?: boolean;
  /* cleanup area: the one compute-target reference. hostId, target and
     infrastructureTarget below are the legacy shapes it replaced; only the backfill and
     computeTargetOf read them, and no writer sets them. */
  computeTarget?: ComputeTargetRef;
  hostId?: string;
  infrastructureTarget?: string;
  hostName?: string;
  repos: string[];
  branch: string;
  collaborators: string[];
  responsibility?: string;
  progress: string;
  usage: Usage;
  /* Budgets: a durable gateway allocation, retained after an ambiguous call. */
  modelReservation?: number;
  /* The scheduler's bounded allocation for the current private automation run. */
  automationBudget?: {
    automationId: string;
    runId: string;
    limit: number;
    spent: number;
    stopped?: boolean;
    inFlight?: number;
    inFlightUntil?: number;
    reason?: string;
  };
  pauseReason?: "user" | "limit" | "provider";
  /* With pauseReason "limit": the limit is not spent, but the most the next model call could
     cost (its reservation) did not fit what was left. */
  limitShortfall?: { leftUsd: number; neededUsd: number };
  /* The open question's text, for attention lists; questions[seq] records answers. */
  question?: string;
  answered?: Record<string, string>;
  keysSkipped?: import("./secret-questions.ts").SecretRequest[];
  seen?: Record<string, number>;
  files: Record<string, Record<string, string>>;
  fileManifest?: WorkspaceFileManifest;
  fileStorageVersion?: number;
  baseSha?: Record<string, string>;
  gitBaseSha?: Record<string, string>;
  fileWarnings?: Array<{ repo: string; file: string; size: number; limit: number; reason: string }>;
  deletedFiles?: Record<string, string[]>;
  terminals: Terminal[];
  mobileTargets?: string[];
  aiAccess?: { source: string; session: number };
  workMode?: WorkMode;
  role?: RoleSnapshot;
  target?: TargetKind;
  idle?: string;
  product?: Product;
  appData?: AppData;
  instructionQueue?: Array<{ id: string; text: string; mode: WorkMode; deliverWhenReady?: boolean }>;
  context?: { instructions: string; references: string[]; attachments: Attachment[] };
  checkpoints?: Checkpoint[];
  recovery?: "interrupted" | "pending";
  recoveryStatus?: string;
  delegation?: { settings?: Record<string, unknown>; packets?: Array<Record<string, unknown>> };
  continuityRead?: { count: number; at: string | null };
  previewReports?: PreviewReport[];
  changesShared?: boolean;
  /* Work the engine will continue once the agent can run again. */
  pending?: { step: string };
  generation?: number;
  /* The first instruction and chosen example, until the engine plans them. */
  firstPrompt?: string;
  workflow?: string;
  restoring?: boolean;
  /* Derived on list reads: working files that differ from project main. */
  changeCount?: number;
  /* The order files were added in, per repository: JSONB keeps object keys sorted, and
     flat file lists follow the order the agent created them (mockups-mvp/data.js). */
  fileOrder?: Record<string, string[]>;
  /* "live": a real model works in a real sandbox (MODEL_MODE=live) instead of the
     scripted engine. */
  engine?: "scripted" | "live";
  live?: LiveState;
  nativeBuildRequest?: { id: string; status: "pending" | "started" | "failed"; message?: string };
  /* integrations area: MCP servers reachable through Veltic's broker for the owner's
     linked provider accounts, snapshot at start. Names only; no tokens. */
  integrationMcpServers?: Array<{ name: string; provider: string; transport: "http"; url: string }>;
}
/* What a live workspace wants from the runner: another model turn, its files reseeded
   after a discard, commands and process changes to run, and the app processes to restore
   when the sandbox starts again. */
export const planItem = z.object({
  id: z.string().min(1).max(160).optional(),
  text: z.string().min(1).max(1000),
  status: z.enum(["pending", "in_progress", "doing", "done", "dropped"]),
  note: z.string().max(2000).optional(),
});
export const planItems = z.array(planItem).min(1).max(12);
export type PlanItem = z.infer<typeof planItem>;
export interface WorkspaceAppProcess {
  name: string;
  displayName?: string;
  repo?: string;
  recommended?: boolean;
  status?: "running" | "stopped" | "unknown";
  command: string;
  cwd: string;
  port: number;
  service: "web" | "api";
  restartPolicy?: "never" | "on-failure-once";
}
export interface LiveState {
  /* Model resilience: private, durable status for the current gateway call. */
  modelCall?: {
    id: string;
    startedAt: number;
    model: string;
    provider: string;
    deployment?: string;
    phase: "waiting" | "retrying" | "unavailable";
    attempt?: number;
    retryAt?: number;
    boundUsd?: number;
    responseStarted?: boolean;
  };
  modelNotices?: string[];
  startup?: Partial<Record<StartupProgress["stage"], StartupProgress>>;
  // Sandbox restore intent is separate from agent pause and stop.
  restoreId?: string;
  restoreBackupId?: string;
  stopPending?: boolean;
  idleStopMinutes?: number;
  /* Compute is off because the idle policy stopped it (ISO time), not the owner, a failure or a
     limit. Only then may opening an app link start it again (preview-wake.ts). */
  idleStopped?: string;
  /* The latest start an app link visit asked for: when (ms), through which link, and how it
     ended if it did not start: refused (limits, capacity, a failed start) or offline (compute
     this workspace can't reach). Drives the wake cooldown and the visitor's page. */
  wake?: { at: number; grantId: string; audience: "project" | "public"; result?: "refused" | "offline" };
  /* The instance runner refused this start for lack of memory or slots; the owner chooses what
     to stop in the capacity dialog. Nothing is stopped automatically. */
  capacity?: { at: string; reason: "count" | "budget" | "memory"; needMb: number; shortMb: number };
  /* Started after the owner chose workspaces to stop: wait for their compute to stop first. */
  capacityWait?: { stopping: string[]; since: number };
  egressCursor?: number;
  egressGeneration?: string;
  secretsSyncedVersion?: number;
  secretsBrokerUnavailable?: boolean;
  secretsBrokerUnavailableNotified?: boolean;
  hostWait?: string;
  hostResume?: boolean;
  /* This server's instance runner disconnected while the workspace was working (an update or
     restart); its work waits for the runner to reconnect. */
  runnerWait?: boolean;
  turn: "idle" | "pending";
  steps: number;
  resync?: boolean;
  queue?: Array<
    | { id: string; type: "command"; terminalId: string; command: string }
    | { id: string; type: "process"; terminalId: string; action: "start" | "stop"; name?: string }
  >;
  /* seq: the last log line already copied into the process's terminal. */
  processes?: Array<
    Omit<WorkspaceAppProcess, "port" | "service"> & {
      port?: number;
      service?: "web" | "api";
      seq?: number;
      stopReason?: string;
      lastOomAt?: number;
    }
  >;

  error?: string;
  /* Tokens the gateway carried for this workspace, cached input separately. */
  tokens?: { input: number; output: number; cacheRead: number };
  /* pi (the default harness) or the original minimal loop. */
  harness?: "pi" | "loop";
  /* Text the agent is writing right now, for the conversation to show as it streams. */
  draft?: string;
  /* The agent's checklist for the current request (its plan tool). "doing" is the older
     name for in_progress. */
  plan?: PlanItem[];
  /* The event seq of the request the plan belongs to; a new request starts without one. */
  planFor?: number;
  /* How many times Veltic sent the agent back to finish this request's plan. */
  nudges?: number;
  /* Veltic's notices the agent hasn't seen yet; they lead its next prompt. */
  notices?: string[];
  /* An official coding CLI running in the sandbox. */
  cli?: CliState;
}
/* The tools Veltic runs as they ship, signed in with the owner's own plan. */
export const CODING_CLIS = ["claude", "codex", "grok", "muse"] as const;
export type CodingCli = (typeof CODING_CLIS)[number];
export const isCodingCli = (source: string | undefined): source is CodingCli =>
  CODING_CLIS.includes(source as CodingCli);
export interface CliState {
  /* The CLI's own session, resumed by every later run. */
  session?: string;
  /* The run in progress: its number, and how far its output and Veltic's tool events have
     been read, so a restarted control plane carries on following it. */
  run?: { n: number; offset: number; events: number; startedAt: number };
  runs?: number;
  /* Sign-in in progress: the page to open, the code to enter or paste back. */
  signin?: { url?: string; code?: string; paste: boolean; startedAt: number; error?: string };
  /* What the plan reported last (Claude Code), as fractions of its 5-hour and weekly limits. */
  limits?: { fiveHour?: number; week?: number; resetsAt?: number; at: number };
  /* Tokens the CLI reported, all runs together. Its plan pays for them, not Veltic. */
  tokens?: { input: number; output: number; cacheRead: number };
  telemetry?: { status: "unmetered"; note: string };
}

/* A working file that differs from project main, with both snapshots for the line diff. */
export const workingChange = z.object({
  repo: z.string(),
  file: z.string(),
  base: z.string(),
  content: z.string(),
  deleted: z.boolean().optional(),
  binary: binaryFileInfo.nullable().optional(),
  message: z.string().optional(),
});
export type WorkingChange = z.infer<typeof workingChange>;
export const workspaceChanges = z.object({
  changes: z.array(workingChange),
  baseSha: z.record(z.string(), z.string()),
  warnings: z.array(fileWarning).optional(),
});

/* An app link: audience, expiry and revocation (invariant 11). The link is shown only to
   its owner; the server stores a hash of its token. */
export const previewGrant = z.object({
  id,
  workspaceId: id,
  audience: previewAudience,
  mode: previewMode,
  service: z.string(),
  services: z.array(z.string()),
  snapshot: json.nullable(),
  link: z.string(),
  expiresAt: timestamp,
  revokedAt: timestamp.nullable(),
  /* Live links: visits count as use for the idle policy, and opening the link may start
     compute an idle stop turned off. */
  keepAlive: z.boolean(),
  wakeOnVisit: z.boolean(),
  lastOpenedAt: timestamp.nullable(),
  createdAt: timestamp,
});
export type PreviewGrant = z.infer<typeof previewGrant>;

/* An explicit handoff between two of the same owner's agents in one project. */
export const handoff = z.object({
  id,
  fromWorkspaceId: id,
  toWorkspaceId: id,
  summary: z.string(),
  repos: z.array(z.string()),
  patches: z.array(workingChange.extend({ baseSha: z.string() })),
  status: handoffStatus,
  applied: z.number().int().nullable(),
  createdAt: timestamp,
});
export type Handoff = z.infer<typeof handoff>;

/* Private notes a developer pins for their own agents in one project (continuity.js). */
export const agentNote = z.object({
  id,
  projectId: id,
  title: z.string(),
  body: z.string(),
  source: z.string(),
  include: z.boolean(),
  updatedAt: timestamp,
});
export type AgentNote = z.infer<typeof agentNote>;

export const startAgentInput = z.object({
  projectId: id,
  taskId: id.optional(),
  name: z.string().trim().min(1).max(70),
  prompt: z.string().trim().min(1).max(5000),
  source: z.string().min(1).max(40),
  model: z.string().min(1).max(80),
  roleId: z.string().max(80).optional(),
  repoIds: z.array(id).min(1).max(12),
  workMode: workMode.default("build"),
  limit: spendingLimit,
  target: targetKind.default("managed"),
  /* cleanup area: the specific target row for cloud/machine runs; without it the
     earliest connected target of that kind is the recorded reference. */
  targetId: z.string().trim().min(1).max(80).optional(),
  hostId: id.optional(),
  collaboratorId: id.optional(),
  workflow: z.enum(["signin", "csv", "filters"]).optional(),
});
export type StartAgentInput = z.infer<typeof startAgentInput>;

/* A content fingerprint of working files (delegation.js dgHash): FNV-1a over a key-sorted
   serialization, so the browser and the server agree. Not a Git commit. */
const stable = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(stable).join(",")}]`
    : value && typeof value === "object"
      ? `{${Object.keys(value)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
          .join(",")}}`
      : (JSON.stringify(value) ?? "null");
export function fingerprint(value: unknown) {
  const text = stable(value);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return `d${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
export const workingRevision = (body: Pick<WorkspaceBody, "files" | "baseSha" | "fileManifest" | "deletedFiles">) =>
  fingerprint([body.fileManifest ?? body.files ?? {}, body.deletedFiles ?? {}, body.baseSha ?? {}]);

/* A repository's working file paths in the order they were added. */
export function orderedPaths(body: Pick<WorkspaceBody, "files" | "fileOrder" | "fileManifest">, repo: string) {
  const paths = [
    ...new Set([...Object.keys(body.fileManifest?.[repo] ?? {}), ...Object.keys(body.files?.[repo] ?? {})]),
  ];
  const order = body.fileOrder?.[repo] ?? [];
  const rank = (p: string) => (order.includes(p) ? order.indexOf(p) : order.length);
  return paths
    .map((p, i) => [p, i] as const)
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1])
    .map(([p]) => p);
}
/* Records a newly written file so it lists after the existing ones. */
export function noteFile(body: Pick<WorkspaceBody, "fileOrder">, repo: string, path: string) {
  const order = ((body.fileOrder ??= {})[repo] ??= []);
  if (!order.includes(path)) order.push(path);
}
