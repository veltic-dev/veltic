import { can, type Executor } from "@veltic/db";
import type { IntegrationProviderId } from "@veltic/shared";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { integrationCredentials, integrationInstalls } from "../core.ts";
import { fetchItem, ProviderError, search } from "./clients.ts";
import { providerHttp } from "./egress.ts";
import { markFailing, openCredential, type Connection } from "./ops.ts";

/* Read-only provider tools for agents through the MCP broker, backed by credential
   connections. A personal connection serves only its owner's agents; a project
   connection serves every project member's agents in that project. The credential is
   attached here, in the control plane, and never enters a sandbox. */

const importProviders: IntegrationProviderId[] = ["linear", "jira", "notion"];

export async function brokerInstalls(db: Executor, accountId: string, userId: string, projectId?: string) {
  const rows = await db
    .select()
    .from(integrationInstalls)
    .innerJoin(integrationCredentials, eq(integrationCredentials.installId, integrationInstalls.id))
    .where(
      and(
        eq(integrationInstalls.accountId, accountId),
        eq(integrationInstalls.status, "connected"),
        inArray(integrationInstalls.provider, importProviders),
        or(
          and(eq(integrationCredentials.scope, "project"), isNull(integrationCredentials.ownerUserId)),
          and(eq(integrationCredentials.scope, "personal"), eq(integrationCredentials.ownerUserId, userId)),
        ),
        ...(projectId ? [eq(integrationCredentials.projectId, projectId)] : []),
      ),
    );
  const allowed: Connection[] = [];
  for (const row of rows)
    if (await can(db, { accountId, userId }, "project.read", { projectId: row.integration_credentials.projectId }))
      allowed.push({ install: row.integration_installs, credential: row.integration_credentials });
  /* Your own connection wins over the project's for the same provider. */
  return allowed.sort(
    (a, b) => Number(b.credential.scope === "personal") - Number(a.credential.scope === "personal"),
  );
}

const tools = (provider: string) => [
  {
    name: "search_items",
    description:
      provider === "notion"
        ? "Search Notion pages and databases shared with the integration, or list a database's rows with parent_id."
        : `Search open ${provider === "linear" ? "Linear" : "Jira"} issues by text or issue key.`,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 200 },
        ...(provider === "notion" ? { parent_id: { type: "string", maxLength: 120 } } : {}),
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_item",
    description: provider === "notion" ? "Read a Notion page as Markdown." : "Read an issue's title and description.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", maxLength: 200 } },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

export async function callCredentialTool(
  db: Executor,
  current: Connection,
  tool: string,
  args: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const list = tools(current.install.provider);
  if (tool === "tools/list") return { status: 200, body: { tools: list } };
  if (!list.some((entry) => entry.name === tool)) return { status: 400, body: { error: "Unknown tool" } };
  try {
    const credential = openCredential(current);
    const http = providerHttp();
    if (tool === "search_items") {
      const items = await search(http, credential, text(args.query, 200), text(args.parent_id, 120) || undefined);
      return { status: 200, body: { result: { items } } };
    }
    const id = text(args.id, 200);
    if (!id) return { status: 400, body: { error: "id is required" } };
    const item = await fetchItem(http, credential, id);
    return { status: 200, body: { result: { item: { ...item, markdown: item.markdown.slice(0, 20_000) } } } };
  } catch (error) {
    if (error instanceof ProviderError && error.auth) await markFailing(db, current, error.message);
    return {
      status: 200,
      body: {
        isError: true,
        result: { error: error instanceof ProviderError ? error.message : "The provider could not be reached." },
      },
    };
  }
}
