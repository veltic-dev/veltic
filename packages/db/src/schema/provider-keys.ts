import { sql } from "drizzle-orm";
import { boolean, check, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { createdAt, id, updatedAt } from "./common.ts";
import { accounts } from "./tenancy.ts";

// Model provider keys never participate in sandbox secret delivery.
export const providerKeys = pgTable(
  "model_provider_keys",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
    scope: text("scope", { enum: ["personal", "organization"] }).notNull(),
    provider: text("provider", { enum: ["anthropic", "openai", "google", "openrouter", "fireworks"] }).notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    tag: text("tag").notNull(),
    keyVersion: integer("key_version").notNull(),
    last4: text("last4").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    checkStatus: text("check_status", { enum: ["unchecked", "ok", "error"] })
      .notNull()
      .default("unchecked"),
    checkMessage: text("check_message"),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("model_provider_keys_scope_provider_idx")
      .on(t.accountId, t.scope, t.ownerUserId, t.provider)
      .nullsNotDistinct(),
    check(
      "model_provider_keys_scope_check",
      sql`(${t.scope} = 'personal' and ${t.ownerUserId} is not null) or (${t.scope} = 'organization' and ${t.ownerUserId} is null)`,
    ),
  ],
);
