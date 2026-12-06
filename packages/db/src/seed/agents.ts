import { eq } from "drizzle-orm";
import type { Executor } from "../client.ts";
import * as s from "../schema/index.ts";
import mockup from "./mockup.json" with { type: "json" };
import type { World } from "./world.ts";

/* The agents area's shape for the mockups' seeded workspaces (mockups-mvp/data.js): ids
   instead of mockup slugs, the open question for attention lists, handoffs in their own
   table, and each workspace's base revisions. */
type Json = Record<string, unknown>;
interface Handoff extends Json {
  id: string;
  from: string;
  to: string;
  repos: string[];
  summary: string;
  status: "pending" | "accepted" | "cancelled";
}

export async function seedAgents(db: Executor, world: World) {
  const ids = world.workspaceIds;
  const id = (slug: unknown) => ids.get(String(slug)) ?? String(slug);
  const repoSha = new Map(mockup.seed.repositories.map((r) => [r.id, r.sha]));
  const repositories = await db
    .select({ slug: s.repositories.slug, files: s.repositories.files })
    .from(s.repositories)
    .where(eq(s.repositories.accountId, world.accountId));
  const instructions = new Map(
    repositories.map((repo) => [repo.slug, (repo.files as Record<string, string>)["AGENTS.md"]]),
  );
  for (const [slug, workspaceId] of ids) {
    const [row] = await db.select().from(s.agentWorkspaces).where(eq(s.agentWorkspaces.id, workspaceId));
    if (!row) continue;
    const {
      handoffs: _handoffs,
      shares: _shares,
      updated: _updated,
      ...body
    } = row.body as Json & {
      collaborators?: string[];
      seen?: Record<string, number>;
      repos?: string[];
    };
    const files = (body.files ?? {}) as Record<string, Record<string, string>>;
    for (const repo of body.repos ?? []) {
      const text = instructions.get(repo);
      if (text && !("AGENTS.md" in (files[repo] ?? {}))) files[repo] = { ...files[repo], "AGENTS.md": text };
    }
    const events = await db
      .select()
      .from(s.agentEvents)
      .where(eq(s.agentEvents.workspaceId, workspaceId))
      .orderBy(s.agentEvents.seq);
    for (const e of events) {
      const data = e.data as Json;
      if (data.agent)
        await db
          .update(s.agentEvents)
          .set({ data: { ...data, agent: id(data.agent) } })
          .where(eq(s.agentEvents.id, e.id));
    }
    const question = [...events].reverse().find((e) => e.kind === "question");
    await db
      .update(s.agentWorkspaces)
      .set({
        body: {
          ...body,
          files,
          collaborators: (body.collaborators ?? []).map(id),
          seen: Object.fromEntries(Object.entries(body.seen ?? {}).map(([u, n]) => [world.userId(u), n])),
          baseSha: Object.fromEntries((body.repos ?? []).map((r) => [r, repoSha.get(r) ?? ""])),
          aiAccess: (body.aiAccess as Json | undefined) ?? { source: "veltic", session: 1 },
          fileOrder: Object.fromEntries(Object.entries(files).map(([repo, content]) => [repo, Object.keys(content)])),
          workMode: "build",
          /* cleanup area: the one compute-target reference. */
          computeTarget: { kind: "managed", id: "managed" },
          idle: "keep",
          generation: 0,
          ...(slug === "email-signin" ? { responsibility: "Frontend and integration" } : {}),
          ...(slug === "auth-api" ? { responsibility: "Authentication API" } : {}),
          ...(question ? { question: question.text } : {}),
        },
      })
      .where(eq(s.agentWorkspaces.id, workspaceId));
  }
  for (const h of mockup.seed.handoffs as Handoff[]) {
    const from = ids.get(h.from);
    const to = ids.get(h.to);
    const [ws] = from ? await db.select().from(s.agentWorkspaces).where(eq(s.agentWorkspaces.id, from)) : [];
    if (!from || !to || !ws) continue;
    await db.insert(s.agentHandoffs).values({
      accountId: world.accountId,
      projectId: ws.projectId,
      ownerUserId: ws.ownerUserId,
      fromWorkspaceId: from,
      toWorkspaceId: to,
      summary: h.summary,
      repos: h.repos,
      status: h.status,
    });
  }
}
