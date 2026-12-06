import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agentWorkspaces } from "./agents.ts";
import { user } from "./auth.ts";
import { tasks } from "./board.ts";
import { createdAt, id, updatedAt } from "./common.ts";
import { accounts, projects } from "./tenancy.ts";

/* Integrations (integrations area): installs, per-person account links, external
   references, inbound deliveries, the outbound outbox and MCP broker tokens.
   The older integration_connections table (schema/repos.ts) stays as it is, so its
   existing rows are preserved; these tables are the provider-shaped foundation.
   Sample installs (mock mode only) hold no token and token_ref stays empty. A real
   connection made with a person-supplied credential keeps it in
   integration_credentials, encrypted, next to its scope and owner. */

export const integrationInstalls = pgTable(
  "integration_installs",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /* Null: an organization-wide install. Otherwise the project it was installed for. */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    externalWorkspaceId: text("external_workspace_id").notNull(),
    externalWorkspaceName: text("external_workspace_name").notNull().default(""),
    installedByUserId: text("installed_by_user_id")
      .notNull()
      .references(() => user.id),
    scopes: text("scopes").array().notNull().default([]),
    sample: boolean("sample").notNull().default(true),
    tokenRef: text("token_ref").notNull().default(""),
    status: text("status").notNull().default("connected"),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("integration_installs_account_provider_ws_idx").on(t.accountId, t.provider, t.externalWorkspaceId),
    index("integration_installs_project_idx").on(t.projectId),
  ],
);

/* The credential behind a real connection: an API key, API token or incoming webhook
   URL the person supplied, AES-GCM encrypted with VELTIC_SECRETS_KEY and bound to the
   install id and account; it is never returned. scope says who the connection belongs
   to: project ones are Admin-managed and shared with members, personal ones are
   visible to and usable by their owner only. One row per project, provider and owner;
   the install's external_workspace_id is a stable key derived from that scope. */
export const integrationCredentials = pgTable(
  "integration_credentials",
  {
    installId: uuid("install_id")
      .primaryKey()
      .references(() => integrationInstalls.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    scope: text("scope", { enum: ["project", "personal"] }).notNull(),
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
    /* The provider's own workspace, site or channel identity, for rotation checks. */
    externalWorkspaceId: text("external_workspace_id").notNull().default(""),
    encrypted: jsonb("encrypted").$type<{ ciphertext: string; iv: string; tag: string; keyVersion: number }>(),
    hint: text("hint").notNull().default(""),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    checkMessage: text("check_message").notNull().default(""),
    /* Non-secret delivery state, for example where project notifications resume. */
    settings: jsonb("settings").notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("integration_credentials_scope_idx").on(t.accountId, t.projectId, t.provider, t.ownerUserId).nullsNotDistinct(),
    check(
      "integration_credentials_scope_check",
      sql`(${t.scope} = 'personal' and ${t.ownerUserId} is not null) or (${t.scope} = 'project' and ${t.ownerUserId} is null)`,
    ),
  ],
);

/* One person's provider account linked to their Veltic user, per install. */
export const integrationAccountLinks = pgTable(
  "integration_account_links",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    installId: uuid("install_id")
      .notNull()
      .references(() => integrationInstalls.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    externalUserId: text("external_user_id").notNull(),
    externalUserName: text("external_user_name").notNull().default(""),
    /* A reference for the MCP broker, never the upstream token. Empty while simulated. */
    tokenRef: text("token_ref").notNull().default(""),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("integration_links_install_user_idx").on(t.installId, t.userId),
    uniqueIndex("integration_links_install_external_idx").on(t.installId, t.externalUserId),
    index("integration_links_user_idx").on(t.userId),
  ],
);

/* A Veltic thing tied to an external thing: a task to an issue key and URL, a project
   to a channel, a task to its status card or thread. `data` carries board-level detail
   only (session id, card activity id, the Veltic owner a button is for). */
export const integrationExternalRefs = pgTable(
  "integration_external_refs",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    installId: uuid("install_id")
      .notNull()
      .references(() => integrationInstalls.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    kind: text("kind").notNull(),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    externalKey: text("external_key").notNull().default(""),
    externalUrl: text("external_url").notNull().default(""),
    externalParentId: text("external_parent_id").notNull().default(""),
    data: jsonb("data").notNull().default({}),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("integration_refs_install_kind_external_idx").on(t.installId, t.kind, t.externalId),
    index("integration_refs_task_idx").on(t.taskId),
    index("integration_refs_project_idx").on(t.projectId, t.kind),
  ],
);

/* Every verified inbound delivery, deduplicated on the provider's delivery id.
   `payload` is the provider event as received; it is board-level by nature (it came
   from outside Veltic) and is only shown through listEvents as a summary. */
export const integrationInboundEvents = pgTable(
  "integration_inbound_events",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    installId: uuid("install_id")
      .notNull()
      .references(() => integrationInstalls.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    deliveryId: text("delivery_id").notNull(),
    kind: text("kind").notNull().default("unknown"),
    externalUserId: text("external_user_id"),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    /* Echoes of Veltic's own writes (for example Forge selfGenerated) are recorded
       and then ignored by processing. */
    selfGenerated: boolean("self_generated").notNull().default(false),
    payload: jsonb("payload").notNull().default({}),
    result: jsonb("result").notNull().default({}),
    status: text("status").notNull().default("received"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("integration_inbound_install_delivery_idx").on(t.installId, t.deliveryId),
    index("integration_inbound_install_created_idx").on(t.installId, t.createdAt),
  ],
);

/* The outbound outbox and, while providers are simulated, the record of every call
   made to the fake provider. `dedupe_key` makes the projector idempotent. Payloads
   are board-level state only; the projector refuses anything else. */
export const integrationOutboundCalls = pgTable(
  "integration_outbound_calls",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    installId: uuid("install_id")
      .notNull()
      .references(() => integrationInstalls.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    /* The provider's real API name, for example agentActivityCreate or chat.postMessage. */
    method: text("method").notNull(),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    dedupeKey: text("dedupe_key").notNull(),
    payload: jsonb("payload").notNull().default({}),
    /* sent (recorded, for sample installs), pending, failed or cancelled. */
    status: text("status").notNull().default("sent"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("integration_outbound_install_dedupe_idx").on(t.installId, t.dedupeKey),
    index("integration_outbound_task_idx").on(t.taskId),
    index("integration_outbound_install_created_idx").on(t.installId, t.createdAt),
  ],
);

/* Work waiting for a person's confirmation in the provider, for example the Slack
   ephemeral "create this task?" message. Confirming arrives as a signed button event. */
export const integrationPendingActions = pgTable(
  "integration_pending_actions",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    installId: uuid("install_id")
      .notNull()
      .references(() => integrationInstalls.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    kind: text("kind").notNull(),
    externalUserId: text("external_user_id").notNull(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    payload: jsonb("payload").notNull().default({}),
    status: text("status").notNull().default("pending"),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("integration_pending_install_status_idx").on(t.installId, t.status)],
);

/* Short-lived, per-run MCP broker tokens. Only a hash is stored; the upstream
   provider token is attached server-side and never enters a sandbox. */
export const integrationMcpTokens = pgTable(
  "integration_mcp_tokens",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").references(() => agentWorkspaces.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    providers: text("providers").array().notNull().default([]),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("integration_mcp_tokens_hash_idx").on(t.tokenHash),
    index("integration_mcp_tokens_owner_idx").on(t.accountId, t.ownerUserId),
  ],
);
