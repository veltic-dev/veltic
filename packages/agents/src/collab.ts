import { schema, type Executor } from "@veltic/db";
import { noteFile, notFound, VelticError, type Handoff } from "@veltic/shared";
import { and, eq, inArray, or } from "drizzle-orm";
import { checkpoint } from "./engine.ts";
import { forEngine, own, projectRepos, type Ctx, type Draft } from "./store.ts";
import { fileMetadata, workingFileContent } from "./file-store.ts";

/* Cooperation between one owner's agents in one project: connections with a stated
   responsibility, and explicit handoffs of a note, repository scope and optionally selected
   files, which the recipient reviews before applying (invariant 5; workspace.js). */
const { agentWorkspaces, agentHandoffs } = schema;
type HandoffRow = typeof agentHandoffs.$inferSelect;
type Patch = Handoff["patches"][number];

const toHandoff = (h: HandoffRow): Handoff => ({
  id: h.id,
  fromWorkspaceId: h.fromWorkspaceId,
  toWorkspaceId: h.toWorkspaceId,
  summary: h.summary,
  repos: h.repos,
  patches: h.patches as Patch[],
  status: h.status,
  applied: h.applied,
  createdAt: h.createdAt.toISOString(),
});

/* Another of the caller's workspaces in the same project, locked. */
async function peerOf(db: Executor, ctx: Ctx, d: Draft, peerId: string) {
  const [row] = await db
    .select({ id: agentWorkspaces.id })
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.id, peerId),
        eq(agentWorkspaces.accountId, ctx.accountId),
        eq(agentWorkspaces.ownerUserId, ctx.userId),
        eq(agentWorkspaces.projectId, d.row.projectId),
      ),
    );
  if (!row || row.id === d.id) throw notFound("Agent");
  const peer = await forEngine(db, ctx.accountId, row.id);
  if (!peer) throw notFound("Agent");
  return peer;
}

export async function handoffs({ db, ...ctx }: Ctx, input: { workspaceId: string }): Promise<Handoff[]> {
  const d = await own(db, ctx, input.workspaceId);
  const rows = await db
    .select()
    .from(agentHandoffs)
    .where(
      and(
        eq(agentHandoffs.accountId, ctx.accountId),
        eq(agentHandoffs.ownerUserId, ctx.userId),
        or(eq(agentHandoffs.fromWorkspaceId, d.id), eq(agentHandoffs.toWorkspaceId, d.id)),
      ),
    )
    .orderBy(agentHandoffs.createdAt);
  return rows.map(toHandoff);
}

export async function connect(
  { db, ...ctx }: Ctx,
  input: { workspaceId: string; peerId: string; responsibility: string },
) {
  const d = await own(db, ctx, input.workspaceId);
  const peer = await peerOf(db, { db, ...ctx }, d, input.peerId);
  if (!d.body.collaborators.includes(peer.id)) d.body.collaborators.push(peer.id);
  if (!peer.body.collaborators.includes(d.id)) peer.body.collaborators.push(d.id);
  peer.body.responsibility = input.responsibility;
  await peer.commit(db);
  return d.commit(db);
}

/* Disconnecting cancels pending handoffs between the two agents. */
export async function disconnect({ db, ...ctx }: Ctx, input: { workspaceId: string; peerId: string }) {
  const d = await own(db, ctx, input.workspaceId);
  const peer = await peerOf(db, { db, ...ctx }, d, input.peerId);
  d.body.collaborators = d.body.collaborators.filter((c) => c !== peer.id);
  peer.body.collaborators = peer.body.collaborators.filter((c) => c !== d.id);
  await db
    .update(agentHandoffs)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(
      and(
        eq(agentHandoffs.status, "pending"),
        inArray(agentHandoffs.fromWorkspaceId, [d.id, peer.id]),
        inArray(agentHandoffs.toWorkspaceId, [d.id, peer.id]),
      ),
    );
  await peer.commit(db);
  return d.commit(db);
}

export async function sendHandoff(
  { db, ...ctx }: Ctx,
  input: { workspaceId: string; peerId: string; summary: string; repos: string[]; patches: string[] },
): Promise<Handoff> {
  const d = await own(db, ctx, input.workspaceId);
  const peer = await peerOf(db, { db, ...ctx }, d, input.peerId);
  if (!d.body.collaborators.includes(peer.id)) throw new VelticError("BAD_REQUEST", "Connect this agent first.");
  const repos = input.repos.filter((r) => d.body.repos.includes(r) && peer.body.repos.includes(r));
  const main = await projectRepos(db, ctx.accountId, d.row.projectId, repos);
  const patches: Patch[] = [];
  for (const key of input.patches) {
    const [repo, ...rest] = key.split(":");
    const file = rest.join(":");
    if (!repo || !repos.includes(repo)) continue;
    const content = await workingFileContent(db, d.row, d.body, repo, file);
    const repoMain = main.find((r) => r.slug === repo);
    const base = repoMain?.files[file] ?? "";
    if (content === null || content === base) continue;
    patches.push({ repo, file, base, content, baseSha: d.body.baseSha?.[repo] ?? repoMain?.sha ?? "" });
  }
  const [row] = await db
    .insert(agentHandoffs)
    .values({
      accountId: ctx.accountId,
      projectId: d.row.projectId,
      ownerUserId: ctx.userId,
      fromWorkspaceId: d.id,
      toWorkspaceId: peer.id,
      summary: input.summary,
      repos,
      patches,
    })
    .returning();
  if (!row) throw notFound("Handoff");
  d.event(`Handoff sent to ${peer.name}: ${input.summary}`, "handoff", { handoffId: row.id, agent: peer.id });
  peer.event(`Handoff received from ${d.name}: ${input.summary}`, "handoff", { handoffId: row.id, agent: d.id });
  await peer.commit(db);
  await d.commit(db);
  return toHandoff(row);
}

/* Accepts a handoff. A note is acknowledged; selected files apply one by one as you
   resolve them, and are refused if your files or project main moved while you reviewed. */
export async function acceptHandoff(
  { db, ...ctx }: Ctx,
  input: { workspaceId: string; handoffId: string; resolutions: Array<"keep" | "incoming">; seen: string[] },
): Promise<Handoff> {
  const d = await own(db, ctx, input.workspaceId);
  const [h] = await db
    .select()
    .from(agentHandoffs)
    .where(
      and(
        eq(agentHandoffs.id, input.handoffId),
        eq(agentHandoffs.accountId, ctx.accountId),
        eq(agentHandoffs.ownerUserId, ctx.userId),
        eq(agentHandoffs.toWorkspaceId, d.id),
      ),
    )
    .for("update");
  if (!h) throw notFound("Handoff");
  if (h.status !== "pending") throw new VelticError("BAD_REQUEST", "This handoff was already accepted or cancelled.");
  if (!d.body.collaborators.includes(h.fromWorkspaceId))
    throw new VelticError("BAD_REQUEST", "Connect this agent again to accept its handoff.");
  const sender = await peerOf(db, { db, ...ctx }, d, h.fromWorkspaceId);
  const patches = h.patches as Patch[];
  let applied = 0;
  if (patches.length) {
    const current = await Promise.all(
      patches.map(async (p) => (await workingFileContent(db, d.row, d.body, p.repo, p.file)) ?? ""),
    );
    if (
      patches.some((p, i) =>
        input.seen[i]?.startsWith("file-hash:")
          ? `file-hash:${fileMetadata(current[i] ?? "", p.file).hash}` !== input.seen[i]
          : current[i] !== input.seen[i],
      )
    )
      throw new VelticError("STALE_REVISION", "Files changed while you reviewed. Check the updated comparison.");
    if (input.resolutions.length !== patches.length)
      throw new VelticError("BAD_REQUEST", "Choose how to resolve each file.");
    checkpoint(d, "Before accepting handoff");
    patches.forEach((p, i) => {
      if (input.resolutions[i] !== "incoming") return;
      (d.body.files[p.repo] ??= {})[p.file] = p.content;
      noteFile(d.body, p.repo, p.file);
      applied++;
    });
    d.body.progress = `Applied ${applied} selected file${applied === 1 ? "" : "s"} from ${sender.name}`;
  } else d.body.progress = `Working on the handoff from ${sender.name}`;
  const [saved] = await db
    .update(agentHandoffs)
    .set({ status: "accepted", applied: patches.length ? applied : null, updatedAt: new Date() })
    .where(eq(agentHandoffs.id, h.id))
    .returning();
  d.event(`Accepted handoff: ${h.summary}`, "handoff", { handoffId: h.id, agent: sender.id });
  sender.event(`${d.name} accepted your handoff.`, "handoff", { handoffId: h.id, agent: d.id });
  await sender.commit(db);
  await d.commit(db);
  return toHandoff(saved!);
}
