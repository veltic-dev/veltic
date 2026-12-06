import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { tasks } from "./board.ts";
import { createdAt, id, updatedAt } from "./common.ts";
import { accounts, projects } from "./tenancy.ts";

/* Private agent workspaces, always owner-scoped. Relational columns carry what
   authorization and lists need; the body holds the rest, shaped by the agents domain:
   repositories, terminals, private files, usage and preview links. */
export const agentWorkspaces = pgTable(
  "agent_workspaces",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull().default("starting"),
    model: text("model").notNull().default(""),
    body: jsonb("body").notNull().default({}),
    secretsVersion: integer("secrets_version").notNull().default(0),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("agent_workspaces_owner_idx").on(t.accountId, t.ownerUserId),
    uniqueIndex("agent_workspaces_slug_idx").on(t.accountId, t.slug),
  ],
);

/* Append-only private history, one sequence per workspace. */
export const agentEvents = pgTable(
  "agent_events",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    seq: bigint("seq", { mode: "number" }).notNull(),
    kind: text("kind").notNull(),
    text: text("text").notNull(),
    data: jsonb("data").notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("agent_events_workspace_seq_idx").on(t.workspaceId, t.seq)],
);

/* App links to a workspace's preview: an audience, an expiry and revocation. Only a hash of
   the link's token is stored. Pinned links keep their own snapshot and app data. */
export const previewGrants = pgTable(
  "preview_grants",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    tokenHash: text("token_hash").notNull(),
    audience: text("audience", { enum: ["project", "public"] }).notNull(),
    mode: text("mode", { enum: ["live", "pinned"] }).notNull(),
    service: text("service").notNull(),
    services: text("services").array().notNull().default([]),
    snapshot: jsonb("snapshot"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /* The latest page load through this link (at most one write a minute); null when never
       opened or opened before it was recorded. */
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }),
    /* Live links: page loads through the link count as activity for the workspace's idle
       policy, like the owner's own preview page loads. */
    keepAlive: boolean("keep_alive").notNull().default(true),
    /* Live links: opening the link starts compute that an idle stop turned off
       (preview-wake.ts). New project links default on, public links off. */
    wakeOnVisit: boolean("wake_on_visit").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("preview_grants_token_idx").on(t.tokenHash),
    index("preview_grants_workspace_idx").on(t.workspaceId),
  ],
);

/* Explicit handoffs between two of one owner's agents in the same project. */
export const agentHandoffs = pgTable(
  "agent_handoffs",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    fromWorkspaceId: uuid("from_workspace_id")
      .notNull()
      .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
    toWorkspaceId: uuid("to_workspace_id")
      .notNull()
      .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
    summary: text("summary").notNull(),
    repos: text("repos").array().notNull().default([]),
    patches: jsonb("patches").notNull().default([]),
    status: text("status", { enum: ["pending", "accepted", "cancelled"] })
      .notNull()
      .default("pending"),
    applied: integer("applied"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("agent_handoffs_owner_idx").on(t.accountId, t.ownerUserId, t.projectId)],
);

/* Private project notes: a developer's pinned decisions for their own agents in a project. */
export const agentNotes = pgTable(
  "agent_notes",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    title: text("title").notNull(),
    body: text("body").notNull(),
    source: text("source").notNull().default(""),
    include: boolean("include").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("agent_notes_owner_idx").on(t.accountId, t.ownerUserId, t.projectId)],
);

/* A workspace's sandbox (live mode): the driver's handle on its container or Machine. It
   isn't tied to the workspace by a foreign key, so deleting a workspace leaves this row for
   the runner to destroy the compute behind it. agentd's token is derived, never stored. */
export const sandboxes = pgTable(
  "sandboxes",
  {
    workspaceId: uuid("workspace_id").primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    driver: text("driver").notNull(),
    externalId: text("external_id").notNull(),
    volumeId: text("volume_id"),
    url: text("url").notNull(),
    headers: jsonb("headers").notNull().default({}),
    state: text("state", { enum: ["running", "stopped", "failed"] })
      .notNull()
      .default("running"),
    /* The last time the owner used it (a start, a page load in the preview, a terminal
       command); with agent events, what the idle policy measures from. */
    activeAt: timestamp("active_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("sandboxes_owner_idx").on(t.accountId, t.ownerUserId)],
);

/* A live agent's model conversation: the messages sent to the gateway, the files its
   sandbox was seeded with (so working files are that base plus git's changes), and the last
   event already folded in. Private to the workspace's owner, like the workspace. */
export const agentTranscripts = pgTable("agent_transcripts", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  ownerUserId: text("owner_user_id")
    .notNull()
    .references(() => user.id),
  messages: jsonb("messages").notNull().default([]),
  // Secrets: encrypted delivery history stays outside browser-visible workspace data.
  secretHistory: jsonb("secret_history").notNull().default([]),
  base: jsonb("base").notNull().default({}),
  consumedSeq: integer("consumed_seq").notNull().default(0),
  updatedAt: updatedAt(),
});

/* What a live agent saw when it opened its app in the sandbox's browser: private to the
   workspace owner like the rest of the workspace, and only the most recent are kept. */
export const agentShots = pgTable(
  "agent_shots",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    path: text("path").notNull(),
    viewport: text("viewport").notNull(),
    mimeType: text("mime_type").notNull(),
    data: text("data").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("agent_shots_workspace_idx").on(t.workspaceId, t.createdAt)],
);

/* Images the owner sent their agent (pasted, dropped or attached in the composer): private to
   the owner like the rest of the workspace, kept with the conversation. */
export const agentUploads = pgTable(
  "agent_uploads",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    data: text("data").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("agent_uploads_workspace_idx").on(t.workspaceId, t.createdAt)],
);
