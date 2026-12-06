import { index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { accounts } from "./tenancy.ts";
import { user } from "./auth.ts";
import { createdAt, id } from "./common.ts";

// Retained independently of workspaces so deletion cannot reset the start budget.
export const workspaceAdmissions = pgTable(
  "workspace_admissions",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [index("workspace_admissions_account_time_idx").on(t.accountId, t.createdAt)],
);
