import { doublePrecision, index, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import type { RubricGrade } from "@veltic/shared";
import { user } from "./auth.ts";
import { accounts, projects } from "./tenancy.ts";
import { sharedChanges } from "./board.ts";
import { createdAt } from "./common.ts";

// Independent model allocations survive a job transaction being rolled back after dispatch.
export const rubricGradeRuns = pgTable(
  "rubric_grade_runs",
  {
    id: uuid("id").primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    shareId: uuid("share_id")
      .notNull()
      .references(() => sharedChanges.id, { onDelete: "cascade" }),
    requestedByUserId: text("requested_by_user_id").references(() => user.id, { onDelete: "set null" }),
    candidate: text("candidate").notNull(),
    snapshotShas: jsonb("snapshot_shas").$type<Record<string, string>>().notNull(),
    reservedUsd: doublePrecision("reserved_usd").notNull(),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    status: text("status", { enum: ["running", "succeeded", "failed", "uncertain"] })
      .notNull()
      .default("running"),
    result: jsonb("result").$type<RubricGrade>(),
    createdAt: createdAt(),
  },
  (table) => [index("rubric_grade_runs_project_idx").on(table.accountId, table.projectId)],
);
