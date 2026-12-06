import { bigint, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { agentWorkspaces } from "./agents.ts";
import { createdAt, id, updatedAt } from "./common.ts";
import { automations } from "./settings.ts";
import { accounts } from "./tenancy.ts";

/* Automation scheduler: one durable identity for each scheduled window or delivered event.
   Monetary reservations use millionths of a dollar so live calls retain their precision. */
export const automationRuns = pgTable(
  "automation_runs",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    sourceEventId: text("source_event_id"),
    budgetMonth: text("budget_month").notNull(),
    templateVersion: integer("template_version").notNull(),
    renderedPrompt: text("rendered_prompt").notNull(),
    reservedMicros: bigint("reserved_micros", { mode: "number" }).notNull().default(0),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull().default(0),
    outcome: text("outcome").notNull(),
    cloudApprovedAt: timestamp("cloud_approved_at", { withTimezone: true }),
    body: jsonb("body").notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("automation_runs_schedule_idx").on(t.automationId, t.scheduledFor),
    uniqueIndex("automation_runs_event_idx").on(t.automationId, t.sourceEventId),
    index("automation_runs_owner_idx").on(t.accountId, t.ownerUserId, t.automationId),
  ],
);
