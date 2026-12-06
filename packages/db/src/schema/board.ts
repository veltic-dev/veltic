import { bigint, index, integer, jsonb, pgEnum, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { createdAt, id, updatedAt } from "./common.ts";
import { accounts, projects } from "./tenancy.ts";
import type { TaskRubric } from "@veltic/shared";

export const taskStatus = pgEnum("task_status", ["todo", "doing", "review", "done"]);

/* Shared Kanban tasks. `extras` holds the board's optional detail: blockedBy (task ids),
   an external issue reference and Explore-stage links. */
export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    rubric: jsonb("rubric").$type<TaskRubric>(),
    status: taskStatus("status").notNull().default("todo"),
    priority: text("priority").notNull().default("normal"),
    assigneeUserId: text("assignee_user_id").references(() => user.id),
    repos: text("repos").array().notNull().default([]),
    position: integer("position").notNull().default(0),
    extras: jsonb("extras").notNull().default({}),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("tasks_project_key_idx").on(t.projectId, t.key)],
);

/* Append-only: sanitized shared events, one sequence per project. */
export const taskEvents = pgTable(
  "task_events",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    seq: bigint("seq", { mode: "number" }).notNull(),
    kind: text("kind").notNull(),
    data: jsonb("data").notNull().default({}),
    actorUserId: text("actor_user_id").references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("task_events_project_seq_idx").on(t.projectId, t.seq)],
);

/* Append-only task discussion, shared with project members. An attachment is a small
   data URL ({ name, type, data }). */
export const taskComments = pgTable(
  "task_comments",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => user.id),
    text: text("text").notNull().default(""),
    attachment: jsonb("attachment"),
    createdAt: createdAt(),
  },
  (t) => [index("task_comments_task_idx").on(t.taskId, t.createdAt)],
);

/* A published snapshot of selected files, shared for review on a task. The body holds the
   immutable changes, candidate-bound checks, review threads and per-repository merge
   results (see packages/board). The source workspace is the author's private link: it is
   returned only to its owner and never appears in shared events. */
export const sharedChanges = pgTable(
  "shared_changes",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => user.id),
    sourceWorkspaceId: uuid("source_workspace_id"),
    status: text("status").notNull().default("review"),
    body: jsonb("body").notNull().default({}),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("shared_changes_task_idx").on(t.taskId), index("shared_changes_project_idx").on(t.projectId)],
);

/* Pending project invitations by email. Accepting adds a project member; declining or
   revoking removes the row. No email is sent. */
export const projectInvitations = pgTable(
  "project_invitations",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    invitedByUserId: text("invited_by_user_id").references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("project_invitations_project_email_idx").on(t.projectId, t.email),
    index("project_invitations_email_idx").on(t.email),
  ],
);
