import { and, eq, gte, lt, sql } from "drizzle-orm";
import { computeLimits, computeTargetOf, VelticError, type WorkspaceBody } from "@veltic/shared";
import type { Executor } from "./client.ts";
import { accounts, agentWorkspaces, sandboxes, reviewSandboxes, workspaceAdmissions } from "./schema/index.ts";

type Scope = { accountId: string; ownerUserId: string; workspaceId?: string };
const positive = (env: NodeJS.ProcessEnv, key: string, fallback: number) => {
  if (env[key] === undefined) return fallback;
  const n = Number(env[key]);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${key} must be a positive integer.`);
  return n;
};

export function defaultComputeLimits(env = process.env) {
  return {
    runningPerMember: positive(env, "VELTIC_DEFAULT_RUNNING_PER_MEMBER", 3),
    runningPerOrganization: positive(env, "VELTIC_DEFAULT_RUNNING_PER_ORG", 10),
    startsPerMemberPerHour: positive(env, "VELTIC_DEFAULT_STARTS_PER_MEMBER_HOUR", 30),
    startsPerOrganizationPerHour: positive(env, "VELTIC_DEFAULT_STARTS_PER_ORG_HOUR", 100),
    workspacesPerMember: positive(env, "VELTIC_DEFAULT_WORKSPACES_PER_MEMBER", 20),
    managedIdleMinutes: positive(env, "VELTIC_DEFAULT_MANAGED_IDLE_MINUTES", 120),
  };
}

export async function effectiveComputeLimits(db: Executor, accountId: string) {
  const [account] = await db.select({ settings: accounts.settings }).from(accounts).where(eq(accounts.id, accountId));
  const saved = (account?.settings as { compute?: { limits?: unknown } } | undefined)?.compute?.limits;
  const parsed = computeLimits.parse(saved ?? {});
  return { ...defaultComputeLimits(), ...parsed };
}

async function lockCapacity(db: Executor, accountId: string) {
  // Budget callers already hold this lock. Sharing it avoids inverse lock ordering.
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`budget:${accountId}`}, 0))`);
}

/* Must run in the transaction which saves the new/starting workspace or provider state.
   Starting rows reserve capacity before provider creation; stopped rows whose compute is
   still stopping retain their slot. Paused agents and app-only workspaces count too. */
export async function requireWorkspaceCapacity(db: Executor, scope: Scope, creating = false) {
  await lockCapacity(db, scope.accountId);
  const limits = await effectiveComputeLimits(db, scope.accountId);
  const all = await db.select().from(agentWorkspaces).where(eq(agentWorkspaces.accountId, scope.accountId));
  const boxes = await db.select().from(sandboxes).where(eq(sandboxes.accountId, scope.accountId));
  const runningCompute = new Set(boxes.filter((b) => b.state === "running").map((b) => b.workspaceId));
  if (creating && all.filter((w) => w.ownerUserId === scope.ownerUserId).length >= limits.workspacesPerMember)
    throw new VelticError(
      "BAD_REQUEST",
      "Your workspace limit is reached. Delete an unused workspace before creating another.",
    );
  const running = all.filter(
    (w) =>
      w.id !== scope.workspaceId && ((w.status !== "stopped" && w.status !== "failed") || runningCompute.has(w.id)),
  );
  const ephemeral = (
    await db.select().from(reviewSandboxes).where(eq(reviewSandboxes.accountId, scope.accountId))
  ).filter((w) => w.workspaceId !== scope.workspaceId);
  if (running.length + ephemeral.length >= limits.runningPerOrganization)
    throw new VelticError(
      "BAD_REQUEST",
      "Your organization's running workspace limit is reached. Stop compute in an unused workspace first.",
    );
  if (
    running.filter((w) => w.ownerUserId === scope.ownerUserId).length +
      ephemeral.filter((w) => w.ownerUserId === scope.ownerUserId).length >=
    limits.runningPerMember
  )
    throw new VelticError(
      "BAD_REQUEST",
      "Your running workspace limit is reached. Stop compute in an unused workspace first.",
    );
  return limits;
}

export async function admitWorkspaceStart(db: Executor, scope: Scope, creating = false, now = new Date()) {
  const limits = await requireWorkspaceCapacity(db, scope, creating);
  const cutoff = new Date(now.getTime() - 3_600_000);
  const recent = await db
    .select({ owner: workspaceAdmissions.ownerUserId })
    .from(workspaceAdmissions)
    .where(and(eq(workspaceAdmissions.accountId, scope.accountId), gte(workspaceAdmissions.createdAt, cutoff)));
  if (
    recent.length >= limits.startsPerOrganizationPerHour ||
    recent.filter((w) => w.owner === scope.ownerUserId).length >= limits.startsPerMemberPerHour
  )
    throw new VelticError(
      "BAD_REQUEST",
      "The hourly workspace start limit is reached. Try again after earlier starts leave the one-hour window.",
    );
  await db
    .delete(workspaceAdmissions)
    .where(and(eq(workspaceAdmissions.accountId, scope.accountId), lt(workspaceAdmissions.createdAt, cutoff)));
  await db
    .insert(workspaceAdmissions)
    .values({ accountId: scope.accountId, ownerUserId: scope.ownerUserId, createdAt: now });
}

export async function workspaceIdleMinutes(
  db: Executor,
  row: { accountId: string; body: unknown },
  requested: number | null,
) {
  if (computeTargetOf(row.body as WorkspaceBody).kind !== "managed") return requested;
  const limits = await effectiveComputeLimits(db, row.accountId);
  return Math.min(requested ?? Infinity, limits.managedIdleMinutes);
}
