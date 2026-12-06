import type { IntegrationProviderId } from "@veltic/shared";

/* One small interface behind every provider. Adapters keep the provider's real
   request and response field names, so swapping the simulated client for the real
   HTTP client is a small change. Outbound methods return the call that was made
   (method name plus board-level payload); the caller records it in the outbox. */

export interface OutboundCall {
  method: string;
  payload: Record<string, unknown>;
}

export type NormalizedKind =
  | "delegated"
  | "mentioned"
  | "assigned"
  | "stop"
  | "button"
  | "confirm"
  | "page_shared"
  | "labelled"
  | "shared"
  | "unknown";

export interface NormalizedEvent {
  kind: NormalizedKind;
  rawKind: string;
  externalUserId: string;
  externalUserName: string;
  title: string;
  text: string;
  externalIssueId: string;
  externalIssueKey: string;
  externalIssueUrl: string;
  channelId: string;
  channelName: string;
  threadId: string;
  sessionId: string;
  /* For buttons: approve, request_changes or confirm. */
  action: string;
  /* Button payloads carry the Veltic ids plus the revision the click was made
     against, so processing can re-authorize with an expected revision. */
  value: Record<string, unknown>;
  /* Slack thread context, already capped at 15 messages by the adapter. */
  messages: Array<{ user: string; text: string }>;
  pageId: string;
  pageMarkdown: string;
  selfGenerated: boolean;
}

export const emptyEvent = (rawKind: string): NormalizedEvent => ({
  kind: "unknown",
  rawKind,
  externalUserId: "",
  externalUserName: "",
  title: "",
  text: "",
  externalIssueId: "",
  externalIssueKey: "",
  externalIssueUrl: "",
  channelId: "",
  channelName: "",
  threadId: "",
  sessionId: "",
  action: "",
  value: {},
  messages: [],
  pageId: "",
  pageMarkdown: "",
  selfGenerated: false,
});

export interface BoardStatus {
  taskKey: string;
  taskTitle: string;
  taskStatus: string;
  taskUrl: string;
  planHeadlines: string[];
  reviewUrl: string | null;
  reviewId: string | null;
  reviewRevision: number | null;
  taskId: string;
  taskRevision: number;
}

export interface RefTarget {
  externalId: string;
  externalKey: string;
  externalUrl: string;
  externalParentId: string;
  data: Record<string, unknown>;
}

export interface IntegrationProvider {
  id: IntegrationProviderId;
  name: string;
  summary: string;
  scopes: string[];
  docsUrl: string;
  /* The simulated OAuth install step: a sample external workspace, no token. */
  connect(input: { projectId: string }): { externalWorkspaceId: string; externalWorkspaceName: string; scopes: string[] };
  /* The simulated per-person link: the provider identity for a Veltic user name. */
  simulatedIdentity(userName: string): { externalUserId: string; externalUserName: string };
  guestIdentity(): { externalUserId: string; externalUserName: string };
  /* Throws with a short reason when the signature or timestamp is not acceptable. */
  verifyWebhook(input: { headers: Record<string, string | undefined>; rawBody: string; now: Date }): void;
  deliveryId(headers: Record<string, string | undefined>, body: Record<string, unknown>): string;
  parseEvent(body: Record<string, unknown>): NormalizedEvent;
  /* Outbound calls. Every payload is board-level state only. */
  sendAuthPrompt(input: { event: NormalizedEvent; linkUrl: string }): OutboundCall;
  postConfirmation(input: {
    event: NormalizedEvent;
    projectName: string;
    repoNames: string[];
    taskText: string;
    pendingActionId: string;
  }): OutboundCall;
  postStarted(input: { event: NormalizedEvent; status: BoardStatus; target: RefTarget }): OutboundCall[];
  postStatus(input: { status: BoardStatus; target: RefTarget; note: string }): OutboundCall[];
  postReview(input: { status: BoardStatus; target: RefTarget; ownerUserId: string }): OutboundCall[];
  postMessage(input: { target: RefTarget; text: string; taskKey: string }): OutboundCall;
  sendDirectMessage(input: { externalUserId: string; text: string; taskKey: string }): OutboundCall;
  attachLink(input: { target: RefTarget; url: string; label: string }): OutboundCall;
  /* Simulated upstream MCP tools, reached only through the broker. */
  mcpTools(): Array<{ name: string; description: string }>;
  mcpCall(tool: string, args: Record<string, unknown>): Record<string, unknown>;
}
