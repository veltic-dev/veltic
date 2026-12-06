import { effectiveProjectMembers, projectAccessCondition, requireAction, schema, type Executor } from "@veltic/db";
import {
  notFound,
  VelticError,
  type AppData,
  type AuthContext,
  type PreviewGrant,
  type PreviewReport,
  type Terminal,
  type WorkspaceBody,
} from "@veltic/shared";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { startPlan } from "./engine.ts";
import { WAKE_WARMUP_MS, wakeState, type WakeOutcome } from "./preview-wake.ts";
import { featureName } from "./scenarios.ts";
import { clone, forEngine, own, type Ctx, type Draft } from "./store.ts";

/* App previews and app links (invariant 11; workspace.js shareAppDialog, preview.js). A
   live link follows the working app; a pinned tester version keeps its own snapshot and
   copied app data. Only a hash of a link's token is stored; the owner's link is derived
   again from the grant id with a server secret. The API's /preview-app path only bounces
   a signed-in viewer to the workspace's own preview origin with a ticket (cleanup area).
   There, a scripted (mock) workspace's link serves Veltic's sample app, and a live
   workspace's link reaches its real running frontend through the preview server
   (liveShareTarget). Kept tester versions need separate hosting, which live workspaces
   do not have yet, so they stay a scripted-workspace feature. */
const { previewGrants, agentWorkspaces, projects } = schema;
type GrantRow = typeof previewGrants.$inferSelect;

const secret = () =>
  process.env.PREVIEW_LINK_SECRET ?? process.env.BETTER_AUTH_SECRET ?? "veltic-local-preview-secret-not-for-production";
export const linkToken = (grantId: string) =>
  createHmac("sha256", secret()).update(grantId).digest("base64url").slice(0, 32);
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
export const linkPath = (grantId: string) => `/preview-app/s/${linkToken(grantId)}`;

/* cleanup area: which workspace a link token belongs to, for the API bounce that sends
   the viewer to that workspace's preview origin. Revocation and expiry are still
   enforced by previewState on every check, so a stale token only reaches a denial. */
export async function shareWorkspace(db: Executor, token: string) {
  const [row] = await db
    .select({ workspaceId: previewGrants.workspaceId })
    .from(previewGrants)
    .where(eq(previewGrants.tokenHash, tokenHash(token)));
  return row?.workspaceId ?? null;
}

const toGrant = (g: GrantRow): PreviewGrant => ({
  id: g.id,
  workspaceId: g.workspaceId,
  audience: g.audience,
  mode: g.mode,
  service: g.service,
  services: g.services,
  snapshot: (g.snapshot as Record<string, unknown> | null) ?? null,
  link: linkPath(g.id),
  expiresAt: g.expiresAt.toISOString(),
  revokedAt: g.revokedAt?.toISOString() ?? null,
  keepAlive: g.keepAlive,
  wakeOnVisit: g.wakeOnVisit,
  lastOpenedAt: g.lastOpenedAt?.toISOString() ?? null,
  createdAt: g.createdAt.toISOString(),
});

export const isFrontend = (t: Terminal) => t.service === "web" || t.port === 3000;
export const frontendOf = (body: WorkspaceBody) => body.terminals.find(isFrontend);
export const appServices = (body: WorkspaceBody) => {
  const web = frontendOf(body);
  return web ? [web, ...body.terminals.filter((t) => t.service === "api" || t.port === 4000)] : [];
};
const shownProduct = (body: WorkspaceBody) => {
  const p = body.product;
  return p && ["plan", "building"].includes(p.phase) ? p.previewBefore : p;
};
function pinnedSnapshot(d: Draft) {
  const product = shownProduct(d.body);
  return {
    revision: product?.revision ?? 1,
    createdAt: Date.now(),
    product: product
      ? { scenario: product.scenario, phase: product.phase, revision: product.revision, choice: product.choice }
      : null,
    services: appServices(d.body).map((t) => ({
      id: t.id,
      name: t.name,
      port: t.port,
      service: t.service,
      status: "running",
    })),
    appData: clone(d.body.appData ?? { records: [], filters: {} }),
  };
}

export async function grants({ db, ...ctx }: Ctx, input: { workspaceId: string }): Promise<PreviewGrant[]> {
  const d = await own(db, ctx, input.workspaceId);
  const rows = await db
    .select()
    .from(previewGrants)
    .where(and(eq(previewGrants.workspaceId, d.id), eq(previewGrants.ownerUserId, ctx.userId)))
    .orderBy(previewGrants.createdAt);
  return rows.map(toGrant);
}

/* A live link's grant pins the port its frontend declared when it was shared, so the link
   never follows the app to another port (invariant 11). */
type LivePin = { port: number | null };
const pinnedPort = (g: Pick<GrantRow, "mode" | "snapshot">) => {
  const port = g.mode === "live" ? (g.snapshot as Partial<LivePin> | null)?.port : undefined;
  return typeof port === "number" && Number.isInteger(port) ? port : null;
};

/* Creates an app link. Refused while a declared service is offline; one active link per
   frontend, so retrying returns the existing one. A live link whose frontend has since
   moved to another port is revoked and replaced, so the new port needs this new share.
   Visits keep the app running unless the owner says otherwise. Waking on a visit defaults
   on only for project links: an anonymous request starting billable compute is a cost the
   owner of a public link turns on deliberately. */
export async function share(
  { db, ...ctx }: Ctx,
  input: {
    workspaceId: string;
    audience: "project" | "public";
    hours: number;
    mode: "live" | "pinned";
    keepAlive?: boolean | undefined;
    wakeOnVisit?: boolean | undefined;
  },
): Promise<PreviewGrant> {
  const d = await own(db, ctx, input.workspaceId);
  const web = frontendOf(d.body);
  const services = appServices(d.body);
  if (!web) throw new VelticError("BAD_REQUEST", "This workspace has no web app to share.");
  if (input.mode === "pinned" && d.body.engine === "live") throw new VelticError("BAD_REQUEST", NO_TESTER_HOSTING);
  if (d.status === "starting" || d.status === "stopped" || services.some((t) => t.status !== "running"))
    throw new VelticError("BAD_REQUEST", "Start the stopped app services in Terminals before sharing.");
  const [existing] = await db
    .select()
    .from(previewGrants)
    .where(
      and(
        eq(previewGrants.workspaceId, d.id),
        eq(previewGrants.service, web.id),
        isNull(previewGrants.revokedAt),
        gt(previewGrants.expiresAt, new Date()),
      ),
    );
  const moved = existing?.mode === "live" && pinnedPort(existing) !== (web.port ?? null);
  if (existing && !moved) return toGrant(existing);
  if (existing) await db.update(previewGrants).set({ revokedAt: new Date() }).where(eq(previewGrants.id, existing.id));
  const id = randomUUID();
  const [row] = await db
    .insert(previewGrants)
    .values({
      id,
      accountId: ctx.accountId,
      projectId: d.row.projectId,
      workspaceId: d.id,
      ownerUserId: ctx.userId,
      tokenHash: tokenHash(linkToken(id)),
      audience: input.audience,
      mode: input.mode,
      service: web.id,
      services: services.map((t) => t.id),
      snapshot: input.mode === "pinned" ? pinnedSnapshot(d) : ({ port: web.port ?? null } satisfies LivePin),
      keepAlive: input.keepAlive ?? true,
      wakeOnVisit: input.wakeOnVisit ?? input.audience === "project",
      expiresAt: new Date(Date.now() + input.hours * 3_600_000),
    })
    .returning();
  if (!row) throw notFound("App link");
  return toGrant(row);
}

async function ownGrant(db: Executor, ctx: AuthContext, grantId: string) {
  const [row] = await db
    .select({ grant: previewGrants })
    .from(previewGrants)
    .where(
      and(
        eq(previewGrants.id, grantId),
        eq(previewGrants.accountId, ctx.accountId),
        eq(previewGrants.ownerUserId, ctx.userId),
        projectAccessCondition(ctx, previewGrants.projectId),
      ),
    )
    .for("update", { of: previewGrants });
  if (!row) throw notFound("App link");
  return row.grant;
}

export async function revoke({ db, ...ctx }: Ctx, input: { grantId: string }): Promise<PreviewGrant> {
  const g = await ownGrant(db, ctx, input.grantId);
  if (g.revokedAt) return toGrant(g);
  const [row] = await db
    .update(previewGrants)
    .set({ revokedAt: new Date() })
    .where(eq(previewGrants.id, g.id))
    .returning();
  return toGrant(row!);
}

/* The owner's two choices for a live link: whether visits count as use for the idle policy,
   and whether opening the link starts compute an idle stop turned off. Both are absolute
   values, so a retried request has the same effect. */
export async function setLinkOptions(
  { db, ...ctx }: Ctx,
  input: { grantId: string; keepAlive?: boolean | undefined; wakeOnVisit?: boolean | undefined },
): Promise<PreviewGrant> {
  const g = await ownGrant(db, ctx, input.grantId);
  if (g.revokedAt || g.expiresAt <= new Date())
    throw new VelticError("BAD_REQUEST", "This app link is no longer active.");
  if (g.mode !== "live") throw new VelticError("BAD_REQUEST", "Only live app links keep an app running.");
  const [row] = await db
    .update(previewGrants)
    .set({
      ...(input.keepAlive === undefined ? {} : { keepAlive: input.keepAlive }),
      ...(input.wakeOnVisit === undefined ? {} : { wakeOnVisit: input.wakeOnVisit }),
    })
    .where(eq(previewGrants.id, g.id))
    .returning();
  return toGrant(row!);
}

/* Publishes the current version to testers: a frozen app with its own copy of app data,
   which stays up when the workspace stops. Updating replaces the copy. */
export async function pin({ db, ...ctx }: Ctx, input: { grantId: string }): Promise<PreviewGrant> {
  const g = await ownGrant(db, ctx, input.grantId);
  if (g.revokedAt || g.expiresAt <= new Date())
    throw new VelticError("BAD_REQUEST", "This app link is no longer active.");
  const d = await own(db, ctx, g.workspaceId);
  if (d.body.engine === "live") throw new VelticError("BAD_REQUEST", NO_TESTER_HOSTING);
  if (d.status === "starting" || appServices(d.body).some((t) => t.status !== "running"))
    throw new VelticError("BAD_REQUEST", "Start the stopped app services in Terminals before publishing a version.");
  const [row] = await db
    .update(previewGrants)
    .set({ mode: "pinned", snapshot: pinnedSnapshot(d) })
    .where(eq(previewGrants.id, g.id))
    .returning();
  return toGrant(row!);
}

/* ---------- Live app links ---------- */

const NO_TESTER_HOSTING =
  "Kept tester versions need separate hosting, which live workspaces don't have yet. Share the live app instead.";

/* A live link's pass on the workspace's preview origin, held in its own cookie there. It
   names the grant, and for a project link the signed-in member and session it was opened
   with. It is only a pointer: liveShareTarget rechecks the grant on every request. */
export interface SharePass {
  g: string;
  w: string;
  u?: string;
  s?: string;
  e: number;
}
const signPass = (key: string, payload: string) =>
  createHmac("sha256", key).update(`preview-share:${payload}`).digest("base64url");
export function issueSharePass(key: string, pass: SharePass) {
  const payload = Buffer.from(JSON.stringify(pass)).toString("base64url");
  return `${payload}.${signPass(key, payload)}`;
}
export function readSharePass(key: string, token: string | undefined | null): SharePass | null {
  const [payload, mac] = String(token ?? "").split(".");
  if (!payload || !mac) return null;
  const want = Buffer.from(signPass(key, payload));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const pass = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as SharePass;
    return typeof pass.g === "string" && typeof pass.w === "string" && pass.e > Date.now() ? pass : null;
  } catch {
    return null;
  }
}

export type ShareTarget =
  | {
      ok: true;
      grantId: string;
      workspaceId: string;
      audience: "project" | "public";
      port: number;
      expiresAt: Date;
      /* When a visit last started this workspace, while that start may still be warming up. */
      wokenAt: number | null;
    }
  | {
      ok: false;
      status: 404 | 503;
      error: string;
      detail: string;
      /* Only for a valid link whose app is offline: whether it is starting, could start on this
         visit (wakeable, if the link allows it) or can't start right now. */
      visit?: {
        grantId: string;
        workspaceId: string;
        audience: "project" | "public";
        expiresAt: Date;
        wakeOnVisit: boolean;
        state: WakeOutcome | "wakeable";
      };
    };
const SHARE_PRIVATE = {
  ok: false,
  status: 404,
  error: "This preview is private",
  detail: "Ask its owner for an active app link with access for you.",
} as const;
const SHARE_NOT_HOSTED = {
  ok: false,
  status: 404,
  error: "This tester version is not available",
  detail: "Kept tester versions are not hosted for live workspaces. Ask the owner for a live app link.",
} as const;
const SHARE_MOVED = {
  ok: false,
  status: 404,
  error: "This app link has ended",
  detail: "The app moved to another port since it was shared. Ask its owner to share it again.",
} as const;
const SHARE_OFFLINE = {
  ok: false,
  status: 503,
  error: "This app is offline",
  detail: "The owner can start it again. This link works again while it remains active.",
} as const;

/* Where a live app link leads right now: only the frontend service the grant declared, at
   the port it was shared on, and never the workspace's agent, files or terminals. If the
   app moves to another port the link ends; the owner shares it again. The preview server
   checks this for every request and open connection (caching it for a few seconds, cleared
   on revocation), so expiry, membership changes, project deletion and stopped services
   take effect within that time. */
export async function liveShareTarget(
  db: Executor,
  viewer: AuthContext | null,
  ref: { token: string } | { grantId: string },
): Promise<ShareTarget> {
  const [grant] = await db
    .select()
    .from(previewGrants)
    .where("token" in ref ? eq(previewGrants.tokenHash, tokenHash(ref.token)) : eq(previewGrants.id, ref.grantId));
  if (!grant || grant.revokedAt || grant.expiresAt <= new Date()) return SHARE_PRIVATE;
  const [ws] = await db
    .select({
      id: agentWorkspaces.id,
      accountId: agentWorkspaces.accountId,
      projectId: agentWorkspaces.projectId,
      ownerUserId: agentWorkspaces.ownerUserId,
      status: agentWorkspaces.status,
      terminals: sql<WorkspaceBody["terminals"] | null>`${agentWorkspaces.body}->'terminals'`,
      processes: sql<
        NonNullable<WorkspaceBody["live"]>["processes"] | null
      >`${agentWorkspaces.body}#>'{live,processes}'`,
      projectDeletion: sql<boolean | null>`${agentWorkspaces.body}->'projectDeletion'`,
      live: sql<Pick<
        NonNullable<WorkspaceBody["live"]>,
        "idleStopped" | "stopPending" | "wake"
      > | null>`jsonb_build_object('idleStopped', ${agentWorkspaces.body}#>'{live,idleStopped}', 'stopPending', ${agentWorkspaces.body}#>'{live,stopPending}', 'wake', ${agentWorkspaces.body}#>'{live,wake}')`,
    })
    .from(agentWorkspaces)
    .where(eq(agentWorkspaces.id, grant.workspaceId));
  if (
    !ws ||
    ws.projectDeletion === true ||
    ws.accountId !== grant.accountId ||
    ws.projectId !== grant.projectId ||
    ws.ownerUserId !== grant.ownerUserId
  )
    return SHARE_PRIVATE;
  const members = await effectiveProjectMembers(db, ws.accountId, [ws.projectId]);
  const isMember = (userId?: string) => Boolean(userId && members.some((m) => m.userId === userId));
  if (!isMember(ws.ownerUserId)) return SHARE_PRIVATE;
  if (grant.audience === "project" && !(viewer?.accountId === ws.accountId && isMember(viewer.userId)))
    return SHARE_PRIVATE;
  if (grant.mode === "pinned") return SHARE_NOT_HOSTED;
  const web = (ws.terminals ?? []).find((t) => t.id === grant.service && isFrontend(t));
  const declared = Boolean(web?.port && (ws.processes ?? []).some((p) => p.port === web.port));
  if (web?.port && web.port !== pinnedPort(grant)) return SHARE_MOVED;
  if (!web?.port || !declared) return SHARE_OFFLINE;
  const wake = ws.live?.wake;
  if (web.status !== "running" || ["starting", "stopped"].includes(ws.status))
    return {
      ...SHARE_OFFLINE,
      visit: {
        grantId: grant.id,
        workspaceId: ws.id,
        audience: grant.audience,
        expiresAt: grant.expiresAt,
        wakeOnVisit: grant.wakeOnVisit,
        state: wakeState(ws.status, ws.live),
      },
    };
  return {
    ok: true,
    grantId: grant.id,
    workspaceId: ws.id,
    audience: grant.audience,
    port: web.port,
    expiresAt: grant.expiresAt,
    wokenAt: wake && !wake.result && Date.now() - wake.at < WAKE_WARMUP_MS ? wake.at : null,
  };
}

/* ---------- The preview app ---------- */

export interface PreviewQuery {
  workspace?: string | undefined;
  service?: string | undefined;
  share?: string | undefined;
  guest?: boolean | undefined;
}
interface Access {
  d: Draft;
  grant: GrantRow | null;
  owner: boolean;
  project: { name: string; mark: string; icon: string };
}
type Denied = { error: string; detail: string };
const PRIVATE: Denied = {
  error: "This preview is private",
  detail: "Ask its owner for an active app link with access for you.",
};

/* Who may see a preview: its owner (still a project member), or anyone a current, unrevoked
   grant admits: project members for project links, anyone for public links. */
async function access(db: Executor, viewer: AuthContext | null, q: PreviewQuery): Promise<Access | Denied> {
  let grant: GrantRow | null = null;
  let workspaceId = q.workspace;
  if (q.share) {
    const [row] = await db
      .select()
      .from(previewGrants)
      .where(eq(previewGrants.tokenHash, tokenHash(q.share)));
    if (!row || row.revokedAt || row.expiresAt <= new Date()) return PRIVATE;
    grant = row;
    workspaceId = row.workspaceId;
  }
  if (!workspaceId || !/^[0-9a-f-]{36}$/i.test(workspaceId)) return PRIVATE;
  const [ws] = await db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, workspaceId));
  if (!ws) return PRIVATE;
  const members = await effectiveProjectMembers(db, ws.accountId, [ws.projectId]);
  const isMember = (userId?: string) => Boolean(userId && members.some((m) => m.userId === userId));
  const who = q.guest ? undefined : viewer?.accountId === ws.accountId ? viewer?.userId : undefined;
  if (!isMember(ws.ownerUserId)) return PRIVATE;
  if (grant) {
    if (grant.workspaceId !== ws.id || grant.ownerUserId !== ws.ownerUserId) return PRIVATE;
    if (grant.audience === "project" && !isMember(who)) return PRIVATE;
  } else if (!who || who !== ws.ownerUserId || !isMember(who)) return PRIVATE;
  const [project] = await db
    .select({ name: projects.name, mark: projects.mark, icon: projects.icon })
    .from(projects)
    .where(eq(projects.id, ws.projectId));
  const d = await forEngine(db, ws.accountId, ws.id);
  if (!d || !project) return PRIVATE;
  return { d, grant, owner: Boolean(who && who === ws.ownerUserId), project };
}

/* What the sample app renders (preview.js access()). */
export async function previewState(db: Executor, viewer: AuthContext | null, q: PreviewQuery) {
  const a = await access(db, viewer, q);
  return "error" in a ? a : stateOf(a, q);
}
function stateOf({ d, grant, owner, project }: Access, q: PreviewQuery) {
  const snapshot = grant?.mode === "pinned" ? (grant.snapshot as ReturnType<typeof pinnedSnapshot> | null) : null;
  const services: Array<Pick<Terminal, "id" | "port" | "service" | "status">> = snapshot
    ? snapshot.services
    : d.body.terminals;
  const service = services.find(
    (t) =>
      (grant ? t.id === grant.service : q.service ? t.id === q.service : t.port === 3000) &&
      (t.service === "web" || t.port === 3000),
  );
  if (!service || service.status !== "running" || (!snapshot && ["starting", "stopped"].includes(d.status)))
    return {
      error: "Preview is offline",
      detail: "The owner can restart the app. This link will work again while it remains active.",
    };
  const apis = services.filter(
    (t) => (t.service === "api" || t.port === 4000) && (!grant?.services.length || grant.services.includes(t.id)),
  );
  const product = snapshot ? snapshot.product : shownProduct(d.body);
  const feature = product?.scenario === "feature" ? featureName(d.body.product?.prompt ?? "") : null;
  return {
    owner,
    pinned: Boolean(snapshot),
    apiReady: apis.length > 0 && apis.every((t) => t.status === "running"),
    product: product ?? null,
    appData: (snapshot ? snapshot.appData : d.body.appData) ?? { records: [], filters: {} },
    project,
    revision: product?.revision ?? 1,
    version: snapshot ? String(snapshot.createdAt) : "live",
    feature: feature
      ? { heading: feature.title.charAt(0).toUpperCase() + feature.title.slice(1), title: feature.title }
      : null,
  };
}

/* App data written by the sample app: imported records, saved filters and notes. A pinned
   tester version writes to its own copy; the workspace's data is untouched. */
export async function writeAppData(
  db: Executor,
  viewer: AuthContext | null,
  q: PreviewQuery,
  change: { records?: Array<{ name: string; email: string }>; filters?: Record<string, string>; note?: string },
) {
  const a = await access(db, viewer, q);
  const state = "error" in a ? a : stateOf(a, q);
  if ("error" in a || "error" in state) throw notFound("Preview");
  const apply = (data: AppData) => {
    if (change.records) (data.records ??= []).push(...change.records.slice(0, 50));
    if (change.filters) data.filters = change.filters;
    if (change.note) (data.notes ??= []).push(change.note.slice(0, 120));
    return data;
  };
  if (state.pinned && a.grant) {
    const snapshot = clone(a.grant.snapshot as ReturnType<typeof pinnedSnapshot>);
    snapshot.appData = apply(snapshot.appData);
    await db.update(previewGrants).set({ snapshot }).where(eq(previewGrants.id, a.grant.id));
    return snapshot.appData;
  }
  a.d.body.appData = apply(a.d.body.appData ?? { records: [], filters: {} });
  await a.d.commit(db, { bump: false });
  return a.d.body.appData;
}

/* Feedback from the preview, tied to the revision the viewer saw. The owner can send it to
   their agent; testers' reports wait in Share app. */
export async function feedback(
  db: Executor,
  viewer: AuthContext | null,
  q: PreviewQuery,
  input: { body: string; target: string; destination: "agent" | "report"; screenshot?: PreviewReport["screenshot"] },
) {
  const a = await access(db, viewer, q);
  const state = "error" in a ? a : stateOf(a, q);
  if ("error" in a || "error" in state) throw notFound("Preview");
  const { d, grant, owner } = a;
  if (owner && input.destination === "agent" && viewer)
    await requireAction(db, viewer, "workspace.write", { workspaceId: d.id });
  const report: PreviewReport = {
    id: `feedback-${randomUUID().slice(0, 8)}`,
    author: owner ? "owner" : "tester",
    body: input.body.slice(0, 800),
    target: input.target.slice(0, 80) || "Whole screen",
    revision: state.revision,
    share: grant?.id ?? null,
    createdAt: new Date().toISOString(),
    ...(input.screenshot ? { screenshot: input.screenshot } : {}),
  };
  (d.body.previewReports ??= []).push(report);
  if (owner && input.destination === "agent") {
    d.event(`Preview feedback (revision ${report.revision}, ${report.target}): ${report.body}`, "user");
    if (!d.body.product) startPlan(d, report.body);
    else {
      (d.body.product.feedback ??= []).push({ id: report.id, body: report.body, revision: report.revision });
      d.event("I have the feedback and the version you viewed. I’ll include it in the next change.");
    }
    report.sent = true;
  }
  await d.commit(db, { bump: owner && input.destination === "agent" });
  return { id: report.id, sent: Boolean(report.sent) };
}
