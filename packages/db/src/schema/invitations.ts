import type { EmailDeliveryStatus, InvitationProjects } from "@veltic/shared";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { createdAt, id } from "./common.ts";
import { accounts } from "./tenancy.ts";

export const orgInvitations = pgTable(
  "org_invitations",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role", { enum: ["admin", "billing", "member", "viewer"] }).notNull(),
    guest: boolean("guest").notNull().default(false),
    projects: jsonb("projects").$type<InvitationProjects>().notNull().default([]),
    invitedByUserId: text("invited_by_user_id")
      .notNull()
      .references(() => user.id),
    tokenHash: text("token_hash").notNull(),
    codeHash: text("code_hash").notNull(),
    codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }).notNull(),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("org_invitations_token_idx").on(t.tokenHash),
    index("org_invitations_account_idx").on(t.accountId, t.createdAt),
    index("org_invitations_email_idx").on(t.accountId, t.email),
  ],
);

export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: id(),
    // Pre-account sign-up mail is attached to its recipient after verification.
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "cascade" }),
    invitationId: uuid("invitation_id").references(() => orgInvitations.id, { onDelete: "cascade" }),
    // Sign-in messages are private to their recipient, including in the dev outbox.
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    text: text("text").notNull(),
    loggedAt: timestamp("logged_at", { withTimezone: true }),
    // Hosting: durable delivery state, independent of development outbox logging.
    status: text("status").$type<EmailDeliveryStatus>().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    deliveryStartedAt: timestamp("delivery_started_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveryError: text("delivery_error"),
    providerId: text("provider_id"),
    createdAt: createdAt(),
  },
  (t) => [index("email_outbox_account_idx").on(t.accountId, t.createdAt)],
);
