import { requireAction, schema, type Executor } from "@veltic/db";
import { formatPreviewOrigin, VelticError, type AuthContext, type WorkspaceBody } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { nativePreviewPort } from "../native.ts";

/* Live previews get their own origin per workspace (<id>.preview.localhost by default), so
   the app runs as it would on its own domain and never shares Veltic's cookies. The owner's
   browser receives a short-lived signed ticket, which the preview server trades for a
   cookie on that origin (invariant 11: the owner's session only, for now). */
export interface PreviewTicket {
  w: string;
  u: string;
  s: string;
  p: number;
  e: number;
}
const sign = (secret: string, payload: string) =>
  createHmac("sha256", secret).update(`preview:${payload}`).digest("base64url");
export function issueTicket(secret: string, ticket: PreviewTicket) {
  const payload = Buffer.from(JSON.stringify(ticket)).toString("base64url");
  return `${payload}.${sign(secret, payload)}`;
}
export function readTicket(secret: string, token: string | undefined | null): PreviewTicket | null {
  const [payload, mac] = String(token ?? "").split(".");
  if (!payload || !mac) return null;
  const want = Buffer.from(sign(secret, payload));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const ticket = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as PreviewTicket;
    return typeof ticket.s === "string" && ticket.s.length > 0 && ticket.e > Date.now() ? ticket : null;
  } catch {
    return null;
  }
}
export const previewOrigin = (workspaceId: string, env = process.env) =>
  formatPreviewOrigin(workspaceId, env.PREVIEW_ORIGIN);

/* Ticket expiry on a five-minute boundary (cleanup area): repeated preview links for
   the same workspace and service are identical inside a window, so refetching the link
   never reloads an open preview iframe mid-interaction. A ticket lives five to ten
   minutes depending on where in its window it was minted. */
export const ticketExpiry = () => Math.ceil((Date.now() + 5 * 60_000) / (5 * 60_000)) * (5 * 60_000);

/* The owner's link to a live app service in their workspace. */
export async function livePreview(
  { db, secret, ...ctx }: AuthContext & { db: Executor; secret: string },
  input: { workspaceId: string; service?: string | undefined },
) {
  if (!ctx.sessionId) throw new VelticError("UNAUTHORIZED", "Sign in to open a preview.");
  await requireAction(db, ctx, "workspace.read", { workspaceId: input.workspaceId });
  const [row] = await db
    .select({
      id: schema.agentWorkspaces.id,
      engine: sql<string>`${schema.agentWorkspaces.body}->>'engine'`,
      terminals: sql<WorkspaceBody["terminals"]>`${schema.agentWorkspaces.body}->'terminals'`,
      processes: sql<
        NonNullable<WorkspaceBody["live"]>["processes"]
      >`${schema.agentWorkspaces.body}#>'{live,processes}'`,
      projectDeletion: sql<boolean>`${schema.agentWorkspaces.body}->'projectDeletion'`,
    })
    .from(schema.agentWorkspaces)
    .where(
      and(
        eq(schema.agentWorkspaces.id, input.workspaceId),
        eq(schema.agentWorkspaces.accountId, ctx.accountId),
        eq(schema.agentWorkspaces.ownerUserId, ctx.userId),
      ),
    );
  if (!row || row.projectDeletion) throw new VelticError("NOT_FOUND", "Workspace not found");
  const body = { engine: row.engine, terminals: row.terminals ?? [], live: { processes: row.processes } };
  if (input.service === "native") {
    const port = body.engine === "live" ? await nativePreviewPort(db, row.id, secret) : null;
    if (!port)
      return { url: null, message: "The live simulator stream is not running. Preview uses refreshing screenshots." };
    const ticket = issueTicket(secret, { w: row.id, u: ctx.userId, s: ctx.sessionId, p: port, e: ticketExpiry() });
    return { url: `${previewOrigin(row.id)}/?__vt=${ticket}`, message: "" };
  }
  /* Live app ports come from start_app; scripted workspaces also declare service ports. */
  const apps = body.terminals.filter(
    (t) =>
      t.port &&
      (body.engine !== "live" ||
        t.service === "web" ||
        t.service === "api" ||
        body.live?.processes?.some((p) => p.port === t.port)),
  );
  const target =
    apps.find((t) => t.id === input.service) ??
    apps.find((t) => t.recommended && t.status === "running") ??
    apps.find((t) => t.service === "web" && t.status === "running") ??
    apps[0];
  if (!target?.port) return { url: null, message: "No app is running in this workspace yet." };
  const ticket = issueTicket(secret, { w: row.id, u: ctx.userId, s: ctx.sessionId, p: target.port, e: ticketExpiry() });
  /* cleanup area: scripted (mock) workspaces use the same per-workspace origin and ticket
     cookie as live ones; the preview server serves the sample app there instead of
     proxying a sandbox. The service rides along so the sample shows the chosen frontend. */
  if (body.engine !== "live")
    return {
      url: `${previewOrigin(row.id)}/?__vt=${ticket}&service=${encodeURIComponent(target.id)}`,
      message: "",
    };
  return { url: `${previewOrigin(row.id)}/?__vt=${ticket}`, message: "" };
}
