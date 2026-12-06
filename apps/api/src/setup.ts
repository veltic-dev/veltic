import { schema, type Db } from "@veltic/db";
import {
  setupPublicContracts,
  SOURCE_DEFAULT_MODELS,
  type AuthContext,
  type ModelKeyProvider,
  type OrganizationSettings,
} from "@veltic/shared";
import { TRPCError } from "@trpc/server";
import { hashPassword } from "better-auth/crypto";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { z } from "zod";
import { bootstrapOwner } from "./admin-owner.ts";
import type { ApiConfig } from "./env.ts";
import { passwordSigninEnabled } from "./passwords.ts";
import { takeLimit } from "./signin-auth.ts";
import { setTimeout as delay } from "node:timers/promises";

const table = schema.instanceSettings;
const PROVIDER_SOURCES: Record<ModelKeyProvider, string> = {
  fireworks: "veltic",
  anthropic: "anthropic",
  openai: "openai",
  openrouter: "openrouter",
  google: "google",
};
const missing = () => new TRPCError({ code: "NOT_FOUND", message: "Setup is not available." });
const invalidCode = () =>
  new TRPCError({
    code: "UNAUTHORIZED",
    message: "The setup code is invalid. Use the latest code in the server logs.",
  });

export async function createSetup(db: Db, config: ApiConfig, log: (message: string) => void) {
  const enabled = Boolean(config.setupEnabled);
  const hash = (value: string) => createHmac("sha256", config.authSecret).update(value).digest("hex");
  const read = async () => (await db.select().from(table).where(eq(table.id, "instance")))[0];
  if (enabled) {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const code = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]!).join("");
    const shouldLog = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('veltic-instance-setup', 0))`);
      const [current] = await tx.select().from(table).where(eq(table.id, "instance")).for("update");
      if (current?.setupCompletedAt || current?.ownerUserId) return false;
      const [existing] = await tx
        .select({ id: schema.accounts.id })
        .from(schema.accounts)
        .where(isNotNull(schema.accounts.ownerUserId))
        .limit(1);
      if (existing) {
        await tx.insert(table).values({ id: "instance", setupCompletedAt: new Date() }).onConflictDoNothing();
        return false;
      }
      await tx
        .insert(table)
        .values({ id: "instance", setupCodeHash: hash(`setup:${code}`), setupBootId: randomUUID() })
        .onConflictDoUpdate({
          target: table.id,
          set: { setupCodeHash: hash(`setup:${code}`), setupBootId: randomUUID(), updatedAt: new Date() },
        });
      return true;
    });
    if (shouldLog) log(`Open ${config.webOrigin}/setup and enter this code: ${code.slice(0, 4)}-${code.slice(4)}`);
  }
  const required = async () => {
    if (!enabled) return false;
    const current = await read();
    if (current?.setupCompletedAt) return false;
    if (current?.ownerUserId) return true;
    // The admin CLI can create the first owner while the server is running.
    const [existing] = await db
      .select({ id: schema.accounts.id })
      .from(schema.accounts)
      .where(isNotNull(schema.accounts.ownerUserId))
      .limit(1);
    if (!existing) return true;
    await db
      .update(table)
      .set({ setupCompletedAt: new Date(), setupCodeHash: null, updatedAt: new Date() })
      .where(and(eq(table.id, "instance"), sql`${table.ownerUserId} is null`));
    return false;
  };
  const validateCode = async (code: string, ip: string) => {
    if (!(await required())) throw missing();
    if (!(await takeLimit(db, hash(`setup-attempt:${ip}`), 10)))
      throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many attempts. Try again in 15 minutes." });
    // Saturation slows every guess but never locks out a claimer with the real code.
    if (!(await takeLimit(db, hash("setup-attempt:global"), 60, 60_000))) await delay(500);
    const current = await read();
    if (!current?.setupCodeHash || current.ownerUserId) throw missing();
    const supplied = Buffer.from(hash(`setup:${code}`), "hex");
    const expected = Buffer.from(current.setupCodeHash, "hex");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw invalidCode();
    return current;
  };
  return {
    required,
    async status() {
      const current = enabled ? await read() : null;
      return {
        required: await required(),
        step: current?.ownerUserId ? ("models" as const) : ("owner" as const),
        passwordSignin: await passwordSigninEnabled(db, config),
      };
    },
    async verifyCode(input: z.infer<typeof setupPublicContracts.verifyCode.input>, ip: string) {
      await validateCode(input.code, ip);
      return { ok: true as const };
    },
    async claim(input: z.infer<typeof setupPublicContracts.claim.input>, ip: string) {
      const candidate = await validateCode(input.code, ip);
      const password = await hashPassword(input.password);
      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('veltic-instance-setup', 0))`);
        const [current] = await tx.select().from(table).where(eq(table.id, "instance")).for("update");
        if (
          !current ||
          current.ownerUserId ||
          current.setupCompletedAt ||
          current.setupCodeHash !== candidate.setupCodeHash
        )
          throw missing();
        const [existing] = await tx
          .select({ id: schema.accounts.id })
          .from(schema.accounts)
          .where(isNotNull(schema.accounts.ownerUserId))
          .limit(1);
        if (existing) throw missing();
        const owner = await bootstrapOwner(tx, { email: input.email, name: input.name, org: input.organization });
        await tx.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, owner.userId));
        await tx.insert(schema.authAccount).values({
          id: randomUUID(),
          userId: owner.userId,
          accountId: owner.userId,
          providerId: "credential",
          password,
        });
        await tx
          .update(table)
          .set({
            accountId: owner.accountId,
            ownerUserId: owner.userId,
            setupCodeHash: null,
            passwordSignin: true,
            revision: current.revision + 1,
            updatedAt: new Date(),
          })
          .where(eq(table.id, "instance"));
        return { email: input.email };
      });
    },
    async complete(input: z.infer<typeof setupPublicContracts.complete.input>, auth: AuthContext | null) {
      if (!auth) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in to continue." });
      return db.transaction(async (tx) => {
        const [current] = await tx.select().from(table).where(eq(table.id, "instance")).for("update");
        if (!enabled || !current || current.setupCompletedAt) throw missing();
        if (current.ownerUserId !== auth.userId || current.accountId !== auth.accountId)
          throw new TRPCError({ code: "FORBIDDEN", message: "Only the setup owner can finish setup." });
        let provider: ModelKeyProvider | undefined;
        if (!input.officialClisOnly) {
          const [key] = await tx
            .select({ id: schema.providerKeys.id, provider: schema.providerKeys.provider })
            .from(schema.providerKeys)
            .where(
              and(
                eq(schema.providerKeys.accountId, auth.accountId),
                eq(schema.providerKeys.checkStatus, "ok"),
                sql`((${schema.providerKeys.scope} = 'organization' and ${schema.providerKeys.enabled} = true) or (${schema.providerKeys.scope} = 'personal' and ${schema.providerKeys.ownerUserId} = ${auth.userId}))`,
              ),
            )
            .orderBy(desc(schema.providerKeys.checkedAt))
            .limit(1);
          if (!key)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Add and check a model key, or choose official CLIs only.",
            });
          provider = key.provider;
        }
        await defaultModelFor(tx, auth.accountId, SOURCE_DEFAULT_MODELS[provider ? PROVIDER_SOURCES[provider] : "claude"]!);
        await tx
          .update(table)
          .set({
            setupCompletedAt: new Date(),
            setupCodeHash: null,
            modelsConfigured: !input.officialClisOnly,
            revision: current.revision + 1,
            updatedAt: new Date(),
          })
          .where(eq(table.id, "instance"));
        return { ok: true as const };
      });
    },
    registerGuard(app: FastifyInstance) {
      app.addHook("onRequest", async (request, reply) => {
        const pathname = request.url.split("?")[0]!;
        const staticAsset =
          /^\/(assets\/|fonts\/|icons\/|launch\/|@vite\/|@react-refresh$|src\/|node_modules\/)/.test(pathname) ||
          ["/favicon.ico", "/favicon.svg", "/manifest.webmanifest", "/sw.js"].includes(pathname);
        if (staticAsset || pathname === "/health" || pathname === "/health/ready") return;
        // Machine endpoints authenticate on their own; the runner enrolls before anyone claims setup.
        if (pathname === "/hosts/connect" || pathname === "/internal/preview-tls/ask") return;
        if (pathname === "/setup" || pathname === "/setup/") {
          if (!(await required())) return reply.code(404).send({ error: "Not found" });
          return;
        }
        if (!enabled || !(await required())) return;
        const current = await read();
        if (current?.ownerUserId) return;
        const setupPath =
          pathname.startsWith("/trpc/") &&
          pathname
            .slice(6)
            .split(",")
            .every((name) => ["setup.status", "setup.verifyCode", "setup.claim"].includes(name));
        if (setupPath) return;
        return reply.code(307).redirect("/setup");
      });
    },
  };
}
export type Setup = Awaited<ReturnType<typeof createSetup>>;

/* The model chosen at setup becomes the organization's default for new agents, unless the
   organization already chose one. New project, Start agent and external clients read it. */
async function defaultModelFor(tx: Pick<Db, "select" | "update">, accountId: string, model: string) {
  const [account] = await tx
    .select({ settings: schema.accounts.settings, revision: schema.accounts.revision })
    .from(schema.accounts)
    .where(eq(schema.accounts.id, accountId))
    .for("update");
  if (!account) return;
  const settings = (account.settings ?? {}) as Partial<OrganizationSettings>;
  if (settings.defaults?.model) return;
  await tx
    .update(schema.accounts)
    .set({
      settings: { ...settings, defaults: { ...settings.defaults, model } },
      revision: account.revision + 1,
    })
    .where(eq(schema.accounts.id, accountId));
}
