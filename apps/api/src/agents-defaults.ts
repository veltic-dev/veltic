import { availableProviderKeys, requireAction, schema } from "@veltic/db";
import {
  DEFAULT_AGENT_DEFAULTS,
  defaultAgentChoice,
  contracts,
  notFound,
  VelticError,
  type AgentDefaults,
  type OrganizationSettings,
  type Prefs,
} from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import type { OpCtx, OpInput } from "./op.ts";

export async function defaultAgentInput(ctx: OpCtx, input: OpInput<typeof contracts.startDefaultAgent>) {
  await requireAction(ctx.db, ctx, "agent.start", { projectId: input.projectId });
  const [project] = await ctx.db
    .select()
    .from(schema.projects)
    .where(and(eq(schema.projects.id, input.projectId), eq(schema.projects.accountId, ctx.accountId)));
  if (!project) throw notFound("Project");
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.id, ctx.accountId));
  const [stored] = await ctx.db
    .select()
    .from(schema.userPrefs)
    .where(and(eq(schema.userPrefs.accountId, ctx.accountId), eq(schema.userPrefs.userId, ctx.userId)));
  const organization = account?.settings as Partial<OrganizationSettings>;
  const org = { ...DEFAULT_AGENT_DEFAULTS, ...organization?.defaults };
  const overrides = ((project.settings as Record<string, unknown>).agentDefaults ?? {}) as Partial<AgentDefaults>;
  const defaults = {
    model: overrides.model || org.model,
    limit: Number(overrides.limit) || org.limit,
    mode: overrides.mode || org.mode,
  };
  const live = process.env.MODEL_MODE === "live";
  const choice = defaultAgentChoice(
    (stored?.prefs ?? {}) as Prefs,
    defaults.model,
    organization?.models,
    live,
    live
      ? {
          managed: Boolean(process.env.FIREWORKS_API_KEY),
          providers: await availableProviderKeys(ctx.db, { accountId: ctx.accountId, ownerUserId: ctx.userId }),
        }
      : undefined,
  );
  if (!choice.source || !choice.model)
    throw new VelticError("BAD_REQUEST", "Choose an allowed default model in Veltic before starting an agent.");
  const repos = await ctx.db
    .select()
    .from(schema.repositories)
    .where(and(eq(schema.repositories.accountId, ctx.accountId), eq(schema.repositories.projectId, project.id)));
  const [task] = input.taskId
    ? await ctx.db
        .select()
        .from(schema.tasks)
        .where(
          and(
            eq(schema.tasks.id, input.taskId),
            eq(schema.tasks.projectId, project.id),
            eq(schema.tasks.accountId, ctx.accountId),
          ),
        )
    : [];
  if (input.taskId && !task) throw notFound("Task");
  const taskRepos = (task?.repos ?? []) as string[];
  return contracts.startAgent.input.omit({ idempotencyKey: true }).parse({
    ...input,
    name: (task?.title || input.prompt).slice(0, 70),
    ...choice,
    repoIds: repos.filter((repo) => !taskRepos.length || taskRepos.includes(repo.slug)).map((repo) => repo.id),
    roleId: "starter-builder",
    workMode: defaults.mode,
    limit: input.limitUsd ?? defaults.limit,
    target: "managed",
  });
}
