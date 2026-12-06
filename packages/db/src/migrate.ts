// Desks
import { installDeskData } from "./desk-install.ts";
import { installRealtime } from "./realtime-install.ts";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { fileURLToPath } from "node:url";
import { installTeamsData } from "./teams-install.ts";
import { createDb } from "./client.ts";
// Budgets
import { installBudgetData } from "./budget-install.ts";
// Workspace files
import { installWorkspaceBudget } from "./workspace-budget-install.ts";

export const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

export async function runMigrations(url?: string) {
  const { db, pool } = createDb(url);
  try {
    await migrate(db, { migrationsFolder });
    await installTeamsData(db);
    // Desks
    await installDeskData(db);
    // Budgets
    await installBudgetData(db);
    // Workspace files
    await installWorkspaceBudget(db);
    // Realtime
    await installRealtime(db);
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await runMigrations();
  console.warn("Migrations applied.");
}
