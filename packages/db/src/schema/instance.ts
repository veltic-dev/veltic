import { boolean, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { accounts } from "./tenancy.ts";
import { updatedAt } from "./common.ts";

// Instance infrastructure exists before the first tenant and never stores tenant content.
export const instanceSettings = pgTable("instance_settings", {
  id: text("id").primaryKey(),
  ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "restrict" }),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "restrict" }),
  setupCodeHash: text("setup_code_hash"),
  setupBootId: text("setup_boot_id"),
  setupCompletedAt: timestamp("setup_completed_at", { withTimezone: true }),
  modelsConfigured: boolean("models_configured").notNull().default(false),
  passwordSignin: boolean("password_signin"),
  emailProvider: text("email_provider", { enum: ["resend", "smtp"] }),
  emailFrom: text("email_from"),
  emailSecretCiphertext: text("email_secret_ciphertext"),
  revision: integer("revision").notNull().default(0),
  updatedAt: updatedAt(),
});
