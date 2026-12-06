import { requireProjectMember, requireProjectRole, schema, type Executor } from "@veltic/db";
import { notFound, type AuthContext, type IntegrationProviderId } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import type { BoardStatus, OutboundCall, RefTarget } from "./provider.ts";
import { recordSimCall } from "./sim/sim.ts";

export const {
  accounts,
  projects,
  projectMembers,
  repositories,
  tasks,
  taskEvents,
  sharedChanges,
  agentWorkspaces,
  user,
  integrationInstalls,
  integrationCredentials,
  integrationAccountLinks,
  integrationExternalRefs,
  integrationInboundEvents,
  integrationOutboundCalls,
  integrationPendingActions,
  integrationMcpTokens,
} = schema;

export type InstallRow = typeof integrationInstalls.$inferSelect;
export type CredentialRow = typeof integrationCredentials.$inferSelect;
export type RefRow = typeof integrationExternalRefs.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
export type Ctx = AuthContext & { db: Executor };

/* Sample URLs while providers are simulated. A real deployment swaps this origin
   for the public Veltic origin; links still only ever carry board-level ids. */
export const VELTIC_ORIGIN = "https://veltic.example";
export const taskUrl = (task: TaskRow) => `${VELTIC_ORIGIN}/projects/${task.projectId}/tasks/${task.id}`;
export const reviewUrl = (task: TaskRow, reviewId: string) =>
  `${VELTIC_ORIGIN}/projects/${task.projectId}/tasks/${task.id}/reviews/${reviewId}`;
export const accountLinkUrl = (installId: string) => `${VELTIC_ORIGIN}/integrations/${installId}/link`;

export const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export const str = (value: unknown) => (typeof value === "string" ? value : "");

/* Sample installs are the mock-mode demo. In live mode they are hidden and inert, so a
   simulated connection can never pass for a real one. */
export const sampleAllowed = (env = process.env) => env.MODEL_MODE !== "live";
export const isCredentialInstall = (install: InstallRow) => !install.sample;

export async function credentialOf(db: Executor, installId: string) {
  const [row] = await db.select().from(integrationCredentials).where(eq(integrationCredentials.installId, installId));
  return row ?? null;
}

/* A project install is visible to project members; a personal one only to its owner,
   whatever their project role. */
export async function memberInstall(ctx: Ctx, installId: string): Promise<InstallRow> {
  const [install] = await ctx.db
    .select()
    .from(integrationInstalls)
    .where(and(eq(integrationInstalls.id, installId), eq(integrationInstalls.accountId, ctx.accountId)));
  if (!install || !install.projectId) throw notFound("Integration");
  if (install.sample && !sampleAllowed()) throw notFound("Integration");
  if (!install.sample) {
    const credential = await credentialOf(ctx.db, install.id);
    if (!credential || (credential.scope === "personal" && credential.ownerUserId !== ctx.userId))
      throw notFound("Integration");
  }
  await requireProjectMember(ctx.db, ctx, install.projectId);
  return install;
}

export async function adminInstall(ctx: Ctx, installId: string): Promise<InstallRow> {
  const install = await memberInstall(ctx, installId);
  await requireProjectRole(ctx.db, ctx, install.projectId!, "admin");
  return install;
}

/* Changing a connection: project Admins for project ones, the owner for personal ones. */
export async function manageInstall(ctx: Ctx, installId: string): Promise<InstallRow> {
  const install = await memberInstall(ctx, installId);
  const credential = install.sample ? null : await credentialOf(ctx.db, install.id);
  if (credential?.scope !== "personal") await requireProjectRole(ctx.db, ctx, install.projectId!, "admin");
  return install;
}

export const toTarget = (ref: RefRow): RefTarget => ({
  externalId: ref.externalId,
  externalKey: ref.externalKey,
  externalUrl: ref.externalUrl,
  externalParentId: ref.externalParentId,
  data: obj(ref.data),
});

/* Plan headlines leave Veltic only after the owner approved the plan by starting
   the build (phase leaves "plan"). Nothing else of the private workspace is read. */
export async function approvedPlanHeadlines(db: Executor, accountId: string, taskId: string) {
  const rows = await db
    .select({ body: agentWorkspaces.body })
    .from(agentWorkspaces)
    .where(and(eq(agentWorkspaces.accountId, accountId), eq(agentWorkspaces.taskId, taskId)));
  for (const row of rows) {
    const product = obj(obj(row.body).product);
    const phase = str(product.phase);
    if (phase && phase !== "plan" && Array.isArray(product.steps))
      return product.steps.filter((s): s is string => typeof s === "string").slice(0, 8);
  }
  return [];
}

export async function boardStatus(
  db: Executor,
  accountId: string,
  task: TaskRow,
  review?: { id: string; revision: number } | null,
): Promise<BoardStatus> {
  return {
    taskKey: task.key,
    taskTitle: task.title,
    taskStatus: task.status,
    taskUrl: taskUrl(task),
    planHeadlines: await approvedPlanHeadlines(db, accountId, task.id),
    reviewUrl: review ? reviewUrl(task, review.id) : null,
    reviewId: review?.id ?? null,
    reviewRevision: review?.revision ?? null,
    taskId: task.id,
    taskRevision: task.revision,
  };
}

/* The privacy rule, enforced on every outbound call: payloads are built only from
   board-level fields, and anything that even names private material is refused. */
const FORBIDDEN_KEYS = new Set([
  "prompt",
  "prompts",
  "transcript",
  "terminal",
  "terminals",
  "cost",
  "usage",
  "files",
  "filecontents",
  "token",
  "secret",
  "apikey",
  "password",
  "firstprompt",
]);
export function assertBoardLevel(value: unknown, depth = 0): void {
  if (depth > 8) throw new Error("Outbound payload too deep");
  if (typeof value === "string" && value.length > 4000) throw new Error("Outbound payload too large");
  if (Array.isArray(value)) {
    for (const item of value) assertBoardLevel(item, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key.toLowerCase().replace(/[^a-z]/g, "")))
        throw new Error(`Outbound payload may not carry ${key}`);
      assertBoardLevel(item, depth + 1);
    }
  }
}

/* Records calls in the outbox (idempotent on dedupe key) and on the fake provider. */
export async function recordOutbound(
  db: Executor,
  install: InstallRow,
  calls: OutboundCall[],
  opts: { taskId?: string | null; dedupe: string },
) {
  let sent = 0;
  for (const [index, call] of calls.entries()) {
    assertBoardLevel(call.payload);
    const [row] = await db
      .insert(integrationOutboundCalls)
      .values({
        accountId: install.accountId,
        installId: install.id,
        provider: install.provider,
        method: call.method,
        taskId: opts.taskId ?? null,
        dedupeKey: `${opts.dedupe}:${index}:${call.method}`,
        payload: call.payload,
      })
      .onConflictDoNothing()
      .returning({ id: integrationOutboundCalls.id });
    if (row) {
      recordSimCall(install.id, install.provider as IntegrationProviderId, call);
      sent++;
    }
  }
  return sent;
}

export const firstProjectRepo = async (db: Executor, accountId: string, projectId: string) => {
  const [repo] = await db
    .select()
    .from(repositories)
    .where(and(eq(repositories.accountId, accountId), eq(repositories.projectId, projectId)))
    .limit(1);
  return repo;
};
