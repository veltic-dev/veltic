import { createHmac, createHash } from "node:crypto";
import type { IntegrationProviderId, SimulateScenario } from "@veltic/shared";
import type { OutboundCall } from "../provider.ts";

/* Simulated providers: deterministic in-process fakes that keep sample workspaces,
   issues, channels and pages, record every outbound call, and emit signed webhooks
   the way the real provider does. Simulated signing keys are fixed test constants.
   Never use these values outside the simulation. */

export const SIM_SECRETS: Record<IntegrationProviderId, string> = {
  linear: "sim-linear-signing-secret",
  slack: "sim-slack-signing-secret",
  jira: "sim-jira-jwt-secret",
  notion: "sim-notion-verification-token",
  teams: "sim-teams-jwt-secret",
};

/* What the broker attaches server-side in place of a real upstream token. Only ever
   seen in the fake's own upstream log, never returned to a sandbox. */
export const SIM_UPSTREAM_TOKEN_REF = "sim-upstream-token-ref";

export const slugName = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "") || "user";

const identityPrefixes: Record<IntegrationProviderId, (slug: string) => string> = {
  linear: (s) => `lin_user_${s}`,
  slack: (s) => `U_SIM_${s.toUpperCase()}`,
  jira: (s) => `jira:account:${s}`,
  notion: (s) => `notion_user_${s}`,
  teams: (s) => `teams_user_${s}`,
};

export const simulatedExternalUserId = (provider: IntegrationProviderId, userName: string) =>
  identityPrefixes[provider](slugName(userName));
export const guestExternalUserId = (provider: IntegrationProviderId) => identityPrefixes[provider]("guest");

export const sampleWorkspace = (provider: IntegrationProviderId, projectId: string) => ({
  /* The whole project id: uuidv7 prefixes collide between projects created together. */
  externalWorkspaceId: `sim-${provider}-${projectId}`,
  externalWorkspaceName: `Sample ${provider} workspace (simulated)`,
});

/* Every outbound call an adapter makes is recorded here as well as in the outbox
   table, which is what tests assert on. Upstream MCP calls made through the broker
   land in upstreamCalls with the simulated upstream token reference attached. */
export interface SimState {
  calls: Array<OutboundCall & { provider: IntegrationProviderId }>;
  upstreamCalls: Array<{ provider: IntegrationProviderId; tool: string; upstreamTokenRef: string }>;
}
const states = new Map<string, SimState>();
export const simState = (installId: string): SimState => {
  const existing = states.get(installId);
  if (existing) return existing;
  const created: SimState = { calls: [], upstreamCalls: [] };
  states.set(installId, created);
  return created;
};
export const recordSimCall = (installId: string, provider: IntegrationProviderId, call: OutboundCall) => {
  simState(installId).calls.push({ provider, ...call });
};
export const recordSimUpstreamCall = (installId: string, provider: IntegrationProviderId, tool: string) => {
  simState(installId).upstreamCalls.push({ provider, tool, upstreamTokenRef: SIM_UPSTREAM_TOKEN_REF });
};

/* Sample content the fake workspaces hold. Deterministic on purpose. */
export const SAMPLE = {
  linearIssue: {
    id: "lin-issue-1042",
    identifier: "ENG-1042",
    title: "Preserve the selected date range between overview and export",
    description: "Imported from the sample Linear workspace. Keep date filters when navigating, send ISO dates to the API, and handle empty exports.",
    url: "https://linear.example/simulated/issue/ENG-1042",
  },
  slackChannel: { id: "C_SIM_LUMEN", name: "lumen" },
  slackThread: [
    { user: "sarah", text: "The export loses the date range again." },
    { user: "pawel", text: "It worked before the router change." },
    { user: "sarah", text: "Can someone pick this up today?" },
  ],
  jiraIssue: {
    id: "10042",
    key: "LUMJ-42",
    summary: "Preserve the selected date range between overview and export",
    url: "https://jira.example/simulated/browse/LUMJ-42",
  },
  notionPage: {
    id: "notion-page-spec-1",
    title: "Analytics export spec",
    url: "https://notion.example/simulated/analytics-export-spec",
    markdown:
      "# Analytics export spec\n\nKeep the selected date range when people move between the overview and the export screen.\n\n- Read the range from the URL on load.\n- Send ISO dates to the API.\n- Show an empty state when the range has no events.",
  },
  teamsChannel: { id: "teams-channel-lumen", name: "Lumen" },
} as const;

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const hmacHex = (secret: string, value: string) => createHmac("sha256", secret).update(value).digest("hex");

const base64url = (value: string) => Buffer.from(value).toString("base64url");
export function simJwt(secret: string, claims: Record<string, unknown>) {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify(claims));
  const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}
export function verifySimJwt(secret: string, token: string, now: Date) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("bad jwt");
  const expected = createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest("base64url");
  if (expected !== parts[2]) throw new Error("bad signature");
  const claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as { exp?: number };
  if (typeof claims.exp === "number" && claims.exp * 1000 < now.getTime()) throw new Error("stale timestamp");
  return claims as Record<string, unknown>;
}

export interface SignedDelivery {
  headers: Record<string, string>;
  rawBody: string;
  deliveryId: string;
}

/* Signs a provider-native payload exactly the way the simulated provider would. */
export function signDelivery(
  provider: IntegrationProviderId,
  payload: Record<string, unknown>,
  deliveryId: string,
  now = new Date(),
): SignedDelivery {
  const rawBody = JSON.stringify(payload);
  const secret = SIM_SECRETS[provider];
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (provider === "linear") {
    headers["linear-signature"] = hmacHex(secret, rawBody);
    headers["linear-delivery"] = deliveryId;
  } else if (provider === "slack") {
    const ts = String(Math.floor(now.getTime() / 1000));
    headers["x-slack-request-timestamp"] = ts;
    headers["x-slack-signature"] = `v0=${hmacHex(secret, `v0:${ts}:${rawBody}`)}`;
  } else if (provider === "jira") {
    headers["x-atlassian-webhook-identifier"] = deliveryId;
    headers.authorization = `Bearer ${simJwt(secret, {
      iss: "veltic-simulated-jira",
      iat: Math.floor(now.getTime() / 1000),
      exp: Math.floor(now.getTime() / 1000) + 300,
    })}`;
  } else if (provider === "notion") {
    headers["x-notion-signature"] = `sha256=${hmacHex(secret, rawBody)}`;
  } else {
    headers.authorization = `Bearer ${simJwt(secret, {
      appid: "veltic-simulated-teams",
      serviceurl: "https://smba.example/simulated/",
      iat: Math.floor(now.getTime() / 1000),
      exp: Math.floor(now.getTime() / 1000) + 300,
    })}`;
  }
  return { headers, rawBody, deliveryId };
}

export interface SimEventContext {
  externalUserId: string;
  externalUserName: string;
  deliveryId: string;
  channelId: string;
  channelName: string;
  /* Existing task/session references for follow-up scenarios (stop, buttons). */
  sessionId: string;
  taskId: string;
  taskRevision: number;
  shareId: string;
  shareRevision: number;
  pendingActionId: string;
  now: Date;
}

/* Provider-native payloads for each simulate scenario. Field names mirror the real
   providers so the adapters parse the same shapes a real delivery would carry. */
export function buildSimPayload(scenario: SimulateScenario, ctx: SimEventContext): Record<string, unknown> {
  const user = { id: ctx.externalUserId, name: ctx.externalUserName };
  switch (scenario) {
    case "linear_issue_delegated":
      return {
        action: "created",
        type: "AgentSession",
        webhookTimestamp: ctx.now.getTime(),
        data: {
          id: `lin-session-${ctx.deliveryId}`,
          issue: SAMPLE.linearIssue,
          creator: user,
          promptContext: SAMPLE.linearIssue.description,
        },
      };
    case "linear_stop":
      return {
        action: "prompted",
        type: "AgentSession",
        webhookTimestamp: ctx.now.getTime(),
        data: {
          id: ctx.sessionId || `lin-session-${ctx.deliveryId}`,
          issue: SAMPLE.linearIssue,
          creator: user,
          signal: "stop",
        },
      };
    case "slack_mention":
      return {
        type: "event_callback",
        event_id: ctx.deliveryId,
        team_id: "T_SIM",
        event: {
          type: "app_mention",
          user: ctx.externalUserId,
          channel: ctx.channelId || SAMPLE.slackChannel.id,
          thread_ts: `1700000000.${ctx.deliveryId.replace(/[^0-9]/g, "").slice(0, 6) || "000001"}`,
          text: "<@VELTIC> please fix the date range export",
          thread_messages: SAMPLE.slackThread,
        },
      };
    case "slack_confirm":
    case "slack_approve":
    case "slack_request_changes": {
      const actionId =
        scenario === "slack_confirm" ? "veltic_confirm" : scenario === "slack_approve" ? "veltic_approve" : "veltic_request_changes";
      const value =
        scenario === "slack_confirm"
          ? { pendingActionId: ctx.pendingActionId }
          : {
              taskId: ctx.taskId,
              expectedRevision: ctx.taskRevision,
              ...(ctx.shareId ? { shareId: ctx.shareId, shareRevision: ctx.shareRevision } : {}),
            };
      return {
        type: "block_actions",
        event_id: ctx.deliveryId,
        team_id: "T_SIM",
        user: { id: ctx.externalUserId, name: ctx.externalUserName },
        channel: { id: ctx.channelId || SAMPLE.slackChannel.id },
        actions: [{ action_id: actionId, block_id: "veltic_actions", value: JSON.stringify(value) }],
      };
    }
    case "jira_item_assigned":
      return {
        webhookEvent: "jira:agentConnector",
        selfGenerated: false,
        /* A2A-style message, as the Forge agent connector delivers it. */
        message: {
          kind: "message",
          messageId: ctx.deliveryId,
          role: "user",
          parts: [{ kind: "text", text: `Please work on ${SAMPLE.jiraIssue.key}: ${SAMPLE.jiraIssue.summary}` }],
          metadata: { accountId: ctx.externalUserId, displayName: ctx.externalUserName },
        },
        issue: SAMPLE.jiraIssue,
      };
    case "jira_share":
      return {
        webhookEvent: "jira:agentConnector",
        selfGenerated: false,
        message: {
          kind: "message",
          messageId: ctx.deliveryId,
          role: "user",
          parts: [{ kind: "text", text: "Share the conversation output on the work item." }],
          metadata: { accountId: ctx.externalUserId, displayName: ctx.externalUserName, action: "share" },
        },
        issue: SAMPLE.jiraIssue,
      };
    case "notion_page_shared":
      return {
        id: ctx.deliveryId,
        type: "page.shared",
        timestamp: ctx.now.toISOString(),
        actor: user,
        entity: { id: SAMPLE.notionPage.id, type: "page" },
        data: { page: SAMPLE.notionPage },
      };
    case "teams_mention":
      return {
        type: "message",
        id: ctx.deliveryId,
        timestamp: ctx.now.toISOString(),
        from: { id: ctx.externalUserId, name: ctx.externalUserName },
        conversation: { id: ctx.channelId || SAMPLE.teamsChannel.id, name: ctx.channelName || SAMPLE.teamsChannel.name },
        text: "@Veltic please fix the date range export",
        channelData: { channel: { id: ctx.channelId || SAMPLE.teamsChannel.id } },
      };
    case "teams_approve":
    case "teams_request_changes":
      return {
        type: "invoke",
        name: "adaptiveCard/action",
        id: ctx.deliveryId,
        timestamp: ctx.now.toISOString(),
        from: { id: ctx.externalUserId, name: ctx.externalUserName },
        conversation: { id: ctx.channelId || SAMPLE.teamsChannel.id },
        value: {
          action: {
            type: "Action.Execute",
            verb: scenario === "teams_approve" ? "approve" : "request_changes",
            data: {
              taskId: ctx.taskId,
              expectedRevision: ctx.taskRevision,
              ...(ctx.shareId ? { shareId: ctx.shareId, shareRevision: ctx.shareRevision } : {}),
            },
          },
        },
      };
  }
}
