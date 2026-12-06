import { z } from "zod";
import { id, json, revision, timestamp } from "./common.ts";

/* Integrations: Linear, Slack, Jira, Notion and Microsoft Teams connected to a project.
   A real connection uses a credential the person supplies (an API key, an API token or
   an incoming webhook URL), stored encrypted and never returned. Sample installs
   (sample: true) are the mock-mode demo of app-style installs and are refused in live
   mode. Outside surfaces only ever receive board-level state. */

export const integrationProvider = z.enum(["linear", "slack", "jira", "notion", "teams"]);
export type IntegrationProviderId = z.infer<typeof integrationProvider>;

export const providerInfo = z.object({
  id: integrationProvider,
  name: z.string(),
  summary: z.string(),
  scopes: z.array(z.string()),
  /* True when this server offers the simulated sample workspace (mock mode only). */
  simulated: z.boolean(),
  /* What a real connection does with this provider. */
  capability: z.enum(["import", "notify"]),
});
export type ProviderInfo = z.infer<typeof providerInfo>;

/* "failing": the provider rejected the saved credential; rotate it or disconnect. */
export const installStatus = z.enum(["connected", "failing", "disconnected"]);
/* Who a connection belongs to. A project connection is managed by project Admins and
   shared with members; a personal one is visible to and usable by its owner only. */
export const integrationScope = z.enum(["project", "personal"]);
export type IntegrationScope = z.infer<typeof integrationScope>;
export const integrationInstall = z.object({
  id,
  projectId: id.nullable(),
  scope: integrationScope,
  provider: integrationProvider,
  externalWorkspaceId: z.string(),
  externalWorkspaceName: z.string(),
  installedByUserId: z.string(),
  scopes: z.array(z.string()),
  sample: z.boolean(),
  status: installStatus,
  /* For credential connections: a short non-secret hint, the last check and its result. */
  credentialHint: z.string(),
  checkedAt: timestamp.nullable(),
  checkMessage: z.string(),
  revision,
});
export type IntegrationInstall = z.infer<typeof integrationInstall>;

export const integrationLink = z.object({
  id,
  installId: id,
  provider: integrationProvider,
  externalUserId: z.string(),
  externalUserName: z.string(),
  revision,
});
export type IntegrationLink = z.infer<typeof integrationLink>;

export const externalRefKind = z.enum([
  "task_issue",
  "project_channel",
  "task_thread",
  "task_card",
  "task_page",
  "task_session",
]);
export const integrationRef = z.object({
  id,
  installId: id,
  projectId: id,
  provider: integrationProvider,
  kind: z.string(),
  taskId: id.nullable(),
  externalId: z.string(),
  externalKey: z.string(),
  externalUrl: z.string(),
  revision,
});
export type IntegrationRef = z.infer<typeof integrationRef>;

/* A board-level summary of one inbound or outbound integration event. Provider
   payloads are not returned whole: only the summary fields below leave the server. */
export const integrationEvent = z.object({
  id,
  direction: z.enum(["inbound", "outbound"]),
  provider: integrationProvider,
  kind: z.string(),
  method: z.string().nullable(),
  taskId: id.nullable(),
  taskKey: z.string().nullable(),
  summary: z.string(),
  status: z.string(),
  createdAt: timestamp,
});
export type IntegrationEvent = z.infer<typeof integrationEvent>;

export const simulateScenario = z.enum([
  "linear_issue_delegated",
  "linear_stop",
  "slack_mention",
  "slack_confirm",
  "slack_approve",
  "slack_request_changes",
  "jira_item_assigned",
  "jira_share",
  "notion_page_shared",
  "teams_mention",
  "teams_approve",
  "teams_request_changes",
]);
export type SimulateScenario = z.infer<typeof simulateScenario>;

export const simulateResult = z.object({
  deliveryId: z.string(),
  accepted: z.boolean(),
  duplicate: z.boolean(),
});

export const mcpTokenView = z.object({
  id,
  /* The per-run token, returned once at creation and empty afterwards. */
  token: z.string(),
  providers: z.array(integrationProvider),
  workspaceId: id.nullable(),
  expiresAt: timestamp,
  revoked: z.boolean(),
  revision,
});
export type McpTokenView = z.infer<typeof mcpTokenView>;

/* One MCP server entry an agent can be configured with, reached through Veltic's
   broker so the upstream token stays in the control plane. */
export const mcpServerEntry = z.object({
  name: z.string(),
  provider: integrationProvider,
  transport: z.literal("http"),
  url: z.string(),
});
export type McpServerEntry = z.infer<typeof mcpServerEntry>;

/* The credential a person supplies to connect. Values are validated here for shape;
   the server then checks them with a real request before saving them encrypted. */
const secretValue = z.string().trim().min(8, "Paste the full value.").max(500);
export const jiraSiteHost = (value: string) => {
  const raw = value.trim().toLowerCase().replace(/\/+$/, "");
  const host = raw.replace(/^https:\/\//, "");
  const full = host.includes(".") ? host : `${host}.atlassian.net`;
  return /^[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/.test(full) ? full : null;
};
export const slackWebhookUrl = z
  .string()
  .trim()
  .max(500)
  .refine(
    (value) => /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/.test(value),
    "Use a Slack incoming webhook URL (https://hooks.slack.com/services/…).",
  );
/* Workflows trigger URLs now live on <env>.environment.api.powerplatform.com; Microsoft
   retired logic.azure.com trigger URLs for most environments on 2025-11-30, and Office 365
   connector webhooks (webhook.office.com) in May 2026. */
const teamsHosts = [".api.powerplatform.com", ".logic.azure.com"];
export const teamsWebhookUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (!url.port || url.port === "443") &&
      !url.hash &&
      teamsHosts.some((suffix) => url.hostname.toLowerCase().endsWith(suffix))
    );
  }, "Use the HTTPS URL from a Teams Workflows webhook (Post to a channel when a webhook request is received).");
export const integrationCredential = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("linear"), apiKey: secretValue }),
  z.object({
    provider: z.literal("jira"),
    site: z
      .string()
      .trim()
      .max(200)
      .refine((value) => jiraSiteHost(value) !== null, "Use your Jira Cloud site, for example acme.atlassian.net."),
    email: z.email("Use the email of the Atlassian account that owns the token.").max(200),
    apiToken: secretValue,
  }),
  z.object({ provider: z.literal("notion"), token: secretValue }),
  z.object({ provider: z.literal("slack"), webhookUrl: slackWebhookUrl }),
  z.object({ provider: z.literal("teams"), webhookUrl: teamsWebhookUrl }),
]);
export type IntegrationCredential = z.infer<typeof integrationCredential>;

/* One issue, page or database found in a connected provider, as offered for import. */
export const externalItem = z.object({
  externalId: z.string(),
  key: z.string(),
  title: z.string(),
  kind: z.enum(["issue", "page", "database"]),
  status: z.string(),
  url: z.string(),
  /* The board task already imported from this item in this project, if any. */
  taskId: id.nullable(),
  taskKey: z.string().nullable(),
});
export type ExternalItem = z.infer<typeof externalItem>;
export const importedItem = z.object({ externalId: z.string(), taskId: id, taskKey: z.string(), created: z.boolean() });

export const integrationJson = json;
