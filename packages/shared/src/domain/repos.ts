import { z } from "zod";
import { repoConfiguration } from "./repo-config.ts";
import { id, json, revision } from "./common.ts";

/* Shared repositories: Veltic-hosted Git with optional GitHub sync of the published branch.
   Mockup sources: mockups-mvp/app.js (repositories, sync) and environment.js (app setup,
   connections, export, usage and idle policy). */
export const syncState = z.enum(["none", "syncing", "synced", "ahead", "conflict"]);
export const repository = z.object({
  id,
  projectId: id,
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  stack: z.string(),
  branch: z.string(),
  sha: z.string(),
  github: z.string().nullable(),
  sync: syncState,
  reviewMirror: z.boolean().default(false),
  canManageReviewMirror: z.boolean().default(false),
  ahead: z.number().int(),
  /* The GitHub head that diverged from published main, while sync is "conflict". */
  remoteSha: z.string().nullable(),
  /* Disconnecting keeps the last connection so it can be restored once. */
  canRestoreGithub: z.boolean(),
  settings: json,
  revision,
});
export const repositoryWithFiles = repository.extend({ files: z.record(z.string(), z.string()) });
export type Repository = z.infer<typeof repository>;
export type RepositoryWithFiles = z.infer<typeof repositoryWithFiles>;
export type SyncState = z.infer<typeof syncState>;

export const repoName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[a-zA-Z0-9_.-]+$/, "Use letters, numbers, dots, dashes or underscores.");
export const githubRemote = z
  .string()
  .trim()
  .max(120)
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "Use owner/repository.");
export const REPO_STACKS = ["React · TypeScript", "Fastify · Postgres", "Other"] as const;
export const repoSource = z.enum(["new", "github", "starter"]);

/* Repository app setup is private by default; profiles are retained for mock examples. */
export const setupProfileId = z.enum(["imported", "starter", "static"]);
export type SetupProfileId = z.infer<typeof setupProfileId>;
export const SETUP_PROFILES: Record<
  SetupProfileId,
  {
    name: string;
    starter: string;
    stack: string;
    web: string;
    api: string;
    needsSecret: boolean;
    needsDatabase: boolean;
    brokenBuild: boolean;
  }
> = {
  imported: {
    name: "Existing full-stack app",
    starter: "Existing app with setup issues",
    stack: "React · Fastify · Postgres",
    web: "pnpm dev",
    api: "pnpm api",
    needsSecret: true,
    needsDatabase: true,
    brokenBuild: true,
  },
  starter: {
    name: "React + API starter",
    starter: "React + API starter",
    stack: "React · Fastify · Postgres",
    web: "pnpm dev",
    api: "pnpm api",
    needsSecret: false,
    needsDatabase: true,
    brokenBuild: false,
  },
  static: {
    name: "Frontend only",
    starter: "React frontend starter",
    stack: "React · TypeScript",
    web: "pnpm dev",
    api: "",
    needsSecret: false,
    needsDatabase: false,
    brokenBuild: false,
  },
};
export const setupStage = z.enum(["detected", "configured", "checking", "ready", "failed"]);
// Saved app setup contains commands and paths, never environment values.
export const reviewCheckCommands = z.array(z.string().trim().min(1).max(1000)).max(8);
export const repoRelativePath = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine(
    (value) => !value.startsWith("/") && !value.includes("\\") && !value.split("/").includes(".."),
    "Use a path inside the repository.",
  );
export const appProcess = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[a-zA-Z0-9_-]+$/),
  command: z.string().trim().min(1).max(1000),
  cwd: repoRelativePath.default("."),
  port: z.number().int().min(1).max(65535),
  readinessPath: z
    .string()
    .trim()
    .max(240)
    .regex(/^\/(?!\/)/)
    .default("/"),
});
export const appProcesses = z
  .array(appProcess)
  .max(12)
  .refine(
    (items) =>
      new Set(items.map((p) => p.name)).size === items.length &&
      new Set(items.map((p) => p.port)).size === items.length,
    "Process names and ports must be unique.",
  );
export const savedAppSetup = z.object({
  installCommand: z.string().trim().max(1000).default(""),
  processes: appProcesses.default([]),
  envFile: repoRelativePath.default(".env.local"),
  checks: reviewCheckCommands.default([]),
  installTimeoutSeconds: z.number().int().min(1).max(3600).default(900),
  checkTimeoutSeconds: z.number().int().min(1).max(3600).default(600),
});
export type SavedAppSetup = z.infer<typeof savedAppSetup>;
export type AppProcess = z.infer<typeof appProcess>;
export const appSetup = savedAppSetup.extend({
  configuration: repoConfiguration.optional(),
  repoId: id,
  profile: setupProfileId,
  stage: setupStage,
  enabled: z.boolean(),
  secret: z.boolean(),
  database: z.boolean(),
  buildFixed: z.boolean(),
  web: z.string(),
  api: z.string(),
  error: z.string().nullable(),
  live: z.boolean().default(false),
  source: z.enum(["private", "project", "detected"]).default("private"),
  shared: z.boolean().default(false),
  requiredChecks: reviewCheckCommands.nullable().default(null),
  canManageRequiredChecks: z.boolean().default(false),
  repositoryRevision: revision.default(0),
  revision,
});
export type AppSetup = z.infer<typeof appSetup>;
export type SetupStage = z.infer<typeof setupStage>;
export const startupCommands = z.object({
  installCommand: savedAppSetup.shape.installCommand.removeDefault().optional(),
  processes: savedAppSetup.shape.processes.removeDefault().optional(),
  envFile: savedAppSetup.shape.envFile.removeDefault().optional(),
  checks: savedAppSetup.shape.checks.removeDefault().optional(),
  installTimeoutSeconds: savedAppSetup.shape.installTimeoutSeconds.removeDefault().optional(),
  checkTimeoutSeconds: savedAppSetup.shape.checkTimeoutSeconds.removeDefault().optional(),
  web: z.string().trim().min(1).max(1000).optional(),
  api: z.string().trim().max(1000).optional(),
  shareWithProject: z.boolean().optional(),
  requiredChecks: reviewCheckCommands.nullable().optional(),
  expectedRepositoryRevision: revision.optional(),
});

export type StartupCommands = z.infer<typeof startupCommands>;

/* Your sample issue-tracker and docs connection in one project, scoped to one repository. */
export const connectionStatus = z.enum(["disconnected", "connected", "expired"]);
export const connectionScope = z.enum(["issues", "issues-docs"]);
export const connection = z.object({
  projectId: id,
  status: connectionStatus,
  repoId: id.nullable(),
  scope: connectionScope,
  revision,
});
export type Connection = z.infer<typeof connection>;
export const SAMPLE_ISSUE = {
  externalId: "WEB-42",
  title: "Preserve the selected date range",
  description:
    "Imported sample issue WEB-42. Keep date filters when navigating between overview and exports. Source: connected demo issue tracker.",
} as const;
export const SAMPLE_GUIDE = {
  title: "Analytics integration guide",
  revision: "docs-18",
  sections: [
    {
      heading: "Keep filters in the URL",
      body: "Read the date range from the URL on initial load. Preserve the selected range when users navigate between the overview and export screens.",
    },
    {
      heading: "Validate exports",
      body: "Request CSV data from the API using ISO dates. Show an empty state when the selected range contains no events.",
    },
  ],
  reference:
    "Reference: Analytics integration guide (docs-18). Read date filters from the URL, preserve them between overview and export, send ISO dates to the API, and handle empty exports.",
} as const;

/* A source archive of a repository's published revision. */
export const codeExport = z.object({
  repoId: id,
  fileName: z.string(),
  branch: z.string(),
  sha: z.string(),
  fileCount: z.number().int(),
  /* A ustar archive, base64-encoded. */
  archive: z.string(),
});
export type CodeExport = z.infer<typeof codeExport>;

/* What happens to a workspace's compute when it's idle: keep it running, or stop it after a
   number of idle minutes (5 minutes to 24 hours). */
export const IDLE_DEFAULT = "60";
export const IDLE_LIMITS = { min: 5, max: 24 * 60 };
export const idlePolicy = z.union([
  z.literal("keep"),
  z
    .string()
    .regex(/^\d+$/, "Choose a number of minutes.")
    .refine(
      (v) => Number(v) >= IDLE_LIMITS.min && Number(v) <= IDLE_LIMITS.max,
      "Choose between 5 minutes and 24 hours.",
    ),
]);
export type IdlePolicy = z.infer<typeof idlePolicy>;
/* Idle minutes, or null to keep running. */
export const idleMinutes = (policy: string | undefined) => {
  const minutes = Number(policy);
  return policy && policy !== "keep" && Number.isFinite(minutes) && minutes > 0 ? minutes : null;
};
/* "45 minutes", "1 hour", "1.5 hours", "2 hours". */
export const idleSpan = (minutes: number) =>
  minutes < 60 || minutes % 30
    ? `${minutes} minute${minutes === 1 ? "" : "s"}`
    : `${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
export const idleLabel = (policy: string | undefined) => {
  const minutes = idleMinutes(policy);
  return minutes ? `Stop after ${idleSpan(minutes)} idle` : "Keep running";
};

/* Your workspaces' compute and storage estimates. Live workspaces use their sandbox
   driver's list prices (compute.ts; only Fly publishes one); scripted ones use illustrative
   rates and are marked simulated. */
const reportedTokens = z.object({ input: z.number(), output: z.number(), cacheRead: z.number() });
export const workspaceEstimate = z.object({
  /* A scripted (mock) workspace: every figure is illustrative. */
  simulated: z.boolean(),
  /* Where its compute runs: the sandbox driver, "none" before a live sandbox exists, or "scripted". */
  placement: z.string(),
  /* Gateway-metered model spend. */
  model: z.number(),
  /* Tokens an official CLI reported; its own plan pays for them, so no dollar figure. */
  harness: reportedTokens.nullable(),
  /* An official CLI that reported no usage at all. */
  unmetered: z.boolean(),
  workspaceId: id,
  projectId: id,
  projectName: z.string(),
  name: z.string(),
  status: z.string(),
  source: z.string(),
  external: z.boolean(),
  recorded: z.number(),
  hourly: z.number(),
  daily: z.number(),
  /* What an hour of compute costs while it runs, whatever its state now. */
  runningHourly: z.number(),
  storageGB: z.number(),
  storage: z.number(),
  policy: idlePolicy,
  idleResult: z.string(),
  policyRevision: revision,
});
export type WorkspaceEstimate = z.infer<typeof workspaceEstimate>;
export const usageSummary = z.object({
  mode: z.enum(["live", "mock"]),
  projectCount: z.number().int(),
  /* Live mode: recorded totals of scripted workspaces, excluded from the totals. */
  simulated: z.number(),
  harness: reportedTokens,
  total: z.number(),
  hourly: z.number(),
  storage: z.number(),
  external: z.number().int(),
  workspaces: z.array(workspaceEstimate),
});
export type UsageSummary = z.infer<typeof usageSummary>;
