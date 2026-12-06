import { randomUUID } from "node:crypto";
import { insertTask } from "@veltic/board";
import { detectedStack, hydrateRepository, publishToMain, publishedFile } from "@veltic/gitsvc";
/* cleanup area */
import { liveMode, resolveLegacyTarget, compactWorkspaceFiles, requireAgentModel } from "@veltic/agents";
import {
  admitWorkspaceStart,
  availableProviderKeys,
  projectAccessCondition,
  effectiveProjectMembers,
  requireOwnWorkspace,
  requireProjectMember,
  schedule,
  schema,
  type Executor,
  type JobHandler,
} from "@veltic/db";
import {
  agentModel,
  builtInComputeName,
  IDLE_DEFAULT,
  MANAGED_TARGET,
  computeTargetOf,
  contracts,
  isCodingCli,
  ID_COLORS,
  idColor,
  idMonogram,
  NP_PRESETS,
  NP_STEPS,
  npFeatures,
  npFirstTaskTitle,
  npGithub,
  npList,
  npScriptedTasks,
  npShortDescription,
  npSlug,
  npTaskKey,
  projectImport,
  proposedTasks,
  notFound,
  SG_STACKS,
  sgAppRepoName,
  sgBrief,
  sgHash,
  sgQuestions,
  sgScreens,
  SOURCES,
  staleRevision,
  VelticError,
  type AuthContext,
  type ExploreSource,
  type FirstRun,
  type GettingStarted,
  type LiveFirstRun,
  type NpPresetId,
  type Prefs,
  type Project,
  type ProjectRole,
  type TaskProposal,
  type WorkspaceBody,
} from "@veltic/shared";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { op, type OpCtx, type OpInput } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";
// Project deletion
import { deleteProject, getProjectDeletion, projectDeletionJobs } from "./projects-delete.ts";
import { enqueueProjectImport, projectImportJobs, retryProjectImport } from "./projects-import.ts";

/* Projects: the launcher's list and overview, New project with its guided first run, and
   Explore → Build. Workspaces, Git and checks are simulated here (MODEL_MODE=mock): the
   first run is a chain of jobs that advance the new agent's setup deterministically. */
const { projects, projectMembers, repositories, tasks, agentWorkspaces, agentEvents, sharedChanges, userPrefs, user } =
  schema;
type Files = Record<string, string>;
type Body = Record<string, unknown> & { setup?: FirstRun; computeTarget?: unknown };
type Terminal = {
  id: string;
  name: string;
  repo: string;
  service?: string;
  port?: number;
  command: string;
  status: string;
  lines: string[];
};

const toProject = (p: typeof projects.$inferSelect, memberIds: string[], currentRole?: ProjectRole): Project => {
  const settings = p.settings as Record<string, unknown>;
  const imported = projectImport.safeParse(settings.import);
  const imports = Object.entries((settings.imports ?? {}) as Record<string, unknown>)
    .map(([repositoryId, progress]) => projectImport.safeParse({ ...(progress as object), repositoryId }))
    .filter((parsed) => parsed.success)
    .map((parsed) => parsed.data);
  const initialIds = settings.initialImportIds as string[] | undefined;
  const initialImports = imports.filter((progress) =>
    initialIds
      ? initialIds.includes(progress.repositoryId ?? "")
      : imported.success && progress.remote === imported.data.remote,
  );
  const aggregate =
    initialImports.find((progress) => progress.status === "failed") ??
    initialImports.find((progress) => progress.status === "running") ??
    initialImports.find((progress) => progress.status === "pending") ??
    initialImports[0];
  return {
    id: p.id,
    slug: p.slug,
    key: p.key,
    name: p.name,
    description: p.description,
    mark: p.mark,
    color: p.color,
    icon: p.icon,
    ...(typeof settings.image === "string" && settings.image ? { image: settings.image } : {}),
    stage: p.stage,
    memberIds,
    ...(currentRole ? { currentRole } : {}),
    settings,
    ...(aggregate ? { import: aggregate } : imported.success ? { import: imported.data } : {}),
    ...(imports.length ? { imports } : imported.success ? { imports: [imported.data] } : {}),
    revision: p.revision,
  };
};
const membersOf = (db: Executor, accountId: string, ids: string[]) => effectiveProjectMembers(db, accountId, ids);

async function visibleProjects({ db, ...ctx }: OpCtx) {
  const rows = await db
    .select({ project: projects })
    .from(projects)
    .where(and(eq(projects.accountId, ctx.accountId), projectAccessCondition(ctx, projects.id)))
    .orderBy(asc(projects.id));
  return rows.map((r) => r.project);
}

async function listProjects(ctx: OpCtx): Promise<Project[]> {
  const rows = await visibleProjects(ctx);
  const members = await membersOf(
    ctx.db,
    ctx.accountId,
    rows.map((p) => p.id),
  );
  return rows.map((p) =>
    toProject(
      p,
      members.filter((m) => m.projectId === p.id).map((m) => m.userId),
      members.find((m) => m.projectId === p.id && m.userId === ctx.userId)?.role,
    ),
  );
}

async function overview(ctx: OpCtx) {
  const { db } = ctx;
  const ids = (await visibleProjects(ctx)).map((p) => p.id);
  if (!ids.length) return [];
  const repos = await db
    .select({ projectId: repositories.projectId })
    .from(repositories)
    .where(and(eq(repositories.accountId, ctx.accountId), inArray(repositories.projectId, ids)));
  const open = await db
    .select({ projectId: tasks.projectId })
    .from(tasks)
    .where(and(eq(tasks.accountId, ctx.accountId), inArray(tasks.projectId, ids), ne(tasks.status, "done")));
  return ids.map((projectId) => ({
    projectId,
    repositories: repos.filter((r) => r.projectId === projectId).length,
    openTasks: open.filter((r) => r.projectId === projectId).length,
  }));
}

/* ---------- Repository content for a new project (mockups-mvp/entry.js, environment.js) ---------- */
const esc = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
export function starterFiles(name: string, profile: string): Files {
  return {
    "README.md": `# ${name}\n\nLocal Veltic starter fixture.\nStart frontend: pnpm dev\n${profile === "starter" ? "Start API: pnpm api\nPrepare database: pnpm db:seed\n" : ""}This is illustrative source, not an installed production application.\n`,
    "package.json": JSON.stringify(
      {
        name,
        private: true,
        scripts: {
          dev: "vite --host 0.0.0.0",
          build: "vite build",
          ...(profile === "starter" ? { api: "tsx watch src/server.ts", "db:seed": "tsx src/seed.ts" } : {}),
        },
      },
      null,
      2,
    ),
    "src/app.tsx":
      "export default function App() {\n  return <main><h1>Your app is running.</h1><p>Ready for your first feature.</p></main>;\n}\n",
    ...(profile === "starter"
      ? {
          "src/server.ts":
            "import Fastify from 'fastify';\nconst app = Fastify();\napp.get('/health', async () => ({ status: 'ok' }));\nawait app.listen({ port: 4000 });\n",
          "src/seed.ts": "// Sample seed fixture\nexport const customers = [{ name: 'Demo customer' }];\n",
        }
      : {}),
  };
}
const AGENT_RULES: Record<NpPresetId, string> = {
  explore:
    "- Static HTML and CSS only in mockups/. No database, backend or deploy.\n- Label every screen as a mockup; never imply it works.\n- Cite sources for research in notes/.\n- Record each decision and open question in DECISIONS.md.",
  fullstack:
    "- React and Vite in src/, the Node API in src/server.ts, Postgres through DATABASE_URL.\n- Keep web, API and database health checks passing.\n- Run typecheck, lint and tests before sharing changes.",
  repo: "- Follow the conventions already in this repository.\n- Propose setup changes as a reviewed change; never edit CI secrets.\n- Keep the existing tests green.",
  custom: "- Ask before choosing a stack or adding dependencies.\n- Save commands that work as setup.",
};
const readme = (name: string, brief: string, description: string) =>
  `# ${name}\n\n${brief || description || "A Veltic project."}\n`;
const agentsMd = (name: string, preset: NpPresetId, brief: string) =>
  `# ${name} · agent instructions\n\n## Brief\n\n${brief || "No brief yet. Ask the developer what to build first."}\n\n## Rules\n\n${AGENT_RULES[preset]}\n`;
function repositoryFor(
  preset: NpPresetId,
  project: { name: string; description: string },
  brief: string,
  remote: string,
  name: string,
) {
  const today = new Date().toISOString().slice(0, 10);
  if (preset === "explore")
    return {
      stack: NP_PRESETS.explore.stack,
      description: "Mockups, notes and decisions",
      envTemplate: "mockup",
      github: null,
      sync: "none",
      files: {
        "README.md": readme(project.name, brief, project.description),
        "AGENTS.md": agentsMd(project.name, preset, brief),
        "DECISIONS.md": `# Decisions\n\n| Date | Decision | Why |\n| --- | --- | --- |\n| ${today} | Start as mockups | Explore the idea before choosing a stack |\n\n## Open questions\n\n- Who is the first user?\n- What should the first version leave out?\n`,
        [`notes/${today}-brief.md`]: `# Brief\n\n${brief}\n`,
        "mockups/index.html": "",
      },
    };
  if (preset === "fullstack")
    return {
      stack: NP_PRESETS.fullstack.stack,
      description: "App, API and database",
      envTemplate: "starter",
      github: null,
      sync: "none",
      files: {
        ...starterFiles(name, "starter"),
        "README.md": readme(project.name, brief, project.description),
        "AGENTS.md": agentsMd(project.name, preset, brief),
      },
    };
  if (preset === "repo")
    return {
      stack: NP_PRESETS.repo.stack,
      description: `Imported from ${remote}`,
      envTemplate: "imported",
      github: remote,
      sync: "synced",
      files: {
        "README.md": `# ${name}\n\nImported from github.com/${remote} (sample). Veltic hosts this copy; sync back to GitHub is optional.\n`,
        "package.json": JSON.stringify(
          {
            name,
            private: true,
            scripts: { dev: "vite --host 0.0.0.0", api: "tsx watch server/index.ts", test: "vitest" },
          },
          null,
          2,
        ),
        ".env.example": "DATABASE_URL=\nSESSION_SECRET=\n",
        "src/app.tsx": "export default function App() {\n  return <main><h1>Welcome back</h1></main>;\n}\n",
        "server/index.ts":
          "import Fastify from 'fastify';\nconst app = Fastify();\napp.get('/health', async () => ({ status: 'ok' }));\nawait app.listen({ port: 4000 });\n",
      },
    };
  return {
    stack: NP_PRESETS.custom.stack,
    description: "Project repository",
    envTemplate: "",
    github: null,
    sync: "none",
    files: {
      "README.md": readme(project.name, brief, project.description),
      "AGENTS.md": agentsMd(project.name, preset, brief),
    },
  };
}
function terminalsFor(preset: NpPresetId, repo: string): Terminal[] {
  const waiting = ["Waiting for workspace…"];
  const agent: Terminal = {
    id: "agent",
    name: "Agent",
    repo,
    command: "agent run",
    status: "starting",
    lines: ["Allocating your private workspace…"],
  };
  const web = (command: string, name = "Web"): Terminal => ({
    id: `web-${repo}`,
    name,
    repo,
    service: "web",
    port: 3000,
    command,
    status: "starting",
    lines: [...waiting],
  });
  const api: Terminal = {
    id: `api-${repo}`,
    name: "API",
    repo,
    service: "api",
    port: 4000,
    command: "pnpm api",
    status: "starting",
    lines: [...waiting],
  };
  if (preset === "explore") return [agent, web("static preview · mockups/", "Mockups")];
  if (preset === "custom") return [agent];
  return [agent, web("pnpm dev"), api];
}

/* The first static mockup and two more screens, drawn from the brief (scripted path). */
function mockupHtml(project: { name: string; brief: string; color: string; icon: string }) {
  const features = npFeatures(project.brief);
  const tint = ID_COLORS[idColor(project.color)].solid;
  const cards = (
    features.length ? features : ["The main workflow", "A clear first screen", "Settings that stay out of the way"]
  )
    .map(
      (f, i) =>
        `<article><span>${["01", "02", "03"][i]}</span><h3>${esc(f[0]!.toUpperCase() + f.slice(1))}</h3><p>What a first-time visitor sees and does here. Sample copy for review.</p></article>`,
    )
    .join("");
  const rows = ["Morning session", "Weekly review", "New arrivals", "Saved for later"]
    .map(
      (r, i) =>
        `<li><strong>${r}</strong><span>${["Today · 9:00", "Friday", "12 items", "3 items"][i]}</span><button type="button">Open</button></li>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(project.name)} · mockup</title><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:#1f2328;background:#fbfaf8}
.banner{background:#1f2328;color:#f4f2ee;font-size:12px;text-align:center;padding:6px 12px;letter-spacing:.02em}
nav{display:flex;align-items:center;gap:24px;padding:18px clamp(20px,5vw,56px);border-bottom:1px solid #ece9e3}
.logo{display:flex;align-items:center;gap:10px;font-weight:650}.logo i{display:grid;place-items:center;width:28px;height:28px;border-radius:8px;background:${tint};color:#fff;font-style:normal;font-size:14px}
nav a{color:#5c6167;text-decoration:none;font-size:14px}nav .spacer{flex:1}nav .cta{background:#1f2328;color:#fff;padding:8px 14px;border-radius:8px}
header{padding:clamp(40px,8vw,88px) clamp(20px,5vw,56px) 40px;max-width:980px}
header p.kicker{color:${tint};font-weight:600;font-size:13px;margin:0 0 10px;text-transform:uppercase;letter-spacing:.08em}
h1{font-size:clamp(32px,5vw,52px);line-height:1.08;letter-spacing:-.02em;margin:0 0 16px}header p{color:#5c6167;font-size:18px;max-width:620px;margin:0 0 28px}
.actions{display:flex;gap:12px;flex-wrap:wrap}.actions a{padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:600}.primary{background:${tint};color:#fff}.secondary{border:1px solid #d9d5ce;color:#1f2328}
section{padding:24px clamp(20px,5vw,56px) 56px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
article{background:#fff;border:1px solid #ece9e3;border-radius:14px;padding:22px}article span{font-size:12px;color:${tint};font-weight:700}article h3{margin:8px 0 6px;font-size:17px}article p{margin:0;color:#6b7076;font-size:14px}
.panel{background:#fff;border:1px solid #ece9e3;border-radius:14px;max-width:980px}.panel h2{font-size:15px;margin:0;padding:16px 20px;border-bottom:1px solid #f0ede8}
ul{list-style:none;margin:0;padding:0}li{display:flex;align-items:center;gap:12px;padding:14px 20px;border-bottom:1px solid #f4f1ec}li:last-child{border:0}li strong{flex:1;font-weight:560}li span{color:#80858b;font-size:13px}li button{font:inherit;font-size:13px;border:1px solid #d9d5ce;background:#fff;border-radius:8px;padding:6px 12px}
footer{color:#9a9ea3;font-size:12px;padding:0 clamp(20px,5vw,56px) 40px}
</style></head><body><div class="banner">Mockup · not a working app</div><nav><span class="logo"><i>${esc(project.icon || idMonogram(project.name))}</i>${esc(project.name)}</span><a href="#">Overview</a><a href="#">Explore</a><span class="spacer"></span><a class="cta" href="#">Get started</a></nav><header><p class="kicker">First mockup</p><h1>${esc(project.name)}</h1><p>${esc(npShortDescription(project.brief) || "A first look at the idea.")}</p><div class="actions"><a class="primary" href="#">Get started</a><a class="secondary" href="#">See how it works</a></div></header><section><div class="grid">${cards}</div></section><section><div class="panel"><h2>Your list</h2><ul>${rows}</ul></div></section><footer>Static HTML in mockups/index.html · sample content only</footer></body></html>`;
}
function screenFeatures(brief: string) {
  const extra = npFeatures(brief).slice(1, 3);
  for (const fallback of ["Your list", "Settings"])
    if (extra.length < 2 && !extra.includes(fallback)) extra.push(fallback);
  return extra;
}
function screenHtml(project: { name: string; color: string; icon: string }, feature: string, screens: string[]) {
  const tint = ID_COLORS[idColor(project.color)].solid;
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const title = cap(feature);
  const nav = ["Overview", ...screens.map(cap)]
    .map((s) => `<a href="#"${s === title ? ' class="current"' : ""}>${esc(s)}</a>`)
    .join("");
  const rows = [
    ["This week", "4 entries"],
    ["Last week", "7 entries"],
    ["Earlier this month", "12 entries"],
    ["Archived", "3 entries"],
  ]
    .map(([a, b]) => `<li><strong>${a}</strong><span>${b}</span><button type="button">View</button></li>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · ${esc(project.name)} mockup</title><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:#1f2328;background:#fbfaf8}
.banner{background:#1f2328;color:#f4f2ee;font-size:12px;text-align:center;padding:6px 12px;letter-spacing:.02em}
nav{display:flex;align-items:center;gap:22px;padding:18px clamp(20px,5vw,56px);border-bottom:1px solid #ece9e3}.logo{display:flex;align-items:center;gap:10px;font-weight:650;margin-right:8px}.logo i{display:grid;place-items:center;width:28px;height:28px;border-radius:8px;background:${tint};color:#fff;font-style:normal;font-size:14px}
nav a{color:#5c6167;text-decoration:none;font-size:14px}nav a.current{color:#1f2328;font-weight:600;box-shadow:inset 0 -2px ${tint};padding-bottom:4px}
header{padding:clamp(32px,6vw,64px) clamp(20px,5vw,56px) 24px}header p.kicker{color:${tint};font-weight:600;font-size:13px;margin:0 0 8px;text-transform:uppercase;letter-spacing:.08em}h1{font-size:clamp(28px,4vw,40px);line-height:1.1;letter-spacing:-.02em;margin:0 0 10px}header p{color:#5c6167;margin:0;max-width:560px}
main{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:20px;padding:12px clamp(20px,5vw,56px) 56px}@media(max-width:760px){main{grid-template-columns:1fr}}
.panel{background:#fff;border:1px solid #ece9e3;border-radius:14px}.panel h2{font-size:15px;margin:0;padding:16px 20px;border-bottom:1px solid #f0ede8}
ul{list-style:none;margin:0;padding:0}li{display:flex;align-items:center;gap:12px;padding:14px 20px;border-bottom:1px solid #f4f1ec}li:last-child{border:0}li strong{flex:1;font-weight:560}li span{color:#80858b;font-size:13px}li button{font:inherit;font-size:13px;border:1px solid #d9d5ce;background:#fff;border-radius:8px;padding:6px 12px}
.detail{padding:20px}.detail .big{font-size:40px;font-weight:700;letter-spacing:-.02em;color:${tint};margin:4px 0}.detail p{color:#6b7076;margin:0 0 16px}.detail a{display:inline-block;background:${tint};color:#fff;text-decoration:none;padding:10px 16px;border-radius:10px;font-weight:600}
</style></head><body><div class="banner">Mockup · not a working app</div><nav><span class="logo"><i>${esc(project.icon || idMonogram(project.name))}</i>${esc(project.name)}</span>${nav}</nav><header><p class="kicker">Screen</p><h1>${esc(title)}</h1><p>How ${esc(feature.toLowerCase())} works for a first-time visitor. Sample content for review.</p></header><main><section class="panel"><h2>${esc(title)}</h2><ul>${rows}</ul></section><section class="panel detail"><h2>At a glance</h2><div class="detail"><div class="big">12</div><p>Sample figure for this screen. Real numbers come later.</p><a href="#">Primary action</a></div></section></main></body></html>`;
}

/* ---------- Create ---------- */
const sourceName = (source: string) => SOURCES[source]?.name ?? "Veltic AI";
const targetName = (target: string) => (target === "managed" || !target ? builtInComputeName(process.env) : target);
const uniqueName = (base: string, taken: (x: string) => boolean) => {
  let name = base;
  for (let n = 2; taken(name); n++) name = `${base}-${n}`;
  return name;
};
/* Whether the source can run now: Veltic AI always; a subscription or key once connected,
   and a subscription only where its company allows hosted use. In live mode a coding CLI
   signs in inside the workspace, on the developer's own sandboxes. */
async function aiReady(db: Executor, ctx: AuthContext, source: string, target: string, model: string) {
  if (SOURCES[source]?.kind === "api") {
    const selected = agentModel(source, model);
    const available = await availableProviderKeys(db, { accountId: ctx.accountId, ownerUserId: ctx.userId });
    return Boolean(selected && selected.provider !== "fireworks" && available.includes(selected.provider));
  }
  if (source === "veltic" || (liveMode() && isCodingCli(source))) return true;
  if (SOURCES[source]?.hosted === false && (target === "managed" || !target)) return false;
  const [row] = await db
    .select({ prefs: userPrefs.prefs })
    .from(userPrefs)
    .where(and(eq(userPrefs.accountId, ctx.accountId), eq(userPrefs.userId, ctx.userId)));
  const connections = ((row?.prefs as Prefs | undefined)?.aiConnections ?? {}) as Record<string, { status?: string }>;
  return connections[source]?.status === "connected";
}
/* Creations in one account take turns, so slugs and task keys stay unique. The repository
   lock is the one gitsvc takes for new repositories. */
const lockProjects = (db: Executor, accountId: string) =>
  db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${accountId}::text || ':projects', 0))`);
const lockRepositories = (db: Executor, accountId: string) =>
  db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${accountId}::text || ':repositories', 0))`);

async function createProject(ctx: OpCtx, input: OpInput<typeof contracts.createProject>) {
  const { db } = ctx;
  await requireAgentModel(db, ctx, input.source, input.model);
  await lockProjects(db, ctx.accountId);
  await lockRepositories(db, ctx.accountId);
  const preset = input.preset;
  const spec = NP_PRESETS[preset];
  const remotes = input.remotes.length
    ? input.remotes.map(npGithub)
    : [npGithub(input.remote) || npGithub(input.prompt)];
  const remote = remotes[0]!;
  const importing = preset === "repo";
  const brief = input.prompt.trim();
  const name = input.name.trim().slice(0, 40);
  const existing = await db
    .select({ slug: projects.slug, key: projects.key, color: projects.color })
    .from(projects)
    .where(eq(projects.accountId, ctx.accountId));
  const slug = uniqueName(npSlug(name), (s) => existing.some((p) => p.slug === s));
  const key = npTaskKey(name, (k) => existing.some((p) => p.key === k));
  const description =
    input.description ||
    npShortDescription(brief) ||
    (preset === "repo" ? `Imported from ${remotes.join(", ")}` : spec.blurb);
  const [row] = await db
    .insert(projects)
    .values({
      accountId: ctx.accountId,
      slug,
      key,
      name,
      description,
      mark: idMonogram(name),
      color: idColor(input.color),
      icon: input.image ? "" : input.icon,
      stage: preset === "explore" ? "explore" : "build",
      settings: { preset, brief, ...(input.image ? { image: input.image } : {}), createdBy: ctx.userId },
    })
    .returning();
  if (!row) throw new VelticError("BAD_REQUEST", "The project wasn’t created.");
  await db
    .insert(projectMembers)
    .values({ accountId: ctx.accountId, projectId: row.id, userId: ctx.userId, role: "admin" });

  const taken = await db
    .select({ slug: repositories.slug })
    .from(repositories)
    .where(eq(repositories.accountId, ctx.accountId));
  const createdRepos: (typeof repositories.$inferSelect)[] = [];
  for (const selectedRemote of importing ? remotes : [""]) {
    const selectedName = importing ? selectedRemote.split("/")[1]! : npSlug(name);
    const selectedSlug = uniqueName(selectedName, (s) => taken.some((repo) => repo.slug === s));
    const content = repositoryFor(preset, { name, description }, brief, selectedRemote, selectedName);
    const files = importing && liveMode() ? {} : content.files;
    const [created] = await db
      .insert(repositories)
      .values({
        id: randomUUID(),
        accountId: ctx.accountId,
        projectId: row.id,
        slug: selectedSlug,
        name: selectedName,
        description: content.description,
        stack: importing ? detectedStack(files) : content.stack,
        branch: "main",
        sha: importing ? "" : sgHash(`${row.id}:${selectedSlug}`),
        github: content.github,
        sync: importing ? "syncing" : content.sync,
        files,
        settings: { envTemplate: content.envTemplate, ...(importing ? { importPending: true } : {}) },
      })
      .returning();
    if (!created) throw new VelticError("BAD_REQUEST", "The repository wasn't created.");
    createdRepos.push(importing ? created : await hydrateRepository(db, created));
    taken.push({ slug: selectedSlug });
  }
  const repo = createdRepos[0]!;
  const repoName = repo.name;
  const repoSlug = repo.slug;
  const repoSlugs = createdRepos.map((repository) => repository.slug);
  if (preset === "explore")
    await db
      .update(projects)
      .set({ settings: { ...(row.settings as object), exploreRepo: repo.id } })
      .where(eq(projects.id, row.id));

  const first = npFirstTaskTitle(brief || (preset === "repo" ? `Get ${repoName} running in Veltic` : "First steps"));
  const [task] = await db
    .insert(tasks)
    .values({
      accountId: ctx.accountId,
      projectId: row.id,
      key: `${key}-1`,
      title: first,
      description: brief,
      status: "doing",
      assigneeUserId: ctx.userId,
      repos: repoSlugs,
    })
    .returning();
  if (!task) throw new VelticError("BAD_REQUEST", "The first task wasn’t created.");

  const now = new Date().toISOString();
  const steps = NP_STEPS[preset];
  const setup: FirstRun = {
    preset,
    t0: now,
    source: input.source,
    sourceName: sourceName(input.source),
    target: targetName(input.target),
    repo: repoSlug,
    repoName,
    remote,
    steps: { [steps[0]![0]]: { started: now } },
    blocked: null,
    databaseChoice: null,
    tasks: npScriptedTasks(preset, brief),
    suggestions: "pending",
    added: [],
    done: false,
    seconds: null,
    mockup: null,
  };
  const workspaceSlug = `${slug}-${npSlug(spec.agent)}-${row.id.slice(-6)}`;
  /* Live mode: a real agent takes the brief in its own sandbox, instead of the scripted
     first run. */
  const live = liveMode();
  const liveBody = {
    engine: "live" as const,
    live: { turn: "pending" as const, steps: 0, ...(isCodingCli(input.source) ? { cli: {} } : {}) },
    aiAccess: { source: input.source, session: 1 },
    workMode: "build" as const,
    computeTarget: MANAGED_TARGET,
    idle: IDLE_DEFAULT,
    terminals: terminalsFor(preset, repoSlug).filter((terminal) => terminal.id === "agent"),
    liveFirstRun: { t0: now } satisfies LiveFirstRun,
  };
  /* cleanup area: new-project stores the one reference, resolved from the chosen id. */
  const computeTarget = live
    ? MANAGED_TARGET
    : await resolveLegacyTarget(
        db,
        { accountId: ctx.accountId, ownerUserId: ctx.userId },
        { infrastructureTarget: input.target },
      );
  await admitWorkspaceStart(db, { accountId: ctx.accountId, ownerUserId: ctx.userId }, true);
  const workspaceId = randomUUID();
  const workspaceBody = {
    repos: repoSlugs,
    branch: `${ctx.userId.replace(/^user_/, "")}/${workspaceSlug}`,
    progress: "Setting up your project",
    usage: { model: 0, compute: 0, limit: input.limit },
    aiSource: input.source,
    computeTarget,
    files: importing ? {} : Object.fromEntries(createdRepos.map((repository) => [repository.slug, repository.files])),
    terminals: terminalsFor(preset, repoSlug),
    collaborators: [],
    shares: [],
    changesShared: false,
    ...(live ? liveBody : { setup }),
    ...(importing ? { importPending: true } : {}),
  };
  await compactWorkspaceFiles(
    db,
    { id: workspaceId, accountId: ctx.accountId, projectId: row.id },
    workspaceBody as unknown as WorkspaceBody,
  );
  const [workspace] = await db
    .insert(agentWorkspaces)
    .values({
      accountId: ctx.accountId,
      projectId: row.id,
      ownerUserId: ctx.userId,
      taskId: task.id,
      slug: workspaceSlug,
      name: spec.agent,
      status: "starting",
      model: input.model,
      id: workspaceId,
      body: workspaceBody,
    })
    .returning();
  if (!workspace) throw new VelticError("BAD_REQUEST", "The workspace wasn’t created.");
  /* The owner's own words are their message; what Veltic adds for the starting point travels
     with it as Veltic's instructions, so the conversation never shows it as theirs. */
  const opening = live
    ? { text: brief, data: { instructions: liveInstructions(preset, brief, remotes, input.source) } }
    : {
        text:
          brief || (preset === "repo" ? `Import ${remotes.join(", ")}, get it running and tell me what you find.` : ""),
        data: {},
      };
  if (opening.text || "instructions" in opening.data)
    await db.insert(agentEvents).values({
      accountId: ctx.accountId,
      workspaceId: workspace.id,
      ownerUserId: ctx.userId,
      seq: 1,
      kind: "user",
      text: opening.text,
      data: opening.data,
    });
  if (importing) {
    for (const repository of createdRepos)
      await enqueueProjectImport(ctx, {
        projectId: row.id,
        repositoryId: repository.id,
        workspaceId: workspace.id,
        remote: repository.github!,
      });
  } else if (!live)
    await schedule(db, {
      accountId: ctx.accountId,
      kind: SETUP_JOB,
      payload: { workspaceId: workspace.id, step: steps[0]![0] },
      delayMs: steps[0]![2],
    });
  const [fresh] = await db.select().from(projects).where(eq(projects.id, row.id));
  return { project: toProject(fresh ?? row, [ctx.userId], "admin"), workspaceId: workspace.id, taskId: task.id };
}

/* What Veltic asks a live agent to do first in a new project, by starting point. */
function liveInstructions(preset: NpPresetId, brief: string, remotes: string[], source: string) {
  return `${startingPoint(preset, brief, remotes)}${isCodingCli(source) ? "" : SUGGEST_NEXT}`;
}
/* Veltic's own harnesses have suggest_tasks; official CLIs don't, so they aren't asked to. */
const SUGGEST_NEXT =
  " When the first version runs, propose three to five next tasks for the board with suggest_tasks; the owner picks which to add.";
function startingPoint(preset: NpPresetId, brief: string, remotes: string[]) {
  const unbriefed = brief ? "" : " The owner hasn't described it yet, so make something small and useful.";
  if (preset === "explore")
    return `This is a new Explore project: no product code yet.${unbriefed} Create two or three static HTML mockups (plain HTML and CSS, no build step) in mockups/ with a shared stylesheet and an index.html linking them, notes in notes/, and the open questions in DECISIONS.md. Serve mockups/ for the preview with start_app (npx --yes serve -l 3000 mockups). Then summarise what you drafted and the decisions to make.`;
  if (preset === "fullstack")
    return `This is a new full-stack project.${unbriefed} Set it up in the repository: a Vite + React frontend and, if it needs one, a small Node API on port 4000. Keep it simple: keep data in memory or a JSON file unless the owner asks for a database, install dependencies, get it running in the preview, and tell the owner what's there and what to build next.`;
  if (preset === "repo")
    return `These repositories come from GitHub: ${remotes.join(", ")}. Work across all of them, read their instructions, identify how they fit together, install their dependencies, get the app running in the preview, and tell the owner what you find and anything that is missing (for example secrets or a database).`;
  return `Start from the repository as it is: read the README and AGENTS.md, then get going.${unbriefed}`;
}

/* ---------- The guided first run ---------- */
const SETUP_JOB = "projects.setup";
const WATCH_MS = 3000;
const WATCH_LIMIT = 200;
type Workspace = typeof agentWorkspaces.$inferSelect;

/* Callers hold the workspace row lock, so sequence numbers can't collide. */
async function appendEvent(
  db: Executor,
  ws: Workspace,
  kind: string,
  text: string,
  data: Record<string, unknown> = {},
) {
  const [last] = await db
    .select({ seq: sql<number>`coalesce(max(${agentEvents.seq}), 0)` })
    .from(agentEvents)
    .where(eq(agentEvents.workspaceId, ws.id));
  const seq = Number(last?.seq ?? 0) + 1;
  await db
    .insert(agentEvents)
    .values({ accountId: ws.accountId, workspaceId: ws.id, ownerUserId: ws.ownerUserId, seq, kind, text, data });
  return seq;
}

interface Run {
  ws: Workspace;
  body: Body;
  setup: FirstRun;
  status: string;
  project: { name: string; brief: string; color: string; icon: string };
}
const currentStep = (s: FirstRun) => NP_STEPS[s.preset].find(([id]) => !s.steps[id]?.done);
const terminals = (run: Run) => (run.body.terminals ?? []) as Terminal[];

async function loadRun(db: Executor, workspaceId: string, accountId: string): Promise<Run | null> {
  const [ws] = await db
    .select()
    .from(agentWorkspaces)
    .where(and(eq(agentWorkspaces.id, workspaceId), eq(agentWorkspaces.accountId, accountId)))
    .for("update");
  const body = (ws?.body ?? {}) as Body;
  if (!ws || !body.setup) return null;
  const [p] = await db.select().from(projects).where(eq(projects.id, ws.projectId));
  const settings = (p?.settings ?? {}) as { brief?: string };
  return {
    ws,
    body,
    setup: body.setup,
    status: ws.status,
    project: { name: p?.name ?? "", brief: settings.brief ?? "", color: p?.color ?? "violet", icon: p?.icon ?? "" },
  };
}
async function saveRun(db: Executor, run: Run) {
  const { setup } = run;
  const current = currentStep(setup);
  const progress = setup.done
    ? "Ready for your next instruction"
    : setup.blocked === "ai"
      ? "Workspace ready · AI access needs attention"
      : setup.blocked === "secret"
        ? "Waiting for your answer"
        : current
          ? `Setting up · ${current[1]}`
          : run.body.progress;
  await compactWorkspaceFiles(db, run.ws, run.body as unknown as WorkspaceBody);
  const [saved] = await db
    .update(agentWorkspaces)
    .set({
      status: run.status,
      body: { ...run.body, setup, progress },
      /* Setup progress isn't an edit; it leaves the revision for your own actions. */
      revision: run.ws.revision,
      updatedAt: new Date(),
    })
    .where(eq(agentWorkspaces.id, run.ws.id))
    .returning();
  if (saved) run.ws = saved;
}
const later = (run: Run) => run.setup.databaseChoice === "later";

/* Starting a step can ask something of you; finishing one changes the workspace. */
const runAiReady = (db: Executor, run: Run) =>
  aiReady(
    db,
    { accountId: run.ws.accountId, userId: run.ws.ownerUserId },
    run.setup.source,
    computeTargetOf(run.body).id,
    run.ws.model,
  );
async function briefPlan(db: Executor, run: Run) {
  const first = npFeatures(run.project.brief)[0];
  const plan: Partial<Record<NpPresetId, string>> = {
    explore: `I’ll turn your brief into a clickable mockup of the main screen${first ? `, starting with ${first}` : ""}, and keep open questions in DECISIONS.md.`,
    fullstack: `The starter is booting with a private database. Next I’ll shape the first screen around ${first || "your brief"}.`,
    custom: "I’ve put your brief into AGENTS.md so every session starts from it.",
  };
  const text = plan[run.setup.preset];
  if (text) await appendEvent(db, run.ws, "agent", text);
}
async function stepStarted(db: Executor, run: Run, id: string) {
  const { setup } = run;
  if (id === "brief") {
    if (!(await runAiReady(db, run))) {
      setup.blocked = "ai";
      run.status = "paused";
      run.body.pauseReason = "provider";
      return;
    }
    await briefPlan(db, run);
  }
  if (id === "secret") {
    setup.blocked = "secret";
    run.status = "waiting";
    for (const term of terminals(run)) if (term.id === "agent") term.status = "waiting";
    await appendEvent(
      db,
      run.ws,
      "question",
      `${setup.repoName} needs a Postgres database and DATABASE_URL isn’t set. Should I create a managed Postgres for this workspace, or will you add your own connection string later?`,
      { options: ["Create a managed Postgres", "I’ll add my own later"], setupStep: "secret" },
    );
  }
}
async function stepDone(db: Executor, run: Run, id: string) {
  const { setup, body } = run;
  if (id === "workspace") {
    run.status = "running";
    for (const term of terminals(run)) {
      term.status = "running";
      term.lines = [...term.lines, term.port ? `✓ Ready on port ${term.port}` : "✓ Workspace ready"];
    }
    await appendEvent(
      db,
      run.ws,
      "system",
      "Workspace ready. Supported app services are running in their own terminals.",
    );
  }
  if (id === "detect")
    await appendEvent(
      db,
      run.ws,
      "system",
      "Setup detected: pnpm dev serves the web app on :3000 and pnpm api serves the API on :4000.",
    );
  if (id === "secret") {
    setup.blocked = null;
    run.status = "running";
    for (const term of terminals(run)) {
      if (term.id === "agent") term.status = "running";
      if (term.service === "api" && later(run)) {
        term.status = "failed";
        term.lines = [...term.lines, "Error: DATABASE_URL is not set. Add it in Workspace → Environment."];
      }
    }
    await appendEvent(
      db,
      run.ws,
      "system",
      later(run)
        ? "The API waits for DATABASE_URL; the web app runs without it."
        : "Managed Postgres created for this workspace. DATABASE_URL is stored as a workspace secret, never in the repository.",
    );
  }
  const working = (body.files ??= {}) as Record<string, Files>;
  const files = (working[setup.repo] ??= {});
  if (id === "preview" && setup.preset === "repo" && files) {
    const [repo] = await db
      .select()
      .from(repositories)
      .where(
        and(
          eq(repositories.accountId, run.ws.accountId),
          eq(repositories.projectId, run.ws.projectId),
          eq(repositories.slug, setup.repo),
        ),
      );
    const base = repo ? await publishedFile(repo, repo.sha, "package.json") : null;
    const manifest = JSON.parse(files["package.json"] ?? base ?? "{}") as { scripts?: Record<string, string> };
    manifest.scripts = { ...manifest.scripts, build: "vite build" };
    files["package.json"] = JSON.stringify(manifest, null, 2);
    files["AGENTS.md"] =
      `# ${setup.repoName} · agent instructions\n\n## Setup\n\n- Web: pnpm dev (port 3000)\n- API: pnpm api (port 4000), needs DATABASE_URL\n- Build: pnpm build\n`;
  }
  if (id === "mockup" && files) {
    files["mockups/index.html"] = mockupHtml(run.project);
    const screens = screenFeatures(run.project.brief);
    for (const feature of screens) files[`mockups/${npSlug(feature)}.html`] = screenHtml(run.project, feature, screens);
    setup.mockup = "mockups/index.html";
  }
}
async function finish(db: Executor, run: Run) {
  const { setup } = run;
  const features = npFeatures(run.project.brief);
  const seconds = Math.max(1, Math.round((Date.now() - Date.parse(setup.t0)) / 1000));
  const message: Record<NpPresetId, string> = {
    explore: `Your first mockup is in Preview${features.length ? `. It sketches ${npList(features)}` : ""}. It’s static HTML, labelled as a mockup. Tell me what to change, or pick next steps below.`,
    fullstack: `${run.project.name} is running: web on :3000, the API on :4000 and a private Postgres. Pick tasks below for the board, or tell me where to start.`,
    repo: `${setup.repoName} runs in Preview. I added the missing build script and wrote the setup into AGENTS.md; both stay in your workspace until you share them for review.`,
    custom: "The repository is ready. Tell me what to build first, or start from one of the tasks below.",
  };
  await appendEvent(db, run.ws, "agent", message[setup.preset]);
  await appendEvent(db, run.ws, "suggestions", "Suggested tasks", { tasks: setup.tasks });
  await appendEvent(db, run.ws, "next", "Next steps");
  setup.done = true;
  setup.seconds = seconds;
  setup.suggestions = "open";
  const usage = (run.body.usage ?? {}) as { model?: number };
  run.body.usage = { ...usage, model: Number(((usage.model ?? 0) + 0.06).toFixed(2)) };
}

/* Finishes the step a job was scheduled for, starts the next and schedules it. A job for a
   step that already moved on does nothing, so retries and watchers can't double-advance. */
async function advance(db: Executor, run: Run, stepId: string, watch = 0) {
  const { setup } = run;
  const current = currentStep(setup);
  if (setup.done || !current || current[0] !== stepId) return false;
  const reschedule = (delayMs: number, attempt = 0) =>
    schedule(db, {
      accountId: run.ws.accountId,
      kind: SETUP_JOB,
      payload: { workspaceId: run.ws.id, step: stepId, ...(attempt ? { watch: attempt } : {}) },
      delayMs,
    });
  if (setup.blocked === "ai") {
    if (!(await runAiReady(db, run))) {
      if (watch < WATCH_LIMIT) await reschedule(WATCH_MS, watch + 1);
      return false;
    }
    setup.blocked = null;
    run.status = "running";
    delete run.body.pauseReason;
    await briefPlan(db, run);
    await saveRun(db, run);
    await reschedule(current[2]);
    return true;
  }
  if (setup.blocked === "secret" && !setup.databaseChoice) {
    const answer = await answeredElsewhere(db, run.ws.id);
    if (answer === null) {
      if (watch < WATCH_LIMIT) await reschedule(WATCH_MS, watch + 1);
      return false;
    }
    setup.databaseChoice = /later|own|myself|skip/i.test(answer) ? "later" : "managed";
  }
  const now = new Date().toISOString();
  setup.steps[stepId] = { ...setup.steps[stepId], done: now };
  await stepDone(db, run, stepId);
  const next = currentStep(setup);
  if (!next) {
    await finish(db, run);
    await saveRun(db, run);
    return true;
  }
  setup.steps[next[0]] = { started: now };
  await stepStarted(db, run, next[0]);
  await saveRun(db, run);
  await schedule(db, {
    accountId: run.ws.accountId,
    kind: SETUP_JOB,
    payload: { workspaceId: run.ws.id, step: next[0], ...(setup.blocked ? { watch: 1 } : {}) },
    delayMs: setup.blocked ? WATCH_MS : next[2],
  });
  return true;
}
/* The workspace's own question UI may answer the setup question: any message you sent
   after it counts. */
async function answeredElsewhere(db: Executor, workspaceId: string) {
  const events = await db
    .select()
    .from(agentEvents)
    .where(eq(agentEvents.workspaceId, workspaceId))
    .orderBy(asc(agentEvents.seq));
  const question = events.findLast(
    (e) => e.kind === "question" && (e.data as { setupStep?: string }).setupStep === "secret",
  );
  if (!question) return null;
  const reply = events.find((e) => e.seq > question.seq && ["user", "answer"].includes(e.kind));
  return reply ? reply.text : null;
}

export const projectJobs: Record<string, JobHandler> = {
  // Repository import
  ...projectImportJobs,
  // Project deletion
  ...projectDeletionJobs,
  [SETUP_JOB]: async (db, job) => {
    const { workspaceId, step, watch } = job.payload as { workspaceId?: string; step?: string; watch?: number };
    if (!workspaceId || !step) return;
    const run = await loadRun(db, workspaceId, job.accountId);
    if (run) await advance(db, run, step, Number(watch ?? 0));
  },
};

/* ---------- First-run actions in your private workspace ---------- */
async function ownRun(ctx: OpCtx, workspaceId: string) {
  await requireOwnWorkspace(ctx.db, ctx, workspaceId, { lock: true });
  const run = await loadRun(ctx.db, workspaceId, ctx.accountId);
  if (!run) throw new VelticError("BAD_REQUEST", "This agent has no project setup.");
  return run;
}
async function answerSetup(ctx: OpCtx, input: { workspaceId: string; choice: "managed" | "later" }) {
  const run = await ownRun(ctx, input.workspaceId);
  if (run.setup.blocked !== "secret" || run.setup.databaseChoice)
    throw new VelticError("BAD_REQUEST", "There’s no setup question waiting for an answer.");
  run.setup.databaseChoice = input.choice;
  await appendEvent(
    ctx.db,
    run.ws,
    "user",
    input.choice === "managed" ? "Create a managed Postgres" : "I’ll add my own later",
    { answers: "secret" },
  );
  await advance(ctx.db, run, "secret");
  return run.setup;
}
async function addSuggestedTasks(ctx: OpCtx, input: { workspaceId: string; selected: number[] }) {
  const run = await ownRun(ctx, input.workspaceId);
  const { setup } = run;
  if (!setup.done || setup.suggestions !== "open")
    throw new VelticError("BAD_REQUEST", "These suggestions were already added or put away.");
  const picked = [...new Set(input.selected)].sort((a, b) => a - b).flatMap((i) => setup.tasks[i] ?? []);
  if (!picked.length) throw new VelticError("BAD_REQUEST", "Choose at least one task.");
  setup.added = await addToBoard(ctx, run.ws, picked);
  setup.suggestions = "added";
  await saveRun(ctx.db, run);
  return setup;
}
async function dismissSuggestedTasks(ctx: OpCtx, input: { workspaceId: string }) {
  const run = await ownRun(ctx, input.workspaceId);
  if (run.setup.suggestions !== "open") throw new VelticError("BAD_REQUEST", "There are no suggestions to put away.");
  run.setup.suggestions = "dismissed";
  await saveRun(ctx.db, run);
  return run.setup;
}
/* Suggested tasks reach the board only through packages/board, as your own todo tasks. */
async function addToBoard(ctx: OpCtx, ws: Workspace, picked: Array<{ title: string; detail: string }>) {
  const repos = ((ws.body as Body).repos ?? []) as string[];
  const keys: string[] = [];
  for (const draft of picked) {
    const task = await insertTask(ctx.db, ctx, ws.projectId, {
      title: draft.title,
      description: draft.detail,
      status: "todo",
      repos,
    });
    keys.push(task.key);
  }
  return keys;
}

/* ---------- Tasks a live agent suggested (its suggest_tasks tool) ---------- */
async function openProposal(ctx: OpCtx, input: { workspaceId: string; seq: number }) {
  const row = await requireOwnWorkspace(ctx.db, ctx, input.workspaceId, { lock: true });
  const [event] = await ctx.db
    .select()
    .from(agentEvents)
    .where(
      and(
        eq(agentEvents.workspaceId, row.id),
        eq(agentEvents.accountId, ctx.accountId),
        eq(agentEvents.ownerUserId, ctx.userId),
        eq(agentEvents.seq, input.seq),
      ),
    );
  const data = (event?.data ?? {}) as { proposal?: unknown };
  const parsed = event?.kind === "suggestions" && data.proposal === true ? proposedTasks.safeParse(data) : null;
  if (!parsed?.success) throw notFound("Suggested tasks");
  if (proposalsOf(row)[String(input.seq)])
    throw new VelticError("BAD_REQUEST", "These suggestions were already added or put away.");
  return { row, tasks: parsed.data.tasks };
}
const proposalsOf = (row: Workspace) =>
  ((row.body as Body).taskProposals ?? {}) as Record<string, TaskProposal | undefined>;
/* Records the decision under body.taskProposals[seq], merged so no other body key is rewritten. */
async function decideProposal(ctx: OpCtx, row: Workspace, seq: number, decision: TaskProposal) {
  await ctx.db
    .update(agentWorkspaces)
    .set({
      body: sql`jsonb_set(${agentWorkspaces.body}, '{taskProposals}', coalesce(${agentWorkspaces.body}->'taskProposals', '{}'::jsonb) || ${JSON.stringify({ [seq]: decision })}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(eq(agentWorkspaces.id, row.id));
  return { ...decision, seq };
}
async function acceptProposedTasks(ctx: OpCtx, input: { workspaceId: string; seq: number; selected: number[] }) {
  const { row, tasks: proposed } = await openProposal(ctx, input);
  const picked = [...new Set(input.selected)].sort((a, b) => a - b).flatMap((i) => proposed[i] ?? []);
  if (!picked.length) throw new VelticError("BAD_REQUEST", "Choose at least one task.");
  return decideProposal(ctx, row, input.seq, { state: "added", added: await addToBoard(ctx, row, picked) });
}
async function dismissProposedTasks(ctx: OpCtx, input: { workspaceId: string; seq: number }) {
  const { row } = await openProposal(ctx, input);
  return decideProposal(ctx, row, input.seq, { state: "dismissed", added: [] });
}

/* ---------- Getting started: your checklist in a project, from real state ---------- */
type Observed = Array<{ name?: string; displayName?: string; port?: number; status?: string }> | null;
async function gettingStarted(ctx: OpCtx, input: { projectId: string }): Promise<GettingStarted> {
  const { db } = ctx;
  await requireProjectMember(db, ctx, input.projectId);
  const repos = await db
    .select({ name: repositories.name, sha: repositories.sha, github: repositories.github })
    .from(repositories)
    .where(and(eq(repositories.projectId, input.projectId), eq(repositories.accountId, ctx.accountId)))
    .orderBy(asc(repositories.createdAt));
  /* Only your own workspaces: another member's agents and previews never count here. */
  const mine = await db
    .select({
      id: agentWorkspaces.id,
      name: agentWorkspaces.name,
      terminals: sql<Observed>`${agentWorkspaces.body}->'terminals'`,
      processes: sql<Observed>`${agentWorkspaces.body}->'live'->'processes'`,
    })
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.projectId, input.projectId),
        eq(agentWorkspaces.accountId, ctx.accountId),
        eq(agentWorkspaces.ownerUserId, ctx.userId),
      ),
    )
    .orderBy(asc(agentWorkspaces.createdAt));
  const replied = mine.length
    ? await db
        .selectDistinct({ workspaceId: agentEvents.workspaceId })
        .from(agentEvents)
        .where(
          and(
            eq(agentEvents.accountId, ctx.accountId),
            eq(agentEvents.ownerUserId, ctx.userId),
            inArray(
              agentEvents.workspaceId,
              mine.map((w) => w.id),
            ),
            eq(agentEvents.kind, "agent"),
          ),
        )
    : [];
  const reviews = await db
    .select({ status: sharedChanges.status, key: tasks.key })
    .from(sharedChanges)
    .innerJoin(tasks, eq(tasks.id, sharedChanges.taskId))
    .where(and(eq(sharedChanges.projectId, input.projectId), eq(sharedChanges.accountId, ctx.accountId)))
    .orderBy(asc(sharedChanges.updatedAt));

  const ready = repos.find((r) => r.sha);
  const agent = mine.find((w) => replied.some((r) => r.workspaceId === w.id));
  const running = mine
    .flatMap((w) => [...(w.processes ?? []), ...(w.terminals ?? [])])
    .find((app) => app.port && app.status === "running");
  const merged = reviews.find((r) => r.status === "merged");
  const waiting = reviews.filter((r) => r.status === "review").length;
  const items: GettingStarted["items"] = [
    {
      id: "repository",
      label: "Repository ready",
      done: Boolean(ready),
      detail: ready
        ? `${ready.name} · ${ready.github ? `synced with github.com/${ready.github}` : "Veltic-hosted Git"}`
        : repos.length
          ? "Importing its history"
          : "Create or import a repository",
    },
    {
      id: "agent",
      label: "First agent started",
      done: Boolean(agent),
      detail: agent ? `${agent.name} replied` : mine.length ? "Waiting for your agent's first reply" : "Start an agent",
    },
    {
      id: "preview",
      label: "Preview running",
      done: Boolean(running),
      detail: running
        ? `${running.displayName ?? running.name ?? "App"} on port ${running.port}`
        : "Nothing is running yet. Ask your agent to start the app.",
    },
    {
      id: "merged",
      label: "First change reviewed and merged",
      done: Boolean(merged),
      detail: merged
        ? `${merged.key} merged into main`
        : waiting
          ? `${waiting} ${waiting === 1 ? "review is" : "reviews are"} waiting`
          : "Share a change for review, then merge it",
    },
  ];
  return { projectId: input.projectId, items, complete: items.every((item) => item.done) };
}

/* ---------- Explore → Build ---------- */
const EXPLORE_FILE = /^(mockups\/|notes\/|DECISIONS\.md)/;
async function exploreProject(ctx: OpCtx, projectId: string, lock = false) {
  await requireProjectMember(ctx.db, ctx, projectId);
  const query = ctx.db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.accountId, ctx.accountId)));
  const [p] = await (lock ? query.for("update") : query);
  if (!p) throw notFound("Project");
  if (p.stage !== "explore")
    throw new VelticError("BAD_REQUEST", "Only projects in the Explore stage can start building.");
  const repos = await ctx.db
    .select()
    .from(repositories)
    .where(and(eq(repositories.projectId, p.id), eq(repositories.accountId, ctx.accountId)))
    .orderBy(asc(repositories.id));
  const settings = p.settings as { exploreRepo?: string };
  const repo =
    repos.find((r) => r.id === settings.exploreRepo) ??
    repos.find((r) => (r.settings as { envTemplate?: string }).envTemplate === "mockup");
  if (!repo) throw new VelticError("BAD_REQUEST", "This project has no explore repository to build from.");
  return { p, repo };
}
/* Your own drafts of mockups and notes that differ from the published main. */
async function unpublished(ctx: OpCtx, projectId: string, repo: typeof repositories.$inferSelect) {
  const mine = await ctx.db
    .select()
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.projectId, projectId),
        eq(agentWorkspaces.accountId, ctx.accountId),
        eq(agentWorkspaces.ownerUserId, ctx.userId),
      ),
    )
    .orderBy(asc(agentWorkspaces.id));
  const published = repo.files as Files;
  return mine.flatMap((ws) =>
    Object.entries(((ws.body as Body).files as Record<string, Files> | undefined)?.[repo.slug] ?? {})
      .filter(([file, text]) => EXPLORE_FILE.test(file) && String(text).trim() && published[file] !== text)
      .map(([file, content]) => ({ ws, file, content })),
  );
}
async function exploreSource(ctx: OpCtx, input: { projectId: string }): Promise<ExploreSource> {
  const { p, repo } = await exploreProject(ctx, input.projectId);
  const files = repo.files as Files;
  const drafts = await unpublished(ctx, p.id, repo);
  const memberIds = (await effectiveProjectMembers(ctx.db, ctx.accountId, [p.id]))
    .map((member) => member.userId)
    .filter((id) => id !== ctx.userId);
  const others = memberIds.length
    ? await ctx.db.select({ name: user.name }).from(user).where(inArray(user.id, memberIds))
    : [];
  return {
    projectId: p.id,
    revision: p.revision,
    brief: String((p.settings as { brief?: string }).brief ?? ""),
    repo: {
      id: repo.id,
      name: repo.name,
      sha: repo.sha,
      files: Object.fromEntries(
        Object.entries(files).filter(([f]) => /^mockups\/[^/]+\.html$|^DECISIONS\.md$/.test(f)),
      ),
    },
    screens: sgScreens(files),
    questions: sgQuestions(files["DECISIONS.md"] ?? ""),
    unpublished: drafts.map((d) => ({ workspace: d.ws.name, file: d.file })),
    shareNames: others.map((o) => o.name),
  };
}
async function publishExplore(ctx: OpCtx, input: { projectId: string }) {
  const { p, repo } = await exploreProject(ctx, input.projectId, true);
  const drafts = await unpublished(ctx, p.id, repo);
  if (!drafts.length) throw new VelticError("BAD_REQUEST", "There’s nothing unpublished to publish.");
  const { sha } = await publishToMain(
    ctx.db,
    ctx.accountId,
    repo.id,
    Object.fromEntries(drafts.map((d) => [d.file, d.content])),
    { expectedHead: repo.sha },
  );
  for (const ws of new Set(drafts.map((d) => d.ws)))
    await appendEvent(
      ctx.db,
      ws,
      "system",
      `Published ${drafts.filter((d) => d.ws === ws).length} files to ${repo.name} main at ${sha} so the project can build from them.`,
    );
  return exploreSource(ctx, input);
}
async function startBuilding(
  ctx: OpCtx,
  input: {
    projectId: string;
    stack: keyof typeof SG_STACKS;
    screens: string[];
    questions: number[];
    brief: string;
    expectedRevision: number;
  },
) {
  const { p, repo: explore } = await exploreProject(ctx, input.projectId, true);
  await lockRepositories(ctx.db, ctx.accountId);
  if (p.revision !== input.expectedRevision) throw staleRevision("This project");
  const stack = SG_STACKS[input.stack];
  if (stack.disabled) throw new VelticError("BAD_REQUEST", "That stack isn’t converted automatically yet.");
  const files = explore.files as Files;
  const screens = sgScreens(files).filter((s) => input.screens.includes(s.file));
  if (!screens.length) throw new VelticError("BAD_REQUEST", "Choose at least one screen.");
  const questions = sgQuestions(files["DECISIONS.md"] ?? "");
  const settings = p.settings as Record<string, unknown>;
  const brief =
    input.brief.trim() ||
    sgBrief(
      { name: p.name, brief: String(settings.brief ?? ""), description: p.description },
      { ...explore, files },
      input.stack,
      screens,
      [],
    );
  const taken = await ctx.db
    .select({ slug: repositories.slug })
    .from(repositories)
    .where(eq(repositories.accountId, ctx.accountId));
  const name = uniqueName(sgAppRepoName(p.name, input.stack), (s) => taken.some((r) => r.slug === s));
  const [createdApp] = await ctx.db
    .insert(repositories)
    .values({
      accountId: ctx.accountId,
      projectId: p.id,
      slug: name,
      name,
      description: `${stack.name} built from ${explore.name}`,
      stack: stack.stack ?? "",
      sha: sgHash(`${p.id}:${name}:${brief}`),
      files: {
        ...starterFiles(name, stack.profile ?? "starter"),
        "AGENTS.md": `# Agent instructions for ${name}\n\n- Build the screens listed in docs/brief.md; each one names the exact mockup version to match.\n- The mockups live in ${explore.name} @ ${explore.sha}. Treat them as reference, not as code to copy.\n- Record new decisions in ${explore.name}/DECISIONS.md through a reviewed change.\n`,
        "docs/brief.md": brief.endsWith("\n") ? brief : `${brief}\n`,
      },
      settings: { envTemplate: stack.profile },
    })
    .returning();
  if (!createdApp) throw new VelticError("BAD_REQUEST", "The app repository wasn’t created.");
  const app = await hydrateRepository(ctx.db, createdApp);
  const existing = await ctx.db
    .select({ key: tasks.key, position: tasks.position })
    .from(tasks)
    .where(eq(tasks.projectId, p.id));
  let number = Math.max(0, ...existing.map((row) => Number(row.key.split("-").pop()) || 0));
  let position = Math.max(0, ...existing.map((row) => row.position));
  const created: string[] = [];
  const add = async (values: {
    title: string;
    description: string;
    repos: string[];
    extras: Record<string, unknown>;
  }) => {
    const key = `${p.key}-${++number}`;
    await ctx.db.insert(tasks).values({
      accountId: ctx.accountId,
      projectId: p.id,
      key,
      status: "todo",
      assigneeUserId: ctx.userId,
      position: ++position,
      ...values,
    });
    created.push(key);
  };
  for (const s of screens)
    await add({
      title: `Build the ${s.title} screen`,
      description: `Match ${explore.name}/${s.file} @ ${s.hash}. See docs/brief.md in ${name}.`,
      repos: [app.slug],
      extras: { mockup: { repo: explore.id, file: s.file, hash: s.hash, title: s.title } },
    });
  for (const i of [...new Set(input.questions)].sort((a, b) => a - b)) {
    const q = questions[i];
    if (!q) continue;
    await add({
      title: `Decide: ${q.replace(/\?$/, "")}?`,
      description: `Open question from ${explore.name}/DECISIONS.md. Record the answer there when it’s decided.`,
      repos: [explore.slug],
      extras: { decision: true },
    });
  }
  const [updated] = await ctx.db
    .update(projects)
    .set({
      stage: "build",
      revision: p.revision + 1,
      updatedAt: new Date(),
      settings: {
        ...settings,
        explore: {
          repo: explore.id,
          repoName: explore.name,
          sha: explore.sha,
          at: new Date().toISOString(),
          stack: input.stack,
          app: app.id,
          screens: Object.fromEntries(screens.map((s) => [s.file, { hash: s.hash, title: s.title, html: s.html }])),
        },
      },
    })
    .where(eq(projects.id, p.id))
    .returning();
  if (!updated) throw notFound("Project");
  const members = await membersOf(ctx.db, ctx.accountId, [p.id]);
  return {
    project: toProject(
      updated,
      members.map((m) => m.userId),
      members.find((m) => m.userId === ctx.userId)?.role,
    ),
    repositoryId: app.id,
    taskKeys: created,
  };
}

export const projectOps = {
  // Repository import
  retryImport: op(contracts.retryImport, retryProjectImport),
  // Project deletion
  deleteProject: op(contracts.deleteProject, deleteProject),
  projectDeletion: op(contracts.projectDeletion, getProjectDeletion),
  listProjects: op(contracts.listProjects, (ctx) => listProjects(ctx)),
  overview: op(contracts.overview, (ctx) => overview(ctx)),
  createProject: op(contracts.createProject, createProject),
  answerSetup: op(contracts.answerSetup, answerSetup),
  addSuggestedTasks: op(contracts.addSuggestedTasks, addSuggestedTasks),
  dismissSuggestedTasks: op(contracts.dismissSuggestedTasks, dismissSuggestedTasks),
  gettingStarted: op(contracts.gettingStarted, gettingStarted),
  acceptProposedTasks: op(contracts.acceptProposedTasks, acceptProposedTasks),
  dismissProposedTasks: op(contracts.dismissProposedTasks, dismissProposedTasks),
  exploreSource: op(contracts.exploreSource, exploreSource),
  publishExplore: op(contracts.publishExplore, publishExplore),
  startBuilding: op(contracts.startBuilding, startBuilding),
};

export const projectsRouter = t.router({
  // Repository import
  retryImport: asMutation(projectOps.retryImport),
  // Project deletion
  delete: asMutation(projectOps.deleteProject),
  deletion: asQuery(projectOps.projectDeletion),
  list: asQuery(projectOps.listProjects),
  overview: asQuery(projectOps.overview),
  create: asMutation(projectOps.createProject),
  answerSetup: asMutation(projectOps.answerSetup),
  addSuggestedTasks: asMutation(projectOps.addSuggestedTasks),
  dismissSuggestedTasks: asMutation(projectOps.dismissSuggestedTasks),
  gettingStarted: asQuery(projectOps.gettingStarted),
  acceptProposedTasks: asMutation(projectOps.acceptProposedTasks),
  dismissProposedTasks: asMutation(projectOps.dismissProposedTasks),
  exploreSource: asQuery(projectOps.exploreSource),
  publishExplore: asMutation(projectOps.publishExplore),
  startBuilding: asMutation(projectOps.startBuilding),
});
