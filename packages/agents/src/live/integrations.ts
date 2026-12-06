import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { IntegrationProviderId, WorkMode } from "@veltic/shared";
import { Type, type TSchema } from "typebox";
import { liveMode } from "./messages.ts";

export interface LiveIntegrationServer {
  provider: IntegrationProviderId;
  name: string;
  url: string;
  /* Pi runs in the control plane; CLI configs use the container-reachable URL. */
  controlPlaneUrl?: string;
  token: string;
}

export interface LiveIntegrationBroker {
  servers: LiveIntegrationServer[];
  revoke(): Promise<void>;
}

export type IntegrationBrokerFactory = (workspaceId: string) => Promise<LiveIntegrationBroker | null>;

/* A stop can arrive while the control plane is issuing the token. Close that token
   as soon as issuance completes, before handing it to a harness. */
export class IntegrationBrokerLease {
  private broker: LiveIntegrationBroker | null = null;
  private closed = false;
  private readonly factory: IntegrationBrokerFactory | undefined;
  private readonly workspaceId: string;

  constructor(factory: IntegrationBrokerFactory | undefined, workspaceId: string) {
    this.factory = factory;
    this.workspaceId = workspaceId;
  }

  async open(env = process.env): Promise<LiveIntegrationServer[]> {
    if (this.closed || !this.factory || !liveMode(env)) return [];
    const broker = await this.factory(this.workspaceId);
    if (this.closed) {
      await broker?.revoke();
      return [];
    }
    this.broker = broker;
    return broker?.servers ?? [];
  }

  async close() {
    this.closed = true;
    const broker = this.broker;
    this.broker = null;
    await broker?.revoke();
  }
}

interface BrokerTool {
  name: string;
  description?: string;
  inputSchema?: TSchema;
  annotations?: { readOnlyHint?: boolean };
}

async function brokerRequest(server: LiveIntegrationServer, method: string, params?: Record<string, unknown>) {
  const response = await fetch(server.controlPlaneUrl ?? server.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      authorization: `Bearer ${server.token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${server.name} is unavailable (${response.status}).`);
  const body = (await response.json()) as { result?: Record<string, unknown>; error?: unknown };
  if (body.error || !body.result) throw new Error(`${server.name} could not complete this tool call.`);
  return body.result;
}

export async function integrationTools(
  servers: LiveIntegrationServer[],
  mode: () => WorkMode,
): Promise<ToolDefinition[]> {
  const groups = await Promise.all(
    servers.map(async (server) => {
      const listed = await brokerRequest(server, "tools/list");
      const tools = Array.isArray(listed.tools) ? (listed.tools as BrokerTool[]) : [];
      return tools
        .filter((tool) => /^[a-zA-Z0-9_-]+$/.test(tool.name))
        .map((tool): ToolDefinition => ({
          name: `integration_${server.provider}_${tool.name}`,
          label: `${server.name}: ${tool.name}`,
          description: `${server.name}. ${tool.description ?? tool.name}`,
          parameters: tool.inputSchema ?? Type.Object({}),
          execute: async (_id, arguments_) => {
            if (mode() !== "build" && tool.annotations?.readOnlyHint !== true)
              throw new Error("Switch to Build mode to use an integration tool that can make changes.");
            const result = await brokerRequest(server, "tools/call", { name: tool.name, arguments: arguments_ });
            if (result.isError) throw new Error(`${server.name} could not complete this tool call.`);
            const content = Array.isArray(result.content)
              ? result.content.filter(
                  (item): item is { type: "text"; text: string } =>
                    !!item && typeof item === "object" && item.type === "text" && typeof item.text === "string",
                )
              : [];
            return { content, details: undefined };
          },
        }));
    }),
  );
  return groups.flat();
}
