// Rubric checks
import { rubricJobs } from "./domains/rubrics.ts";
// Desk improvements
import { reconcileDeskImprovements } from "./domains/desks/improvements.ts";
// Desks
import { fireTrigger } from "./domains/automation-scheduler.ts";
// Desks delivery
import { deskDeliveryJobs, reconcileDeskDeliveries } from "./domains/desk-delivery.ts";
// Automation scheduler
import { cleanupDeviceCodes } from "./native-signin.ts";
import { reconcileAutomations } from "./domains/automation-scheduler.ts";
// Product loop
import { productJobs, reconcileProductSchedules, startProductWorker } from "./domains/product/jobs.ts";
import { runDueJobs, type Db, type JobHandler } from "@veltic/db";
import { accountJobs } from "./domains/account.ts";
import { agentJobs } from "./domains/agents.ts";
import { boardJobs } from "./domains/board.ts";
import { projectJobs } from "./domains/projects.ts";
import { startProjectImportWorker } from "./domains/projects-import.ts";
import { repoJobs } from "./domains/repos.ts";
import { settingsJobs } from "./domains/settings.ts";
/* integrations area */
import { integrationJobs } from "./domains/integrations.ts";
// Sandbox safety and durability
import { sandboxJobs } from "./domains/sandboxes.ts";
// Hosting
import { emailJobs, reconcileEmail } from "./email.ts";

/* Every area's job handlers, keyed by kind. Each area exports its own from its domain file. */
export const jobHandlers: Record<string, JobHandler> = {
  // Rubric checks
  ...rubricJobs(),
  // Hosting
  ...emailJobs,
  // Desks delivery
  ...deskDeliveryJobs,
  // Desks
  "desks.mainChanged": async (db, job) => {
    const base = {
      accountId: job.accountId,
      projectId: String(job.payload.projectId),
      repoId: String(job.payload.repoId),
      sourceEventId: `main:${String(job.payload.repoId)}:${String(job.payload.sha)}`,
    };
    await fireTrigger(db, { ...base, kind: "main_merge" });
    const paths = Array.isArray(job.payload.paths) ? job.payload.paths : [];
    if (
      paths.some(
        (path) =>
          typeof path === "string" &&
          /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lock|Cargo\.lock|go\.sum|requirements[^/]*\.txt|poetry\.lock|uv\.lock)$/.test(
            path,
          ),
      )
    )
      await fireTrigger(db, { ...base, kind: "lockfile_change" });
  },
  // Sandbox safety and durability
  ...sandboxJobs,
  // Product loop
  ...productJobs,
  ...accountJobs,
  ...projectJobs,
  ...repoJobs,
  ...boardJobs,
  ...agentJobs,
  ...settingsJobs,
  /* integrations area */
  ...integrationJobs,
};

export function startWorker(db: Db, intervalMs = 500) {
  const stopProductWorker = startProductWorker(db);
  const stopProjectImports = startProjectImportWorker(db, intervalMs);
  let running = false;
  let reconciledAt = 0;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      // Hosting: pick up mail from every producer, including admin commands and desk delivery.
      await db.transaction((tx) => reconcileEmail(tx));
      if (Date.now() - reconciledAt >= 60_000) {
        await db.transaction(async (tx) => {
          await cleanupDeviceCodes(tx);
          await reconcileAutomations(tx);
          await reconcileProductSchedules(tx);
          await reconcileDeskImprovements(tx);
          // Desks delivery
          await reconcileDeskDeliveries(tx);
        });
        reconciledAt = Date.now();
      }
      await runDueJobs(db, jobHandlers);
    } finally {
      running = false;
    }
  }, intervalMs);
  return () => {
    clearInterval(timer);
    stopProductWorker();
    stopProjectImports();
  };
}
