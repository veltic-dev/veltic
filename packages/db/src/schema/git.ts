import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agentWorkspaces } from "./agents.ts";
import { user } from "./auth.ts";
import { createdAt, id } from "./common.ts";
import { repositories } from "./repos.ts";
import { accounts } from "./tenancy.ts";

export const gitTokens = pgTable(
  "git_tokens",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("git_tokens_workspace_idx").on(t.accountId, t.workspaceId, t.repositoryId)],
);
