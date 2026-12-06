import { z } from "zod";
import { organizationRole } from "./authorization.ts";
import { FIREWORKS_BACKUP_MODELS, MODELS, SOURCES, modelInfo, type SourceKind } from "../catalog/models.ts";
import {
  ROLE_ICONS,
  ROLE_MODEL_MODES,
  ROLE_SKILLS,
  ROLE_TARGETS,
  ROLE_TOOLS,
  ROLE_WORK_MODES,
} from "../catalog/roles.ts";
import { id, revision, timestamp } from "./common.ts";
import { workMode } from "./agents.ts";
import { spendingLimit } from "./limits.ts";
import { ID_COLORS, ID_ICONS } from "./projects.ts";
import { idlePolicy } from "./repos.ts";

/* Settings shapes: organization, project, repository and private agent settings, layered
   instructions, roles, compute targets and automations. Choices follow the mockups
   (settings.js, identity.js, memory.js, roles.js, compute.js, automations.js). */

/* ---------- Identity ---------- */
export type IdentityColor = keyof typeof ID_COLORS;
export const identityColor = z.enum(Object.keys(ID_COLORS) as [IdentityColor, ...IdentityColor[]]);
/* An emoji from the picker or none, and an uploaded logo resized to 96px (a PNG data URL). */
export const identityIcon = z.string().refine((v) => v === "" || ID_ICONS.includes(v), "Choose an icon from the list");
export const identityImage = z
  .string()
  .max(200_000)
  .refine((v) => v === "" || v.startsWith("data:image/"), "Upload a PNG, JPEG, WebP or SVG image");

/* ---------- Agent defaults ---------- */
export const WORK_MODE_IDS = ["build", "plan", "discuss"] as const;
export const IDLE_POLICY_IDS = ["keep", "30", "120"] as const;
export const agentDefaults = z.object({
  model: z.string().refine((m) => SOURCES.veltic?.models.includes(m), "Choose a Veltic AI model"),
  limit: spendingLimit,
  mode: workMode,
  idle: idlePolicy,
});
export type AgentDefaults = z.infer<typeof agentDefaults>;
export const DEFAULT_AGENT_DEFAULTS: AgentDefaults = {
  model: "DeepSeek V4.1 Flash",
  limit: 10,
  mode: "build",
  idle: "keep",
};
/* Project values override the organization's one by one; an absent key inherits. */
export const projectAgentDefaults = agentDefaults.partial();
export type ProjectAgentDefaults = z.infer<typeof projectAgentDefaults>;
export const effectiveDefaults = (org: AgentDefaults, project: ProjectAgentDefaults = {}): AgentDefaults => ({
  model: project.model ?? org.model,
  limit: project.limit ?? org.limit,
  mode: project.mode ?? org.mode,
  idle: project.idle ?? org.idle,
});

/* ---------- Model policy ---------- */
export const sourceKind = z.enum(["tool", "managed", "api"]);
export const modelPolicy = z.object({ kindsOff: z.array(sourceKind), labsOff: z.array(z.string()) });
export type ModelPolicy = z.infer<typeof modelPolicy>;
export const OPEN_POLICY: ModelPolicy = { kindsOff: [], labsOff: [] };
/* Model resilience: changing model families always requires an owner's explicit opt-in. */
export const modelBackup = z.object({
  enabled: z.boolean(),
  model: z
    .string()
    .refine(
      (value) => FIREWORKS_BACKUP_MODELS.some((model) => model.id === value),
      "Choose a supported Fireworks backup model",
    ),
});
export type ModelBackup = z.infer<typeof modelBackup>;
export const DEFAULT_MODEL_BACKUP: ModelBackup = { enabled: false, model: "GLM-5.3 Flash" };
export const LAB_IDS = [...new Set(MODELS.map((m) => m.lab))];
/* Organization policy: the ways to reach a model and the labs the owner turned off. */
export function modelAllowed(source: string, model: string, policy: ModelPolicy = OPEN_POLICY) {
  const spec = SOURCES[source];
  if (!spec) return true;
  return !policy.kindsOff.includes(spec.kind) && !policy.labsOff.includes(modelInfo(model).lab || spec.company);
}
export function allowedModelCount(policy: ModelPolicy = OPEN_POLICY) {
  const pairs = Object.entries(SOURCES).flatMap(([sid, s]) => s.models.map((m) => [sid, m] as const));
  const count = (pick: (pair: readonly [string, string]) => boolean) =>
    new Set(pairs.filter(pick).map(([, m]) => m)).size;
  return { allowed: count(([s, m]) => modelAllowed(s, m, policy)), total: count(() => true) };
}
export const sourceIds = (kind: SourceKind) => Object.keys(SOURCES).filter((sid) => SOURCES[sid]?.kind === kind);

/* ---------- Compute policy and targets ---------- */
export const computeKind = z.enum(["managed", "cloud", "machine"]);
export type ComputeKind = z.infer<typeof computeKind>;
export const computeLimits = z.object({
  runningPerMember: z.number().int().positive().max(1000).optional(),
  runningPerOrganization: z.number().int().positive().max(10000).optional(),
  startsPerMemberPerHour: z.number().int().positive().max(10000).optional(),
  startsPerOrganizationPerHour: z.number().int().positive().max(100000).optional(),
  workspacesPerMember: z.number().int().positive().max(10000).optional(),
  managedIdleMinutes: z.number().int().positive().max(1440).optional(),
});
export const computePolicy = z.object({
  limits: computeLimits.optional(),
  allowed: z.array(computeKind).min(1, "Allow at least one place for agents to run."),
});
export const CM_PROVIDERS = {
  fly: {
    kind: "cloud",
    name: "Fly.io",
    title: "Connect Fly.io",
    icon: "rocket",
    blurb: "Workspaces run as Fly Machines in a dedicated organization. Billed by Fly.io.",
  },
  hetzner: {
    kind: "cloud",
    name: "Hetzner",
    title: "Create a Hetzner server",
    icon: "cpu",
    blurb: "Veltic creates a server for you with a firewall that allows nothing inbound. Billed by Hetzner.",
  },
  vps: {
    kind: "machine",
    name: "A server you have",
    title: "Connect a server",
    icon: "terminal",
    blurb: "One command on any Linux server. The runner connects out; nothing inbound.",
  },
  laptop: {
    kind: "machine",
    name: "Your laptop",
    title: "Connect your laptop",
    icon: "monitor",
    blurb: "Install Veltic Host. Pause any time and work moves to the cloud or waits.",
  },
} as const;
export type ComputeProvider = keyof typeof CM_PROVIDERS;
export const CM_FLY_REGIONS: Record<string, string> = {
  fra: "Frankfurt",
  ams: "Amsterdam",
  iad: "Ashburn, Virginia",
  sin: "Singapore",
};
export const CM_FLY_SIZES: Record<string, { label: string; rate: number; gpu?: string }> = {
  "shared-cpu-2x": { label: "shared-cpu-2x · 2 GB", rate: 0.02 },
  "performance-2x": { label: "performance-2x · 4 GB", rate: 0.09 },
  a10: { label: "A10 GPU · 32 GB", rate: 1.5, gpu: "NVIDIA A10" },
};
export const CM_HETZNER_LOCATIONS: Record<string, string> = {
  nbg1: "Nuremberg",
  fsn1: "Falkenstein",
  hel1: "Helsinki",
  ash: "Ashburn",
};
export const CM_HETZNER_TYPES: Record<string, { label: string; month: number }> = {
  cx22: { label: "CX22 · 2 vCPU · 4 GB", month: 4.35 },
  cpx31: { label: "CPX31 · 4 vCPU · 8 GB", month: 15.72 },
  ccx23: { label: "CCX23 · 4 dedicated vCPU · 16 GB", month: 31.49 },
};
/* The only tokens the simulated flows accept. Anything else is refused and never stored. */
export const CM_SAMPLE_TOKENS: Record<string, string> = {
  fly: "FlyV1 sample_fm2_7Qx9ZkPl3vTn8wYc",
  hetzner: "hz_sample_4f7c1e0b9a2d6e53",
};
export const targetStatus = z.enum(["online", "offline", "revoked", "checking", "ready"]);
export const targetCheck = z.object({
  label: z.string(),
  detail: z.string(),
  state: z.enum(["waiting", "active", "done", "warn"]),
});
export const computeTarget = z.object({
  id: z.string(),
  kind: computeKind,
  provider: z.string(),
  name: z.string(),
  location: z.string(),
  status: targetStatus,
  labels: z.object({ os: z.string(), arch: z.string(), gpu: z.string() }).nullable(),
  rate: z.string(),
  capabilities: z.array(z.string()),
  checks: z.array(targetCheck),
  mine: z.boolean(),
  connectedAt: timestamp.nullable(),
  workspaces: z.array(z.object({ id, name: z.string(), status: z.string() })),
  revision,
});
export type Target = z.infer<typeof computeTarget>;
export const targetValues = z.object({
  region: z.string().optional(),
  size: z.string().optional(),
  location: z.string().optional(),
  type: z.string().optional(),
  forget: z.boolean().optional(),
  name: z.string().max(60).optional(),
  kind: z.enum(["cloud", "machine"]).optional(),
});

/* ---------- Organization ---------- */
export const orgInvitation = z.object({ id: z.string(), email: z.email(), invitedAt: timestamp });
export const orgMember = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: organizationRole,
});
export const organizationSettings = z.object({
  id,
  name: z.string(),
  slug: z.string(),
  ownerUserId: z.string(),
  isOwner: z.boolean(),
  color: identityColor,
  icon: z.string(),
  image: z.string(),
  defaults: agentDefaults,
  models: modelPolicy,
  modelBackup,
  compute: computePolicy,
  members: z.array(orgMember),
  invitations: z.array(orgInvitation),
  /* Billing is the owner's: members get null. Usage totals come from usage.organization. */
  billing: z.object({ email: z.string() }).nullable(),
  revision,
});
export type OrganizationSettings = z.infer<typeof organizationSettings>;
export const orgSlug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,38}$/, "Use 2 to 39 lowercase letters, numbers and hyphens");
export const organizationPatch = z
  .object({
    name: z.string().trim().min(1).max(60),
    slug: orgSlug,
    color: identityColor,
    icon: identityIcon,
    image: identityImage,
    defaults: agentDefaults,
    models: modelPolicy,
    modelBackup,
    compute: computePolicy,
    billingEmail: z.email().max(160),
  })
  .partial();
export type OrganizationPatch = z.infer<typeof organizationPatch>;
export const orgPolicyView = z.object({
  defaults: agentDefaults,
  models: modelPolicy,
  compute: computePolicy,
  allowedModels: z.object({ allowed: z.number(), total: z.number() }),
});

/* ---------- Project ---------- */
export const previewDefaults = z.object({
  audience: z.enum(["project", "public"]),
  expiry: z.enum(["24", "168", "720"]),
});
export const DEFAULT_PREVIEW: z.infer<typeof previewDefaults> = { audience: "project", expiry: "168" };
export const projectSettings = z.object({
  id,
  name: z.string(),
  description: z.string(),
  key: z.string(),
  color: identityColor,
  icon: z.string(),
  image: z.string(),
  stage: z.enum(["explore", "build"]),
  memberIds: z.array(z.string()),
  agentDefaults: projectAgentDefaults,
  previewDefaults,
  orgDefaults: agentDefaults,
  effectiveDefaults: agentDefaults,
  targetDefault: z.string(),
  revision,
});
export type ProjectSettings = z.infer<typeof projectSettings>;
export const projectPatch = z
  .object({
    name: z.string().trim().min(1).max(60),
    description: z.string().trim().max(200),
    key: z.string().regex(/^[A-Za-z]{2,5}$/, "Use 2 to 5 letters"),
    color: identityColor,
    icon: identityIcon,
    image: identityImage,
    agentDefaults: projectAgentDefaults,
    previewDefaults,
  })
  .partial();
export const defaultsView = z.object({
  organization: agentDefaults,
  project: projectAgentDefaults,
  effective: agentDefaults,
});

/* ---------- Repository ---------- */
export const repositorySettings = z.object({
  id,
  projectId: id,
  name: z.string(),
  description: z.string(),
  branch: z.string(),
  sha: z.string(),
  github: z.string().nullable(),
  agentsMd: z.string().nullable(),
  revision,
});
/* ---------- Private agent ---------- */
export const agentSettings = z.object({
  id,
  projectId: id,
  name: z.string(),
  model: z.string(),
  source: z.string(),
  sourceModels: z.array(z.string()),
  limit: z.number(),
  usage: z.object({ model: z.number(), compute: z.number(), total: z.number() }),
  mode: workMode,
  instructions: z.string(),
  target: z.string(),
  status: z.string(),
  projectDefaults: agentDefaults,
  revision,
});
export type AgentSettings = z.infer<typeof agentSettings>;
export const agentPatch = z
  .object({
    name: z.string().trim().min(1).max(70),
    model: z.string().min(1),
    limit: spendingLimit,
    mode: workMode,
    instructions: z.string().max(3000),
  })
  .partial();

/* ---------- Instructions ---------- */
/* Organization → Project → Repository AGENTS.md → Personal (everywhere, then per project) →
   Role → This agent. More specific layers win, except Required organization rules. */
export const instructionRule = z.object({
  id: z.string(),
  text: z.string().trim().min(1).max(400),
  required: z.boolean().optional(),
});
export type InstructionRule = z.infer<typeof instructionRule>;
export const instructionVersion = z.object({
  v: z.number().int(),
  at: timestamp,
  by: z.string(),
  byName: z.string(),
  summary: z.string(),
  rules: z.array(z.object({ text: z.string(), required: z.boolean().optional() })),
});
export const layerKind = z.enum(["organization", "project", "personal"]);
export const instructionLayer = z.object({
  key: z.string(),
  kind: layerKind,
  projectId: id.nullable(),
  rules: z.array(instructionRule),
  history: z.array(instructionVersion),
  version: z.number().int(),
  editable: z.boolean(),
  revision,
});
export type InstructionLayer = z.infer<typeof instructionLayer>;
export const suggestionEvidence = z.object({
  label: z.string(),
  quote: z.string(),
  when: z.string(),
  agentId: z.string().optional(),
  taskKey: z.string().optional(),
  projectId: z.string().optional(),
});
export const instructionSuggestion = z.object({
  id,
  layer: z.string(),
  projectId: id.nullable(),
  text: z.string(),
  why: z.string(),
  evidence: z.array(suggestionEvidence),
  createdAt: timestamp,
});
export type InstructionSuggestion = z.infer<typeof instructionSuggestion>;
export const repoInstructions = z.object({
  id,
  projectId: id,
  name: z.string(),
  sha: z.string(),
  rules: z.array(z.string()),
});
export const instructionsView = z.object({
  layers: z.array(instructionLayer),
  repos: z.array(repoInstructions),
  suggestions: z.array(instructionSuggestion),
});
export type InstructionsView = z.infer<typeof instructionsView>;
export const effectiveLayer = z.object({
  key: z.string(),
  kind: z.string(),
  name: z.string(),
  audience: z.string(),
  icon: z.string(),
  rank: z.number(),
  scope: z.enum(["organization", "project", "repository", "personal", "role", "agent"]),
  scopeId: z.string(),
  editable: z.boolean(),
  private: z.boolean(),
  version: z.string(),
  rules: z.array(z.object({ id: z.string(), text: z.string(), required: z.boolean().optional() })),
});
export type EffectiveLayer = z.infer<typeof effectiveLayer>;
export const effectiveInstructions = z.object({
  agent: z.object({ id, name: z.string(), projectId: id, source: z.string() }),
  layers: z.array(effectiveLayer),
  changed: z.array(z.string()),
});
export const MEM_BUDGET = 1500;
const MEM_SECRET =
  /\b(sk-[A-Za-z0-9_-]{16,}|sk_live_[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,})|-----BEGIN [A-Z ]*PRIVATE KEY|\b(password|passwd|secret|token|api[_ -]?key)\s*[:=]\s*\S{6,}/i;
export const MEM_HIDDEN = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
export interface InstructionIssue {
  level: "error" | "warn" | "info";
  kind: "secret" | "hidden" | "long" | "duplicate" | "conflict";
  message: string;
}
/* Credentials and hidden characters are refused on save; long rules only warn. */
export function lintInstruction(text: string): InstructionIssue[] {
  const issues: InstructionIssue[] = [];
  if (MEM_SECRET.test(text))
    issues.push({
      level: "error",
      kind: "secret",
      message: "Looks like a credential. Instructions reach every agent run; add it as a secret instead.",
    });
  const hidden = [...String(text).matchAll(MEM_HIDDEN)].map(
    (m) => `U+${(m[0].codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`,
  );
  if (hidden.length)
    issues.push({
      level: "error",
      kind: "hidden",
      message: `Contains hidden characters (${[...new Set(hidden)].join(", ")}) that can change how an agent reads this rule.`,
    });
  if (String(text).length > 280)
    issues.push({
      level: "warn",
      kind: "long",
      message: "Long rules are followed less reliably. Consider splitting it.",
    });
  return issues;
}
export const ruleError = (text: string) => lintInstruction(text).find((i) => i.level === "error");
/* One-line rules from a repository's AGENTS.md: its bullet lines, without backticks. */
export function agentsMdRules(text: string | null | undefined) {
  return String(text ?? "")
    .split("\n")
    .map((line) =>
      line
        .match(/^\s*[-*]\s+(.*)$/)?.[1]
        ?.replace(/`/g, "")
        .trim(),
    )
    .filter((t): t is string => Boolean(t));
}

/* ---------- Roles ---------- */
const roleIcon = z.string().refine((v) => v === "" || ROLE_ICONS.includes(v), "Choose an icon from the list");
export const roleModel = z.object({
  mode: z.enum(Object.keys(ROLE_MODEL_MODES) as [string, ...string[]]),
  source: z.string().optional(),
  id: z.string().optional(),
});
export const roleInput = z.object({
  name: z.string().trim().min(1, "Give the role a name.").max(40),
  purpose: z.string().trim().max(120),
  color: identityColor,
  icon: roleIcon,
  model: roleModel,
  rules: z.array(z.object({ text: z.string().trim().min(1).max(280) })).max(20),
  tools: z.array(z.enum(Object.keys(ROLE_TOOLS) as [string, ...string[]])),
  skills: z.array(z.enum(Object.keys(ROLE_SKILLS) as [string, ...string[]])),
  mode: z.enum(Object.keys(ROLE_WORK_MODES) as [string, ...string[]]),
  limit: spendingLimit.nullable(),
  target: z.enum(Object.keys(ROLE_TARGETS) as [string, ...string[]]),
  from: z.string().nullable().optional(),
  imported: z.string().optional(),
});
export type RoleInput = z.infer<typeof roleInput>;
/* The catalog's Role shape, plus where a custom role lives and who last changed it. */
export const roleView = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  color: z.string(),
  purpose: z.string(),
  model: roleModel,
  rules: z.array(z.object({ id: z.string(), text: z.string() })),
  tools: z.array(z.string()),
  skills: z.array(z.string()),
  mode: z.string(),
  limit: z.number().nullable(),
  target: z.string(),
  scope: z.enum(["personal", "project", "starter"]),
  projectId: id.nullable(),
  from: z.string().nullable(),
  imported: z.string().nullable(),
  mine: z.boolean(),
  v: z.number().int(),
  revision,
  updatedAt: timestamp,
});
export type RoleView = z.infer<typeof roleView>;

/* ---------- AI connections (personal) ---------- */
export const aiConnectionStatus = z.enum(["pending", "connected", "quota", "expired", "disconnected"]);
export const aiConnection = z.object({
  status: aiConnectionStatus,
  label: z.string(),
  connectedAt: z.string().optional(),
  /* Provider values are encrypted separately; preferences contain only the masked hint. */
  keyHint: z.string().optional(),
});
export type AiConnection = z.infer<typeof aiConnection>;
export const prefsResult = z.object({ prefs: z.record(z.string(), z.unknown()), revision });

/* ---------- Model provider keys ---------- */
export const modelKeyProvider = z.enum(["anthropic", "openai", "google", "openrouter", "fireworks"]);
export type ModelKeyProvider = z.infer<typeof modelKeyProvider>;
export const providerKeyScope = z.enum(["personal", "organization"]);
export const providerKey = z.object({
  id,
  provider: modelKeyProvider,
  scope: providerKeyScope,
  keyHint: z.string(),
  enabled: z.boolean(),
  revision,
  checkedAt: z.string().nullable(),
  checkStatus: z.enum(["unchecked", "ok", "error"]),
  checkMessage: z.string().nullable(),
});
export type ProviderKey = z.infer<typeof providerKey>;
export const providerKeysView = z.object({
  personal: z.array(providerKey),
  organization: z.array(providerKey),
  canManageOrganization: z.boolean(),
  availableProviders: z.array(modelKeyProvider),
});

/* ---------- Automations ---------- */
export const AU_REPEAT = {
  weekdays: "Every weekday",
  daily: "Every day",
  monday: "Every Monday",
  hourly: "Every hour",
} as const;
export const AU_EVENTS = {
  "github.push": {
    label: "GitHub receives a push to the default branch",
    demo: "Simulate a push",
    icon: "git",
    cost: 0.46,
  },
  "github.pull_request": {
    label: "A GitHub pull request is opened or updated",
    demo: "Simulate a pull request",
    icon: "git",
    cost: 0.46,
  },
  "github.check_failed": {
    label: "A GitHub check fails",
    demo: "Simulate a failing check",
    icon: "xCircle",
    cost: 0.58,
  },
  "github.issue": {
    label: "A GitHub issue is opened or labelled",
    demo: "Simulate a GitHub issue",
    icon: "git",
    cost: 0.46,
  },
  "sentry.issue": {
    label: "Sentry reports a new or regressed issue",
    demo: "Simulate a Sentry issue",
    icon: "alert",
    cost: 0.52,
  },
  "sentry.alert": { label: "Sentry reports an alert", demo: "Simulate a Sentry alert", icon: "alert", cost: 0.52 },
  "github-issue": { label: "A GitHub issue gets a label", demo: "Simulate a labelled issue", icon: "git", cost: 0.46 },
  sentry: { label: "Sentry reports a new issue", demo: "Simulate a Sentry issue", icon: "alert", cost: 0.52 },
  check: { label: "A check fails on main", demo: "Simulate a failing check", icon: "xCircle", cost: 0.58 },
  review: {
    label: "A teammate shares changes for your review",
    demo: "Simulate a shared review",
    icon: "review",
    cost: 0.32,
  },
  webhook: { label: "Its webhook is called", demo: "Simulate a webhook call", icon: "link", cost: 0.28 },
  // Integrations
  "linear.labelled": {
    label: "A Linear issue gets a label",
    demo: "Simulate a labelled Linear issue",
    icon: "link",
    cost: 0.46,
  },
  "linear.delegated": {
    label: "A Linear issue is delegated",
    demo: "Simulate a Linear delegation",
    icon: "link",
    cost: 0.46,
  },
  "slack.mentioned": {
    label: "Veltic is mentioned in Slack",
    demo: "Simulate a Slack mention",
    icon: "link",
    cost: 0.46,
  },
  "jira.assigned": { label: "A Jira item is assigned", demo: "Simulate a Jira assignment", icon: "link", cost: 0.46 },
  "jira.shared": { label: "A Jira item is shared", demo: "Simulate a shared Jira item", icon: "link", cost: 0.46 },
  "notion.page_shared": {
    label: "A Notion page is shared",
    demo: "Simulate a shared Notion page",
    icon: "link",
    cost: 0.46,
  },
  "teams.mentioned": {
    label: "Veltic is mentioned in Teams",
    demo: "Simulate a Teams mention",
    icon: "link",
    cost: 0.46,
  },
} as const;
export const AU_PER_RUN = [0.25, 0.5, 1, 2, 5];
export const AU_CAPS = [2, 5, 10, 20, 50];
export const AU_REPORT = {
  attention: "When it needs me or has changes",
  quiet: "Only when it needs an answer",
} as const;
export const AU_OUTCOMES: Record<string, [string, string]> = {
  running: ["Running", "live"],
  continuing: ["Continuing", "live"],
  changes: ["Changes ready", "review"],
  notes: ["Review notes ready", "review"],
  nothing: ["Nothing to do", "quiet"],
  "task-created": ["Task created", "quiet"],
  question: ["Needs your answer", "warn"],
  limit: ["Stopped at limit", "warn"],
  missed: ["Missed", "warn"],
  waiting: ["Waiting for AI access", "warn"],
  blocked: ["Didn’t run", "warn"],
  stopped: ["Stopped", "quiet"],
  skipped: ["Skipped", "quiet"],
};
export const AU_TEMPLATES: Record<string, string> = {
  "github.push": "Inspect the push to {{repo}} at {{sha}} and report any follow-up needed.",
  "github.pull_request": "Review pull request {{pr_number}} in {{repo}}: {{pr_url}}. Prepare feedback for me.",
  "github.check_failed": "{{check.name}} failed on {{branch}} at {{commit.sha}}. Find the cause and prepare a fix.",
  "github.issue": "Investigate GitHub issue {{issue.number}}: {{issue.title}}. Context: {{issue.url}}.",
  "sentry.issue":
    "Investigate {{error.title}} ({{error.count}}). Context: {{error.url}}. Find the cause and propose a fix for review.",
  "sentry.alert":
    "Investigate the Sentry alert {{title}} in {{environment}}. Context: {{url}}. Propose a fix for review.",
  schedule: "Check dependencies against main and prepare safe updates for review. Last run: {{last_run}}.",
  "github-issue": "Fix GitHub issue {{issue.number}}: {{issue.title}}. Add a test that would have caught it.",
  sentry: "Investigate {{error.title}} ({{error.count}}). Find the cause and propose a fix.",
  check: "{{check.name}} failed on main at {{commit.sha}}. Find the cause and prepare a fix.",
  review:
    "Give {{review.title}} from {{review.author}} a first-pass review. Note bugs and missing tests; post nothing.",
  webhook: "Handle this event and report what you did: {{payload}}",
};
export const AU_STARTERS = [
  {
    id: "sentry-fix",
    name: "When Sentry reports a new issue, ask my agent to investigate and propose a fix",
    event: "sentry.issue",
    action: "agent",
    perRun: 1,
    cap: 20,
    label: "",
    branch: "",
    prompt: AU_TEMPLATES["sentry.issue"]!,
  },
  {
    id: "ci-fix",
    name: "When CI fails on main, start an agent to fix it",
    event: "github.check_failed",
    action: "agent",
    perRun: 1,
    cap: 20,
    label: "",
    branch: "default",
    prompt: AU_TEMPLATES["github.check_failed"]!,
  },
  {
    id: "issue-task",
    name: "When a GitHub issue gets the label veltic, create a task",
    event: "github.issue",
    action: "task",
    perRun: 0.25,
    cap: 5,
    label: "veltic",
    branch: "",
    prompt: "Investigate {{issue.title}}. GitHub issue {{issue.number}}: {{issue.url}}.",
  },
] as const;
export const automationWhen = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("schedule"),
    every: z.enum(Object.keys(AU_REPEAT) as [keyof typeof AU_REPEAT, ...Array<keyof typeof AU_REPEAT>]),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose a time for the schedule."),
    tz: z
      .string()
      .max(60)
      .refine((value) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: value }).format();
          return true;
        } catch {
          return false;
        }
      }, "Choose a valid time zone."),
  }),
  z.object({
    kind: z.literal("trigger"),
    event: z.enum(Object.keys(AU_EVENTS) as [keyof typeof AU_EVENTS, ...Array<keyof typeof AU_EVENTS>]),
    repo: z.string(),
    label: z.string().max(40),
    hook: z.string().max(16),
    branch: z.string().max(255).optional(),
    allowUntrustedAuthors: z.boolean().optional(),
  }),
]);
export type AutomationWhen = z.infer<typeof automationWhen>;
export const automationEventKind = (kind: string) =>
  (
    ({ "github-issue": "github.issue", sentry: "sentry.issue", check: "github.check_failed" }) as Record<string, string>
  )[kind] ?? kind;
export const automationRun = z.object({
  id: z.string(),
  n: z.number().int(),
  at: timestamp,
  kind: z.string(),
  cause: z.string(),
  outcome: z.string(),
  summary: z.string().optional(),
  reason: z.string().optional(),
  cost: z.number(),
  limit: z.number(),
  cloud: z.boolean().optional(),
  resolved: z.string().optional(),
  seen: z.boolean().optional(),
  question: z.string().optional(),
  /* The conversation entry that shows this run, when it started one. */
  event: z.number().int().optional(),
  budgetMonth: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  executionWorkspaceId: id.optional(),
  scheduledFor: timestamp.optional(),
  sourceEventId: z.string().optional(),
  cloudApprovedAt: timestamp.optional(),
  templateVersion: z.number().int().optional(),
  renderedPrompt: z.string().optional(),
});
export type AutomationRun = z.infer<typeof automationRun>;
export const automationInput = z.object({
  action: z.enum(["agent", "task"]).optional(),
  when: automationWhen,
  prompt: z.string().trim().min(3, "Describe what each run should do.").max(1200),
  perRun: z.number().positive().max(100),
  cap: z.number().positive().max(10000),
  report: z.enum(["attention", "quiet"]),
});
export const automation = z.object({
  action: z.enum(["agent", "task"]).optional(),
  id,
  workspaceId: id,
  projectId: id,
  agentName: z.string(),
  when: automationWhen,
  prompt: z.string(),
  perRun: z.number(),
  cap: z.number(),
  report: z.enum(["attention", "quiet"]),
  status: z.enum(["active", "paused"]),
  pauseReason: z.string().nullable(),
  nextRun: timestamp.nullable(),
  spent: z.number(),
  runs: z.array(automationRun),
  revision,
});
export type Automation = z.infer<typeof automation>;
export const automationAction = z.enum(["run-now", "simulate", "pause", "resume", "delete", "cloud", "skip", "seen"]);
const weekday = (d: Date) => d.getUTCDay();
/* Minutes east of UTC for an IANA time zone at a moment; UTC when the zone is unknown. */
export function zoneOffset(tz: string, at: Date) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(at);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const local = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
    return Math.round((local - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
  } catch {
    return 0;
  }
}
/* The next scheduled run after `from`, at the schedule's time in its own time zone.
   Hourly runs start on the next hour. */
export function automationNext(when: AutomationWhen, start: Date | number): Date | null {
  if (when.kind !== "schedule") return null;
  const from = new Date(start);
  if (when.every === "hourly") {
    const offset = zoneOffset(when.tz, from) * 60_000;
    const next = new Date(from.getTime() + offset);
    next.setUTCMinutes(0, 0, 0);
    return new Date(next.getTime() + 3_600_000 - offset);
  }
  const offsetMinutes = zoneOffset(when.tz, from);
  const [h = 9, m = 0] = when.time.split(":").map(Number);
  const local = new Date(from.getTime() + offsetMinutes * 60_000);
  for (let i = 0; i < 9; i++) {
    const t = new Date(local);
    t.setUTCDate(t.getUTCDate() + i);
    t.setUTCHours(h, m, 0, 0);
    const day = weekday(t);
    if (when.every === "weekdays" && (day === 0 || day === 6)) continue;
    if (when.every === "monday" && day !== 1) continue;
    /* Resolve the offset on the candidate day, including DST changes after `from`. */
    let candidate = new Date(t.getTime() - offsetMinutes * 60_000);
    for (let pass = 0; pass < 3; pass++) candidate = new Date(t.getTime() - zoneOffset(when.tz, candidate) * 60_000);
    if (candidate.getTime() <= from.getTime()) continue;
    return candidate;
  }
  return null;
}
