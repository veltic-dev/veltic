import { index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { createdAt, id } from "./common.ts";
import { accounts } from "./tenancy.ts";

export const signinChallenges = pgTable(
  "signin_challenges",
  {
    id: id(),
    // Sign-up challenges acquire tenant and owner scope only after email verification.
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
    email: text("email"),
    emailHash: text("email_hash").notNull().unique(),
    requestHash: text("request_hash").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    codeHash: text("code_hash").notNull(),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    revision: integer("revision").notNull().default(0),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("signin_challenges_owner_idx").on(t.accountId, t.ownerUserId)],
);

// Pre-authentication limits cover unknown identities too, so they have no tenant.
// Keys are HMACs; this table stores neither email addresses nor IP addresses.
export const signinRateLimits = pgTable("signin_rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
