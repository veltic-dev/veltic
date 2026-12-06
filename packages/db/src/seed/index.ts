// Desks
import { installDeskData } from "../desk-install.ts";
import { initializePublished } from "../../../gitsvc/src/storage.ts";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { createDb, type Executor } from "../client.ts";
import * as s from "../schema/index.ts";
import { seedAgents } from "./agents.ts";
import { seedBoard } from "./board.ts";
import { seedLauncher } from "./launcher.ts";
import mockup from "./mockup.json" with { type: "json" };
import { seedRepos } from "./repos.ts";
import { seedSettings } from "./settings.ts";
// Product loop
import { seedProduct } from "./product.ts";
import type { World } from "./world.ts";

/* The mockups' demo world (mockups-mvp/data.js, exported to mockup.json), plus Olga in a
   separate company so isolation between accounts is tested too. Dev passwords only. */
export const SEED_PASSWORD = "veltic-dev-password";
export const SEED_USERS = {
  pawel: { id: "user_pawel", name: "Pawel", email: "pawel@example.com" },
  sarah: { id: "user_sarah", name: "Sarah", email: "sarah@example.com" },
  viewer: { id: "user_viewer", name: "Vera", email: "viewer@example.com" },
  guest: { id: "user_guest", name: "Gabe", email: "guest@example.com" },
  olga: { id: "user_olga", name: "Olga", email: "olga@example.com" },
} as const;
const userId = (mockupId: string) => SEED_USERS[mockupId as "pawel" | "sarah"].id;

type Json = Record<string, unknown>;
interface MockupAgent extends Json {
  id: string;
  owner: string;
  project: string;
  name: string;
  model: string;
  task?: string;
  status: string;
  events: Array<{ kind: string; text: string } & Json>;
}

export async function seed(db: Executor) {
  const password = await hashPassword(SEED_PASSWORD);
  for (const u of Object.values(SEED_USERS)) {
    await db.insert(s.user).values({ ...u, emailVerified: true });
    await db
      .insert(s.authAccount)
      .values({ id: `cred_${u.id}`, accountId: u.id, providerId: "credential", userId: u.id, password });
  }

  const [larkspur] = await db
    .insert(s.accounts)
    .values({ name: "Larkspur", slug: "larkspur", ownerUserId: SEED_USERS.pawel.id })
    .returning();
  const [orbitCo] = await db
    .insert(s.accounts)
    .values({ name: "Orbit Co", slug: "orbit-co", ownerUserId: SEED_USERS.olga.id })
    .returning();
  if (!larkspur || !orbitCo) throw new Error("Seed accounts were not created");
  const accountId = larkspur.id;
  await db.insert(s.accountMembers).values([
    { accountId, userId: SEED_USERS.pawel.id, role: "owner" },
    { accountId, userId: SEED_USERS.sarah.id, role: "member" },
    { accountId, userId: SEED_USERS.viewer.id, role: "viewer" },
    { accountId, userId: SEED_USERS.guest.id, role: "viewer", guest: true },
    { accountId: orbitCo.id, userId: SEED_USERS.olga.id, role: "owner" },
  ]);
  const connections = mockup.seed.aiConnections as Record<string, Json>;
  await db
    .insert(s.userPrefs)
    .values(
      (["pawel", "sarah"] as const).map((u) => ({
        accountId,
        userId: userId(u),
        prefs: { aiConnections: connections[u] ?? {} },
      })),
    );

  const projectIds = new Map<string, string>();
  for (const p of mockup.projects) {
    const key = mockup.seed.tasks.find((t) => t.project === p.id)?.id.split("-")[0] ?? p.id.slice(0, 3).toUpperCase();
    const { id: slug, name, description, mark, color, members, ...rest } = p as typeof p & Json;
    const [row] = await db
      .insert(s.projects)
      .values({
        accountId,
        slug,
        key,
        name,
        description,
        mark,
        color,
        stage: rest.stage === "explore" ? "explore" : "build",
        settings: rest,
      })
      .returning();
    if (!row) throw new Error(`Project ${slug} was not created`);
    projectIds.set(slug, row.id);
    await db.insert(s.projectMembers).values(
      (members as string[]).map((m) => ({
        accountId,
        projectId: row.id,
        userId: userId(m),
        role: m === "pawel" ? ("admin" as const) : ("member" as const),
      })),
    );
  }
  const project = (slug: string) =>
    projectIds.get(slug) ??
    (() => {
      throw new Error(`Unknown project ${slug}`);
    })();

  await db.insert(s.projectMembers).values([
    { accountId, projectId: project("lumen"), userId: SEED_USERS.viewer.id, role: "viewer" },
    { accountId, projectId: project("lumen"), userId: SEED_USERS.guest.id, role: "guest" },
  ]);
  const [team] = await db.insert(s.teams).values({ accountId, name: "Builders", settings: {} }).returning();
  await db.insert(s.teamMembers).values([
    { accountId, teamId: team!.id, userId: SEED_USERS.pawel.id },
    { accountId, teamId: team!.id, userId: SEED_USERS.sarah.id },
  ]);
  await db.insert(s.teamProjects).values({ accountId, teamId: team!.id, projectId: project("lumen"), role: "member" });

  const repoIds = new Map<string, string>();
  for (const r of mockup.seed.repositories) {
    const { id: slug, project: p, name, stack, description, branch, sha, github, sync, ahead, files } = r;
    const [row] = await db
      .insert(s.repositories)
      .values({
        accountId,
        projectId: project(p),
        slug,
        name,
        stack,
        description,
        branch,
        sha,
        github: github ?? null,
        sync,
        ahead: ahead ?? 0,
        files,
      })
      .returning();
    if (row) repoIds.set(slug, row.id);
  }

  const taskIds = new Map<string, string>();
  for (const [position, t] of mockup.seed.tasks.entries()) {
    const [row] = await db
      .insert(s.tasks)
      .values({
        accountId,
        projectId: project(t.project),
        key: t.id,
        title: t.title,
        description: t.description ?? "",
        status: t.status as "todo" | "doing" | "review" | "done",
        priority: t.priority ?? "normal",
        assigneeUserId: t.assignee ? userId(t.assignee) : null,
        repos: t.repos,
        position,
      })
      .returning();
    if (row) taskIds.set(t.id, row.id);
  }

  for (const share of mockup.seed.sharedChanges as Array<
    Json & { id: string; project: string; task: string; author: string; status: string }
  >) {
    const { id: _id, project: p, task, author, status, ...body } = share;
    await db
      .insert(s.sharedChanges)
      .values({
        accountId,
        projectId: project(p),
        taskId: taskIds.get(task)!,
        authorUserId: userId(author),
        status,
        body,
      });
  }

  const workspaceIds = new Map<string, string>();
  const handoffs = mockup.seed.handoffs as Array<Json & { from: string }>;
  for (const agent of mockup.seed.agents as MockupAgent[]) {
    const { id: slug, owner, project: p, name, model, task, status, events, ...body } = agent;
    const [row] = await db
      .insert(s.agentWorkspaces)
      .values({
        accountId,
        projectId: project(p),
        ownerUserId: userId(owner),
        taskId: task ? (taskIds.get(task) ?? null) : null,
        slug,
        name,
        status,
        model,
        body: { ...body, handoffs: handoffs.filter((h) => h.from === slug) },
      })
      .returning();
    if (!row) throw new Error(`Workspace ${slug} was not created`);
    workspaceIds.set(slug, row.id);
    await db
      .insert(s.agentEvents)
      .values(
        events.map(({ kind, text, ...data }, i) => ({
          accountId,
          workspaceId: row.id,
          ownerUserId: userId(owner),
          seq: i + 1,
          kind,
          text,
          data,
        })),
      );
  }

  await seedForeignAccount(db, orbitCo.id);

  /* Each area adds its own demo data in its own file. */
  const world: World = {
    accountId,
    foreignAccountId: orbitCo.id,
    userId,
    project,
    projectIds,
    repoIds,
    taskIds,
    workspaceIds,
  };
  await seedLauncher(db, world);
  await seedRepos(db, world);
  await seedBoard(db, world);
  await seedAgents(db, world);
  await seedSettings(db, world);
  // Product loop
  await seedProduct(db, world);
  // Desks
  await installDeskData(db);
  // Hosted Git: seed uses the database-independent storage layer.
  for (const row of await db.select().from(s.repositories)) {
    const disk = await initializePublished(row);
    await db.update(s.repositories).set({ sha: disk.sha, files: disk.files,
      settings: { ...(row.settings as Record<string, unknown>), gitAliases: disk.aliases }
    }).where(eq(s.repositories.id, row.id));
  }
}

async function seedForeignAccount(db: Executor, accountId: string) {
  const [orbit] = await db
    .insert(s.projects)
    .values({
      accountId,
      slug: "orbit",
      key: "ORB",
      name: "Orbit",
      description: "Another company's project",
      mark: "O",
      color: "sky",
    })
    .returning();
  if (!orbit) throw new Error("Orbit was not created");
  await db.insert(s.projectMembers).values({ accountId, projectId: orbit.id, userId: SEED_USERS.olga.id, role: "admin" });
  await db
    .insert(s.tasks)
    .values({
      accountId,
      projectId: orbit.id,
      key: "ORB-1",
      title: "Orbit's private task",
      assigneeUserId: SEED_USERS.olga.id,
    });
  const [ws] = await db
    .insert(s.agentWorkspaces)
    .values({
      accountId,
      projectId: orbit.id,
      ownerUserId: SEED_USERS.olga.id,
      slug: "orbit-agent",
      name: "Orbit agent",
      status: "running",
      model: "GPT-6 Astra",
    })
    .returning();
  if (ws)
    await db
      .insert(s.agentEvents)
      .values({
        accountId,
        workspaceId: ws.id,
        ownerUserId: SEED_USERS.olga.id,
        seq: 1,
        kind: "agent",
        text: "Working on Orbit.",
      });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { db, pool } = createDb();
  const [existing] = await db.select({ id: s.user.id }).from(s.user).where(eq(s.user.id, SEED_USERS.pawel.id));
  if (existing) {
    console.warn("Already seeded. Run `pnpm db:reset` for a fresh copy.");
  } else {
    await db.transaction((tx) => seed(tx));
    console.warn(
      "Seeded the mockups' demo world: pawel@example.com and sarah@example.com (password: veltic-dev-password), plus olga@example.com in another account.",
    );
  }
  await pool.end();
}
