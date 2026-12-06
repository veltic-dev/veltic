import {
  jiraSiteHost,
  type ExternalItem,
  type IntegrationCredential,
  type IntegrationProviderId,
} from "@veltic/shared";
import { createHash } from "node:crypto";
import type { ProviderHttp, ProviderResponse } from "./egress.ts";
import { adfToMarkdown, notionBlocksToMarkdown, notionTitle } from "./markdown.ts";

/* Real provider clients for credential connections. Each keeps the provider's own
   request shape: Linear GraphQL with a personal API key, Jira Cloud REST v3 with Basic
   email:token, Notion's REST API with an internal integration token, and Slack and
   Teams incoming webhooks. Errors never carry the credential. */

export type Credential = IntegrationCredential;
export type Item = Omit<ExternalItem, "taskId" | "taskKey">;
export interface Identity {
  externalWorkspaceId: string;
  externalWorkspaceName: string;
  /* Who the credential acts as, shown after connecting. */
  actor: string;
  hint: string;
}
export interface FullItem {
  externalId: string;
  key: string;
  title: string;
  markdown: string;
  url: string;
}
export interface Notice {
  title: string;
  text: string;
  url: string;
}
export interface LinkBack {
  externalId: string;
  key: string;
  url: string;
  title: string;
  taskId: string;
}

/* auth: the provider refused the credential, so the connection needs a new one. */
export class ProviderError extends Error {
  readonly auth: boolean;
  readonly status: number;
  constructor(message: string, auth = false, status = 0) {
    super(message);
    this.auth = auth;
    this.status = status;
  }
}

export const providerNames: Record<IntegrationProviderId, string> = {
  linear: "Linear",
  jira: "Jira",
  notion: "Notion",
  slack: "Slack",
  teams: "Microsoft Teams",
};

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const last4 = (value: string) => `…${value.slice(-4)}`;

function fail(provider: IntegrationProviderId, response: ProviderResponse, what: string): never {
  const name = providerNames[provider];
  const status = response.status;
  if (status === 401 || status === 403)
    throw new ProviderError(
      `${name} rejected the saved credential (${status}). Replace it to reconnect.`,
      true,
      status,
    );
  if (status === 404) throw new ProviderError(`${name} could not find ${what} (404).`, false, status);
  if (status === 429)
    throw new ProviderError(`${name} is rate limiting requests. Try again in a minute.`, false, status);
  throw new ProviderError(`${name} answered ${status || "without a status"} for ${what}.`, false, status);
}

const ok = (response: ProviderResponse) => response.status >= 200 && response.status < 300;

/* Linear: GraphQL at api.linear.app with the personal API key as Authorization, without
   "Bearer". A refused key answers 401 with AUTHENTICATION_ERROR; rate limits answer 429
   with RATELIMITED (linear.app/developers/graphql, linear.app/developers/rate-limiting). */
const LINEAR = "https://api.linear.app/graphql";
async function linear(http: ProviderHttp, apiKey: string, operationName: string, query: string, variables = {}) {
  const response = await http({
    provider: "linear",
    url: LINEAR,
    method: "POST",
    headers: { authorization: apiKey },
    body: { operationName, query, variables },
  });
  const errors = arr(obj(response.data).errors).map(obj);
  const codes = errors.map((error) => str(obj(error.extensions).code));
  if (codes.includes("AUTHENTICATION_ERROR") || response.status === 401)
    throw new ProviderError("Linear rejected the saved API key. Replace it to reconnect.", true);
  if (codes.includes("RATELIMITED") || response.status === 429) fail("linear", { ...response, status: 429 }, "");
  if (!ok(response)) fail("linear", response, "this request");
  if (errors.length)
    throw new ProviderError(`Linear could not complete the request: ${str(errors[0]!.message).slice(0, 200)}`);
  return obj(obj(response.data).data);
}
const linearItem = (node: Record<string, unknown>): Item => ({
  externalId: str(node.id),
  key: str(node.identifier),
  title: str(node.title),
  kind: "issue",
  status: str(obj(node.state).name),
  url: str(node.url),
});
const LINEAR_FIELDS = "id identifier title url state { name type }";

/* Jira Cloud REST v3, Basic email:API token. A token without scopes calls the person's
   site; a token with scopes (Atlassian's recommended kind) only works through the API
   gateway at api.atlassian.com/ex/jira/<cloudId>, and the site treats it as anonymous.
   The site's public /_edge/tenant_info gives the cloud id. Browse links always use the
   site. Which base a credential needs is found once with /myself and remembered. */
type JiraCredential = Extract<Credential, { provider: "jira" }>;
const jiraSite = (credential: JiraCredential) => `https://${jiraSiteHost(credential.site)}`;
const jiraHeaders = (credential: JiraCredential) => ({
  authorization: `Basic ${Buffer.from(`${credential.email.trim()}:${credential.apiToken}`).toString("base64")}`,
});
const jiraQuote = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;
const jiraBases = new Map<string, string>();
const jiraCacheKey = (credential: JiraCredential) =>
  createHash("sha256")
    .update(`${jiraSiteHost(credential.site)}\n${credential.email.trim()}\n${credential.apiToken}`)
    .digest("hex");

async function jiraMyself(http: ProviderHttp, credential: JiraCredential, base: string) {
  return http({ provider: "jira", url: `${base}/rest/api/3/myself`, method: "GET", headers: jiraHeaders(credential) });
}
async function jiraGatewayBase(http: ProviderHttp, credential: JiraCredential) {
  const tenant = await http({ provider: "jira", url: `${jiraSite(credential)}/_edge/tenant_info`, method: "GET" });
  const cloudId = str(obj(tenant.data).cloudId);
  return ok(tenant) && /^[A-Za-z0-9-]{8,64}$/.test(cloudId) ? `https://api.atlassian.com/ex/jira/${cloudId}` : null;
}
/* The signed-in Jira account and the API base that accepted the credential. */
async function jiraAccount(http: ProviderHttp, credential: JiraCredential) {
  const site = jiraSite(credential);
  let base = site;
  let response = await jiraMyself(http, credential, site);
  if (response.status === 401 || response.status === 403) {
    const gateway = await jiraGatewayBase(http, credential);
    if (gateway) {
      const viaGateway = await jiraMyself(http, credential, gateway);
      if (ok(viaGateway) || viaGateway.status !== 401) [base, response] = [gateway, viaGateway];
    }
  }
  if (response.status === 401 || response.status === 403)
    throw new ProviderError(
      `Jira rejected this email and API token (${response.status}). A token with scopes needs read:jira-user, read:jira-work and write:jira-work. Replace it to reconnect.`,
      true,
    );
  if (!ok(response)) fail("jira", response, "this account");
  jiraBases.set(jiraCacheKey(credential), base);
  return { me: obj(response.data), base };
}
export const jiraApi = async (http: ProviderHttp, credential: JiraCredential) =>
  jiraBases.get(jiraCacheKey(credential)) ?? (await jiraAccount(http, credential)).base;

/* Notion REST with an internal connection token or a personal access token (both ntn_).
   2025-09-03 split databases into data sources: search returns data_source objects and
   rows are queried at /data_sources/{id}/query. 2026-03-11 is the current version
   (developers.notion.com/reference/versioning). */
const NOTION = "https://api.notion.com/v1";
const NOTION_VERSION = "2026-03-11";
async function notion(http: ProviderHttp, token: string, method: "GET" | "POST", path: string, body?: unknown) {
  const response = await http({
    provider: "notion",
    url: `${NOTION}${path}`,
    method,
    headers: { authorization: `Bearer ${token}`, "notion-version": NOTION_VERSION },
    body,
  });
  if (!ok(response)) fail("notion", response, path.startsWith("/users") ? "this integration" : "that page");
  return obj(response.data);
}
/* A data source's rows. A database id (the one in a database's URL) is accepted too and
   resolved to its data sources, which is what older API versions queried. */
async function notionRows(http: ProviderHttp, token: string, parentId: string) {
  const query = (id: string) =>
    notion(http, token, "POST", `/data_sources/${encodeURIComponent(id)}/query`, { page_size: 25 });
  try {
    return arr((await query(parentId)).results);
  } catch (error) {
    if (!(error instanceof ProviderError) || error.status !== 404) throw error;
    const database = await notion(http, token, "GET", `/databases/${encodeURIComponent(parentId)}`);
    const sources = arr(database.data_sources)
      .map(obj)
      .map((source) => str(source.id))
      .filter(Boolean);
    if (!sources.length) throw error;
    const rows: unknown[] = [];
    for (const id of sources.slice(0, 5)) rows.push(...arr((await query(id)).results));
    return rows.slice(0, 25);
  }
}
/* Page content, following the block list's cursor for up to 300 top-level blocks. */
async function notionBlocks(http: ProviderHttp, token: string, pageId: string) {
  const blocks: Array<Record<string, unknown>> = [];
  let cursor = "";
  for (let page = 0; page < 3; page++) {
    const list = await notion(
      http,
      token,
      "GET",
      `/blocks/${encodeURIComponent(pageId)}/children?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    blocks.push(...arr(list.results).map(obj));
    cursor = list.has_more === true ? str(list.next_cursor) : "";
    if (!cursor) break;
  }
  return blocks;
}
const notionItem = (row: Record<string, unknown>): Item => {
  const database = row.object === "data_source" || row.object === "database";
  return {
    externalId: str(row.id),
    key: database ? "Database" : "Page",
    title: notionTitle(row) || "Untitled",
    kind: database ? "database" : "page",
    status: "",
    url: str(row.url),
  };
};

/* Slack and Teams: one channel's incoming webhook. */
function slackMessage(notice: Notice) {
  return {
    text: `${notice.title}: ${notice.text}`.slice(0, 3000),
    blocks: [
      { type: "section", text: { type: "plain_text", text: notice.text.slice(0, 2900), emoji: false } },
      {
        type: "actions",
        elements: [{ type: "button", text: { type: "plain_text", text: "Open in Veltic" }, url: notice.url }],
      },
    ],
  };
}
function teamsMessage(notice: Notice) {
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            { type: "TextBlock", text: notice.title.slice(0, 200), weight: "Bolder", wrap: true },
            { type: "TextBlock", text: notice.text.slice(0, 2900), wrap: true },
          ],
          actions: [{ type: "Action.OpenUrl", title: "Open in Veltic", url: notice.url }],
        },
      },
    ],
  };
}
async function postWebhook(http: ProviderHttp, provider: "slack" | "teams", webhookUrl: string, notice: Notice) {
  const response = await http({
    provider,
    url: webhookUrl,
    method: "POST",
    body: provider === "slack" ? slackMessage(notice) : teamsMessage(notice),
  });
  if (ok(response)) return;
  /* Slack answers a plain-text error code: 403 invalid_token or action_prohibited, 404
     no_service or channel_not_found, 410 channel_is_archived for a webhook that can no
     longer post; 400 invalid_payload or no_text for a bad message
     (docs.slack.dev/messaging/sending-messages-using-incoming-webhooks). Teams Workflows
     answer 202 when accepted; Microsoft does not document its refusals, so 401, 403 and
     404 are treated as a webhook that is gone or no longer open to anyone. */
  const reason = provider === "slack" && /^[a-z_]{2,60}$/.test(response.text.trim()) ? `: ${response.text.trim()}` : "";
  if ([401, 403, 404, 410].includes(response.status))
    throw new ProviderError(
      `${providerNames[provider]} refused the webhook (${response.status}${reason}). Create a new one and replace it.`,
      true,
    );
  if (response.status === 400 && reason) throw new ProviderError(`Slack refused the message (400${reason}).`);
  fail(provider, response, "the message");
}
const webhookHint = (url: string) => `${new URL(url).hostname} ${last4(new URL(url).pathname)}`;

export async function identify(http: ProviderHttp, credential: Credential, projectName: string): Promise<Identity> {
  switch (credential.provider) {
    case "linear": {
      const data = await linear(
        http,
        credential.apiKey,
        "VelticViewer",
        "query VelticViewer { viewer { id name email } organization { id name urlKey } }",
      );
      const organization = obj(data.organization);
      if (!str(organization.id)) throw new ProviderError("Linear did not return a workspace for this API key.");
      return {
        externalWorkspaceId: str(organization.id),
        externalWorkspaceName: str(organization.name) || str(organization.urlKey),
        actor: str(obj(data.viewer).name) || str(obj(data.viewer).email),
        hint: last4(credential.apiKey),
      };
    }
    case "jira": {
      const { me } = await jiraAccount(http, credential);
      if (!str(me.accountId)) throw new ProviderError("Jira did not return an account for this email and token.");
      const host = jiraSiteHost(credential.site)!;
      return {
        externalWorkspaceId: host,
        externalWorkspaceName: host,
        actor: str(me.displayName) || credential.email,
        hint: `${credential.email.trim()} ${last4(credential.apiToken)}`,
      };
    }
    case "notion": {
      const me = await notion(http, credential.token, "GET", "/users/me");
      const bot = obj(me.bot);
      if (me.type !== "bot") throw new ProviderError("Use an internal integration token from Notion.");
      const workspaceName = str(bot.workspace_name);
      return {
        externalWorkspaceId: str(bot.workspace_id) || `workspace:${workspaceName || str(me.id)}`,
        externalWorkspaceName: workspaceName || "Notion workspace",
        actor: str(me.name) || "Notion integration",
        hint: last4(credential.token),
      };
    }
    case "slack":
    case "teams": {
      await postWebhook(http, credential.provider, credential.webhookUrl, {
        title: "Veltic connected",
        text: `Veltic will post ${projectName} updates here: reviews ready, merges and finished tasks.`,
        url: process.env.WEB_ORIGIN ?? "http://localhost:5180",
      });
      return {
        /* One channel per project: rotating the webhook keeps this connection. */
        externalWorkspaceId: "channel-webhook",
        externalWorkspaceName: credential.provider === "slack" ? "Slack channel" : "Teams channel",
        actor: "",
        hint: webhookHint(credential.webhookUrl),
      };
    }
  }
}

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

export async function search(
  http: ProviderHttp,
  credential: Credential,
  query: string,
  parentId?: string,
): Promise<Item[]> {
  switch (credential.provider) {
    case "linear": {
      const [team, number] = ISSUE_KEY.test(query) ? query.toUpperCase().split("-") : [];
      const filter = team
        ? { team: { key: { eq: team } }, number: { eq: Number(number) } }
        : {
            state: { type: { nin: ["completed", "canceled"] } },
            ...(query ? { title: { containsIgnoreCase: query } } : {}),
          };
      const data = await linear(
        http,
        credential.apiKey,
        "VelticIssues",
        `query VelticIssues($filter: IssueFilter) { issues(first: 25, filter: $filter, orderBy: updatedAt) { nodes { ${LINEAR_FIELDS} } } }`,
        { filter },
      );
      return arr(obj(data.issues).nodes).map(obj).map(linearItem);
    }
    case "jira": {
      const jql = ISSUE_KEY.test(query)
        ? `key = ${query.toUpperCase()}`
        : `statusCategory != Done${query ? ` AND text ~ ${jiraQuote(query)}` : ""} ORDER BY updated DESC`;
      /* Enhanced search: bounded JQL only, one page of up to 25 (nextPageToken pages on,
         startAt and total are gone). A key that does not exist is a 400. */
      const response = await http({
        provider: "jira",
        url: `${await jiraApi(http, credential)}/rest/api/3/search/jql`,
        method: "POST",
        headers: jiraHeaders(credential),
        body: { jql, maxResults: 25, fields: ["summary", "status"] },
      });
      if (response.status === 400 && ISSUE_KEY.test(query)) return [];
      if (!ok(response)) fail("jira", response, "issues");
      const base = jiraSite(credential);
      return arr(obj(response.data).issues)
        .map(obj)
        .map((issue) => ({
          externalId: str(issue.id),
          key: str(issue.key),
          title: str(obj(issue.fields).summary),
          kind: "issue" as const,
          status: str(obj(obj(issue.fields).status).name),
          url: `${base}/browse/${str(issue.key)}`,
        }));
    }
    case "notion": {
      if (parentId)
        return (await notionRows(http, credential.token, parentId))
          .map(obj)
          .filter((row) => row.object === "page")
          .map(notionItem);
      const found = await notion(http, credential.token, "POST", "/search", {
        ...(query ? { query } : {}),
        page_size: 25,
        sort: { direction: "descending", timestamp: "last_edited_time" },
      });
      return arr(found.results)
        .map(obj)
        .filter((row) => row.object === "page" || row.object === "data_source")
        .map(notionItem);
    }
    default:
      throw new ProviderError(`${providerNames[credential.provider]} only receives notifications.`);
  }
}

export async function fetchItem(http: ProviderHttp, credential: Credential, externalId: string): Promise<FullItem> {
  switch (credential.provider) {
    case "linear": {
      const data = await linear(
        http,
        credential.apiKey,
        "VelticIssue",
        "query VelticIssue($id: String!) { issue(id: $id) { id identifier title description url } }",
        { id: externalId },
      );
      const issue = obj(data.issue);
      if (!str(issue.id)) throw new ProviderError("Linear could not find that issue.");
      return {
        externalId: str(issue.id),
        key: str(issue.identifier),
        title: str(issue.title),
        markdown: str(issue.description),
        url: str(issue.url),
      };
    }
    case "jira": {
      const response = await http({
        provider: "jira",
        url: `${await jiraApi(http, credential)}/rest/api/3/issue/${encodeURIComponent(externalId)}?fields=summary,description`,
        method: "GET",
        headers: jiraHeaders(credential),
      });
      if (!ok(response)) fail("jira", response, "that issue");
      const issue = obj(response.data);
      const fields = obj(issue.fields);
      return {
        externalId: str(issue.id),
        key: str(issue.key),
        title: str(fields.summary),
        markdown: adfToMarkdown(fields.description),
        url: `${jiraSite(credential)}/browse/${str(issue.key)}`,
      };
    }
    case "notion": {
      const page = await notion(http, credential.token, "GET", `/pages/${encodeURIComponent(externalId)}`);
      const blocks = await notionBlocks(http, credential.token, externalId);
      return {
        externalId: str(page.id),
        key: "Page",
        title: notionTitle(page) || "Untitled",
        markdown: notionBlocksToMarkdown(blocks),
        url: str(page.url),
      };
    }
    default:
      throw new ProviderError(`${providerNames[credential.provider]} only receives notifications.`);
  }
}

/* Puts a link to the Veltic task on the source issue. Notion pages are not written. */
export async function linkBack(http: ProviderHttp, credential: Credential, link: LinkBack) {
  if (credential.provider === "linear") {
    const data = await linear(
      http,
      credential.apiKey,
      "VelticLinkBack",
      "mutation VelticLinkBack($issueId: String!, $url: String!, $title: String!) { attachmentLinkURL(issueId: $issueId, url: $url, title: $title) { success } }",
      { issueId: link.externalId, url: link.url, title: link.title },
    );
    if (obj(data.attachmentLinkURL).success !== true) throw new ProviderError("Linear did not add the link.");
    return;
  }
  if (credential.provider === "jira") {
    const response = await http({
      provider: "jira",
      url: `${await jiraApi(http, credential)}/rest/api/3/issue/${encodeURIComponent(link.key)}/remotelink`,
      method: "POST",
      headers: jiraHeaders(credential),
      /* The global id makes a repeated delivery update the same link. */
      body: { globalId: `veltic-task=${link.taskId}`, object: { url: link.url, title: link.title } },
    });
    if (!ok(response)) fail("jira", response, "that issue");
    return;
  }
  throw new ProviderError(`${providerNames[credential.provider]} has no link back.`);
}

export async function notify(http: ProviderHttp, credential: Credential, notice: Notice) {
  if (credential.provider !== "slack" && credential.provider !== "teams")
    throw new ProviderError(`${providerNames[credential.provider]} does not receive notifications.`);
  await postWebhook(http, credential.provider, credential.webhookUrl, notice);
}

export const capability = (provider: IntegrationProviderId) =>
  provider === "slack" || provider === "teams" ? ("notify" as const) : ("import" as const);
