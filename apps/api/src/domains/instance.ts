import { schema } from "@veltic/db";
import { migrationsFolder } from "@veltic/db/migrate";
import { contracts, isVelticError, staleRevision, VelticError } from "@veltic/shared";
import { eq, sql } from "drizzle-orm";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { instanceConfiguration } from "../instance-config.ts";
import { authorizeInstance, isInstanceOperator } from "../instance-access.ts";
import { emailSettingsView, encryptEmailSecret } from "../instance-email.ts";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";
import { getHostHub } from "../hosts/hub.ts";
import {
  instanceRunnerMemory,
  instanceRunnerStatus,
  revokeInstanceRunner,
  rotateInstanceRunner,
} from "../runner/operator.ts";

const { instanceSettings } = schema;
const defaultPasswords = () =>
  process.env.VELTIC_PASSWORD_SIGNIN === "on" ||
  (process.env.VELTIC_PASSWORD_SIGNIN !== "off" &&
    (Boolean(process.env.VELTIC_DOMAIN) ||
      (process.env.NODE_ENV !== "production" && process.env.VELTIC_DEV_PASSWORDS !== "0")));
const settingsView = (row: typeof instanceSettings.$inferSelect | undefined) => ({
  revision: row?.revision ?? 0,
  passwordSignin: row?.passwordSignin ?? defaultPasswords(),
  email: emailSettingsView(row),
});

/* `veltic backup` (and the backups taken before an update, rollback or domain change) records
   its completion time in the instance directory once the archive is complete. */
export async function lastInstanceBackup(directory = process.env.VELTIC_INSTANCE_DIR ?? "/data/instance") {
  try {
    const record = JSON.parse(await readFile(path.join(directory, "last-backup.json"), "utf8")) as { lastAt?: unknown };
    const at = typeof record.lastAt === "string" ? new Date(record.lastAt) : null;
    return at && !Number.isNaN(at.getTime()) ? at.toISOString() : null;
  } catch {
    return null;
  }
}

async function migrationStatus(ctx: OpCtx) {
  let expected: number | null = null;
  let latest: number | null = null;
  try {
    const migrations = readMigrationFiles({ migrationsFolder });
    expected = migrations.length;
    latest = migrations.at(-1)?.folderMillis ?? 0;
  } catch {
    // A custom build can omit migrations. Report that the comparison is unavailable.
  }
  try {
    await ctx.db.execute(sql`select 1`);
  } catch {
    return { status: "unavailable" as const, migrations: "unavailable" as const, applied: null, expected };
  }
  try {
    const result = await ctx.db.execute<{ count: string; latest: string | null }>(
      sql`select count(*)::text as count, max(created_at)::text as latest from drizzle.__drizzle_migrations`,
    );
    const applied = Number(result.rows[0]?.count ?? 0);
    const current = latest !== null && Number(result.rows[0]?.latest ?? 0) >= latest;
    return {
      status: "ready" as const,
      migrations: latest === null ? ("unavailable" as const) : current ? ("current" as const) : ("pending" as const),
      applied,
      expected,
    };
  } catch {
    return { status: "ready" as const, migrations: "unavailable" as const, applied: null, expected };
  }
}

async function changeRunner(ctx: OpCtx, expectedRevision: number, action: "revoke" | "rotate") {
  await authorizeInstance(ctx);
  await ctx.db.insert(instanceSettings).values({ id: "instance" }).onConflictDoNothing();
  const [row] = await ctx.db.select().from(instanceSettings).where(eq(instanceSettings.id, "instance")).for("update");
  if (!row || row.revision !== expectedRevision) throw staleRevision("Instance settings");
  const hub = getHostHub();
  if (!hub?.runnerEnrollment) throw new VelticError("BAD_REQUEST", "The instance runner is not configured.");
  if (!ctx.mutationId) throw new Error("Runner changes require the operation ledger.");
  const operation = { revision: row.revision, id: ctx.mutationId };
  const runner = await (
    action === "revoke" ? revokeInstanceRunner(hub, operation) : rotateInstanceRunner(hub, operation)
  ).catch(() => {
    throw new VelticError("BAD_REQUEST", "Runner enrollment could not be changed. Check the shared enrollment volume.");
  });
  const revision = row.revision + 1;
  await ctx.db
    .update(instanceSettings)
    .set({ revision, updatedAt: new Date() })
    .where(eq(instanceSettings.id, "instance"));
  return { revision, runner };
}

export const instanceOps = {
  access: op(contracts.instanceAccess, async (ctx) => ({ operator: await isInstanceOperator(ctx) })),
  get: op(contracts.instanceGet, async (ctx) => {
    await authorizeInstance(ctx);
    const [row] = await ctx.db.select().from(instanceSettings).where(eq(instanceSettings.id, "instance"));
    const version = process.env.VELTIC_VERSION ?? process.env.COMMIT_SHA ?? "development";
    return {
      version: /^[a-zA-Z0-9._+/-]{1,180}$/.test(version) ? version : "unknown",
      database: await migrationStatus(ctx),
      configuration: instanceConfiguration(),
      runner: await instanceRunnerStatus(getHostHub()),
      backup: { lastAt: await lastInstanceBackup(), scope: "instance" as const },
      settings: settingsView(row),
    };
  }),
  memory: op(contracts.instanceMemory, async (ctx) => {
    await authorizeInstance(ctx);
    return { memory: await instanceRunnerMemory(getHostHub()) };
  }),
  update: op(contracts.instanceUpdate, async (ctx, input) => {
    await authorizeInstance(ctx);
    try {
      await ctx.db.insert(instanceSettings).values({ id: "instance" }).onConflictDoNothing();
      const [row] = await ctx.db
        .select()
        .from(instanceSettings)
        .where(eq(instanceSettings.id, "instance"))
        .for("update");
      if (!row || row.revision !== input.expectedRevision) throw staleRevision("Instance settings");
      let email: Pick<typeof instanceSettings.$inferInsert, "emailProvider" | "emailFrom" | "emailSecretCiphertext"> =
        {};
      if (input.email?.provider === "none")
        email = { emailProvider: null, emailFrom: null, emailSecretCiphertext: null };
      else if (input.email) {
        if (!input.email.secret && (row.emailProvider !== input.email.provider || !row.emailSecretCiphertext))
          throw new VelticError("BAD_REQUEST", "Enter the email provider credentials.");
        email = {
          emailProvider: input.email.provider,
          emailFrom: input.email.from,
          emailSecretCiphertext: input.email.secret
            ? encryptEmailSecret(input.email.secret)
            : row.emailSecretCiphertext,
        };
      }
      const next = {
        ...row,
        ...email,
        ...(input.passwordSignin === undefined ? {} : { passwordSignin: input.passwordSignin }),
      };
      if (!(next.passwordSignin ?? defaultPasswords()) && !emailSettingsView(next).configured)
        throw new VelticError("BAD_REQUEST", "Configure email before turning off password sign-in.");
      const [saved] = await ctx.db
        .update(instanceSettings)
        .set({
          ...email,
          ...(input.passwordSignin === undefined ? {} : { passwordSignin: input.passwordSignin }),
          revision: row.revision + 1,
          updatedAt: new Date(),
        })
        .where(eq(instanceSettings.id, "instance"))
        .returning();
      return settingsView(saved);
    } catch (error) {
      if (isVelticError(error)) throw error;
      // oxlint-disable-next-line preserve-caught-error -- Database errors may include encrypted credential parameters.
      throw new Error("Instance settings could not be saved. Check the encryption key and database.");
    }
  }),
  revokeRunner: op(contracts.instanceRevokeRunner, (ctx, input) => changeRunner(ctx, input.expectedRevision, "revoke")),
  rotateEnrollment: op(contracts.instanceRotateEnrollment, (ctx, input) =>
    changeRunner(ctx, input.expectedRevision, "rotate"),
  ),
};

export const instanceRouter = t.router({
  access: asQuery(instanceOps.access),
  get: asQuery(instanceOps.get),
  memory: asQuery(instanceOps.memory),
  update: asMutation(instanceOps.update),
  revokeRunner: asMutation(instanceOps.revokeRunner),
  rotateEnrollment: asMutation(instanceOps.rotateEnrollment),
});
