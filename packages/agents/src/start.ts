import {
  admitWorkspaceStart,
  monthlyBudgetRoom,
  requireAction,
  requireProjectModel,
  schema,
  type Executor,
} from "@veltic/db";
import {
  builtInComputeName,
  IDLE_DEFAULT,
  MANAGED_TARGET,
  computePolicy,
  isCodingCli,
  modelAllowed,
  modelPolicy,
  MODELS,
  notFound,
  OPEN_POLICY,
  SOURCES,
  STARTER_ROLES,
  VelticError,
  type Role,
  type RoleSnapshot,
  type StartAgentInput,
  type Terminal,
  type Workspace,
  type WorkspaceBody,
} from "@veltic/shared";
import { and, eq, isNull, or } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { earliestTarget, targetById } from "./compute-target.ts";
import { compactWorkspaceFiles } from "./file-store.ts";
import { STEP_DELAY } from "./engine.ts";
import { liveMode } from "./live/messages.ts";
import { applyAppSetups } from "./setup.ts";
import { clone, Draft, projectRepos, type Ctx, type RepoInfo } from "./store.ts";
import { requireAgentModel } from "./model-choice.ts";

const { accounts, agentWorkspaces, roles, tasks, userPrefs, user } = schema;

/* Terminals follow each repository's stack: web and API services get their own named
   process; native targets get a planned build terminal that never claims success
   (mockups-mvp/app.js agentTerminals). */
export function terminalsFor(repos: RepoInfo[]) {
  const terminals: Terminal[] = [
    {
      id: "agent",
      name: "Agent",
      repo: repos[0]?.slug ?? "",
      command: "agent run",
      status: "starting",
      lines: ["Allocating your private workspace…"],
    },
  ];
  const mobileTargets: string[] = [];
  for (const r of repos) {
    const nativeTarget = /Swift/.test(r.stack) ? "ios" : /Kotlin/.test(r.stack) ? "android" : null;
    if (nativeTarget) {
      if (!mobileTargets.includes(nativeTarget)) mobileTargets.push(nativeTarget);
      terminals.push({
        id: `${nativeTarget}-${r.slug}`,
        name: nativeTarget === "ios" ? "iOS build" : "Android build",
        repo: r.slug,
        nativeTarget,
        status: "stopped",
        command: nativeTarget === "ios" ? "xcodebuild (planned)" : "gradle assembleDebug (planned)",
        lines: [
          "Concept only. No native build executed.",
          "Connect a compatible native runner to build and stream this app.",
        ],
      });
    }
    const web = /React|Vite/.test(r.stack);
    const api = /Fastify|Node/.test(r.stack);
    if (web || api) {
      const service = web ? "web" : "api";
      const offset = terminals.filter((t) => t.service === service).length;
      terminals.push({
        id: `${service}-${r.slug}`,
        name: `${web ? "Web" : "API"}${offset ? ` · ${r.name}` : ""}`,
        repo: r.slug,
        service,
        port: (web ? 3000 : 4000) + offset,
        command: "pnpm dev",
        status: "starting",
        lines: ["Waiting for workspace…"],
      });
    }
  }
  return { terminals, mobileTargets };
}

const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "agent";

const runName = (target: "managed" | "cloud" | "machine") =>
  target === "managed" ? builtInComputeName(process.env) : target === "cloud" ? "Your cloud" : "Your machine";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* The role an agent starts from, kept as a copy: a starter, one of your own roles, or one
   shared with this project (mockups-mvp/roles.js roCreated). Nobody else's personal role. */
async function roleSnapshot(db: Executor, ctx: Ctx, input: StartAgentInput): Promise<RoleSnapshot | null> {
  if (!input.roleId) return null;
  let role: Omit<Role, "scope"> | undefined = STARTER_ROLES.find((r) => r.id === input.roleId);
  let scope = "starter";
  let project: string | null = null;
  if (!role) {
    if (!UUID.test(input.roleId)) throw notFound("Role");
    const [row] = await db
      .select()
      .from(roles)
      .where(
        and(
          eq(roles.id, input.roleId),
          eq(roles.accountId, ctx.accountId),
          or(and(eq(roles.ownerUserId, ctx.userId), isNull(roles.projectId)), eq(roles.projectId, input.projectId)),
        ),
      );
    if (!row) throw notFound("Role");
    const body = row.body as Partial<Role>;
    role = {
      id: row.id,
      name: body.name ?? "Role",
      icon: body.icon ?? "",
      color: body.color || "violet",
      purpose: body.purpose ?? "",
      model: body.model ?? { mode: "default" },
      rules: body.rules ?? [],
      tools: body.tools ?? [],
      skills: body.skills ?? [],
      mode: body.mode ?? "",
      limit: body.limit ?? null,
      target: body.target ?? "",
      v: body.v ?? 1,
    };
    scope = row.projectId ? "project" : "personal";
    project = row.projectId;
  }
  return {
    id: role.id,
    name: role.name,
    icon: role.icon,
    color: role.color || "violet",
    scope,
    project,
    v: role.v || 1,
    snapshot: {
      purpose: role.purpose,
      model: { ...role.model },
      rules: role.rules.map((r) => ({ text: r.text })),
      tools: [...role.tools],
      skills: [...role.skills],
      mode: role.mode,
      limit: role.limit,
      target: role.target,
    },
  };
}

/* Your connections and the model choice are checked here, not only in the dialog: a
   subscription you haven't connected, a model its source doesn't offer, or a plan whose
   company hasn't confirmed hosted use on Veltic Cloud are refused, never switched. In live
   mode a coding CLI (Claude Code, Codex, Grok Build) needs neither: you sign in to it inside
   the workspace, and the sandbox runs on your own Fly app or Docker. */
/* Returns the workspace's one compute-target reference (cleanup area). */
async function checkAccess(db: Executor, ctx: Ctx, input: StartAgentInput) {
  const spec = SOURCES[input.source];
  if (!spec) throw new VelticError("BAD_REQUEST", "Choose a model for this agent.");
  if (!spec.models.includes(input.model) || !MODELS.some((m) => m.id === input.model))
    throw new VelticError("BAD_REQUEST", "Choose an available model and a connected way to run it.");
  const ownCli = liveMode() && isCodingCli(input.source);
  await requireAgentModel(db, ctx, input.source, input.model);
  if (spec.kind === "tool" && !ownCli) {
    const [prefs] = await db
      .select({ prefs: userPrefs.prefs })
      .from(userPrefs)
      .where(and(eq(userPrefs.accountId, ctx.accountId), eq(userPrefs.userId, ctx.userId)));
    const connections = ((prefs?.prefs as { aiConnections?: Record<string, { status?: string }> })?.aiConnections ??
      {}) as Record<string, { status?: string }>;
    if (connections[input.source]?.status !== "connected")
      throw new VelticError("BAD_REQUEST", `Connect ${spec.name} first, or choose another model.`);
  }
  const [account] = await db
    .select({ name: accounts.name, settings: accounts.settings })
    .from(accounts)
    .where(eq(accounts.id, ctx.accountId));
  const settings = (account?.settings ?? {}) as Record<string, unknown>;
  const policy = modelPolicy.safeParse(settings.models);
  if (!modelAllowed(input.source, input.model, policy.success ? policy.data : OPEN_POLICY))
    throw new VelticError(
      "BAD_REQUEST",
      `${input.model} through ${spec.name} isn’t allowed in ${account?.name ?? "your organization"}. Choose another model.`,
    );
  await requireProjectModel(db, ctx, input.projectId, input.source, input.model);
  const compute = computePolicy.safeParse(settings.compute);
  if (compute.success && !compute.data.allowed.includes(input.target))
    throw new VelticError(
      "BAD_REQUEST",
      `${runName(input.target)} is turned off in ${account?.name ?? "your organization"}. Choose another place to run.`,
    );
  if (spec.hosted === false && input.target === "managed" && !ownCli)
    throw new VelticError(
      "BAD_REQUEST",
      `${spec.name} can’t run on ${builtInComputeName(process.env)} yet. ${liveMode() ? "Choose one of your paired devices." : "Choose Your cloud or Your machine."}`,
    );
  if (liveMode() && input.target === "cloud")
    throw new VelticError(
      "BAD_REQUEST",
      "Cloud connections are simulated and unavailable in live mode. Choose this server's sandboxes or a paired device.",
    );
  if (liveMode() && input.target === "machine" && !input.hostId)
    throw new VelticError("BAD_REQUEST", "Choose one of your Veltic Host devices to run on Your machine.");
  if (input.hostId) {
    if (input.target !== "machine") throw new VelticError("BAD_REQUEST", "Choose Your machine to run on a device.");
    const [host] = await db
      .select()
      .from(schema.hosts)
      .where(
        and(
          eq(schema.hosts.id, input.hostId),
          eq(schema.hosts.accountId, ctx.accountId),
          eq(schema.hosts.ownerUserId, ctx.userId),
          isNull(schema.hosts.revokedAt),
        ),
      );
    if (!host) throw notFound("Device");
    return { kind: "host" as const, id: input.hostId };
  }
  if (input.target === "managed") {
    if (input.targetId && input.targetId !== MANAGED_TARGET.id)
      throw new VelticError("BAD_REQUEST", "Choose where this agent runs again.");
    return MANAGED_TARGET;
  }
  const target = input.targetId
    ? await targetById(db, ctx.accountId, ctx.userId, input.targetId)
    : await earliestTarget(db, ctx.accountId, ctx.userId, input.target);
  if (input.targetId && (!target || target.kind !== input.target)) throw notFound("Target");
  if (!target)
    throw new VelticError(
      "BAD_REQUEST",
      `Connect ${input.target === "cloud" ? "Your cloud" : "Your machine"} before running an agent there.`,
    );
  return { kind: input.target, id: target.id };
}

/* Starts an agent: a private workspace in the starting state, with isolated copies of the
   selected repositories' published main. The engine prepares it, reads the repositories and
   proposes an approach (mockups-mvp/app.js createAgent). */
/* `waitFor` (automations area): the agent's schedule or trigger. The workspace is created
   stopped with no turn queued, so no model work or compute starts until its first run. */
export async function start(
  { db, ...ctx }: Ctx,
  input: StartAgentInput,
  { waitFor }: { waitFor?: string } = {},
): Promise<Workspace> {
  await requireAction(db, ctx, "agent.start", { projectId: input.projectId });
  const computeTarget = await checkAccess(db, { db, ...ctx }, input);
  const all = await projectRepos(db, ctx.accountId, input.projectId);
  const repos = input.repoIds.map((id) => all.find((r) => r.id === id));
  if (!repos.length || repos.some((r) => !r)) throw new VelticError("BAD_REQUEST", "Choose at least one repository.");
  const chosen = repos as RepoInfo[];
  if (chosen.some((repo) => repo.importPending))
    throw new VelticError(
      "IN_PROGRESS",
      "This repository is still importing. Wait for the import to finish, then start an agent.",
    );
  let taskId: string | null = null;
  if (input.taskId) {
    const [task] = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.id, input.taskId), eq(tasks.projectId, input.projectId), eq(tasks.accountId, ctx.accountId)));
    if (!task) throw notFound("Task");
    taskId = task.id;
  }
  let peer: Draft | null = null;
  if (input.collaboratorId) {
    const [row] = await db
      .select()
      .from(agentWorkspaces)
      .where(
        and(
          eq(agentWorkspaces.id, input.collaboratorId),
          eq(agentWorkspaces.accountId, ctx.accountId),
          eq(agentWorkspaces.ownerUserId, ctx.userId),
          eq(agentWorkspaces.projectId, input.projectId),
        ),
      )
      .for("update");
    if (!row) throw notFound("Agent");
    peer = new Draft(row);
  }
  const role = await roleSnapshot(db, { db, ...ctx }, input);
  const budget = await monthlyBudgetRoom(db, {
    accountId: ctx.accountId,
    projectId: input.projectId,
    ownerUserId: ctx.userId,
  });
  if (!budget.remaining) throw new VelticError("BAD_REQUEST", `Stopped at limit. ${budget.reason}`);
  if (!waitFor) await admitWorkspaceStart(db, { accountId: ctx.accountId, ownerUserId: ctx.userId }, true);
  /* integrations area: display metadata only. Live harnesses obtain fresh run
     capabilities from the broker factory when they launch. */
  const integrationMcpServers = await (async () => {
    const names: Record<string, string> = {
      linear: "Linear",
      slack: "Slack",
      jira: "Jira",
      notion: "Notion",
      teams: "Microsoft Teams",
    };
    const links = await db
      .select({ provider: schema.integrationAccountLinks.provider })
      .from(schema.integrationAccountLinks)
      .innerJoin(
        schema.integrationInstalls,
        and(
          eq(schema.integrationInstalls.id, schema.integrationAccountLinks.installId),
          eq(schema.integrationInstalls.accountId, ctx.accountId),
          eq(schema.integrationInstalls.projectId, input.projectId),
          eq(schema.integrationInstalls.status, "connected"),
        ),
      )
      .where(
        and(
          eq(schema.integrationAccountLinks.accountId, ctx.accountId),
          eq(schema.integrationAccountLinks.userId, ctx.userId),
        ),
      );
    const seen = new Set<string>();
    return links
      .filter((link) => names[link.provider] && !seen.has(link.provider) && seen.add(link.provider))
      .map((link) => ({
        name: `${names[link.provider]} (via Veltic)`,
        provider: link.provider,
        transport: "http" as const,
        url: `${(process.env.INTEGRATION_BROKER_ORIGIN ?? "https://veltic.example").replace(/\/$/, "")}/integrations/mcp/${link.provider}`,
      }));
  })();
  const [owner] = await db.select({ name: user.name }).from(user).where(eq(user.id, ctx.userId));
  const slug = `${slugify(input.name)}-${randomUUID().slice(0, 4)}`;
  /* A live agent's terminals are its own output plus the app processes it starts. */
  const live = liveMode();
  const { terminals, mobileTargets } = live
    ? { terminals: terminalsFor(chosen).terminals.filter((t) => t.id === "agent"), mobileTargets: [] }
    : terminalsFor(chosen);
  if (!live) await applyAppSetups(db, ctx, chosen, terminals);
  if (waitFor) for (const terminal of terminals) if (!terminal.nativeTarget) terminal.status = "stopped";
  const body: WorkspaceBody = {
    computeTarget,
    ...(input.hostId
      ? {
          hostName: (
            await db.select({ name: schema.hosts.name }).from(schema.hosts).where(eq(schema.hosts.id, input.hostId))
          )[0]!.name,
        }
      : {}),
    repos: chosen.map((r) => r.slug),
    branch: `${slugify(owner?.name ?? "me")}/${slug}`,
    collaborators: peer ? [peer.id] : [],
    progress: waitFor ? `Waiting for its first run · ${waitFor}` : "Preparing private workspace",
    usage: { model: 0, compute: 0, limit: input.limit },
    files: Object.fromEntries(chosen.map((r) => [r.slug, clone(r.files)])),
    fileOrder: Object.fromEntries(chosen.map((r) => [r.slug, Object.keys(r.files)])),
    baseSha: Object.fromEntries(chosen.map((r) => [r.slug, r.sha])),
    terminals,
    ...(mobileTargets.length ? { mobileTargets } : {}),
    aiAccess: { source: input.source, session: 1 },
    workMode: input.workMode,
    /* Live sandboxes cost real compute, so they stop after an idle hour unless you keep them. */
    idle: live ? IDLE_DEFAULT : "keep",
    ...(role ? { role } : {}),
    ...(integrationMcpServers.length ? { integrationMcpServers } : {}),
    seen: { [ctx.userId]: 1 },
    ...(live
      ? {
          engine: "live" as const,
          /* A coding CLI runs agents started with one; earlier ones keep Veltic's agent. */
          live: {
            turn: waitFor ? ("idle" as const) : ("pending" as const),
            steps: 0,
            ...(isCodingCli(input.source) ? { cli: {} } : {}),
          },
        }
      : waitFor
        ? {}
        : {
            firstPrompt: input.prompt,
            ...(input.workflow ? { workflow: input.workflow } : {}),
            pending: { step: "read" },
          }),
    generation: 0,
    changesShared: false,
  };
  const workspaceId = randomUUID();
  await compactWorkspaceFiles(db, { id: workspaceId, accountId: ctx.accountId, projectId: input.projectId }, body);
  const [row] = await db
    .insert(agentWorkspaces)
    .values({
      id: workspaceId,
      accountId: ctx.accountId,
      projectId: input.projectId,
      ownerUserId: ctx.userId,
      taskId,
      slug,
      name: input.name,
      status: waitFor ? "stopped" : "starting",
      model: input.model,
      body,
    })
    .returning();
  if (!row) throw new VelticError("NOT_FOUND", "Workspace not found");
  const d = new Draft({ ...row, revision: -1 });
  if (waitFor) d.event(`Waiting for its first run · ${waitFor}. No model work or compute starts until then.`, "system");
  else d.event(input.prompt, "user");
  if (peer) {
    d.event(
      `Connected to ${peer.name}. Task context and repository scope shared. Full terminal history stays in its own workspace.`,
      "handoff",
      { agent: peer.id },
    );
    if (!peer.body.collaborators.includes(d.id)) peer.body.collaborators.push(d.id);
    await peer.commit(db);
  }
  if (!live && !waitFor) d.schedule("boot", STEP_DELAY.boot);
  return d.commit(db);
}
