import { can, schema, type Db, type Executor } from "@veltic/db";
import type { IntegrationProviderId, McpServerEntry } from "@veltic/shared";
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { integrationAccountLinks, integrationInstalls, integrationMcpTokens, obj, sampleAllowed, str } from "./core.ts";
import { providerById } from "./providers.ts";
import { brokerInstalls, callCredentialTool } from "./credential/broker.ts";
import { hashToken, recordSimUpstreamCall } from "./sim/sim.ts";
import { liveMode } from "@veltic/agents";
import { sandboxConnectivity } from "../../sandbox-connectivity.ts";

/* Upstream credentials stay in the control plane. Only the hashed, revocable
   workspace capability is persisted. Credential connections serve real read-only
   tools (credential/broker.ts); sample installs' simulated tools exist in mock mode
   only. */
export const MCP_TOKEN_TTL_MS = 60 * 60_000;
export const mcpBrokerUrl = (
  provider: IntegrationProviderId,
  origin = process.env.INTEGRATION_BROKER_ORIGIN ??
    ((liveMode() ? sandboxConnectivity().brokerOrigin : null) ?? "https://veltic.example"),
) => `${origin.replace(/\/$/, "")}/integrations/mcp/${provider}`;
export const newBrokerToken = () => `vmcp_${randomBytes(32).toString("base64url")}`;

export async function mcpServersForUser(
  db: Executor,
  accountId: string,
  userId: string,
  projectId?: string,
  origin?: string,
  includeSample = sampleAllowed(),
): Promise<McpServerEntry[]> {
  const entries: McpServerEntry[] = [];
  for (const { install } of await brokerInstalls(db, accountId, userId, projectId)) {
    const provider = providerById(install.provider);
    if (!provider || entries.some((entry) => entry.provider === provider.id)) continue;
    entries.push({
      name: `${provider.name} (via Veltic)`,
      provider: provider.id,
      transport: "http",
      url: mcpBrokerUrl(provider.id, origin),
    });
  }
  if (!includeSample) return entries;
  const links = await db
    .select({ provider: integrationAccountLinks.provider, projectId: integrationInstalls.projectId })
    .from(integrationAccountLinks)
    .innerJoin(
      integrationInstalls,
      and(
        eq(integrationInstalls.id, integrationAccountLinks.installId),
        eq(integrationInstalls.accountId, accountId),
        eq(integrationInstalls.status, "connected"),
        eq(integrationInstalls.sample, true),
      ),
    )
    .where(and(eq(integrationAccountLinks.accountId, accountId), eq(integrationAccountLinks.userId, userId)));
  for (const link of links) {
    const provider = providerById(link.provider);
    if (!provider || entries.some((entry) => entry.provider === provider.id)) continue;
    if (!link.projectId || (projectId && link.projectId !== projectId)) continue;
    if (!(await can(db, { accountId, userId }, "project.read", { projectId: link.projectId }))) continue;
    entries.push({
      name: `${provider.name} (via Veltic)`,
      provider: provider.id,
      transport: "http",
      url: mcpBrokerUrl(provider.id, origin),
    });
  }
  return entries;
}

export interface BrokerCall {
  tool: string;
  arguments?: Record<string, unknown>;
}

export async function callBroker(
  db: Executor,
  input: { provider: string; bearer: string; call: BrokerCall; now?: Date },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const provider = providerById(input.provider);
  if (!provider) return { status: 404, body: { error: "Unknown provider" } };
  if (!input.bearer) return { status: 401, body: { error: "Missing broker token" } };
  const [token] = await db
    .select()
    .from(integrationMcpTokens)
    .where(and(eq(integrationMcpTokens.tokenHash, hashToken(input.bearer)), isNull(integrationMcpTokens.revokedAt)));
  const now = input.now ?? new Date();
  if (!token || token.expiresAt.getTime() <= now.getTime())
    return { status: 401, body: { error: "Broker token expired or revoked" } };
  if (!token.providers.includes(provider.id))
    return { status: 403, body: { error: "Provider not allowed for this token" } };
  const [workspace] = token.workspaceId
    ? await db
        .select()
        .from(schema.agentWorkspaces)
        .where(
          and(
            eq(schema.agentWorkspaces.id, token.workspaceId),
            eq(schema.agentWorkspaces.accountId, token.accountId),
            eq(schema.agentWorkspaces.ownerUserId, token.ownerUserId),
          ),
        )
    : [];
  const actor = { accountId: token.accountId, userId: token.ownerUserId };
  if (!workspace || !(await can(db, actor, "workspace.write", { workspaceId: workspace.id })))
    return { status: 403, body: { error: "Workspace access revoked" } };
  if (obj(workspace.body).engine === "live" && workspace.status !== "running")
    return { status: 403, body: { error: "Agent run is no longer active" } };
  const [real] = (await brokerInstalls(db, token.accountId, token.ownerUserId, workspace.projectId)).filter(
    (connection) => connection.install.provider === provider.id,
  );
  if (real) return callCredentialTool(db, real, input.call.tool, input.call.arguments ?? {});
  const links = await db
    .select({ installId: integrationAccountLinks.installId })
    .from(integrationAccountLinks)
    .innerJoin(
      integrationInstalls,
      and(
        eq(integrationInstalls.id, integrationAccountLinks.installId),
        eq(integrationInstalls.accountId, token.accountId),
        eq(integrationInstalls.projectId, workspace.projectId),
        eq(integrationInstalls.status, "connected"),
        eq(integrationInstalls.sample, true),
      ),
    )
    .where(
      and(
        eq(integrationAccountLinks.accountId, token.accountId),
        eq(integrationAccountLinks.userId, token.ownerUserId),
        eq(integrationAccountLinks.provider, provider.id),
      ),
    );
  if (!links.length || !sampleAllowed()) return { status: 403, body: { error: "No linked account for this provider" } };
  // Every currently simulated provider tool is read-only. Future writes need a work-mode check here.
  const tools = provider.mcpTools().map((tool) => ({
    ...tool,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  }));
  if (input.call.tool === "tools/list") return { status: 200, body: { tools } };
  if (!tools.some((tool) => tool.name === input.call.tool)) return { status: 400, body: { error: "Unknown tool" } };
  for (const link of links) recordSimUpstreamCall(link.installId, provider.id, input.call.tool);
  return { status: 200, body: { result: provider.mcpCall(input.call.tool, input.call.arguments ?? {}) } };
}

const protocols = new Set(["2025-03-26", "2025-06-18", "2025-11-25"]);
export function registerMcpBroker(app: FastifyInstance, db: Db) {
  app.get("/integrations/mcp/:provider", (_request, reply) => reply.header("allow", "POST").status(405).send());
  app.post("/integrations/mcp/:provider", async (request, reply) => {
    const params = request.params as { provider: string };
    const auth = request.headers.authorization ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
    const body = obj(request.body);
    const rpc = body.jsonrpc === "2.0";
    const method = str(body.method);
    const args = obj(body.params);
    const origin = request.headers.origin;
    if (origin && origin !== `${request.protocol}://${request.host}`)
      return reply.status(403).send({ error: "Origin not allowed" });
    const version = request.headers["mcp-protocol-version"];
    if (rpc && typeof version === "string" && !protocols.has(version))
      return reply.status(400).send({ error: "Unsupported MCP protocol version" });
    const result = await callBroker(db, {
      provider: params.provider,
      bearer,
      call: rpc
        ? { tool: method === "tools/call" ? str(args.name) : "tools/list", arguments: obj(args.arguments) }
        : { tool: str(body.tool) || "tools/list", arguments: obj(body.arguments) },
    });
    reply.header("cache-control", "no-store");
    if (result.status !== 200 || !rpc) return reply.status(result.status).send(result.body);
    if (body.id === undefined) return reply.status(202).send();
    const respond = (value: unknown) => ({ jsonrpc: "2.0", id: body.id, result: value });
    if (method === "initialize")
      return respond({
        protocolVersion: protocols.has(str(args.protocolVersion)) ? args.protocolVersion : "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "Veltic integration broker", version: "1.0.0" },
      });
    if (method === "ping") return respond({});
    if (method === "tools/list") return respond(result.body);
    if (method === "tools/call")
      return respond({
        content: [{ type: "text", text: JSON.stringify(result.body.result) }],
        ...(result.body.isError ? { isError: true } : {}),
      });
    return { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } };
  });
}
