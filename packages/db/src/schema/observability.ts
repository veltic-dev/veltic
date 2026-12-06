import { bigint, boolean, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { updatedAt } from "./common.ts";
import { accounts } from "./tenancy.ts";

export type ObservabilityEncryptedHeaders = {
  ciphertext: string;
  iv: string;
  tag: string;
  keyVersion: number;
};
export const observabilitySettings = pgTable("observability_settings", {
  accountId: uuid("account_id")
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  endpoint: text("endpoint"),
  protocol: text("protocol", { enum: ["http/json"] })
    .notNull()
    .default("http/json"),
  headerNames: text("header_names").array().notNull().default([]),
  encryptedHeaders: jsonb("encrypted_headers").$type<ObservabilityEncryptedHeaders>(),
  captureContent: boolean("capture_content").notNull().default(false),
  revision: integer("revision").notNull().default(0),
  lastExportAt: timestamp("last_export_at", { withTimezone: true }),
  spanCount: bigint("span_count", { mode: "number" }).notNull().default(0),
  lastError: text("last_error"),
  updatedAt: updatedAt(),
});
