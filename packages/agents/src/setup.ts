import { schema, type Executor } from "@veltic/db";
import { effectiveAppSetup } from "@veltic/gitsvc";
import type { Terminal } from "@veltic/shared";
import { and, eq, inArray } from "drizzle-orm";
import { Draft, forEngine, type RepoInfo } from "./store.ts";

/* Your private app setup (repos.appSetup, owned by the repositories area) decides each
   repository's web and API commands once you've set it up (mockups-mvp/environment.js
   envAppTerminals). New workspaces start with them; when setup checks pass, your running
   workspaces on that repository pick them up. */
const { agentWorkspaces, appSetups, repositories } = schema;
interface Setup {
  enabled?: boolean;
  web?: string;
  api?: string;
  database?: boolean;
}
const isWeb = (t: Terminal) => t.service === "web" || t.port === 3000;
const isApi = (t: Terminal) => t.service === "api" || t.port === 4000;

function setupTerminals(terminals: Terminal[], repo: string, setup: Setup, status: string) {
  const services = [
    { service: "web" as const, name: "Web", port: 3000, command: setup.web || "pnpm dev" },
    ...(setup.api ? [{ service: "api" as const, name: "API", port: 4000, command: setup.api }] : []),
  ];
  for (const service of services) {
    let terminal =
      terminals.find((t) => t.repo === repo && (service.service === "web" ? isWeb(t) : isApi(t))) ??
      (service.service === "api" ? terminals.find(isApi) : undefined);
    if (!terminal) {
      terminal = { id: `env-${service.service}-${repo}`, repo, status, lines: ["Waiting for app setup."], ...service };
      while (terminals.some((t) => t !== terminal && t.port === terminal!.port))
        terminal.port = (terminal.port ?? 3000) + 1;
      terminals.push(terminal);
    }
    terminal.command = service.command;
  }
}

/* The commands for a new workspace's repositories. */
export async function applyAppSetups(
  db: Executor,
  owner: { accountId: string; userId: string },
  repos: RepoInfo[],
  terminals: Terminal[],
) {
  if (!repos.length) return;
  if (process.env.MODEL_MODE === "live") {
    for (const repo of repos) {
      const setup = await effectiveAppSetup(db, owner, repo.id);
      terminals.splice(0, terminals.length, ...terminals.filter((t) => t.repo !== repo.slug || !t.service));
      for (const [i, process] of setup.processes.entries())
        terminals.push({
          id: `app-${repo.slug}-${process.name}`,
          repo: repo.slug,
          name: process.name,
          command: process.command,
          port: process.port,
          service: i === 0 ? "web" : "api",
          status: "stopped",
          lines: ["Configured app process. Starts with the workspace."],
        });
    }
    return;
  }
  const rows = await db
    .select()
    .from(appSetups)
    .where(
      and(
        eq(appSetups.accountId, owner.accountId),
        eq(appSetups.ownerUserId, owner.userId),
        inArray(
          appSetups.repositoryId,
          repos.map((r) => r.id),
        ),
      ),
    );
  for (const row of rows) {
    const repo = repos.find((r) => r.id === row.repositoryId);
    const setup = row.body as Setup;
    if (repo && setup.enabled) setupTerminals(terminals, repo.slug, setup, "starting");
  }
}

/* After setup checks pass for a repository, the owner's running workspaces on it use the
   configured services, with sample app data when a demo database was prepared. The
   repositories area's setup-check job calls this. */
export async function applyAppSetup(
  db: Executor,
  owner: { accountId: string; ownerUserId: string; repositoryId: string },
) {
  const [row] = await db
    .select({ setup: appSetups, slug: repositories.slug, projectId: repositories.projectId })
    .from(appSetups)
    .innerJoin(repositories, eq(repositories.id, appSetups.repositoryId))
    .where(
      and(
        eq(appSetups.accountId, owner.accountId),
        eq(appSetups.ownerUserId, owner.ownerUserId),
        eq(appSetups.repositoryId, owner.repositoryId),
      ),
    );
  if (!row || row.setup.stage !== "ready") return 0;
  const setup = row.setup.body as Setup;
  const candidates = await db
    .select({ id: agentWorkspaces.id, body: agentWorkspaces.body, status: agentWorkspaces.status })
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.accountId, owner.accountId),
        eq(agentWorkspaces.ownerUserId, owner.ownerUserId),
        eq(agentWorkspaces.projectId, row.projectId),
      ),
    );
  let updated = 0;
  for (const c of candidates) {
    if (c.status === "stopped" || !((c.body as { repos?: string[] }).repos ?? []).includes(row.slug)) continue;
    const d: Draft | null = await forEngine(db, owner.accountId, c.id);
    if (!d) continue;
    setupTerminals(d.body.terminals, row.slug, setup, "running");
    for (const t of d.body.terminals.filter((x) => x.repo === row.slug && (isWeb(x) || isApi(x)))) {
      t.status = "running";
      t.lines.push(`✓ App setup passed. ${t.name} ready on port ${t.port}.`);
    }
    if (setup.database && !d.body.appData?.records?.length)
      d.body.appData = {
        ...d.body.appData,
        records: [
          { name: "Demo customer", email: "customer@example.com" },
          { name: "Sample event", email: "events@example.com" },
          { name: "Demo report", email: "reports@example.com" },
        ],
      };
    d.event("App setup passed. Configured services are running with sample app data.", "system");
    await d.commit(db, { bump: false });
    updated++;
  }
  return updated;
}
