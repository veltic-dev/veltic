import type { IntegrationProviderId } from "@veltic/shared";
import type { ProviderRequest } from "./egress.ts";

/* Veltic's built-in test provider: deterministic Linear, Jira, Notion, Slack and Teams
   answers in the providers' documented response shapes, status codes, error bodies,
   pagination cursors and rate-limit headers (checked against the live docs on
   2026-11-13; the sources are cited per provider below). Mock mode uses it in process
   and the API tests serve it over HTTP (test/integration-provider-fake.ts), so the real
   clients are exercised end to end. test/integrations-live.test.ts proves the same
   clients against the real services. Workspace names say "test provider" so a mock
   connection is never mistaken for a real one. Credentials containing "invalid" are
   refused, as a revoked key would be. */

export interface FakeResponse {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const str = (value: unknown) => (typeof value === "string" ? value : "");
const json = (status: number, body: unknown, headers?: Record<string, string>): FakeResponse => ({
  status,
  body,
  ...(headers ? { headers } : {}),
});

/* One page of `rows` from a cursor that is the id of the page's first row. */
function paginate<T extends { id: string }>(rows: T[], size: number, cursor: string) {
  const start = cursor
    ? Math.max(
        0,
        rows.findIndex((row) => row.id === cursor),
      )
    : 0;
  const page = rows.slice(start, start + size);
  const next = rows[start + size]?.id ?? null;
  return { page, next };
}

/* Linear (linear.app/developers/graphql, /rate-limiting): a refused key is HTTP 401 with
   AUTHENTICATION_ERROR; a key sent as "Bearer" is 400 INPUT_ERROR; rate limits are 429
   RATELIMITED with Retry-After and X-RateLimit-Requests-* headers. */
const linearAuthError = {
  errors: [
    {
      message: "Authentication required, not authenticated",
      extensions: {
        type: "authentication error",
        code: "AUTHENTICATION_ERROR",
        statusCode: 401,
        userError: true,
        userPresentableMessage: "You need to authenticate to access this operation.",
      },
    },
  ],
};
const linearIssues = [
  {
    id: "7d1c5a40-0000-4000-8000-000000000101",
    identifier: "ENG-101",
    title: "Fix the checkout button on Safari",
    description:
      "The **Pay** button does nothing on Safari 17.\n\n- Reproduce on /checkout\n- Expect the payment sheet",
    url: "https://linear.app/acme/issue/ENG-101/fix-the-checkout-button-on-safari",
    state: { name: "Todo", type: "unstarted" },
    team: "ENG",
    number: 101,
  },
  {
    id: "7d1c5a40-0000-4000-8000-000000000102",
    identifier: "ENG-102",
    title: "Add CSV export to reports",
    description: "Reports need a CSV download with the visible columns.",
    url: "https://linear.app/acme/issue/ENG-102/add-csv-export-to-reports",
    state: { name: "In Progress", type: "started" },
    team: "ENG",
    number: 102,
  },
  {
    id: "7d1c5a40-0000-4000-8000-000000000103",
    identifier: "ENG-103",
    title: "Refresh the onboarding copy",
    description: "Done last sprint.",
    url: "https://linear.app/acme/issue/ENG-103/refresh-the-onboarding-copy",
    state: { name: "Done", type: "completed" },
    team: "ENG",
    number: 103,
  },
];

const linearAttachments = new Map<string, string>();

function linear(input: ProviderRequest): FakeResponse {
  const key = str(input.headers?.authorization);
  if (key.startsWith("Bearer lin_api_"))
    return json(400, {
      errors: [
        {
          message: "It looks like you're trying to use an API key as a Bearer token. Remove the Bearer prefix.",
          extensions: { type: "invalid input", code: "INPUT_ERROR", statusCode: 400, userError: true },
        },
      ],
    });
  if (!key.startsWith("lin_api_") || key.includes("invalid")) return json(401, linearAuthError);
  const body = obj(input.body);
  const variables = obj(body.variables);
  const other = key.includes("other");
  switch (body.operationName) {
    case "VelticViewer":
      return json(200, {
        data: {
          viewer: {
            id: "fake-linear-user",
            name: key.includes("rotated") ? "Rotated Key" : "Test User",
            email: "test@acme.test",
          },
          organization: other
            ? { id: "fake-linear-org-globex", name: "Globex (test provider)", urlKey: "globex" }
            : { id: "fake-linear-org-acme", name: "Acme (test provider)", urlKey: "acme" },
        },
      });
    case "VelticIssues": {
      const filter = obj(variables.filter);
      const query = str(obj(filter.title).containsIgnoreCase).toLowerCase();
      const team = str(obj(obj(filter.team).key).eq);
      const number = obj(filter.number).eq;
      const nodes = linearIssues
        .filter((issue) =>
          team
            ? issue.team === team && issue.number === number
            : !["completed", "canceled"].includes(issue.state.type) && issue.title.toLowerCase().includes(query),
        )
        .map(({ id, identifier, title, url, state }) => ({ id, identifier, title, url, state }));
      return json(200, { data: { issues: { nodes } } });
    }
    case "VelticIssue": {
      // issue(id:) takes a UUID or an identifier such as ENG-123 and fails when it is not found.
      const issue = linearIssues.find((row) => row.id === variables.id || row.identifier === variables.id);
      if (!issue)
        return json(200, {
          data: null,
          errors: [{ message: "Entity not found: Issue", extensions: { type: "invalid input", code: "INPUT_ERROR" } }],
        });
      const { id, identifier, title, description, url } = issue;
      return json(200, { data: { issue: { id, identifier, title, description, url } } });
    }
    case "VelticLinkBack": {
      const issue = linearIssues.find((row) => row.id === variables.issueId || row.identifier === variables.issueId);
      if (!issue)
        return json(200, {
          data: null,
          errors: [{ message: "Entity not found: Issue", extensions: { type: "invalid input", code: "INPUT_ERROR" } }],
        });
      // Linking the same URL to the same issue again updates the one attachment.
      const url = str(variables.url);
      const id = linearAttachments.get(url) ?? `fake-attachment-${issue.number}-${linearAttachments.size + 1}`;
      linearAttachments.set(url, id);
      return json(200, { data: { attachmentLinkURL: { success: true, attachment: { id } } } });
    }
    default:
      // The live contract suite's own clean-up queries, run against this fake in INTEGRATIONS_LIVE=fake.
      if (str(body.query).includes("attachmentsForURL")) {
        const id = linearAttachments.get(str(variables.url));
        return json(200, { data: { attachmentsForURL: { nodes: id ? [{ id }] : [] } } });
      }
      if (str(body.query).includes("attachmentDelete")) {
        const url = [...linearAttachments].find(([, id]) => id === variables.id)?.[0];
        if (url === undefined)
          return json(200, {
            data: null,
            errors: [
              { message: "Entity not found: Attachment", extensions: { type: "invalid input", code: "INPUT_ERROR" } },
            ],
          });
        linearAttachments.delete(url);
        return json(200, { data: { attachmentDelete: { success: true } } });
      }
      return json(400, {
        errors: [{ message: "Unknown operation", extensions: { type: "invalid input", code: "INPUT_ERROR" } }],
      });
  }
}

/* Jira Cloud REST v3 (developer.atlassian.com/cloud/jira/platform/rest/v3, its OpenAPI
   document, and /rate-limiting): /search/jql needs a bounded query, pages with
   nextPageToken (absent on the last page, isLast true), defaults to 50 results and
   returns only ids unless fields are named. Scoped API tokens are anonymous on the
   site and work through api.atlassian.com/ex/jira/<cloudId>; /_edge/tenant_info gives
   the cloud id without auth. 429s carry Retry-After and X-RateLimit-* headers. */
const adf = (...paragraphs: string[]) => ({
  type: "doc",
  version: 1,
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});
const jiraIssues = [
  {
    id: "10007",
    key: "KAN-7",
    summary: "Search results ignore accents",
    status: "To Do",
    done: false,
    description: adf("Searching for cafe should find café.", "Affects the product search box."),
  },
  {
    id: "10008",
    key: "KAN-8",
    summary: "Invoice PDF shows the wrong VAT rate",
    status: "In Progress",
    done: false,
    description: adf("German invoices print 19% for reduced-rate items."),
  },
  { id: "10009", key: "KAN-9", summary: "Retire the old status page", status: "Done", done: true, description: null },
];
export const FAKE_JIRA_CLOUD_ID = "0b5c3e1a-0000-4000-8000-00000000c10d";
const jiraUnauthorized = () =>
  json(401, { errorMessages: ["Client must be authenticated to access this resource."], errors: {} });
const remoteLinks = new Map<string, Array<{ id: number; globalId: string; object: unknown }>>();
let remoteLinkId = 1;

function jira(input: ProviderRequest, url: URL): FakeResponse {
  const gateway = url.host === "api.atlassian.com";
  const prefix = gateway ? `/ex/jira/${FAKE_JIRA_CLOUD_ID}` : "";
  if (!gateway && url.pathname === "/_edge/tenant_info" && input.method === "GET")
    return json(200, { cloudId: FAKE_JIRA_CLOUD_ID });
  if (gateway && !url.pathname.startsWith(`${prefix}/`)) return json(404, { errorMessages: ["Not found"], errors: {} });
  const path = url.pathname.slice(prefix.length);
  const auth = Buffer.from(str(input.headers?.authorization).replace(/^Basic /, ""), "base64").toString();
  const scoped = auth.includes("scoped");
  if (auth && (!auth.includes(":") || auth.includes("invalid"))) return jiraUnauthorized();
  // A scoped token on the site URL is ignored: the request is anonymous.
  const anonymous = !auth || (scoped && !gateway);
  if (path === "/rest/api/3/myself" && input.method === "GET")
    return anonymous
      ? jiraUnauthorized()
      : json(200, {
          accountId: "fake-jira-account",
          accountType: "atlassian",
          active: true,
          displayName: "Test User",
          emailAddress: auth.split(":")[0],
        });
  if (path === "/rest/api/3/search/jql" && input.method === "POST") {
    const body = obj(input.body);
    const jql = str(body.jql).trim();
    if (!jql || /^order by/i.test(jql))
      return json(400, {
        errorMessages: ["Unbounded JQL queries are not allowed here. Please add a search restriction to your query."],
        errors: {},
      });
    if ("startAt" in body) return json(400, { errorMessages: ['Unrecognized field "startAt".'], errors: {} });
    const key = /^key = (\S+)$/.exec(jql)?.[1];
    if (key && !jiraIssues.some((issue) => issue.key === key))
      return json(400, {
        errorMessages: [`An issue with key '${key}' does not exist for field 'key'.`],
        errors: {},
        warningMessages: [],
      });
    const text = /text ~ "((?:[^"\\]|\\.)*)"/.exec(jql)?.[1]?.replace(/\\(.)/g, "$1").toLowerCase() ?? "";
    const fields = Array.isArray(body.fields) ? (body.fields as string[]) : [];
    const matches = anonymous
      ? []
      : jiraIssues.filter((issue) =>
          key ? issue.key === key : !issue.done && (!text || issue.summary.toLowerCase().includes(text)),
        );
    const size = Math.min(Math.max(Number(body.maxResults) || 50, 1), 5000);
    const { page, next } = paginate(matches, size, str(body.nextPageToken).replace(/^page-/, ""));
    const issues = page.map((issue) =>
      fields.length
        ? {
            id: issue.id,
            key: issue.key,
            fields: {
              ...(fields.includes("summary") ? { summary: issue.summary } : {}),
              ...(fields.includes("status") ? { status: { name: issue.status } } : {}),
            },
          }
        : { id: issue.id },
    );
    return json(200, next ? { issues, nextPageToken: `page-${next}`, isLast: false } : { issues, isLast: true });
  }
  const issueMatch = /^\/rest\/api\/3\/issue\/([^/]+)(\/remotelink)?$/.exec(path);
  const issue = jiraIssues.find((row) => row.id === issueMatch?.[1] || row.key === issueMatch?.[1]);
  if (issueMatch && (!issue || anonymous))
    return json(404, { errorMessages: ["Issue does not exist or you do not have permission to see it."], errors: {} });
  if (issue && issueMatch?.[2]) {
    const links = remoteLinks.get(issue.id) ?? [];
    remoteLinks.set(issue.id, links);
    const globalId = url.searchParams.get("globalId") ?? "";
    if (input.method === "POST") {
      const body = obj(input.body);
      const object = obj(body.object);
      if (!str(object.url) || !str(object.title))
        return json(400, { errorMessages: [], errors: { object: "The remote object needs a url and a title." } });
      const existing = links.find((link) => str(body.globalId) && link.globalId === body.globalId);
      if (existing) {
        existing.object = object;
        return json(200, { id: existing.id, self: `${url.origin}${url.pathname}/${existing.id}` });
      }
      const id = remoteLinkId++;
      links.push({ id, globalId: str(body.globalId), object });
      return json(201, { id, self: `${url.origin}${url.pathname}/${id}` });
    }
    if (input.method === "GET") {
      if (!globalId) return json(200, links);
      const found = links.find((link) => link.globalId === globalId);
      return found ? json(200, found) : json(404, { errorMessages: ["No remote link found."], errors: {} });
    }
    if (input.method === "DELETE") {
      if (!globalId) return json(400, { errorMessages: ["A global ID must be provided."], errors: {} });
      const index = links.findIndex((link) => link.globalId === globalId);
      if (index < 0) return json(404, { errorMessages: ["No remote link found."], errors: {} });
      links.splice(index, 1);
      return { status: 204, body: "" };
    }
  }
  if (issue && input.method === "GET")
    return json(200, {
      id: issue.id,
      key: issue.key,
      fields: { summary: issue.summary, description: issue.description },
    });
  return json(404, { errorMessages: ["Not found"], errors: {} });
}

/* Notion (developers.notion.com/reference: versioning, upgrade guides 2025-09-03 and
   2026-03-11, status-codes, request-limits, post-search, query-a-data-source,
   retrieve-a-database, get-block-children, get-self). Databases hold data sources:
   search returns page and data_source objects, rows come from
   POST /data_sources/{id}/query, GET /databases/{id} lists its data sources, and the old
   /databases/{id}/query path is gone. Lists page with start_cursor, next_cursor and
   has_more (page_size up to 100). Errors are {object: "error", status, code, message,
   request_id}; 429 rate_limited carries Retry-After. The fake serves only versions from
   2025-09-03 on, so a regression to the old database model fails loudly. */
const NOTION_DB = "2b0c1f6e-0000-4000-8000-0000000000db";
const NOTION_DS = "2b0c1f6e-0000-4000-8000-0000000000d5";
const titleProperty = (text: string) => ({
  id: "title",
  type: "title",
  title: [{ type: "text", text: { content: text, link: null }, plain_text: text }],
});
const paragraph = (text: string) => ({
  object: "block",
  type: "paragraph",
  paragraph: { rich_text: [{ type: "text", plain_text: text }] },
});
const notionPages: Record<string, { title: string; parent: string; blocks: Array<Record<string, unknown>> }> = {
  "2b0c1f6e-0000-4000-8000-0000000000a1": {
    title: "Checkout redesign brief",
    parent: "",
    blocks: [
      { type: "heading_2", heading_2: { rich_text: [{ plain_text: "Goal" }] } },
      paragraph("One page checkout with saved cards."),
      { type: "bulleted_list_item", bulleted_list_item: { rich_text: [{ plain_text: "Keep the cart visible" }] } },
      { type: "to_do", to_do: { rich_text: [{ plain_text: "Design review" }], checked: false } },
    ],
  },
  "2b0c1f6e-0000-4000-8000-0000000000b1": {
    title: "Dark mode",
    parent: NOTION_DS,
    blocks: [paragraph("Requested by 14 customers.")],
  },
  "2b0c1f6e-0000-4000-8000-0000000000b2": {
    title: "Export to Sheets",
    parent: NOTION_DS,
    // Longer than one 100-block page, so imports must follow next_cursor.
    blocks: Array.from({ length: 120 }, (_, i) => paragraph(`Step ${i + 1}`)),
  },
};
const notionUrl = (title: string, id: string) =>
  `https://www.notion.so/${title.replace(/\W+/g, "-")}-${id.replace(/-/g, "")}`;
const notionPage = (id: string) => ({
  object: "page",
  id,
  url: notionUrl(notionPages[id]!.title, id),
  in_trash: false,
  parent: notionPages[id]!.parent
    ? { type: "data_source_id", data_source_id: NOTION_DS, database_id: NOTION_DB }
    : { type: "workspace", workspace: true },
  properties: { Name: titleProperty(notionPages[id]!.title) },
});
const richTitle = (text: string) => [{ type: "text", text: { content: text, link: null }, plain_text: text }];
const notionDataSource = {
  object: "data_source",
  id: NOTION_DS,
  title: richTitle("Product requests"),
  url: notionUrl("Product requests", NOTION_DS),
  in_trash: false,
  parent: { type: "database_id", database_id: NOTION_DB },
  database_parent: { type: "workspace", workspace: true },
  properties: { Name: { id: "title", name: "Name", type: "title", title: {} } },
};
const notionDatabase = {
  object: "database",
  id: NOTION_DB,
  title: richTitle("Product requests"),
  url: notionUrl("Product requests", NOTION_DB),
  in_trash: false,
  parent: { type: "workspace", workspace: true },
  data_sources: [{ id: NOTION_DS, name: "Product requests" }],
};
const NOTION_CODES: Record<number, string> = {
  400: "validation_error",
  401: "unauthorized",
  403: "restricted_resource",
  404: "object_not_found",
  409: "conflict_error",
  429: "rate_limited",
  500: "internal_server_error",
  502: "bad_gateway",
  503: "service_unavailable",
  504: "gateway_timeout",
};
const notionError = (status: number, message: string, code = NOTION_CODES[status] ?? "internal_server_error") =>
  json(
    status,
    {
      object: "error",
      status,
      code,
      message,
      request_id: "00000000-0000-4000-8000-00000000fake",
      ...(status === 429 ? { additional_data: { retry_after: 1, rate_limit_reason: "connection_rate_limit" } } : {}),
    },
    status === 429 ? { "retry-after": "1" } : undefined,
  );
const notionList = <T extends { id: string }>(rows: T[], type: string, size: number, cursor: string) => {
  const { page, next } = paginate(rows, size, cursor);
  return json(200, { object: "list", results: page, next_cursor: next, has_more: next !== null, type, [type]: {} });
};
const notionSize = (value: unknown) => {
  const size = value === undefined || value === null || value === "" ? 100 : Number(value);
  return Number.isInteger(size) && size >= 1 && size <= 100 ? size : null;
};

function notion(input: ProviderRequest, url: URL): FakeResponse {
  const token = str(input.headers?.authorization).replace(/^Bearer /, "");
  const version = str(input.headers?.["notion-version"]);
  if (!version)
    return notionError(
      400,
      "Notion-Version header failed validation: Notion-Version header should be defined.",
      "missing_version",
    );
  if (version < "2025-09-03")
    return notionError(400, `The test provider serves Notion-Version 2025-09-03 and later, not ${version}.`);
  if (!/^(?:secret_|ntn_)/.test(token) || token.includes("invalid")) return notionError(401, "API token is invalid.");
  const path = url.pathname.replace(/^\/v1/, "");
  const body = obj(input.body);
  if (path === "/users/me")
    return json(200, {
      object: "user",
      id: "fake-notion-bot",
      type: "bot",
      name: "Veltic",
      avatar_url: null,
      bot: {
        owner: { type: "workspace", workspace: true },
        workspace_id: "fake-notion-workspace",
        workspace_name: "Acme Docs (test provider)",
        workspace_limits: { max_file_upload_size_in_bytes: 5_242_880 },
      },
    });
  if (path === "/search" && input.method === "POST") {
    const size = notionSize(body.page_size);
    if (size === null) return notionError(400, "body.page_size should be between 1 and 100.");
    const filter = obj(body.filter);
    const only = str(filter.value);
    if (filter.property === "object" && !["page", "data_source"].includes(only))
      return notionError(400, 'body.filter.value should be `"page"` or `"data_source"`.');
    const query = str(body.query).toLowerCase();
    const rows = [
      ...Object.keys(notionPages)
        .filter((id) => !notionPages[id]!.parent)
        .map(notionPage),
      notionDataSource,
    ]
      .filter((row) => !only || row.object === only)
      .filter((row) =>
        (row.object === "data_source" ? "Product requests" : notionPages[row.id]!.title).toLowerCase().includes(query),
      );
    return notionList<{ id: string }>(rows, "page_or_data_source", size, str(body.start_cursor));
  }
  if (/^\/databases\/[^/]+\/query$/.test(path)) return notionError(400, "Invalid request URL.", "invalid_request_url");
  const database = /^\/databases\/([^/]+)$/.exec(path)?.[1];
  if (database && input.method === "GET")
    return database === NOTION_DB
      ? json(200, notionDatabase)
      : notionError(
          404,
          `Could not find database with ID: ${database}. Make sure the relevant pages and databases are shared with your integration.`,
        );
  const source = /^\/data_sources\/([^/]+)\/query$/.exec(path)?.[1];
  if (source && input.method === "POST") {
    if (source !== NOTION_DS)
      return notionError(
        404,
        `Could not find data_source with ID: ${source}. Make sure the relevant pages and databases are shared with your integration.`,
      );
    const size = notionSize(body.page_size);
    if (size === null) return notionError(400, "body.page_size should be between 1 and 100.");
    const rows = Object.keys(notionPages)
      .filter((id) => notionPages[id]!.parent === NOTION_DS)
      .map(notionPage);
    return notionList(rows, "page_or_data_source", size, str(body.start_cursor));
  }
  const page = /^\/pages\/([^/]+)$/.exec(path)?.[1];
  if (page && input.method === "GET")
    return notionPages[page] ? json(200, notionPage(page)) : notionError(404, `Could not find page with ID: ${page}.`);
  const blocks = /^\/blocks\/([^/]+)\/children$/.exec(path)?.[1];
  if (blocks && input.method === "GET") {
    if (!notionPages[blocks]) return notionError(404, `Could not find block with ID: ${blocks}.`);
    const size = notionSize(url.searchParams.get("page_size"));
    if (size === null) return notionError(400, "page_size should be between 1 and 100.");
    const rows = notionPages[blocks].blocks.map((block, index) => ({
      ...block,
      id: `${blocks.slice(0, 24)}${String(index).padStart(12, "0")}`,
    }));
    return notionList(rows, "block", size, url.searchParams.get("start_cursor") ?? "");
  }
  return notionError(400, "Invalid request URL.", "invalid_request_url");
}

/* Slack incoming webhooks (docs.slack.dev/messaging/sending-messages-using-incoming-webhooks,
   changelog 2016-05-17, apis/web-api/rate-limits): 200 "ok" as plain text; refusals are
   plain-text codes: 400 invalid_payload or no_text, 403 invalid_token or
   action_prohibited, 404 no_service or channel_not_found, 410 channel_is_archived;
   about one message per second, then 429 with Retry-After. */
const text = (status: number, body: string, headers?: Record<string, string>): FakeResponse => ({
  status,
  body,
  ...(headers ? { headers } : {}),
});
function slack(input: ProviderRequest, url: URL): FakeResponse {
  if (!/^\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/.test(url.pathname)) return text(404, "no_service");
  if (/invalid/i.test(url.pathname)) return text(404, "no_service");
  if (input.method !== "POST") return text(405, "invalid_method");
  const body = obj(input.body);
  if (!str(body.text) && !Array.isArray(body.blocks)) return text(400, "no_text");
  return text(200, "ok");
}

/* Teams Workflows (learn.microsoft.com/microsoftteams/platform/webhooks-and-connectors/
   how-to/add-incoming-webhook and /connectors/teams#microsoft-teams-webhook): POST a
   {type: "message", attachments: [Adaptive Card]} body; the trigger accepts with 202 and
   an empty body. Microsoft does not document the refusals; a removed flow is answered
   here as 404, as Power Automate does for an unknown workflow. */
function teams(input: ProviderRequest, url: URL): FakeResponse {
  if (/invalid/i.test(url.href))
    return json(404, { error: { code: "WorkflowNotFound", message: "The workflow could not be found." } });
  if (input.method !== "POST")
    return json(405, { error: { code: "TriggerRequestMethodNotValid", message: "Only POST is supported." } });
  return { status: 202, body: "" };
}

export function fakeProviderResponse(input: ProviderRequest): FakeResponse {
  const url = new URL(input.url);
  switch (input.provider) {
    case "linear":
      return linear(input);
    case "jira":
      return jira(input, url);
    case "notion":
      return notion(input, url);
    case "slack":
      return slack(input, url);
    case "teams":
      return teams(input, url);
  }
}

/* A provider's own answer for a forced failure status, headers included, so tests that
   simulate outages and rate limits see what the real service sends. */
export function fakeProviderFailure(provider: IntegrationProviderId, status: number): FakeResponse {
  switch (provider) {
    case "linear":
      if (status === 401) return json(401, linearAuthError);
      if (status === 429)
        return json(
          429,
          { errors: [{ message: "Rate limit exceeded", extensions: { type: "ratelimited", code: "RATELIMITED" } }] },
          {
            "retry-after": "60",
            "x-ratelimit-requests-limit": "2500",
            "x-ratelimit-requests-remaining": "0",
            "x-ratelimit-requests-reset": String(Date.UTC(2026, 10, 13, 12)),
          },
        );
      return json(status, {
        errors: [{ message: "Internal server error", extensions: { code: "INTERNAL_SERVER_ERROR" } }],
      });
    case "jira":
      if (status === 401) return jiraUnauthorized();
      if (status === 429)
        return json(
          429,
          { errorMessages: ["Rate limit exceeded."], errors: {} },
          {
            "retry-after": "5",
            "x-ratelimit-limit": "350",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": "2026-11-13T12:00:00Z",
            "ratelimit-reason": "jira-burst-based",
          },
        );
      return json(status, { errorMessages: ["Internal server error."], errors: {} });
    case "notion":
      return notionError(status, status === 401 ? "API token is invalid." : "Forced by the test.");
    case "slack": {
      const codes: Record<number, string> = {
        400: "invalid_payload",
        403: "invalid_token",
        404: "no_service",
        410: "channel_is_archived",
        500: "rollup_error",
      };
      return status === 429 ? text(429, "", { "retry-after": "1" }) : text(status, codes[status] ?? "rollup_error");
    }
    case "teams":
      return json(
        status,
        { error: { code: status === 429 ? "TooManyRequests" : "InternalServerError", message: "Forced by the test." } },
        status === 429 ? { "retry-after": "1" } : undefined,
      );
  }
}
