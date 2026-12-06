import { timingSafeEqual } from "node:crypto";
import type { IntegrationProviderId } from "@veltic/shared";
import {
  emptyEvent,
  type BoardStatus,
  type IntegrationProvider,
  type OutboundCall,
  type RefTarget,
} from "./provider.ts";
import { SAMPLE, guestExternalUserId, hmacHex, sampleWorkspace, simulatedExternalUserId, SIM_SECRETS, verifySimJwt } from "./sim/sim.ts";

/* Provider adapters. Each keeps the provider's real API names and field shapes; the
   calls land on the simulated provider (sim/) until Veltic registers real apps.
   Signing secrets therefore come from the sim module for now; a real install will
   read them from its app registration instead. */

const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" ? value : Number(value) || 0);
const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const safeEqual = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
const WINDOW_MS = 5 * 60_000;
const checkFresh = (at: number, now: Date) => {
  if (!at || Math.abs(now.getTime() - at) > WINDOW_MS) throw new Error("stale timestamp");
};
const headerOf = (headers: Record<string, string | undefined>, name: string) => headers[name] ?? headers[name.toLowerCase()] ?? "";

const base = (id: IntegrationProviderId) => ({
  connect: ({ projectId }: { projectId: string }) => ({
    ...sampleWorkspace(id, projectId),
    scopes: providerScopes[id],
  }),
  simulatedIdentity: (userName: string) => ({
    externalUserId: simulatedExternalUserId(id, userName),
    externalUserName: userName,
  }),
  guestIdentity: () => ({ externalUserId: guestExternalUserId(id), externalUserName: "Guest" }),
});

const providerScopes: Record<IntegrationProviderId, string[]> = {
  linear: ["app:assignable", "app:mentionable"],
  slack: ["app_mentions:read", "chat:write", "channels:history"],
  jira: ["read:jira-work", "write:jira-work", "rovo:agentConnector"],
  notion: ["read content", "insert comments"],
  teams: ["bot:message", "card:write"],
};

const statusLine = (status: BoardStatus, note: string) =>
  [note || `${status.taskKey} is ${status.taskStatus}.`, ...status.planHeadlines.map((step) => `- ${step}`)]
    .filter(Boolean)
    .join("\n");

/* Linear agents: https://linear.app/developers/agents */
const linear: IntegrationProvider = {
  id: "linear",
  name: "Linear",
  summary: "Delegate or mention Veltic on an issue; agent session activities show board state.",
  scopes: providerScopes.linear,
  docsUrl: "https://linear.app/developers/agents",
  ...base("linear"),
  verifyWebhook({ headers, rawBody, now }) {
    const signature = headerOf(headers, "linear-signature");
    if (!signature || !safeEqual(signature, hmacHex(SIM_SECRETS.linear, rawBody))) throw new Error("bad signature");
    checkFresh(num(obj(JSON.parse(rawBody)).webhookTimestamp), now);
  },
  deliveryId: (headers) => headerOf(headers, "linear-delivery"),
  parseEvent(body) {
    const data = obj(body.data);
    const issue = obj(data.issue);
    const creator = obj(data.creator);
    const event = emptyEvent(`${str(body.type)}.${str(body.action)}`);
    event.sessionId = str(data.id);
    event.externalUserId = str(creator.id);
    event.externalUserName = str(creator.name);
    event.externalIssueId = str(issue.id);
    event.externalIssueKey = str(issue.identifier);
    event.externalIssueUrl = str(issue.url);
    event.title = str(issue.title);
    event.text = str(data.promptContext) || str(issue.description);
    if (str(data.signal) === "stop") event.kind = "stop";
    else if (body.type === "AgentSession") event.kind = "delegated";
    if (str(obj(data.issue).labels)) event.kind = "labelled";
    return event;
  },
  sendAuthPrompt: ({ event, linkUrl }) => ({
    method: "agentActivityCreate",
    payload: {
      agentSessionId: event.sessionId,
      type: "elicitation",
      content: { type: "elicitation", body: "Link your Linear account to Veltic to start your own agent." },
      signal: "auth",
      signalMetadata: { url: linkUrl },
    },
  }),
  postConfirmation: ({ event, taskText, pendingActionId }) => ({
    method: "agentActivityCreate",
    payload: {
      agentSessionId: event.sessionId,
      type: "elicitation",
      content: { type: "elicitation", body: taskText },
      signalMetadata: { pendingActionId },
    },
  }),
  postStarted: ({ status, target }) => [
    {
      method: "agentActivityCreate",
      payload: {
        agentSessionId: str(target.data.sessionId) || target.externalParentId,
        type: "thought",
        content: { type: "thought", body: `Started ${status.taskKey} in Veltic.` },
      },
    },
    {
      method: "agentSessionUpdate",
      payload: {
        id: str(target.data.sessionId) || target.externalParentId,
        externalUrls: [{ label: `Veltic task ${status.taskKey}`, url: status.taskUrl }],
      },
    },
  ],
  postStatus: ({ status, target, note }) => [
    {
      method: "agentActivityCreate",
      payload: {
        agentSessionId: str(target.data.sessionId) || target.externalParentId,
        type: "action",
        content: { type: "action", body: statusLine(status, note) },
      },
    },
  ],
  postReview: ({ status, target }) => [
    {
      method: "attachmentCreate",
      payload: { issueId: target.externalId, url: status.reviewUrl, title: `Review ${status.taskKey} in Veltic` },
    },
    {
      method: "agentActivityCreate",
      payload: {
        agentSessionId: str(target.data.sessionId) || target.externalParentId,
        type: "response",
        content: { type: "response", body: `${status.taskKey} is ready for review in Veltic.` },
        externalUrls: [{ label: "Review in Veltic", url: status.reviewUrl }],
      },
    },
  ],
  postMessage: ({ target, text }) => ({
    method: "agentActivityCreate",
    payload: {
      agentSessionId: str(target.data.sessionId) || target.externalParentId,
      type: "response",
      content: { type: "response", body: text },
    },
  }),
  sendDirectMessage: ({ externalUserId, text, taskKey }) => ({
    method: "commentCreate",
    payload: { userId: externalUserId, body: text, taskKey },
  }),
  attachLink: ({ target, url, label }) => ({
    method: "attachmentCreate",
    payload: { issueId: target.externalId, url, title: label },
  }),
  mcpTools: () => [{ name: "list_issues", description: "List sample Linear issues (via Veltic)." }],
  mcpCall: (tool) => (tool === "list_issues" ? { issues: [SAMPLE.linearIssue] } : { error: `Unknown tool ${tool}` }),
};

/* Slack apps and signing: https://docs.slack.dev/authentication/verifying-requests-from-slack */
const slackButtons = (status: BoardStatus) => {
  const value = JSON.stringify({
    taskId: status.taskId,
    expectedRevision: status.taskRevision,
    ...(status.reviewId ? { shareId: status.reviewId, shareRevision: status.reviewRevision ?? 0 } : {}),
  });
  return [
    {
      type: "actions",
      block_id: "veltic_actions",
      elements: [
        { type: "button", action_id: "veltic_approve", text: { type: "plain_text", text: "Approve" }, value },
        { type: "button", action_id: "veltic_request_changes", text: { type: "plain_text", text: "Request changes" }, value },
      ],
    },
  ];
};
const slack: IntegrationProvider = {
  id: "slack",
  name: "Slack",
  summary: "Mention Veltic in a thread; the thread follows board state and can approve reviews.",
  scopes: providerScopes.slack,
  docsUrl: "https://docs.slack.dev/",
  ...base("slack"),
  verifyWebhook({ headers, rawBody, now }) {
    const ts = headerOf(headers, "x-slack-request-timestamp");
    checkFresh(num(ts) * 1000, now);
    const signature = headerOf(headers, "x-slack-signature");
    const expected = `v0=${hmacHex(SIM_SECRETS.slack, `v0:${ts}:${rawBody}`)}`;
    if (!signature || !safeEqual(signature, expected)) throw new Error("bad signature");
  },
  deliveryId: (_headers, body) => str(body.event_id) || str(body.trigger_id),
  parseEvent(body) {
    if (body.type === "block_actions") {
      const action = obj(arr(body.actions)[0]);
      const event = emptyEvent("block_actions");
      event.externalUserId = str(obj(body.user).id);
      event.externalUserName = str(obj(body.user).name);
      event.channelId = str(obj(body.channel).id);
      const actionId = str(action.action_id);
      event.action =
        actionId === "veltic_confirm" ? "confirm" : actionId === "veltic_approve" ? "approve" : actionId === "veltic_request_changes" ? "request_changes" : actionId;
      event.kind = event.action === "confirm" ? "confirm" : "button";
      try {
        event.value = obj(JSON.parse(str(action.value)));
      } catch {
        event.value = {};
      }
      return event;
    }
    const inner = obj(body.event);
    const event = emptyEvent(str(inner.type) || str(body.type));
    event.externalUserId = str(inner.user);
    event.channelId = str(inner.channel);
    event.threadId = str(inner.thread_ts) || str(inner.ts);
    event.text = str(inner.text).replace(/<@[A-Z0-9_]+>/gi, "").trim();
    event.title = event.text.slice(0, 100);
    event.messages = arr(inner.thread_messages)
      .slice(0, 15)
      .map((m) => ({ user: str(obj(m).user), text: str(obj(m).text) }));
    if (inner.type === "app_mention") event.kind = "mentioned";
    return event;
  },
  sendAuthPrompt: ({ event, linkUrl }) => ({
    method: "chat.postEphemeral",
    payload: {
      channel: event.channelId,
      user: event.externalUserId,
      text: "Link your Slack account to Veltic to start your own agent.",
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: "Link your Slack account to Veltic to start your own agent." } },
        { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Link account" }, url: linkUrl }] },
      ],
    },
  }),
  postConfirmation: ({ event, projectName, repoNames, taskText, pendingActionId }) => ({
    method: "chat.postEphemeral",
    payload: {
      channel: event.channelId,
      user: event.externalUserId,
      text: `Create a task in ${projectName}?`,
      blocks: [
        {
          type: "section",
          text: { type: "mrkdwn", text: `Create this task in *${projectName}* (${repoNames.join(", ")})?\n${taskText}` },
        },
        {
          type: "actions",
          block_id: "veltic_actions",
          elements: [
            {
              type: "button",
              action_id: "veltic_confirm",
              text: { type: "plain_text", text: "Create task and start my agent" },
              value: JSON.stringify({ pendingActionId }),
            },
          ],
        },
      ],
    },
  }),
  postStarted: ({ status, target }) => [
    {
      method: "chat.postMessage",
      payload: {
        channel: target.externalParentId,
        thread_ts: str(target.data.threadTs) || target.externalId,
        text: `${status.taskKey} started in Veltic: ${status.taskTitle}`,
        blocks: [{ type: "section", text: { type: "mrkdwn", text: `*${status.taskKey}* started in Veltic.\n${status.taskUrl}` } }],
      },
    },
  ],
  postStatus: ({ status, target, note }) => [
    {
      method: "chat.postMessage",
      payload: {
        channel: target.externalParentId,
        thread_ts: str(target.data.threadTs) || target.externalId,
        text: statusLine(status, note),
        blocks: [{ type: "section", text: { type: "mrkdwn", text: statusLine(status, note) } }],
      },
    },
  ],
  postReview: ({ status, target }) => [
    {
      method: "chat.postMessage",
      payload: {
        channel: target.externalParentId,
        thread_ts: str(target.data.threadTs) || target.externalId,
        text: `${status.taskKey} is ready for review in Veltic.`,
        blocks: [
          { type: "section", text: { type: "mrkdwn", text: `*${status.taskKey}* is ready for review: ${status.reviewUrl}` } },
          ...slackButtons(status),
        ],
      },
    },
  ],
  postMessage: ({ target, text }) => ({
    method: "chat.postMessage",
    payload: { channel: target.externalParentId || target.externalId, thread_ts: str(target.data.threadTs), text },
  }),
  sendDirectMessage: ({ externalUserId, text }) => ({
    method: "chat.postMessage",
    payload: { channel: externalUserId, text },
  }),
  attachLink: ({ target, url, label }) => ({
    method: "chat.postMessage",
    payload: {
      channel: target.externalParentId || target.externalId,
      thread_ts: str(target.data.threadTs),
      text: `${label}: ${url}`,
    },
  }),
  mcpTools: () => [{ name: "list_channels", description: "List sample Slack channels (via Veltic)." }],
  mcpCall: (tool) => (tool === "list_channels" ? { channels: [SAMPLE.slackChannel] } : { error: `Unknown tool ${tool}` }),
};

/* Jira Forge remote agents: https://developer.atlassian.com/platform/forge/remote-agents-in-jira/ */
const jiraPrivateMessage = (target: RefTarget, text: string): OutboundCall => ({
  method: "agentConnector/message",
  payload: {
    kind: "message",
    role: "agent",
    visibility: "private",
    issueKey: target.externalKey,
    parts: [{ kind: "text", text }],
  },
});
const jira: IntegrationProvider = {
  id: "jira",
  name: "Jira",
  summary: "Assign or mention Veltic on a work item through the Forge agent connector.",
  scopes: providerScopes.jira,
  docsUrl: "https://developer.atlassian.com/platform/forge/remote-agents-in-jira/",
  ...base("jira"),
  verifyWebhook({ headers, now }) {
    const auth = headerOf(headers, "authorization");
    if (!auth.startsWith("Bearer ")) throw new Error("bad signature");
    verifySimJwt(SIM_SECRETS.jira, auth.slice("Bearer ".length), now);
  },
  deliveryId: (headers, body) => headerOf(headers, "x-atlassian-webhook-identifier") || str(obj(body.message).messageId),
  parseEvent(body) {
    const message = obj(body.message);
    const metadata = obj(message.metadata);
    const issue = obj(body.issue);
    const event = emptyEvent(str(body.webhookEvent) || "agentConnector");
    event.externalUserId = str(metadata.accountId);
    event.externalUserName = str(metadata.displayName);
    event.externalIssueId = str(issue.id);
    event.externalIssueKey = str(issue.key);
    event.externalIssueUrl = str(issue.url);
    event.title = str(issue.summary);
    event.text = arr(message.parts).map((p) => str(obj(p).text)).join(" ");
    event.selfGenerated = body.selfGenerated === true;
    event.kind = str(metadata.action) === "share" ? "shared" : "assigned";
    return event;
  },
  sendAuthPrompt: ({ event, linkUrl }) => ({
    method: "agentConnector/message",
    payload: {
      kind: "task",
      status: { state: "auth-required" },
      /* A2A AUTH_REQUIRED: nothing starts until the person links their account. */
      authRequired: true,
      issueKey: event.externalIssueKey,
      parts: [{ kind: "text", text: `Link your Jira account to Veltic to start your own agent: ${linkUrl}` }],
    },
  }),
  postConfirmation: ({ event, taskText }) => ({
    method: "agentConnector/message",
    payload: { kind: "message", role: "agent", visibility: "private", issueKey: event.externalIssueKey, parts: [{ kind: "text", text: taskText }] },
  }),
  postStarted: ({ status, target }) => [
    jiraPrivateMessage(target, `Started ${status.taskKey} in Veltic: ${status.taskUrl}`),
    {
      method: "devops/developmentInfo",
      payload: {
        issueKey: target.externalKey,
        repositories: [{ name: "Veltic", branches: [{ name: status.taskKey, url: status.taskUrl }] }],
      },
    },
  ],
  postStatus: ({ status, target, note }) =>
    target.data.shared === true
      ? [
          {
            method: `rest/api/3/issue/${target.externalKey}/comment`,
            payload: { body: statusLine(status, note) },
          },
        ]
      : [jiraPrivateMessage(target, statusLine(status, note))],
  postReview: ({ status, target }) => [
    {
      method: "devops/developmentInfo",
      payload: {
        issueKey: target.externalKey,
        repositories: [
          {
            name: "Veltic",
            pullRequests: [{ id: status.reviewId ?? status.taskKey, name: `Review ${status.taskKey}`, url: status.reviewUrl, status: "OPEN" }],
          },
        ],
      },
    },
    ...(target.data.shared === true
      ? [
          {
            method: `rest/api/3/issue/${target.externalKey}/comment`,
            payload: { body: `${status.taskKey} is ready for review in Veltic: ${status.reviewUrl}` },
          },
        ]
      : [jiraPrivateMessage(target, `${status.taskKey} is ready for review in Veltic: ${status.reviewUrl}`)]),
  ],
  postMessage: ({ target, text }) =>
    target.data.shared === true
      ? { method: `rest/api/3/issue/${target.externalKey}/comment`, payload: { body: text } }
      : jiraPrivateMessage(target, text),
  sendDirectMessage: ({ externalUserId, text }) => ({
    method: "agentConnector/message",
    payload: { kind: "message", role: "agent", visibility: "private", to: externalUserId, parts: [{ kind: "text", text }] },
  }),
  attachLink: ({ target, url, label }) => ({
    method: "devops/developmentInfo",
    payload: { issueKey: target.externalKey, repositories: [{ name: "Veltic", pullRequests: [{ name: label, url, status: "OPEN" }] }] },
  }),
  mcpTools: () => [{ name: "list_issues", description: "List sample Jira work items (via Veltic)." }],
  mcpCall: (tool) => (tool === "list_issues" ? { issues: [SAMPLE.jiraIssue] } : { error: `Unknown tool ${tool}` }),
};

/* Notion API and webhooks: https://developers.notion.com/reference/webhooks */
const notion: IntegrationProvider = {
  id: "notion",
  name: "Notion",
  summary: "Import a page as a task spec (Markdown snapshot plus a back link), only on request.",
  scopes: providerScopes.notion,
  docsUrl: "https://developers.notion.com/",
  ...base("notion"),
  verifyWebhook({ headers, rawBody, now }) {
    const signature = headerOf(headers, "x-notion-signature");
    const expected = `sha256=${hmacHex(SIM_SECRETS.notion, rawBody)}`;
    if (!signature || !safeEqual(signature, expected)) throw new Error("bad signature");
    const at = Date.parse(str(obj(JSON.parse(rawBody)).timestamp));
    if (Number.isFinite(at)) checkFresh(at, now);
  },
  deliveryId: (_headers, body) => str(body.id),
  parseEvent(body) {
    const data = obj(body.data);
    const page = obj(data.page);
    const actor = obj(body.actor);
    const event = emptyEvent(str(body.type));
    event.externalUserId = str(actor.id);
    event.externalUserName = str(actor.name);
    event.pageId = str(page.id) || str(obj(body.entity).id);
    event.title = str(page.title);
    event.pageMarkdown = str(page.markdown);
    event.externalIssueUrl = str(page.url);
    if (str(body.type).startsWith("page.")) event.kind = "page_shared";
    return event;
  },
  sendAuthPrompt: ({ event, linkUrl }) => ({
    method: "comments.create",
    payload: {
      parent: { page_id: event.pageId },
      rich_text: [{ type: "text", text: { content: `Link your Notion account to Veltic: ${linkUrl}` } }],
    },
  }),
  postConfirmation: ({ event, taskText }) => ({
    method: "comments.create",
    payload: { parent: { page_id: event.pageId }, rich_text: [{ type: "text", text: { content: taskText } }] },
  }),
  postStarted: ({ status, target }) => [
    {
      method: "comments.create",
      payload: {
        parent: { page_id: target.externalId },
        rich_text: [{ type: "text", text: { content: `Imported as Veltic task ${status.taskKey}: ${status.taskUrl}` } }],
      },
    },
  ],
  postStatus: ({ status, target, note }) => [
    {
      method: "comments.create",
      payload: { parent: { page_id: target.externalId }, rich_text: [{ type: "text", text: { content: statusLine(status, note) } }] },
    },
  ],
  postReview: ({ status, target }) => [
    {
      method: "comments.create",
      payload: {
        parent: { page_id: target.externalId },
        rich_text: [{ type: "text", text: { content: `${status.taskKey} is ready for review in Veltic: ${status.reviewUrl}` } }],
      },
    },
  ],
  postMessage: ({ target, text }) => ({
    method: "comments.create",
    payload: { parent: { page_id: target.externalId }, rich_text: [{ type: "text", text: { content: text } }] },
  }),
  sendDirectMessage: ({ externalUserId, text }) => ({
    method: "comments.create",
    payload: { parent: { page_id: "" }, rich_text: [{ type: "text", text: { content: text } }], mentionedUserId: externalUserId },
  }),
  attachLink: ({ target, url, label }) => ({
    method: "comments.create",
    payload: {
      parent: { page_id: target.externalId },
      rich_text: [{ type: "text", text: { content: `${label}: ` }, link: { url } }],
    },
  }),
  mcpTools: () => [{ name: "list_pages", description: "List sample Notion pages (via Veltic)." }],
  mcpCall: (tool) => (tool === "list_pages" ? { pages: [{ id: SAMPLE.notionPage.id, title: SAMPLE.notionPage.title }] } : { error: `Unknown tool ${tool}` }),
};

/* Microsoft Teams bots and Adaptive Cards: https://learn.microsoft.com/en-us/microsoftteams/platform/ */
const teamsCard = (status: BoardStatus, target: RefTarget, note: string, reviewActions: boolean) => {
  const data = {
    taskId: status.taskId,
    expectedRevision: status.taskRevision,
    ...(status.reviewId ? { shareId: status.reviewId, shareRevision: status.reviewRevision ?? 0 } : {}),
  };
  return {
    type: "AdaptiveCard",
    version: "1.5",
    body: [
      { type: "TextBlock", text: `${status.taskKey}: ${status.taskTitle}`, weight: "Bolder" },
      { type: "TextBlock", text: statusLine(status, note), wrap: true },
    ],
    actions: [
      { type: "Action.OpenUrl", title: "Open in Veltic", url: status.reviewUrl ?? status.taskUrl },
      ...(reviewActions
        ? [
            { type: "Action.Execute", title: "Approve", verb: "approve", data },
            { type: "Action.Execute", title: "Request changes", verb: "request_changes", data },
          ]
        : []),
    ],
    ...(reviewActions && str(target.data.ownerExternalUserId)
      ? { refresh: { action: { type: "Action.Execute", verb: "refresh" }, userIds: [str(target.data.ownerExternalUserId)] } }
      : {}),
  };
};
const teams: IntegrationProvider = {
  id: "teams",
  name: "Microsoft Teams",
  summary: "Mention Veltic in a channel thread; one status card per task, approvals for the owner only.",
  scopes: providerScopes.teams,
  docsUrl: "https://learn.microsoft.com/en-us/microsoftteams/platform/",
  ...base("teams"),
  verifyWebhook({ headers, now }) {
    const auth = headerOf(headers, "authorization");
    if (!auth.startsWith("Bearer ")) throw new Error("bad signature");
    verifySimJwt(SIM_SECRETS.teams, auth.slice("Bearer ".length), now);
  },
  deliveryId: (_headers, body) => str(body.id),
  parseEvent(body) {
    const from = obj(body.from);
    const conversation = obj(body.conversation);
    const event = emptyEvent(str(body.type));
    event.externalUserId = str(from.id);
    event.externalUserName = str(from.name);
    event.channelId = str(obj(obj(body.channelData).channel).id) || str(conversation.id);
    event.channelName = str(conversation.name);
    event.threadId = str(conversation.id);
    event.text = str(body.text).replace(/@Veltic/gi, "").trim();
    event.title = event.text.slice(0, 100);
    if (body.type === "invoke") {
      const action = obj(obj(body.value).action);
      event.kind = "button";
      event.action = str(action.verb);
      event.value = obj(action.data);
    } else if (body.type === "message") event.kind = "mentioned";
    return event;
  },
  sendAuthPrompt: ({ event, linkUrl }) => ({
    method: "conversations.activities.create",
    payload: {
      /* Channel scope cannot do OAuth, so sign-in starts in a personal chat. */
      conversation: { id: `personal:${event.externalUserId}` },
      type: "message",
      text: "Link your Microsoft account to Veltic to start your own agent.",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          content: {
            type: "AdaptiveCard",
            version: "1.5",
            body: [{ type: "TextBlock", text: "Link your account to Veltic once, then mention Veltic in the channel again." }],
            actions: [{ type: "Action.OpenUrl", title: "Link account", url: linkUrl }],
          },
        },
      ],
    },
  }),
  postConfirmation: ({ event, taskText }) => ({
    method: "conversations.activities.create",
    payload: { conversation: { id: event.channelId }, type: "message", text: taskText },
  }),
  postStarted: ({ status, target }) => [
    {
      method: "conversations.activities.create",
      payload: {
        conversation: { id: target.externalParentId },
        type: "message",
        attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: teamsCard(status, target, "", false) }],
      },
    },
  ],
  postStatus: ({ status, target, note }) => [
    {
      method: "conversations.activities.update",
      payload: {
        conversation: { id: target.externalParentId },
        activityId: str(target.data.cardActivityId) || target.externalId,
        type: "message",
        attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: teamsCard(status, target, note, false) }],
      },
    },
  ],
  postReview: ({ status, target }) => [
    {
      method: "conversations.activities.update",
      payload: {
        conversation: { id: target.externalParentId },
        activityId: str(target.data.cardActivityId) || target.externalId,
        type: "message",
        attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: teamsCard(status, target, "", true) }],
      },
    },
  ],
  postMessage: ({ target, text }) => ({
    method: "conversations.activities.create",
    payload: { conversation: { id: target.externalParentId || target.externalId }, type: "message", text },
  }),
  sendDirectMessage: ({ externalUserId, text }) => ({
    method: "conversations.activities.create",
    payload: { conversation: { id: `personal:${externalUserId}` }, type: "message", text },
  }),
  attachLink: ({ target, url, label }) => ({
    method: "conversations.activities.create",
    payload: { conversation: { id: target.externalParentId || target.externalId }, type: "message", text: `${label}: ${url}` },
  }),
  mcpTools: () => [{ name: "list_channels", description: "List sample Teams channels (via Veltic)." }],
  mcpCall: (tool) => (tool === "list_channels" ? { channels: [SAMPLE.teamsChannel] } : { error: `Unknown tool ${tool}` }),
};

export const providers: Record<IntegrationProviderId, IntegrationProvider> = { linear, slack, jira, notion, teams };
export const providerById = (id: string): IntegrationProvider | undefined =>
  (providers as Record<string, IntegrationProvider>)[id];
