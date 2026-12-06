import type { JobHandler } from "@veltic/db";
import { effectiveProjectIds, effectiveProjectMembers, schema } from "@veltic/db";
import { contracts, staleRevision, VelticError, type Prefs } from "@veltic/shared";
import { and, asc, eq } from "drizzle-orm";
import { asMutation, asQuery, t } from "../procedures.ts";
import { op } from "../op.ts";
/* Dogfood flow: report the actual harness and gateway route to the model picker. */
import { liveMode } from "@veltic/agents";
import { projectOps } from "./projects.ts";
import { ROUTES } from "@veltic/gateway";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();

/* The organisation's mark, from settings.identity as Organization settings saves it. */
function accountMark(settings: unknown) {
  const all = (settings ?? {}) as Record<string, unknown>;
  const identity = (all.identity ?? all) as Record<string, unknown>;
  const text = (key: string, fallback = "") =>
    typeof identity[key] === "string" ? (identity[key] as string) : fallback;
  return { color: text("color", "slate"), icon: text("icon"), image: text("image") };
}

export const accountOps = {
  me: op(contracts.me, async ({ db, ...ctx }) => {
    const { user, accounts, accountMembers, userPrefs } = schema;
    const [found] = await db
      .select({
        name: user.name,
        email: user.email,
        accountName: accounts.name,
        accountSlug: accounts.slug,
        accountSettings: accounts.settings,
        role: accountMembers.role,
        guest: accountMembers.guest,
      })
      .from(user)
      .innerJoin(accountMembers, and(eq(accountMembers.userId, user.id), eq(accountMembers.accountId, ctx.accountId)))
      .innerJoin(accounts, eq(accounts.id, accountMembers.accountId))
      .where(eq(user.id, ctx.userId));
    if (!found) throw new VelticError("UNAUTHORIZED", "Sign in again.");
    const { accountSettings, guest, ...row } = found;
    const [prefs] = await db
      .select()
      .from(userPrefs)
      .where(and(eq(userPrefs.accountId, ctx.accountId), eq(userPrefs.userId, ctx.userId)));
    const people = await db
      .select({ id: user.id, name: user.name, email: user.email })
      .from(accountMembers)
      .innerJoin(user, eq(user.id, accountMembers.userId))
      .where(eq(accountMembers.accountId, ctx.accountId))
      .orderBy(asc(accountMembers.createdAt));
    const allowedPeople = guest
      ? new Set(
          (await effectiveProjectMembers(db, ctx.accountId, await effectiveProjectIds(db, ctx))).map(
            (member) => member.userId,
          ),
        )
      : null;
    const [session] = ctx.sessionId
      ? await db
          .select({ clientId: schema.session.clientId })
          .from(schema.session)
          .where(eq(schema.session.id, ctx.sessionId))
      : [];
    return {
      phoneOnly: session?.clientId === "veltic-pwa",
      projects: (await projectOps.listProjects.run({ db, ...ctx }, {})).map(({ id, name, mark, color, key }) => ({
        id,
        name,
        mark,
        color,
        key,
      })),
      userId: ctx.userId,
      accountId: ctx.accountId,
      ...row,
      guest,
      accountMark: accountMark(accountSettings),
      prefs: (prefs?.prefs ?? {}) as Prefs,
      prefsRevision: prefs?.revision ?? 0,
      runtime: {
        mode: liveMode() ? ("live" as const) : ("mock" as const),
        codingTools: liveMode() ? ["claude", "codex", "grok", "muse"] : [],
        model: ROUTES.fireworks!.catalogModel,
        inputPrice: ROUTES.fireworks!.price.input,
        outputPrice: ROUTES.fireworks!.price.output,
        managedModels: Boolean(process.env.FIREWORKS_API_KEY),
      },
      people: people
        .filter((p) => !allowedPeople || p.id === ctx.userId || allowedPeople.has(p.id))
        .map((p) => ({ ...p, initials: initials(p.name) })),
    };
  }),
  updatePrefs: op(contracts.updatePrefs, async ({ db, ...ctx }, input) => {
    const { userPrefs } = schema;
    if (process.env.MODEL_MODE === "live" && input.patch.aiConnections !== undefined)
      throw new VelticError(
        "BAD_REQUEST",
        "Sign in through the official CLI in your workspace. Simulated connections are unavailable in live mode.",
      );
    await db.insert(userPrefs).values({ accountId: ctx.accountId, userId: ctx.userId }).onConflictDoNothing();
    const [current] = await db
      .select()
      .from(userPrefs)
      .where(and(eq(userPrefs.accountId, ctx.accountId), eq(userPrefs.userId, ctx.userId)))
      .for("update");
    if (!current) throw new VelticError("NOT_FOUND", "Preferences not found");
    if (current.revision !== input.expectedRevision) throw staleRevision("Your preferences");
    const [next] = await db
      .update(userPrefs)
      .set({
        prefs: { ...(current.prefs as Prefs), ...input.patch },
        revision: current.revision + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(userPrefs.accountId, ctx.accountId), eq(userPrefs.userId, ctx.userId)))
      .returning();
    if (!next) throw new VelticError("NOT_FOUND", "Preferences not found");
    return { prefs: next.prefs as Prefs, revision: next.revision };
  }),
};

export const accountRouter = t.router({ me: asQuery(accountOps.me), updatePrefs: asMutation(accountOps.updatePrefs) });

/* Background work for mocked progress, keyed by job kind (see @veltic/db schedule). */
export const accountJobs: Record<string, JobHandler> = {};
