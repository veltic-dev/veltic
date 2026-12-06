import { schema, type Db } from "@veltic/db";
import { previewWorkspaceId } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { hostAttemptBudget } from "../hosts/listener.ts";

export function registerPreviewTls(app: FastifyInstance, db: Db, origin = process.env.PREVIEW_ORIGIN) {
  const knownBudget = hostAttemptBudget(1200);
  const unknownBudget = hostAttemptBudget(120);
  const denied = new Map<string, number>();
  const refuse = (domain: string) => {
    if (denied.size >= 1000) denied.delete(denied.keys().next().value!);
    denied.set(domain, Date.now() + 60_000);
  };
  app.get("/internal/preview-tls/ask", { schema: { hide: true } }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const query = request.query as { domain?: unknown };
    if (!origin || typeof query.domain !== "string" || !/^[a-z0-9.-]{1,253}$/i.test(query.domain))
      return reply.code(404).send();
    if ((denied.get(query.domain) ?? 0) > Date.now()) return reply.code(404).send();
    let workspaceId: string | null;
    try {
      workspaceId = previewWorkspaceId(query.domain, origin);
    } catch {
      return reply.code(404).send();
    }
    if (!workspaceId) return reply.code(404).send();
    const { agentWorkspaces } = schema;
    const [row] = await db
      .select({ id: agentWorkspaces.id })
      .from(agentWorkspaces)
      .where(
        and(
          eq(agentWorkspaces.id, workspaceId),
          sql`${agentWorkspaces.body}->>'engine' = 'live'`,
          sql`coalesce((${agentWorkspaces.body}->>'projectDeletion')::boolean, false) = false`,
        ),
      )
      .limit(1);
    if (row) {
      if (!knownBudget(request.ip)) return reply.code(429).header("retry-after", "60").send();
      return reply.code(200).send();
    }
    refuse(query.domain);
    if (!unknownBudget(request.ip)) return reply.code(429).header("retry-after", "60").send();
    return reply.code(404).send();
  });
}
