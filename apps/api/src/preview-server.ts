/* cleanup area */
import {
  feedback,
  issueSharePass,
  liveShareTarget,
  previewAssets,
  previewState,
  readSharePass,
  readTicket,
  shareWorkspace,
  touchSandbox,
  wakeForVisit,
  writeAppData,
  type PreviewQuery,
  type PreviewTicket,
  type ShareTarget,
  type WakeOutcome,
} from "@veltic/agents";
import { can, schema, type Db } from "@veltic/db";
import { agentdFor, type SandboxRef } from "@veltic/sandbox";
import {
  DEFAULT_PREVIEW_ORIGIN,
  formatPreviewOrigin,
  previewWorkspaceId,
  notFound,
  type AuthContext,
} from "@veltic/shared";
import { and, eq, gt, sql } from "drizzle-orm";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import net from "node:net";
import type { Duplex } from "node:stream";
import { z } from "zod";
import { workspaceStartContext } from "./agents-start-context.ts";
import { cachedShareCheck, forgetShareChecks } from "./preview-share-checks.ts";

/* The preview server: every workspace's app gets its own origin
   (<id>.preview.localhost by default, PREVIEW_ORIGIN), so preview content never runs
   with the app's cookies (IMPLEMENTATION_PLAN.md section 9). Live workspaces proxy to
   their sandbox; scripted (mock) workspaces serve the sample app under /preview-app on
   that same origin, for the owner and for their app links. The owner's browser trades a
   short-lived ticket (__vt) for the veltic_pv cookie (SameSite=None; Secure; Partitioned,
   which browsers accept on localhost secure contexts). A live app link enters at
   /preview-app/s/<token>, which sets the veltic_ps share pass and then proxies only the
   link's declared frontend port (invariant 11). */
const { sandboxes, agentWorkspaces, previewGrants } = schema;
const COOKIE = "__Host-veltic_pv";
const SHARE_COOKIE = "__Host-veltic_ps";
const SHARE_ENTRY = /^\/preview-app\/s\/([\w-]+)$/;
const HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "host",
]);

function cookieOf(req: IncomingMessage, name: string) {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}
const withoutCookie = (header: string | undefined) =>
  String(header ?? "")
    .split(";")
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith(`${COOKIE}=`) && !c.startsWith(`${SHARE_COOKIE}=`))
    .join("; ");

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

const page = (res: ServerResponse, status: number, title: string, detail: string) => {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(
    `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title><body style="font:14px system-ui;margin:0;display:grid;place-items:center;height:100vh;background:#111;color:#ddd"><div style="text-align:center"><h1 style="font-size:16px">${escapeHtml(title)}</h1><p style="color:#999">${escapeHtml(detail)}</p></div></body>`,
  );
};
/* While compute starts for a visitor: no internal detail, and the page reloads itself until the
   app answers on the link's port. */
const startingPage = (res: ServerResponse, cold: boolean) => {
  res.setHeader("retry-after", "3");
  res.setHeader("refresh", "3");
  page(
    res,
    503,
    "Starting this app",
    cold
      ? "It was stopped while nobody used it. Starting it again can take a minute or two; this page refreshes on its own."
      : "It was stopped while nobody used it. This usually takes a few seconds; this page refreshes on its own.",
  );
};
const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
};

/* Host matching is shared with preview URL generation. */
function resolveTicket(secret: string, req: IncomingMessage) {
  const id = previewWorkspaceId(String(req.headers.host ?? ""), process.env.PREVIEW_ORIGIN);
  const url = new URL(req.url ?? "/", "http://preview");
  /* A fresh ticket in the URL wins; an expired one there falls back to the cookie. */
  const queried = url.searchParams.get("__vt");
  const fromUrl = readTicket(secret, queried);
  const fromQuery = fromUrl ? queried : null;
  if (queried && !fromUrl) url.searchParams.delete("__vt");
  const ticket: PreviewTicket | null = fromUrl ?? readTicket(secret, cookieOf(req, COOKIE));
  return { id, url, ticket, fromQuery };
}

const cookieHeader = (name: string, value: string, maxAge: number) =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${maxAge}`;

/* Whichever way the browser entered last wins: an owner ticket drops a share pass and a
   share pass drops the owner's cookie, so one origin never mixes the two. */
const tradeTicket = (res: ServerResponse, url: URL, token: string) => {
  url.searchParams.delete("__vt");
  res.writeHead(302, {
    location: `${url.pathname}${url.search}`,
    "cache-control": "no-store",
    "set-cookie": [cookieHeader(COOKIE, token, 28800), cookieHeader(SHARE_COOKIE, "", 0)],
  });
  res.end();
};

async function activeSession(db: Db, sessionId: string, userId: string) {
  const [session] = await db
    .select({ id: schema.session.id })
    .from(schema.session)
    .where(
      and(
        eq(schema.session.id, sessionId),
        eq(schema.session.userId, userId),
        gt(schema.session.expiresAt, new Date()),
      ),
    );
  return Boolean(session);
}
const activeTicket = (db: Db, ticket: PreviewTicket) => activeSession(db, ticket.s, ticket.u);

const clearTicket = (res: ServerResponse) => res.setHeader("set-cookie", cookieHeader(COOKIE, "", 0));

export const previewWorkspaceColumns = {
  id: agentWorkspaces.id,
  accountId: agentWorkspaces.accountId,
  projectDeletion: sql<boolean>`${agentWorkspaces.body}->'projectDeletion'`,
  engine: sql<string>`${agentWorkspaces.body}->>'engine'`,
};
type WorkspaceRow = { id: string; accountId: string; projectDeletion: boolean | null; engine: string | null };
const workspaceOf = async (db: Db, id: string | null) => {
  if (!id) return null;
  const [row] = await db.select(previewWorkspaceColumns).from(agentWorkspaces).where(eq(agentWorkspaces.id, id));
  return row ?? null;
};
const deleting = (row: WorkspaceRow | null) => row?.projectDeletion === true;
const isLive = (row: WorkspaceRow | null) => row?.engine === "live";
/* Who the ticket says is viewing. previewState still checks account, membership and
   ownership against the workspace, so a ticket alone never grants anything. */
const viewerOf = (row: WorkspaceRow | null, ticket: PreviewTicket | null): AuthContext | null =>
  row && ticket && ticket.w === row.id ? { userId: ticket.u, accountId: row.accountId } : null;

/* ---------- The sample app (mock previews and app links) ---------- */
const previewQuery = z.object({
  w: z.string().max(64).optional(),
  service: z.string().max(80).optional(),
  s: z.string().max(64).optional(),
  guest: z.string().optional(),
});
const previewWrite = previewQuery.extend({
  records: z
    .array(z.object({ name: z.string().max(120), email: z.string().max(200) }))
    .max(50)
    .optional(),
  filters: z.record(z.string(), z.string().max(40)).optional(),
  note: z.string().max(120).optional(),
});
const previewFeedback = previewQuery.extend({
  body: z.string().trim().min(1).max(800),
  target: z.string().max(80).default("Whole screen"),
  destination: z.enum(["agent", "report"]).default("report"),
  screenshot: z
    .object({
      name: z.string().max(200),
      type: z.enum(["image/png", "image/jpeg", "image/webp"]),
      data: z.string().max(700_000),
    })
    .optional(),
});
async function toQuery(db: Db, q: z.infer<typeof previewQuery>, workspaceId: string | null): Promise<PreviewQuery> {
  if (!workspaceId || (q.w && q.w !== workspaceId) || (q.s && (await shareWorkspace(db, q.s)) !== workspaceId))
    throw notFound("Preview");
  return { workspace: workspaceId, service: q.service, share: q.s, guest: q.guest === "1" };
}

const readBody = (req: IncomingMessage) =>
  new Promise<unknown>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });

async function sample(
  db: Db,
  req: IncomingMessage,
  res: ServerResponse,
  who: { id: string | null; url: URL; viewer: AuthContext | null },
) {
  const assets = previewAssets();
  const { pathname } = who.url;
  const send = (type: string, body: string) => {
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
    res.end(body);
  };
  if (pathname === "/preview-app/preview.js") return send("text/javascript; charset=utf-8", assets.js);
  if (pathname === "/preview-app/preview.css") return send("text/css; charset=utf-8", assets.css);
  if (pathname === "/" || /^\/preview-app\/(w|s)\/[\w-]+$/.test(pathname))
    return send("text/html; charset=utf-8", assets.html);
  if (pathname === "/preview-app/api/state" && req.method === "GET") {
    const q = previewQuery.parse(Object.fromEntries(who.url.searchParams));
    return json(res, 200, await previewState(db, who.viewer, await toQuery(db, q, who.id)));
  }
  if (pathname === "/preview-app/api/data" && req.method === "POST") {
    const { records, filters, note, ...q } = previewWrite.parse(await readBody(req));
    const query = await toQuery(db, q, who.id);
    const data = await db.transaction((tx) =>
      writeAppData(tx, who.viewer, query, {
        ...(records ? { records } : {}),
        ...(filters ? { filters } : {}),
        ...(note ? { note } : {}),
      }),
    );
    return json(res, 200, data);
  }
  if (pathname === "/preview-app/api/feedback" && req.method === "POST") {
    const { body, target, destination, screenshot, ...q } = previewFeedback.parse(await readBody(req));
    const query = await toQuery(db, q, who.id);
    const result = await db.transaction((tx) =>
      feedback(tx, who.viewer, query, {
        body,
        target,
        destination,
        ...(screenshot ? { screenshot } : {}),
      }),
    );
    return json(res, 200, result);
  }
  return page(res, 404, "Preview not found", "This workspace isn't yours or no longer exists.");
}

/* ---------- Live proxying ---------- */
export async function authorizeProxy(db: Db, secret: string, who: ReturnType<typeof resolveTicket>) {
  if (!who.id) return { error: 404 as const };
  const { ticket, fromQuery, url } = who;
  if (!ticket || ticket.w !== who.id || !(await activeTicket(db, ticket))) return { error: 401 as const };
  const [owned] = await db
    .select(previewWorkspaceColumns)
    .from(agentWorkspaces)
    .where(and(eq(agentWorkspaces.id, who.id), eq(agentWorkspaces.ownerUserId, ticket.u)));
  const viewer = owned ? { userId: ticket.u, accountId: owned.accountId } : null;
  if (!viewer || owned?.projectDeletion || !(await can(db, viewer, "workspace.read", { workspaceId: who.id })))
    return { error: 404 as const };
  const agentd = await runningAgentd(db, secret, who.id);
  if (!agentd) return { error: 503 as const };
  return { ticket, fromQuery, url, viewer, agentd };
}

async function runningAgentd(db: Db, secret: string, workspaceId: string) {
  const [box] = await db.select().from(sandboxes).where(eq(sandboxes.workspaceId, workspaceId));
  if (!box || box.state !== "running") return null;
  const ref: SandboxRef = {
    driver: box.driver,
    externalId: box.externalId,
    volumeId: box.volumeId,
    url: box.url,
    headers: box.headers as Record<string, string>,
  };
  return agentdFor(ref, workspaceId, secret);
}

/* ---------- Live app links ---------- */
type Agentd = ReturnType<typeof agentdFor>;
type Denial = { status: 401 | 404 | 503; title: string; detail: string };
type Visit = NonNullable<Extract<ShareTarget, { ok: false }>["visit"]>;
const LINK_EXPIRED: Denial = {
  status: 401,
  title: "App link expired",
  detail: "Open the app link again, or ask its owner for a new one.",
};
const APP_OFFLINE: Denial = {
  status: 503,
  title: "This app is offline",
  detail: "The owner can start it again. This link works again while it remains active.",
};
const CANT_START: Denial = {
  status: 503,
  title: "This app can't start right now",
  detail: "Try again in a few minutes, or ask its owner to start it.",
};
const denialOf = (target: { status: 404 | 503; error: string; detail: string }): Denial => ({
  status: target.status,
  title: target.error,
  detail: target.detail,
});

/* The entry of a live app link: checks the grant, then hands the browser a share pass for
   this origin and sends it to the app's root. A project link records the signed-in member
   (from the bounce's ticket) so their session ending also ends their access. */
async function enterShare(
  db: Db,
  secret: string,
  res: ServerResponse,
  who: ReturnType<typeof resolveTicket>,
  row: WorkspaceRow,
  token: string,
) {
  const guest = who.url.searchParams.get("guest") === "1";
  const ticket = !guest && who.ticket?.w === row.id ? who.ticket : null;
  const viewer = ticket ? { userId: ticket.u, accountId: row.accountId } : null;
  const target = await liveShareTarget(db, viewer, { token });
  /* An offline app whose link may wake it still gets the pass; its root then starts it. */
  const wakes = !target.ok && target.visit?.wakeOnVisit && target.visit.state !== "offline" ? target.visit : null;
  if (!target.ok && !wakes) return page(res, target.status, target.error, target.detail);
  const grant = target.ok ? target : wakes!;
  if (grant.workspaceId !== row.id) return page(res, 404, "This preview is private", "Ask its owner for an app link.");
  noteShareVisit(db, grant.grantId);
  const expires = Math.min(grant.expiresAt.getTime(), Date.now() + 8 * 3_600_000);
  const pass = issueSharePass(secret, {
    g: grant.grantId,
    w: row.id,
    ...(grant.audience === "project" && ticket ? { u: ticket.u, s: ticket.s } : {}),
    e: expires,
  });
  res.writeHead(302, {
    location: "/",
    "cache-control": "no-store",
    "set-cookie": [
      cookieHeader(SHARE_COOKIE, pass, Math.max(1, Math.floor((expires - Date.now()) / 1000))),
      cookieHeader(COOKIE, "", 0),
    ],
  });
  res.end();
}

/* A request carrying a share pass: allowed only while the grant, the viewer's session (for
   project links), the frontend service and the sandbox all still are. */
type ShareAccess =
  | { error: Denial; visit?: Visit }
  | { port: number; agentd: Agentd; stillAllowed: () => Promise<boolean>; wokenAt: number | null };
async function authorizeShare(
  db: Db,
  secret: string,
  req: IncomingMessage,
  row: WorkspaceRow,
): Promise<ShareAccess | null> {
  const pass = readSharePass(secret, cookieOf(req, SHARE_COOKIE));
  if (!pass || pass.w !== row.id) return cookieOf(req, SHARE_COOKIE) ? { error: LINK_EXPIRED } : null;
  const check = async (): Promise<{ error: Denial; visit?: Visit } | { port: number; wokenAt: number | null }> => {
    if (pass.e <= Date.now()) return { error: LINK_EXPIRED };
    if (pass.u && !(pass.s && (await activeSession(db, pass.s, pass.u)))) return { error: LINK_EXPIRED };
    const viewer = pass.u ? { userId: pass.u, accountId: row.accountId } : null;
    const target = await cachedShareCheck(pass.g, pass.u ?? "", () => liveShareTarget(db, viewer, { grantId: pass.g }));
    if (!target.ok)
      return target.visit?.workspaceId === row.id && target.visit.expiresAt.getTime() > Date.now()
        ? { error: denialOf(target), visit: target.visit }
        : { error: denialOf(target) };
    if (target.expiresAt.getTime() <= Date.now()) return { error: LINK_EXPIRED };
    if (target.workspaceId !== row.id) return { error: LINK_EXPIRED };
    return { port: target.port, wokenAt: target.wokenAt };
  };
  const first = await check();
  if ("error" in first) return first;
  noteShareVisit(db, pass.g, req);
  const agentd = await runningAgentd(db, secret, row.id);
  if (!agentd) return { error: APP_OFFLINE };
  return {
    port: first.port,
    wokenAt: first.wokenAt,
    agentd,
    stillAllowed: async () => !("error" in (await check())),
  };
}

const OWNER_DENIALS: Record<401 | 404 | 503, Denial> = {
  401: { status: 401, title: "Preview link expired", detail: "Open the preview again from your workspace." },
  404: { status: 404, title: "Preview not found", detail: "This workspace isn't yours or no longer exists." },
  503: { status: 503, title: "Workspace is starting", detail: "Its sandbox isn't running yet. Try again in a moment." },
};
type LiveTarget =
  | { denied: Denial; visit?: Visit }
  | { trade: string }
  | {
      owner: boolean;
      port: number;
      agentd: Agentd;
      stillAllowed: () => Promise<boolean>;
      wokenAt: number | null;
    };

/* Who may reach a live workspace's app: its owner with a preview ticket (the app port the
   ticket names), or an app-link viewer with a share pass (the link's frontend only). */
async function authorizeLive(
  db: Db,
  secret: string,
  req: IncomingMessage,
  who: ReturnType<typeof resolveTicket>,
  row: WorkspaceRow,
): Promise<LiveTarget> {
  const auth = await authorizeProxy(db, secret, who);
  if (!auth.error) {
    if (auth.fromQuery) return { trade: auth.fromQuery };
    return {
      owner: true,
      port: auth.ticket.p,
      wokenAt: null,
      agentd: auth.agentd,
      stillAllowed: async () =>
        auth.ticket.e > Date.now() &&
        (await activeTicket(db, auth.ticket)) &&
        !deleting(await workspaceOf(db, auth.ticket.w)) &&
        (await can(db, auth.viewer, "workspace.read", { workspaceId: auth.ticket.w })),
    };
  }
  if (!who.fromQuery) {
    const share = await authorizeShare(db, secret, req, row);
    if (share)
      return "error" in share
        ? { denied: share.error, ...(share.visit ? { visit: share.visit } : {}) }
        : { owner: false, ...share };
  }
  return { denied: OWNER_DENIALS[auth.error] };
}

/* A preview is private to the people its ticket admits, so no shared cache (a CDN in front of
   the preview origin included) may store any response, whatever the app itself says. */
export function previewResponseHeaders(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = { ...headers };
  delete out["cdn-cache-control"];
  delete out["cloudflare-cdn-cache-control"];
  delete out["surrogate-control"];
  out["cache-control"] = "private, no-cache";
  out["cloudflare-cdn-cache-control"] = "no-store";
  return out;
}

/* These values come from the authenticated preview route, never client forwarding headers. */
function previewHeaders(req: IncomingMessage) {
  const id = previewWorkspaceId(String(req.headers.host), process.env.PREVIEW_ORIGIN)!;
  const origin = new URL(formatPreviewOrigin(id, process.env.PREVIEW_ORIGIN));
  return {
    "x-forwarded-host": origin.host,
    "x-forwarded-proto": origin.protocol.slice(0, -1),
    "x-forwarded-port": origin.port || (origin.protocol === "https:" ? "443" : "80"),
    "x-veltic-preview-origin": origin.origin,
  };
}

function upstreamRequest(
  target: URL,
  req: IncomingMessage,
  path: string,
  headers: Record<string, string>,
  port: number,
  connection: http.RequestOptions,
): http.ClientRequest {
  const forwarded: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !HOP.has(k)) forwarded[k] = v;
  const cookie = withoutCookie(req.headers.cookie);
  if (cookie) forwarded.cookie = cookie;
  else delete forwarded.cookie;
  const mod = target.protocol === "https:" ? https : http;
  return mod.request({
    ...connection,
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === "https:" ? 443 : 80),
    method: req.method,
    path,
    headers: {
      ...forwarded,
      ...headers,
      host: target.host,
      "x-veltic-port": String(port),
      ...previewHeaders(req),
    },
  });
}

/* Rechecks access while a response or socket stays open, so a revoked or expired link, an
   ended session or a stopped app also ends long responses (streams, downloads) and
   WebSockets. Share link checks are cached briefly (preview-share-checks.ts). */
const ACCESS_RECHECK_MS = 1000;
function watchAccess(stillAllowed: () => Promise<boolean>, end: () => void) {
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return;
    checking = true;
    try {
      if (!(await stillAllowed())) end();
    } catch {
      end();
    } finally {
      checking = false;
    }
  }, ACCESS_RECHECK_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/* A page load: a browser navigation (top level or framed), never an app's own fetches, polling,
   assets or WebSocket keepalives. */
const pageLoad = (req: IncomingMessage) =>
  req.headers["sec-fetch-dest"] === "document" || req.headers["sec-fetch-dest"] === "iframe";

/* Loading a page in the preview counts as using the workspace, so its idle clock starts again.
   Only page loads count, not an app's background requests, so a tab left open still lets an
   idle workspace stop. At most one write a minute per workspace. */
const touched = new Map<string, number>();
function noteVisit(db: Db, workspaceId: string, req: IncomingMessage) {
  if (!pageLoad(req)) return;
  if (Date.now() - (touched.get(workspaceId) ?? 0) < 60_000) return;
  touched.set(workspaceId, Date.now());
  void touchSandbox(db, workspaceId).catch(() => undefined);
}

/* Opening a share link records when it was last used, so its owner can tell whether testers rely
   on the app before stopping compute. For a link that keeps the app running (the default) this
   is also activity for the idle policy (lastVisits in @veltic/agents), read only while the link
   is active, so a revoked or expired link never extends the workspace's life. At most one write
   a minute per link, and only for page loads, so anonymous traffic can't hammer the database. */
const shareOpened = new Map<string, number>();
function noteShareVisit(db: Db, grantId: string, req?: IncomingMessage) {
  if (req && !pageLoad(req)) return;
  if (Date.now() - (shareOpened.get(grantId) ?? 0) < 60_000) return;
  shareOpened.set(grantId, Date.now());
  if (shareOpened.size > 10_000) shareOpened.delete(shareOpened.keys().next().value!);
  void db
    .update(previewGrants)
    .set({ lastOpenedAt: new Date() })
    .where(eq(previewGrants.id, grantId))
    .catch(() => undefined);
}

/* The client address for wake limits: the socket's, or the nearest forwarded hop not added by a
   trusted proxy (API_TRUSTED_PROXIES, as the API uses). */
function trustedProxies(value = process.env.API_TRUSTED_PROXIES ?? "") {
  const list = new net.BlockList();
  for (const entry of value.split(",").map((v) => v.trim())) {
    const [address, bits] = entry.split("/");
    const type = net.isIP(address ?? "");
    if (!address || !type) continue;
    const family = type === 6 ? "ipv6" : "ipv4";
    if (bits === undefined) list.addAddress(address, family);
    else if (/^\d+$/.test(bits)) list.addSubnet(address, Number(bits), family);
  }
  return list;
}
const plainAddress = (value: string) => value.trim().replace(/^::ffff:(?=\d+\.)/, "");
function clientAddress(req: IncomingMessage, trusted: net.BlockList) {
  const isTrusted = (address: string) => {
    const type = net.isIP(address);
    return type !== 0 && trusted.check(address, type === 6 ? "ipv6" : "ipv4");
  };
  let address = plainAddress(req.socket.remoteAddress ?? "");
  const hops = String(req.headers["x-forwarded-for"] ?? "")
    .split(",")
    .map(plainAddress)
    .filter(Boolean);
  while (isTrusted(address) && hops.length) address = hops.pop()!;
  return address;
}

/* Wake on visit (preview-wake.ts in @veltic/agents): a page load through a valid link whose app
   an idle stop turned off asks for the ordinary start. One start in flight per workspace, at most
   WAKES_PER_ADDRESS starts per client address in WAKE_WINDOW_MS, and the workspace's own cooldown
   between attempts. Everything else about the visit is decided before this point, so a request
   without a valid link never reaches it. */
const WAKES_PER_ADDRESS = 6;
const WAKE_WINDOW_MS = 10 * 60_000;
export interface PreviewServerOptions {
  start?: Parameters<typeof wakeForVisit>[2];
}
function waker(db: Db, options: PreviewServerOptions) {
  const inFlight = new Map<string, Promise<WakeOutcome>>();
  const byAddress = new Map<string, number[]>();
  const trusted = trustedProxies();
  const allowed = (address: string) => {
    const now = Date.now();
    const recent = (byAddress.get(address) ?? []).filter((at) => now - at < WAKE_WINDOW_MS);
    if (recent.length >= WAKES_PER_ADDRESS) return false;
    byAddress.set(address, [...recent, now]);
    if (byAddress.size > 10_000) byAddress.delete(byAddress.keys().next().value!);
    return true;
  };
  return async (req: IncomingMessage, visit: Visit): Promise<WakeOutcome> => {
    if (!visit.wakeOnVisit) return "offline";
    if (visit.state !== "wakeable") return visit.state;
    const running = inFlight.get(visit.workspaceId);
    if (running) return running;
    if (!allowed(clientAddress(req, trusted))) return "refused";
    const attempt = wakeForVisit(db, { grantId: visit.grantId }, options.start ?? workspaceStartContext())
      .catch(() => "refused" as const)
      .finally(() => {
        inFlight.delete(visit.workspaceId);
        forgetShareChecks(visit.grantId);
      });
    inFlight.set(visit.workspaceId, attempt);
    return attempt;
  };
}

/* What a visitor sees while a live link's app is offline: the starting page, can't start right
   now, or offline as before. HEAD, assets and an app's own requests never start anything. */
async function offlineVisit(
  db: Db,
  wake: ReturnType<typeof waker>,
  req: IncomingMessage,
  res: ServerResponse,
  visit: Visit,
  denied: Denial,
) {
  if (req.method !== "GET" || !pageLoad(req)) return page(res, denied.status, denied.title, denied.detail);
  noteShareVisit(db, visit.grantId, req);
  const outcome = await wake(req, visit);
  if (outcome === "refused") return page(res, CANT_START.status, CANT_START.title, CANT_START.detail);
  if (outcome === "offline") return page(res, denied.status, denied.title, denied.detail);
  const [box] = await db
    .select({ driver: sandboxes.driver })
    .from(sandboxes)
    .where(eq(sandboxes.workspaceId, visit.workspaceId));
  return startingPage(res, box?.driver !== "fly");
}

/* agentd's answer while nothing listens on the app's port yet (agentd.mjs proxy). */
const NOT_LISTENING = /^Nothing is listening on port \d+ yet\.$/;

export function startPreviewServer(
  db: Db,
  secret: string,
  port: number,
  host = process.env.PREVIEW_HOST ?? "127.0.0.1",
  options: PreviewServerOptions = {},
) {
  const wake = waker(db, options);
  // Validate configuration before accepting requests.
  formatPreviewOrigin("00000000-0000-0000-0000-000000000000", process.env.PREVIEW_ORIGIN ?? DEFAULT_PREVIEW_ORIGIN);
  const server = http.createServer(async (req, res) => {
    try {
      const who = resolveTicket(secret, req);
      if (!who.id) return page(res, 404, "Preview not found", "This preview host is not configured.");
      const row = await workspaceOf(db, who.id);
      if (!row || deleting(row)) return page(res, 404, "Preview not found", "This workspace no longer exists.");
      if (who.ticket && !(await activeTicket(db, who.ticket))) {
        clearTicket(res);
        return page(res, 401, "Preview link expired", "Open the preview again from your workspace.");
      }
      if (!who.ticket && cookieOf(req, COOKIE)) clearTicket(res);
      const samplePath = who.url.pathname.startsWith("/preview-app/");
      /* A running sandbox makes the workspace live even if the body's engine flag lags. */
      const live =
        isLive(row) ||
        (
          await db
            .select({ id: sandboxes.workspaceId })
            .from(sandboxes)
            .where(and(eq(sandboxes.workspaceId, who.id), eq(sandboxes.state, "running")))
        ).length > 0;
      /* The sample app (scripted owner previews and their app links) lives under
         /preview-app on this origin, plus the owner's landing page at /. A live workspace
         never serves it: its app owns every path except the app-link entry, so its own
         /api routes are never shadowed. */
      if (!live) {
        if (!samplePath && who.url.pathname !== "/")
          return page(res, 404, "Preview not found", "This workspace isn't yours or no longer exists.");
        if (who.fromQuery && who.ticket && who.ticket.w === who.id) return tradeTicket(res, who.url, who.fromQuery);
        return await sample(db, req, res, { id: who.id, url: who.url, viewer: viewerOf(row, who.ticket) });
      }
      const entry = who.url.pathname.match(SHARE_ENTRY);
      if (entry) return await enterShare(db, secret, res, who, row, entry[1]!);
      const target = await authorizeLive(db, secret, req, who, row);
      if ("denied" in target) {
        if (target.denied === LINK_EXPIRED) res.setHeader("set-cookie", cookieHeader(SHARE_COOKIE, "", 0));
        if (target.visit) return await offlineVisit(db, wake, req, res, target.visit, target.denied);
        return page(res, target.denied.status, target.denied.title, target.denied.detail);
      }
      if ("trade" in target) return tradeTicket(res, who.url, target.trade);
      if (target.owner) noteVisit(db, row.id, req);
      const upstream = upstreamRequest(
        new URL(target.agentd.url),
        req,
        req.url ?? "/",
        target.agentd.headers,
        target.port,
        target.agentd.connectionOptions,
      );
      const stopWatching = watchAccess(target.stillAllowed, () => {
        upstream.destroy();
        res.destroy();
      });
      res.once("close", stopWatching);
      /* Just after a visit woke the workspace, its app may not listen yet: keep showing the
         starting page for page loads instead of agentd's plain refusal. */
      const warming = !target.owner && target.wokenAt !== null && req.method === "GET" && pageLoad(req);
      upstream.on("response", (reply) => {
        if (!warming || reply.statusCode !== 502 || !String(reply.headers["content-type"]).startsWith("text/plain")) {
          res.writeHead(reply.statusCode ?? 502, previewResponseHeaders(reply.headers));
          return reply.pipe(res);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        reply.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size <= 4096) chunks.push(chunk);
        });
        reply.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if (size <= 4096 && NOT_LISTENING.test(text.trim())) return startingPage(res, true);
          res.writeHead(502, previewResponseHeaders(reply.headers));
          res.end(text);
        });
      });
      upstream.on("error", () => {
        if (res.headersSent || res.destroyed) return res.destroy();
        page(res, 502, "Preview unavailable", "Try opening the preview again.");
      });
      req.pipe(upstream);
    } catch (error) {
      if (error instanceof z.ZodError) return json(res, 400, { error: "Invalid preview request" });
      const code = (error as { code?: string }).code;
      if (code === "NOT_FOUND") return json(res, 404, { error: "This preview is private" });
      if ((req.url ?? "").startsWith("/preview-app/api/")) return json(res, 400, { error: "Invalid preview request" });
      page(res, 500, "Preview failed", "Try opening the preview again.");
    }
  });
  server.on("upgrade", async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    const who = resolveTicket(secret, req);
    const row = await workspaceOf(db, who.id).catch(() => null);
    if (!row || deleting(row)) return socket.destroy();
    const target = await authorizeLive(db, secret, req, who, row).catch(() => null);
    if (!target || "denied" in target || "trade" in target) return socket.destroy();
    const upstream = upstreamRequest(
      new URL(target.agentd.url),
      req,
      req.url ?? "/",
      target.agentd.headers,
      target.port,
      target.agentd.connectionOptions,
    );
    upstream.setHeader("connection", "Upgrade");
    upstream.setHeader("upgrade", String(req.headers.upgrade ?? "websocket"));
    upstream.on("upgrade", (reply, upstreamSocket, upstreamHead) => {
      const stopWatching = watchAccess(target.stillAllowed, () => socket.destroy());
      socket.once("close", () => {
        stopWatching();
        upstreamSocket.destroy();
      });
      const lines = [`HTTP/1.1 ${reply.statusCode} ${reply.statusMessage}`];
      for (let i = 0; i < reply.rawHeaders.length; i += 2)
        lines.push(`${reply.rawHeaders[i]}: ${reply.rawHeaders[i + 1]}`);
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) upstreamSocket.write(head);
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
      upstreamSocket.on("error", () => socket.destroy());
    });
    upstream.on("response", () => socket.destroy());
    upstream.on("error", () => socket.destroy());
    upstream.end();
  });
  server.listen(port, host);
  return server;
}
