import {
  boolean,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { createdAt, id, updatedAt } from "./common.ts";

/* Every Veltic table carries account_id. Settings and preferences are JSON documents
   validated by zod schemas in @veltic/shared, so a new setting needs no migration. */
export const accounts = pgTable("accounts", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  ownerUserId: text("owner_user_id")
    .notNull()
    .references(() => user.id),
  settings: jsonb("settings").notNull().default({}),
  revision: integer("revision").notNull().default(0),
  createdAt: createdAt(),
});

export const accountMembers = pgTable(
  "account_members",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["owner", "admin", "billing", "member", "viewer"] }).notNull(),
    guest: boolean("guest").notNull().default(false),
    monthlyLimit: doublePrecision("monthly_limit"),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.userId] })],
);

/* Personal preferences: appearance, layout, notifications, pins and the change history. */
export const userPrefs = pgTable(
  "user_prefs",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    prefs: jsonb("prefs").notNull().default({}),
    revision: integer("revision").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.userId] })],
);

export const projects = pgTable(
  "projects",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    mark: text("mark").notNull().default(""),
    color: text("color").notNull().default("violet"),
    icon: text("icon").notNull().default(""),
    stage: text("stage", { enum: ["explore", "build"] })
      .notNull()
      .default("build"),
    settings: jsonb("settings").notNull().default({}),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("projects_account_id_idx").on(t.accountId, t.id),
    uniqueIndex("projects_account_key_idx").on(t.accountId, t.key),
    uniqueIndex("projects_account_slug_idx").on(t.accountId, t.slug),
  ],
);

export const projectMembers = pgTable(
  "project_members",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["admin", "member", "viewer", "guest"] })
      .notNull()
      .default("member"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    index("project_members_user_idx").on(t.userId),
    foreignKey({ columns: [t.accountId, t.projectId], foreignColumns: [projects.accountId, projects.id] }).onDelete(
      "cascade",
    ),
    foreignKey({
      columns: [t.accountId, t.userId],
      foreignColumns: [accountMembers.accountId, accountMembers.userId],
    }).onDelete("cascade"),
  ],
);
