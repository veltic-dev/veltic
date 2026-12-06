import { liveMode, type IntegrationBrokerFactory } from "@veltic/agents";
import { can, schema, type Db } from "@veltic/db";
import { and, eq, isNull } from "drizzle-orm";
import { sampleAllowed } from "./core.ts";
import { mcpServersForUser, MCP_TOKEN_TTL_MS, newBrokerToken } from "./mcp.ts";
import { hashToken } from "./sim/sim.ts";
import { sandboxConnectivity } from "../../sandbox-connectivity.ts";
import { hostIdOf, type WorkspaceBody } from "@veltic/shared";

/* Docker uses the scoped internal listener; Fly needs explicit public origins. */
export function liveIntegrationBroker(db: Db, env = process.env): IntegrationBrokerFactory | undefined {
  if (!liveMode(env)) return undefined;
  const connectivity = sandboxConnectivity(env);
  return async (workspaceId) =>
    db.transaction(async (tx) => {
      const [workspace] = await tx
        .select()
        .from(schema.agentWorkspaces)
        .where(eq(schema.agentWorkspaces.id, workspaceId))
        .for("update");
      if (!workspace || workspace.status !== "running") return null;
      const origin = hostIdOf(workspace.body as WorkspaceBody) ? connectivity.hostBrokerOrigin : connectivity.brokerOrigin;
      if (!origin) return null;
      const actor = { accountId: workspace.accountId, userId: workspace.ownerUserId };
      if (!(await can(tx, actor, "workspace.write", { workspaceId }))) return null;
      const entries = await mcpServersForUser(
        tx,
        actor.accountId,
        actor.userId,
        workspace.projectId,
        origin,
        sampleAllowed(env),
      );
      await tx.update(schema.agentWorkspaces)
        .set({ body: { ...(workspace.body as Record<string, unknown>), integrationMcpServers: entries } })
        .where(eq(schema.agentWorkspaces.id, workspaceId));
      // Reissuing after a restart invalidates the previous run's capabilities.
      await tx
        .update(schema.integrationMcpTokens)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(schema.integrationMcpTokens.workspaceId, workspaceId),
            eq(schema.integrationMcpTokens.accountId, actor.accountId),
            eq(schema.integrationMcpTokens.ownerUserId, actor.userId),
            isNull(schema.integrationMcpTokens.revokedAt),
          ),
        );
      if (!entries.length) return null;
      const token = newBrokerToken();
      const [row] = await tx
        .insert(schema.integrationMcpTokens)
        .values({
          accountId: actor.accountId,
          ownerUserId: actor.userId,
          workspaceId,
          tokenHash: hashToken(token),
          providers: entries.map((entry) => entry.provider),
          expiresAt: new Date(Date.now() + MCP_TOKEN_TTL_MS),
        })
        .returning();
      return {
        servers: entries.map((entry) => ({
          ...entry, token,
          controlPlaneUrl: `${connectivity.brokerControlPlaneOrigin}/integrations/mcp/${entry.provider}`,
        })),
        revoke: async () => {
          await db
            .update(schema.integrationMcpTokens)
            .set({ revokedAt: new Date() })
            .where(eq(schema.integrationMcpTokens.id, row!.id));
        },
      };
    });
}
