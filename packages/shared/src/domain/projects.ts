import { z } from "zod";
import { id, json, revision } from "./common.ts";
import { projectRole } from "./authorization.ts";
import { spendingLimit } from "./limits.ts";

export const projectStage = z.enum(["explore", "build"]);
/* Import progress is shared project metadata; private workspace identities stay server-side. */
export const projectImport = z.object({
  repositoryId: id.optional(),
  remote: z.string(),
  status: z.enum(["pending", "running", "failed", "succeeded"]),
  steps: z.array(
    z.object({
      id: z.enum(["connect", "copy", "prepare"]),
      status: z.enum(["pending", "running", "succeeded", "failed"]),
      error: z.string().nullable(),
    }),
  ),
  commitCount: z.number().int().nonnegative().nullable(),
  attempt: z.number().int().positive(),
  revision,
});
export type ProjectImport = z.infer<typeof projectImport>;
export const project = z.object({
  id,
  slug: z.string(),
  key: z.string(),
  name: z.string(),
  description: z.string(),
  mark: z.string(),
  color: z.string(),
  icon: z.string(),
  /* An uploaded logo, resized to 96px, as a data URL. */
  image: z.string().optional(),
  stage: projectStage,
  memberIds: z.array(z.string()),
  currentRole: projectRole.optional(),
  settings: json,
  import: projectImport.optional(),
  imports: z.array(projectImport).optional(),
  revision,
});
export type Project = z.infer<typeof project>;

/* Project deletion remains observable after the project and its private workspaces are gone. */
export const projectDeletion = z.object({
  projectId: id,
  jobId: id,
  status: z.enum(["pending", "failed", "succeeded"]),
  error: z.string().nullable(),
});
export type ProjectDeletion = z.infer<typeof projectDeletion>;

/* ---------- Identity (mockups-mvp/identity.js) ---------- */
export const ID_COLORS = {
  violet: { name: "Lavender", solid: "#8e8be3" },
  sage: { name: "Sage", solid: "#5fa47f" },
  clay: { name: "Clay", solid: "#c4865f" },
  sky: { name: "Sky", solid: "#5b9bd5" },
  rose: { name: "Rose", solid: "#d0708f" },
  amber: { name: "Amber", solid: "#d2a040" },
  teal: { name: "Teal", solid: "#45a79e" },
  slate: { name: "Slate", solid: "#8a90a0" },
} as const;
export type IdColor = keyof typeof ID_COLORS;
export const ID_ICONS = [
  "🚀",
  "📊",
  "🛒",
  "📚",
  "🎨",
  "🧭",
  "⚡",
  "🌱",
  "🧪",
  "🎧",
  "💬",
  "🏠",
  "🧘",
  "🍳",
  "🎮",
  "📦",
  "🔒",
  "💡",
  "🌊",
  "🛰️",
  "📅",
  "✈️",
  "🩺",
  "🎓",
];
export const idColor = (color: string | undefined): IdColor =>
  color && color in ID_COLORS ? (color as IdColor) : "violet";
export const idMonogram = (name: string | undefined) => (String(name || "?").trim()[0] || "?").toUpperCase();
/* The colour a new project gets: the first one no other project uses. */
export const nextColor = (used: string[]) =>
  (Object.keys(ID_COLORS) as IdColor[]).find((c) => !used.includes(c)) ??
  (Object.keys(ID_COLORS) as IdColor[])[used.length % 8]!;

/* ---------- New project (mockups-mvp/entry.js) ---------- */
export const npPresetId = z.enum(["explore", "fullstack", "repo", "custom"]);
export type NpPresetId = z.infer<typeof npPresetId>;
export interface NpPreset {
  name: string;
  icon: "compass" | "layers" | "git" | "sliders";
  blurb: string;
  detail: string;
  agent: string;
  stack: string;
  recommended?: boolean;
  placeholder: string;
  starters: string[];
}
export const NP_ORDER: NpPresetId[] = ["explore", "fullstack", "repo", "custom"];
export const NP_PRESETS: Record<NpPresetId, NpPreset> = {
  explore: {
    name: "Explore",
    icon: "compass",
    blurb: "Mockups and notes. No database.",
    detail:
      "A repository with mockups/, dated notes/ and DECISIONS.md. Static HTML only, so there’s nothing to deploy. Convert it into a full app when the idea settles.",
    agent: "First mockups",
    stack: "HTML · Notes",
    placeholder: "Sketch the screens for an idea you’re still shaping…",
    starters: [
      "Mockups for a habit tracker with streaks and reminders",
      "A pricing page and onboarding for a note-taking app",
      "An admin dashboard for a small online shop",
    ],
  },
  fullstack: {
    name: "Full-stack app",
    icon: "layers",
    blurb: "React, Node API and Postgres.",
    detail:
      "The supported React and Vite frontend, Node API and Postgres template, with health checks, typecheck, lint and tests. A private database and its URL are created for you.",
    agent: "First version",
    stack: "React · Fastify · Postgres",
    recommended: true,
    placeholder: "Describe the app you want running first…",
    starters: [
      "A booking page for a yoga studio with a weekly schedule",
      "An internal tool to sort customer feedback by theme",
      "A reading list with tags and a weekly digest email",
    ],
  },
  repo: {
    name: "Bring a repository",
    icon: "git",
    blurb: "Import from GitHub.",
    detail:
      "Copies the default branch into Veltic-hosted Git. The agent proposes setup, verifies the app boots and commits the setup as a reviewed change. GitHub sync stays optional.",
    agent: "Get it running",
    stack: "React · Fastify · Postgres",
    placeholder: "What should the agent do first? Optional.",
    starters: [
      "Get it running and fix the failing build",
      "Add Stripe checkout to the existing app",
      "Upgrade dependencies and keep the tests green",
    ],
  },
  custom: {
    name: "Custom",
    icon: "sliders",
    blurb: "An empty repository, your rules.",
    detail:
      "An empty repository with your brief in AGENTS.md. Tell the agent what to do; save the commands that work as setup when you find them.",
    agent: "First steps",
    stack: "Other",
    placeholder: "Describe the project, or leave it for the agent’s first message…",
    starters: [
      "A Python command-line tool with tests",
      "A browser extension that saves highlights",
      "A small static site for a local bakery",
    ],
  },
};
/* The guided first run: [step, label, simulated duration in ms]. Steps without a duration
   wait for something else: the workspace, your answer or AI access. */
export const NP_STEPS: Record<NpPresetId, Array<[string, string, number]>> = {
  explore: [
    ["repo", "Repository", 700],
    ["workspace", "Workspace", 1300],
    ["brief", "Reading your brief", 1500],
    ["mockup", "First mockup", 1800],
  ],
  fullstack: [
    ["repo", "Repository", 700],
    ["workspace", "Workspace", 1300],
    ["database", "Database", 900],
    ["brief", "Reading your brief", 1400],
    ["preview", "Preview healthy", 1100],
  ],
  repo: [
    ["import", "Import from GitHub", 900],
    ["workspace", "Workspace", 1300],
    ["detect", "Detect setup", 1100],
    ["secret", "Database connection", 0],
    ["preview", "Preview healthy", 1100],
  ],
  custom: [
    ["repo", "Repository", 700],
    ["workspace", "Workspace", 1300],
    ["brief", "Reading your brief", 1300],
  ],
};

const NP_STOP = new Set(
  "a an the and or for with to of in on my our your their app application tool page site website project build make create simple small new that which where who can let lets i we want need like just it is are be".split(
    " ",
  ),
);
const NP_ICON_WORDS: Array<[RegExp, string]> = [
  [/\b(?:yoga|wellness|meditation)\b/, "🧘"],
  [/\b(?:shop|store|ecommerce|commerce|shopping)\b/, "🛒"],
  [/\b(?:reading|reader|books?|articles?|library)\b/, "📚"],
  [/\b(?:analytics|dashboard|metrics)\b/, "📊"],
  [/\b(?:travel|trips?|flights?)\b/, "✈️"],
  [/\b(?:food|recipes?|restaurant|bakery|cooking)\b/, "🍳"],
  [/\b(?:music|audio|podcast)\b/, "🎧"],
  [/\b(?:chat|messaging)\b/, "💬"],
  [/\b(?:game|gaming)\b/, "🎮"],
  [/\b(?:health|clinic|doctor|patient)\b/, "🩺"],
  [/\b(?:learning|courses?|school|student)\b/, "🎓"],
  [/\b(?:habits?|streaks?|gardening)\b/, "🌱"],
  [/\b(?:calendar|scheduling|booking)\b/, "📅"],
  [/\b(?:security|passwords?)\b/, "🔒"],
  [/\b(?:delivery|inventory|warehouse)\b/, "📦"],
  [/\b(?:housing|rental|real estate)\b/, "🏠"],
  [/\b(?:satellites?|astronomy)\b/, "🛰️"],
  [/\b(?:laboratory|experiments?)\b/, "🧪"],
  [/\b(?:design|mockups?|sketching)\b/, "🎨"],
];

/* "owner/repository" from a GitHub link or a bare owner/repository, else "". */
export function npGithub(text: string | undefined) {
  const value = String(text || "");
  const match =
    value.match(
      /(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[/?#\s]|$)/i,
    ) ?? value.trim().match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  return match ? `${match[1]}/${match[2]}` : "";
}
const npTitle = (words: string[]) => words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
export function npRepositoryProjectName(remotes: string[]) {
  const names = remotes.map((remote) => npGithub(remote).split("/")[1]).filter((name): name is string => Boolean(name));
  if (!names.length) return "";
  const shortest = names.reduce((best, name) => (name.length < best.length ? name : best));
  const parts = shortest.split(/[-_.]+/).filter(Boolean);
  let common: string[] = [];
  for (let length = parts.length; length > 0; length--) {
    const candidate = parts.slice(0, length).join("-").toLowerCase();
    if (
      names.every((name) => {
        const normalized = name.replace(/[-_.]+/g, "-").toLowerCase();
        return normalized === candidate || normalized.startsWith(`${candidate}-`);
      })
    ) {
      common = parts.slice(0, length);
      break;
    }
  }
  return npTitle(common.length ? common : parts).slice(0, 40);
}
export function npGuessName(prompt: string, remote?: string) {
  if (remote)
    return npTitle(
      remote
        .split("/")[1]!
        .split(/[-_.]+/)
        .filter(Boolean),
    ).slice(0, 40);
  const text = prompt.replace(/https?:\/\/\S+/g, "").trim();
  const named = text.match(/\b(?:called|named)\s+["“]?([A-Z][\w-]*(?:\s+[A-Z][\w-]*)?)/);
  if (named) return named[1]!;
  const forWhom = text.match(/\bfor (?:a |an |the |my |our )?([a-z][\w-]*(?: [a-z][\w-]*)?)/i);
  const source = forWhom && !NP_STOP.has(forWhom[1]!.split(" ")[0]!.toLowerCase()) ? forWhom[1]! : text;
  const words = source
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter((w) => w.length > 2 && !NP_STOP.has(w))
    .slice(0, 2);
  return words.length ? npTitle(words).slice(0, 40) : "";
}
export function npGuessPreset(prompt: string): NpPresetId {
  if (npGithub(prompt)) return "repo";
  if (/\b(mock ?ups?|wireframes?|sketch|prototype|explore|theory|concept|idea|screens?|figma)\b/i.test(prompt))
    return "explore";
  if (/\b(cli|command[- ]line|script|library|extension|python|rust|go|static site)\b/i.test(prompt)) return "custom";
  return "fullstack";
}
export function npGuessIcon(prompt: string) {
  const domain =
    prompt
      .split(/(?<=[.!?])\s|\n/)[0]
      ?.slice(0, 240)
      .toLowerCase() ?? "";
  return (
    NP_ICON_WORDS.find(([pattern]) => {
      const match = pattern.exec(domain);
      return match && (match.index === 0 || !/[a-z]/.test(domain[match.index - 1]!));
    })?.[1] ?? ""
  );
}
export function npFeatures(prompt: string) {
  const text = prompt.replace(/https?:\/\/\S+/g, "").replace(/[.!?]+$/, "");
  const parts = text.split(/,|;|\band\b|\bwith\b|\bplus\b|\bthat\b|\bwhere\b/i).map((p) =>
    p
      .trim()
      .replace(/^(an?|the|some|build|make|create|mockups? for|mock ?up|design|sketch)\s+/i, "")
      .replace(/^(an?|the)\s+/i, ""),
  );
  return [...new Set(parts.filter((p) => p.length >= 4 && p.length <= 60))].slice(0, 3);
}
export function npFirstTaskTitle(brief: string) {
  const first =
    brief
      .trim()
      .split(/(?<=[.!?])\s|\n/)[0]
      ?.replace(/\s+/g, " ")
      .trim() ?? "";
  if (first.length <= 80) return first || "First steps";
  return (
    first
      .slice(0, 79)
      .replace(/[\uD800-\uDBFF]$/, "")
      .replace(/\s+\S*$/, "")
      .trimEnd() + "…"
  );
}
export function npShortDescription(prompt: string) {
  const first = (prompt.replace(/https?:\/\/\S+/g, "").split(/(?<=[.!?])\s/)[0] ?? "").trim();
  const text = first.length > 90 ? first.slice(0, 87).replace(/\s+\S*$/, "") + "…" : first;
  return text ? text[0]!.toUpperCase() + text.slice(1) : "";
}
export const npSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32) || "project";
export const npList = (items: string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
/* The task key a name suggests: its first letters, longer or lettered when taken. */
export function npTaskKey(name: string, taken: (key: string) => boolean) {
  const letters = name.replace(/[^A-Za-z]/g, "").toUpperCase() || "PRJ";
  const base = letters.slice(0, 3).padEnd(2, "X");
  const candidates = [base, letters.slice(0, 4), letters.slice(0, 5)].filter((k) => k.length >= 2);
  for (const c of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") candidates.push(`${base.slice(0, 3)}${c}`);
  return candidates.find((k) => !taken(k)) ?? `${base}${Date.now() % 100}`;
}
/* Three or four draft tasks for the board, from the brief. Deterministic. */
export function npScriptedTasks(preset: NpPresetId, prompt: string) {
  const [first, second] = npFeatures(prompt);
  const lists: Record<NpPresetId, Array<[string, string]>> = {
    explore: [
      [`Mock up ${first || "the main screen"}`, "Static HTML in mockups/, labelled as a mockup"],
      [second ? `Sketch ${second}` : "Sketch the empty and error states", "Show what a first-time user sees"],
      ["Compare two layouts for the home screen", "Keep both in mockups/ and note the trade-offs"],
      ["Write the open questions into DECISIONS.md", "Who it’s for, what’s out of scope"],
    ],
    fullstack: [
      [`Build ${first || "the first screen"}`, "End to end: page, API route and table"],
      ["Add sign-in", "Email link or GitHub, sessions in Postgres"],
      [second ? `Add ${second}` : "Add seed data for the demo", "Realistic sample records in the database"],
      ["Add a smoke test for the main flow", "Runs in the workspace checks"],
    ],
    repo: [
      ["Fix the failing checks", "Get lint, typecheck and tests green in Veltic"],
      ["Document setup in AGENTS.md", "Commands, ports and required secrets"],
      ["Add an API health check", "So the preview can tell when the API is down"],
      ["Review outdated dependencies", "List the risky upgrades before changing anything"],
    ],
    custom: [
      ["Describe the first milestone", "What working looks like for version one"],
      ["Add a README with how to run it", "Commands a teammate can copy"],
      ["Set up tests", "One passing test to build on"],
      ["Save the working commands as setup", "So new workspaces start ready"],
    ],
  };
  return lists[preset].map(([title, detail]) => ({
    title: title.length > 70 ? title.slice(0, 67) + "…" : title[0]!.toUpperCase() + title.slice(1),
    detail,
  }));
}

/* What New project submits. Members, secrets and runners are never asked here. */
export const MAX_IMPORT_REPOSITORIES = 10;
export const newProjectShape = {
  name: z.string().trim().min(1, "Give the project a name.").max(40),
  prompt: z.string().trim().max(1500),
  preset: npPresetId,
  remote: z.string().trim().max(200).default(""),
  remotes: z
    .array(z.string().trim().max(200))
    .max(MAX_IMPORT_REPOSITORIES, "Import up to 10 repositories at a time.")
    .default([]),
  description: z.string().trim().max(100).default(""),
  icon: z.string().max(16).default(""),
  color: z.string().max(16).default("violet"),
  image: z
    .string()
    .max(120_000)
    .regex(/^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,/)
    .or(z.literal(""))
    .default(""),
  source: z.string().min(1, "Choose a model for the first agent.").max(40),
  model: z.string().min(1, "Choose a model for the first agent.").max(80),
  target: z.string().max(80).default("managed"),
  limit: spendingLimit.default(10),
};
export function refineNewProject(
  v: { preset: NpPresetId; prompt: string; remote: string; remotes?: string[] },
  ctx: z.RefinementCtx,
) {
  if (v.preset !== "repo" && v.prompt.length < 3)
    ctx.addIssue({
      code: "custom",
      path: ["prompt"],
      message: "Describe what you want to build, in a sentence or two.",
    });
  const remotes = v.remotes?.length ? v.remotes : [v.remote || v.prompt];
  if (v.preset === "repo" && remotes.some((remote) => !npGithub(remote)))
    ctx.addIssue({
      code: "custom",
      path: [v.remotes?.length ? "remotes" : "remote"],
      message: "Enter a GitHub repository as owner/repository or a github.com link.",
    });
  if (v.preset === "repo" && new Set(remotes.map((remote) => npGithub(remote).toLowerCase())).size !== remotes.length)
    ctx.addIssue({ code: "custom", path: ["remotes"], message: "Choose each repository only once." });
}
export const newProjectInput = z.object(newProjectShape).superRefine(refineNewProject);
export type NewProjectInput = z.input<typeof newProjectInput>;

/* The first run lives in the new agent's private workspace body (body.setup). */
export const suggestedTask = z.object({ title: z.string(), detail: z.string() });
export const firstRun = z.object({
  preset: npPresetId,
  t0: z.string(),
  source: z.string(),
  sourceName: z.string(),
  target: z.string(),
  repo: z.string(),
  repoName: z.string(),
  remote: z.string(),
  steps: z.record(z.string(), z.object({ started: z.string().optional(), done: z.string().optional() })),
  /* A step waiting on you: the database question, or AI access for the brief. */
  blocked: z.enum(["secret", "ai"]).nullable(),
  databaseChoice: z.enum(["managed", "later"]).nullable(),
  tasks: z.array(suggestedTask),
  suggestions: z.enum(["pending", "open", "added", "dismissed"]),
  added: z.array(z.string()),
  done: z.boolean(),
  seconds: z.number().nullable(),
  mockup: z.string().nullable(),
});
export type FirstRun = z.infer<typeof firstRun>;

/* A live project's first agent carries body.liveFirstRun instead of the scripted body.setup:
   nothing is simulated, so its checklist is read from real state (projects.gettingStarted)
   and its Next steps card follows the agent's first finished turn. */
export const liveFirstRun = z.object({ t0: z.string() });
export type LiveFirstRun = z.infer<typeof liveFirstRun>;

/* Board tasks a live agent proposes with its suggest_tasks tool. The "suggestions" event holds
   them (data.proposal is true); body.taskProposals[seq] records what the owner did. Nothing
   reaches the board until the owner accepts. */
export const proposedTask = z.object({
  title: z.string().trim().min(1).max(100).describe("A short task title, like a board card"),
  detail: z.string().trim().max(1000).default("").describe("One or two sentences: what and why"),
});
export const proposedTasks = z.object({ tasks: z.array(proposedTask).min(1).max(5) });
export type ProposedTask = z.infer<typeof proposedTask>;
export const proposedTasksJsonSchema = z.toJSONSchema(proposedTasks, { target: "draft-7", io: "input" });
export const taskProposal = z.object({ state: z.enum(["added", "dismissed"]), added: z.array(z.string()) });
export type TaskProposal = z.infer<typeof taskProposal>;

/* Getting started, for you in one project, from real state: a repository with history, your
   first agent's first reply, a preview observed running, a change reviewed and merged. */
export const gettingStartedItemId = z.enum(["repository", "agent", "preview", "merged"]);
export const gettingStarted = z.object({
  projectId: id,
  items: z.array(z.object({ id: gettingStartedItemId, label: z.string(), done: z.boolean(), detail: z.string() })),
  complete: z.boolean(),
});
export type GettingStarted = z.infer<typeof gettingStarted>;

/* What the launcher shows per project, in one query. Reviews waiting on you come from
   board.reviewsWaiting. */
export const projectOverview = z.object({
  projectId: id,
  repositories: z.number().int(),
  openTasks: z.number().int(),
});
export type ProjectOverview = z.infer<typeof projectOverview>;

/* ---------- Explore → Build (mockups-mvp/stage.js) ---------- */
export const sgStackId = z.enum(["fullstack", "frontend", "native"]);
export type SgStackId = z.infer<typeof sgStackId>;
export const SG_STACKS: Record<
  SgStackId,
  {
    name: string;
    copy: string;
    suffix?: string;
    profile?: string;
    stack?: string;
    recommended?: boolean;
    disabled?: boolean;
  }
> = {
  fullstack: {
    name: "Full-stack web app",
    copy: "React and Vite, a Node API and Postgres. The supported template.",
    suffix: "app",
    profile: "starter",
    stack: "React · Node · Postgres",
    recommended: true,
  },
  frontend: {
    name: "Frontend only",
    copy: "React and Vite with no API or database yet. Add them later.",
    suffix: "web",
    profile: "static",
    stack: "React · TypeScript",
  },
  native: {
    name: "iOS and Android",
    copy: "Not converted automatically yet. Start a native project and point it at these mockups.",
    disabled: true,
  },
};
export const sgHash = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0").slice(0, 7);
};
export function sgTitle(file: string, html: string) {
  const title = html
    .match(/<title>([^<]*)<\/title>/i)?.[1]
    ?.split(/\s[·|–—-]\s/)[0]
    ?.trim();
  const h1 = html.match(/<h1[^>]*>([^<]*)<\/h1>/i)?.[1]?.trim();
  const name =
    file === "mockups/index.html" ? "Home" : title || h1 || file.replace(/^mockups\/|\.html$/g, "").replace(/-/g, " ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}
export const exploreScreen = z.object({ file: z.string(), html: z.string(), title: z.string(), hash: z.string() });
export type ExploreScreen = z.infer<typeof exploreScreen>;
export function sgScreens(files: Record<string, string>): ExploreScreen[] {
  return Object.entries(files)
    .filter(([file, html]) => /^mockups\/[^/]+\.html$/.test(file) && String(html).trim())
    .sort(([a], [b]) => (a === "mockups/index.html" ? -1 : b === "mockups/index.html" ? 1 : a.localeCompare(b)))
    .map(([file, html]) => ({ file, html, title: sgTitle(file, html), hash: sgHash(html) }));
}
export function sgQuestions(decisionsMd: string) {
  const section = decisionsMd.split(/^##\s+Open questions\s*$/im)[1] ?? "";
  return (section.split(/^##\s/m)[0] ?? "")
    .split("\n")
    .map((l) => l.match(/^\s*[-*]\s+(.*)$/)?.[1]?.trim())
    .filter((q): q is string => Boolean(q));
}
export function sgDecisions(decisionsMd: string) {
  return decisionsMd
    .split("\n")
    .map((l) => l.match(/^\|\s*(\d{4}-\d{2}-\d{2})\s*\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|/))
    .filter((m): m is RegExpMatchArray => Boolean(m))
    .map(([, date, decision, why]) => ({ date: date!, decision: decision!, why: why ?? "" }));
}
export const sgAppRepoName = (projectName: string, stack: SgStackId) =>
  `${npSlug(projectName)}-${SG_STACKS[stack].suffix ?? "app"}`;
export function sgBrief(
  target: { name: string; brief?: string; description?: string },
  repo: { name: string; sha: string; files: Record<string, string> },
  stackId: SgStackId,
  screens: ExploreScreen[],
  questions: string[],
  today = new Date().toISOString().slice(0, 10),
) {
  const stack = SG_STACKS[stackId];
  const decisions = sgDecisions(repo.files["DECISIONS.md"] ?? "");
  const left = sgScreens(repo.files).filter((s) => !screens.some((c) => c.file === s.file));
  const lines = [
    `# ${target.name}: build brief`,
    "",
    `Converted from ${repo.name} @ ${repo.sha} on ${today}.`,
    "",
    "## Goal",
    "",
    target.brief || target.description || "Build the product explored in the mockups.",
    "",
    "## Stack",
    "",
    `${stack.name}: ${stack.stack}. Repository ${sgAppRepoName(target.name, stackId)}.`,
    "",
    "## Screens in scope",
    "",
    ...screens.map((s, i) => `${i + 1}. ${s.title}: match ${repo.name}/${s.file} @ ${s.hash}.`),
    "",
  ];
  if (decisions.length)
    lines.push(
      "## Decisions so far",
      "",
      ...decisions.map((d) => `- ${d.date}: ${d.decision}${d.why ? `. ${d.why}.` : ""}`),
      "",
    );
  if (questions.length)
    lines.push("## Open questions", "", ...questions.map((q) => `- ${q} (a Decision task on the board)`), "");
  lines.push(
    "## Out of scope",
    "",
    ...(left.length ? left.map((s) => `- ${s.title} (${s.file})`) : ["- Anything not in the screens above."]),
    "- Mockup sample data; real data comes from the API.",
    "",
  );
  return lines.join("\n");
}
/* An Explore project's source for the Start building wizard: its explore repository's
   published screens and open questions, and the caller's own unpublished drafts. */
export const exploreSource = z.object({
  projectId: id,
  revision,
  brief: z.string(),
  repo: z.object({ id, name: z.string(), sha: z.string(), files: z.record(z.string(), z.string()) }),
  screens: z.array(exploreScreen),
  questions: z.array(z.string()),
  unpublished: z.array(z.object({ workspace: z.string(), file: z.string() })),
  shareNames: z.array(z.string()),
});
export type ExploreSource = z.infer<typeof exploreSource>;
/* After conversion, project.settings.explore pins the reference. */
export const exploreReference = z.object({
  repo: id,
  repoName: z.string(),
  sha: z.string(),
  at: z.string(),
  stack: sgStackId,
  app: id,
  screens: z.record(z.string(), z.object({ hash: z.string(), title: z.string() })),
});
export type ExploreReference = z.infer<typeof exploreReference>;
