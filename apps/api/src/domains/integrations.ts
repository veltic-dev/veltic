import * as board from "@veltic/board";
import {
  schema,
  requireOwnWorkspace,
  requireProjectMember,
  requireProjectRole,
  schedule,
  type Db,
  type JobHandler,
} from "@veltic/db";
import {
  contracts,
  notFound,
  staleRevision,
  VelticError,
  type IntegrationEvent,
  type IntegrationInstall,
  type IntegrationLink,
  type IntegrationProviderId,
  type IntegrationRef,
  type McpTokenView,
} from "@veltic/shared";
import { and, desc, eq, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";
import {
  adminInstall,
  boardStatus,
  firstProjectRepo,
  integrationAccountLinks,
  integrationExternalRefs,
  integrationInboundEvents,
  integrationInstalls,
  integrationMcpTokens,
  integrationOutboundCalls,
  integrationPendingActions,
  memberInstall,
  obj,
  sampleAllowed,
  recordOutbound,
  sharedChanges,
  str,
  tasks,
  toTarget,
  user,
  integrationCredentials,
  type CredentialRow,
  type InstallRow,
} from "./integrations/core.ts";
import { ingestDelivery, registerIntegrationHooks } from "./integrations/ingest.ts";
import { inboundSummary, outboundSummary } from "./integrations/event-summary.ts";
import { MCP_TOKEN_TTL_MS, mcpServersForUser, newBrokerToken, registerMcpBroker } from "./integrations/mcp.ts";
import { INBOUND_JOB, processInbound } from "./integrations/process.ts";
import { PROJECTOR_INTERVAL_MS, PROJECTOR_JOB, runProjector } from "./integrations/projector.ts";
import { providerById, providers } from "./integrations/providers.ts";
import { buildSimPayload, SAMPLE, signDelivery, hashToken } from "./integrations/sim/sim.ts";
import { capability } from "./integrations/credential/clients.ts";
import { deliverOutbound } from "./integrations/credential/deliver.ts";
import * as credential from "./integrations/credential/ops.ts";

/* integrations area: Linear, Slack, Jira, Notion and Teams. Credential connections are
   real (integrations/credential/); sample installs, simulated events and account links
   are the mock-mode demo and are refused in live mode. Project installs are Admin
   managed, personal ones belong to their owner; nothing here ever returns a provider
   payload, a credential or any private agent material. */

const toInstall = (row: InstallRow, secret?: CredentialRow | null): IntegrationInstall => ({
  id: row.id,
  projectId: row.projectId,
  scope: secret?.scope === "personal" ? "personal" : "project",
  provider: row.provider as IntegrationProviderId,
  externalWorkspaceId: row.externalWorkspaceId,
  externalWorkspaceName: row.externalWorkspaceName,
  installedByUserId: row.installedByUserId,
  scopes: row.scopes,
  sample: row.sample,
  status: row.status === "connected" ? "connected" : row.status === "failing" ? "failing" : "disconnected",
  credentialHint: secret?.hint ?? "",
  checkedAt: secret?.checkedAt?.toISOString() ?? null,
  checkMessage: secret?.checkMessage ?? "",
  revision: row.revision,
});
const view = (connection: credential.Connection) => toInstall(connection.install, connection.credential);
const sampleOnly = (install: InstallRow, what: string) => {
  if (!install.sample || !sampleAllowed())
    throw new VelticError("BAD_REQUEST", `${what} is part of the mock-mode sample workspace only.`);
};
const toLink = (row: typeof integrationAccountLinks.$inferSelect): IntegrationLink => ({
  id: row.id,
  installId: row.installId,
  provider: row.provider as IntegrationProviderId,
  externalUserId: row.externalUserId,
  externalUserName: row.externalUserName,
  revision: row.revision,
});
const toRef = (row: typeof integrationExternalRefs.$inferSelect): IntegrationRef => ({
  id: row.id,
  installId: row.installId,
  projectId: row.projectId,
  provider: row.provider as IntegrationProviderId,
  kind: row.kind,
  taskId: row.taskId,
  externalId: row.externalId,
  externalKey: row.externalKey,
  externalUrl: row.externalUrl,
  revision: row.revision,
});
const scheduleProjector = async (ctx: OpCtx, immediate = true) => {
  if (immediate) await schedule(ctx.db, { accountId: ctx.accountId, kind: PROJECTOR_JOB, payload: {} });
  const nextAt = new Date(Date.now() + PROJECTOR_INTERVAL_MS);
  await schedule(ctx.db, {
    accountId: ctx.accountId,
    kind: PROJECTOR_JOB,
    payload: { periodic: true, nextAt: nextAt.toISOString() },
    runAt: nextAt,
  });
};

/* Credential connections ride the same projector chain; start one only if none is waiting. */
const ensureProjector = async (ctx: OpCtx) => {
  const [waiting] = await ctx.db
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(
      and(
        eq(schema.jobs.accountId, ctx.accountId),
        eq(schema.jobs.kind, PROJECTOR_JOB),
        eq(schema.jobs.status, "pending"),
      ),
    )
    .limit(1);
  if (!waiting) await scheduleProjector(ctx, false);
};

export const integrationOps = {
  listProviders: op(contracts.listIntegrationProviders, async () =>
    Object.values(providers).map((p) => ({
      id: p.id,
      name: p.name,
      summary: p.summary,
      scopes: p.scopes,
      simulated: sampleAllowed(),
      capability: capability(p.id),
    })),
  ),
  listInstalls: op(contracts.listIntegrationInstalls, async (ctx, input) => {
    await requireProjectMember(ctx.db, ctx, input.projectId);
    const rows = await ctx.db
      .select()
      .from(integrationInstalls)
      .leftJoin(integrationCredentials, eq(integrationCredentials.installId, integrationInstalls.id))
      .where(
        and(
          eq(integrationInstalls.accountId, ctx.accountId),
          eq(integrationInstalls.projectId, input.projectId),
          or(
            and(eq(integrationInstalls.sample, true), sampleAllowed() ? sql`true` : sql`false`),
            eq(integrationCredentials.scope, "project"),
            eq(integrationCredentials.ownerUserId, ctx.userId),
          ),
        ),
      )
      .orderBy(desc(integrationInstalls.createdAt));
    return rows.map((row) => toInstall(row.integration_installs, row.integration_credentials));
  }),
  connect: op(contracts.connectIntegration, async (ctx, input) => {
    await requireProjectRole(ctx.db, ctx, input.projectId, "admin");
    if (!sampleAllowed())
      throw new VelticError("BAD_REQUEST", "Sample workspaces are only offered in mock mode. Connect with a credential.");
    const provider = providers[input.provider];
    const sample = provider.connect({ projectId: input.projectId });
    const [existing] = await ctx.db
      .select()
      .from(integrationInstalls)
      .where(
        and(
          eq(integrationInstalls.accountId, ctx.accountId),
          eq(integrationInstalls.provider, provider.id),
          eq(integrationInstalls.externalWorkspaceId, sample.externalWorkspaceId),
          eq(integrationInstalls.sample, true),
        ),
      );
    if (existing) {
      if (existing.status === "connected") {
        await schedule(ctx.db, { accountId: ctx.accountId, kind: PROJECTOR_JOB, payload: {} });
        return toInstall(existing);
      }
      const [changed] = await ctx.db
        .update(integrationInstalls)
        .set({ status: "connected", revision: existing.revision + 1 })
        .where(eq(integrationInstalls.id, existing.id))
        .returning();
      await scheduleProjector(ctx);
      return toInstall(changed!);
    }
    const [row] = await ctx.db
      .insert(integrationInstalls)
      .values({
        accountId: ctx.accountId,
        projectId: input.projectId,
        provider: provider.id,
        externalWorkspaceId: sample.externalWorkspaceId,
        externalWorkspaceName: sample.externalWorkspaceName,
        installedByUserId: ctx.userId,
        scopes: sample.scopes,
        sample: true,
        /* Simulated installs hold no token, only ever an empty reference. */
        tokenRef: "",
        status: "connected",
      })
      .returning();
    await scheduleProjector(ctx);
    return toInstall(row!);
  }),
  disconnect: op(contracts.disconnectIntegration, async (ctx, input) => {
    const install = await adminInstall(ctx, input.installId);
    if (install.revision !== input.expectedRevision) throw staleRevision("This integration");
    if (!install.sample) {
      return view(await credential.eraseConnection(ctx.db, install));
    }
    const [changed] = await ctx.db
      .update(integrationInstalls)
      .set({ status: "disconnected", revision: install.revision + 1 })
      .where(eq(integrationInstalls.id, install.id))
      .returning();
    return toInstall(changed!);
  }),
  linkAccount: op(contracts.linkIntegrationAccount, async (ctx, input) => {
    const install = await memberInstall(ctx, input.installId);
    sampleOnly(install, "Account linking");
    const provider = providerById(install.provider)!;
    const [me] = await ctx.db.select({ name: user.name }).from(user).where(eq(user.id, ctx.userId));
    const identity = provider.simulatedIdentity(me?.name ?? "user");
    const [byExternal] = await ctx.db
      .select()
      .from(integrationAccountLinks)
      .where(
        and(
          eq(integrationAccountLinks.installId, install.id),
          eq(integrationAccountLinks.externalUserId, identity.externalUserId),
        ),
      );
    if (byExternal && byExternal.userId !== ctx.userId)
      throw new VelticError("BAD_REQUEST", "That provider account is already linked to someone else.");
    const [row] = await ctx.db
      .insert(integrationAccountLinks)
      .values({
        accountId: ctx.accountId,
        installId: install.id,
        userId: ctx.userId,
        provider: install.provider,
        externalUserId: identity.externalUserId,
        externalUserName: identity.externalUserName,
        tokenRef: "",
      })
      .onConflictDoNothing()
      .returning();
    if (row) return toLink(row);
    const [mine] = await ctx.db
      .select()
      .from(integrationAccountLinks)
      .where(and(eq(integrationAccountLinks.installId, install.id), eq(integrationAccountLinks.userId, ctx.userId)));
    if (!mine) throw notFound("Account link");
    return toLink(mine);
  }),
  unlinkAccount: op(contracts.unlinkIntegrationAccount, async (ctx, input) => {
    const install = await memberInstall(ctx, input.installId);
    await ctx.db
      .delete(integrationAccountLinks)
      .where(and(eq(integrationAccountLinks.installId, install.id), eq(integrationAccountLinks.userId, ctx.userId)));
    return { linked: false };
  }),
  myLinks: op(contracts.myIntegrationLinks, async (ctx) => {
    const rows = await ctx.db
      .select()
      .from(integrationAccountLinks)
      .where(and(eq(integrationAccountLinks.accountId, ctx.accountId), eq(integrationAccountLinks.userId, ctx.userId)))
      .orderBy(desc(integrationAccountLinks.createdAt));
    return rows.map(toLink);
  }),
  mapChannel: op(contracts.mapIntegrationChannel, async (ctx, input) => {
    const install = await adminInstall(ctx, input.installId);
    sampleOnly(install, "Choosing a channel");
    const [row] = await ctx.db
      .insert(integrationExternalRefs)
      .values({
        accountId: ctx.accountId,
        projectId: install.projectId!,
        installId: install.id,
        provider: install.provider,
        kind: "project_channel",
        externalId: input.externalChannelId,
        externalKey: input.externalChannelName,
        data: { name: input.externalChannelName },
      })
      .onConflictDoNothing()
      .returning();
    if (row) return toRef(row);
    const [existing] = await ctx.db
      .select()
      .from(integrationExternalRefs)
      .where(
        and(
          eq(integrationExternalRefs.installId, install.id),
          eq(integrationExternalRefs.kind, "project_channel"),
          eq(integrationExternalRefs.externalId, input.externalChannelId),
        ),
      );
    return toRef(existing!);
  }),
  listMappings: op(contracts.listIntegrationMappings, async (ctx, input) => {
    const install = await memberInstall(ctx, input.installId);
    const rows = await ctx.db
      .select()
      .from(integrationExternalRefs)
      .where(eq(integrationExternalRefs.installId, install.id))
      .orderBy(desc(integrationExternalRefs.createdAt));
    return rows.map(toRef);
  }),
  listEvents: op(contracts.listIntegrationEvents, async (ctx, input) => {
    const install = await memberInstall(ctx, input.installId);
    const [inbound, outbound] = await Promise.all([
      ctx.db
        .select()
        .from(integrationInboundEvents)
        .where(eq(integrationInboundEvents.installId, install.id))
        .orderBy(desc(integrationInboundEvents.createdAt))
        .limit(50),
      ctx.db
        .select()
        .from(integrationOutboundCalls)
        .where(eq(integrationOutboundCalls.installId, install.id))
        .orderBy(desc(integrationOutboundCalls.createdAt))
        .limit(50),
    ]);
    const taskIds = [...new Set([...inbound, ...outbound].map((e) => e.taskId).filter(Boolean) as string[])];
    const taskRows = taskIds.length
      ? await ctx.db.select({ id: tasks.id, key: tasks.key }).from(tasks).where(eq(tasks.accountId, ctx.accountId))
      : [];
    const keys = new Map(taskRows.filter((row) => taskIds.includes(row.id)).map((row) => [row.id, row.key]));
    const events: IntegrationEvent[] = [
      ...inbound.map((e): IntegrationEvent => ({
        id: e.id,
        direction: "inbound",
        provider: e.provider as IntegrationProviderId,
        kind: e.kind,
        method: null,
        taskId: e.taskId,
        taskKey: e.taskId ? (keys.get(e.taskId) ?? null) : null,
        summary: inboundSummary(e.kind),
        status: e.status,
        createdAt: e.createdAt.toISOString(),
      })),
      ...outbound.map((e): IntegrationEvent => ({
        id: e.id,
        direction: "outbound",
        provider: e.provider as IntegrationProviderId,
        kind: e.method,
        method: e.method,
        taskId: e.taskId,
        taskKey: e.taskId ? (keys.get(e.taskId) ?? null) : null,
        summary: outboundSummary(e.dedupeKey, e.taskId ? (keys.get(e.taskId) ?? null) : null),
        status: e.status,
        createdAt: e.createdAt.toISOString(),
      })),
    ];
    return events.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50);
  }),
  simulate: op(contracts.simulateIntegration, async (ctx, input) => {
    const install = await memberInstall(ctx, input.installId);
    sampleOnly(install, "Simulating an event");
    const provider = providerById(install.provider)!;
    const expected = input.scenario.startsWith("linear_")
      ? "linear"
      : input.scenario.startsWith("slack_")
        ? "slack"
        : input.scenario.startsWith("jira_")
          ? "jira"
          : input.scenario.startsWith("notion_")
            ? "notion"
            : "teams";
    if (expected !== provider.id)
      throw new VelticError("BAD_REQUEST", `Scenario ${input.scenario} belongs to ${expected}, not ${provider.name}.`);
    const [me] = await ctx.db.select({ name: user.name }).from(user).where(eq(user.id, ctx.userId));
    const identity = input.asGuest ? provider.guestIdentity() : provider.simulatedIdentity(me?.name ?? "user");
    const refs = await ctx.db
      .select()
      .from(integrationExternalRefs)
      .where(eq(integrationExternalRefs.installId, install.id))
      .orderBy(desc(integrationExternalRefs.createdAt));
    const channel = refs.find((r) => r.kind === "project_channel");
    const taskRef = refs.find((r) => r.taskId);
    const [task] = taskRef?.taskId ? await ctx.db.select().from(tasks).where(eq(tasks.id, taskRef.taskId)) : [];
    const [share] = task
      ? await ctx.db
          .select()
          .from(sharedChanges)
          .where(eq(sharedChanges.taskId, task.id))
          .orderBy(desc(sharedChanges.createdAt))
          .limit(1)
      : [];
    const [pending] = await ctx.db
      .select()
      .from(integrationPendingActions)
      .where(and(eq(integrationPendingActions.installId, install.id), eq(integrationPendingActions.status, "pending")))
      .orderBy(desc(integrationPendingActions.createdAt))
      .limit(1);
    const deliveryId = `sim-${input.scenario}-${randomUUID()}`;
    const payload = buildSimPayload(input.scenario, {
      externalUserId: identity.externalUserId,
      externalUserName: identity.externalUserName,
      deliveryId,
      channelId: channel?.externalId ?? "",
      channelName: channel?.externalKey ?? "",
      sessionId: refs.map((r) => str(obj(r.data).sessionId)).find(Boolean) ?? "",
      taskId: task?.id ?? "",
      taskRevision: task?.revision ?? 0,
      shareId: share?.id ?? "",
      shareRevision: share?.revision ?? 0,
      pendingActionId: pending?.id ?? "",
      now: new Date(),
    });
    const signed = signDelivery(provider.id, payload, deliveryId);
    const result = await ingestDelivery(ctx.db, {
      provider: provider.id,
      installId: install.id,
      headers: signed.headers,
      rawBody: signed.rawBody,
    });
    return { deliveryId: result.deliveryId || deliveryId, accepted: result.accepted, duplicate: result.duplicate };
  }),
  importNotionPage: op(contracts.importNotionPage, async (ctx, input) => {
    const install = await memberInstall(ctx, input.installId);
    if (install.provider !== "notion") throw new VelticError("BAD_REQUEST", "Only a Notion install can import a page.");
    sampleOnly(install, "Importing the sample page");
    const provider = providers.notion;
    const [ref] = await ctx.db
      .select()
      .from(integrationExternalRefs)
      .where(
        and(
          eq(integrationExternalRefs.installId, install.id),
          eq(integrationExternalRefs.kind, "task_page"),
          eq(integrationExternalRefs.externalId, input.externalPageId),
        ),
      );
    const fromRef = ref ? obj(ref.data) : {};
    const page =
      ref && str(fromRef.markdown)
        ? { title: str(fromRef.title) || ref.externalKey, markdown: str(fromRef.markdown), url: ref.externalUrl }
        : SAMPLE.notionPage.id === input.externalPageId
          ? SAMPLE.notionPage
          : null;
    if (!page)
      throw new VelticError("BAD_REQUEST", "That page has not been shared with this simulated Notion workspace.");
    if (ref?.taskId) {
      const existing = await board.getTask(ctx, { taskId: ref.taskId });
      return existing.task;
    }
    const repo = await firstProjectRepo(ctx.db, ctx.accountId, install.projectId!);
    const description = `${page.markdown}\n\nImported from Notion (simulated): ${page.url}`.slice(0, 5000);
    const task = await board.createTask(ctx, {
      projectId: install.projectId!,
      title: (page.title || "Imported Notion page").slice(0, 100),
      description,
      repos: repo ? [repo.slug] : [],
      status: "todo",
      externalSource: "Notion (simulated)",
      externalId: input.externalPageId,
    });
    const data = { ...(ref ? obj(ref.data) : {}), ownerUserId: ctx.userId };
    const [savedRef] = ref
      ? await ctx.db
          .update(integrationExternalRefs)
          .set({ taskId: task.id, data, revision: ref.revision + 1 })
          .where(eq(integrationExternalRefs.id, ref.id))
          .returning()
      : await ctx.db
          .insert(integrationExternalRefs)
          .values({
            accountId: ctx.accountId,
            projectId: install.projectId!,
            installId: install.id,
            provider: "notion",
            kind: "task_page",
            taskId: task.id,
            externalId: input.externalPageId,
            externalKey: page.title,
            externalUrl: page.url,
            data,
          })
          .returning();
    const [taskRow] = await ctx.db.select().from(tasks).where(eq(tasks.id, task.id));
    const status = await boardStatus(ctx.db, ctx.accountId, taskRow!);
    await recordOutbound(
      ctx.db,
      install,
      provider.postStarted({ event: provider.parseEvent({}), status, target: toTarget(savedRef!) }),
      {
        taskId: task.id,
        dedupe: `notion-import:${task.id}`,
      },
    );
    await scheduleProjector(ctx);
    return task;
  }),
  createMcpToken: op(contracts.createIntegrationMcpToken, async (ctx, input): Promise<McpTokenView> => {
    const workspace = await requireOwnWorkspace(ctx.db, ctx, input.workspaceId);
    const entries = await mcpServersForUser(ctx.db, ctx.accountId, ctx.userId, workspace.projectId);
    for (const providerId of input.providers) {
      if (!entries.some((entry) => entry.provider === providerId))
        throw new VelticError("BAD_REQUEST", `Link ${providers[providerId].name} in this project first.`);
    }
    const token = newBrokerToken();
    const expiresAt = new Date(Date.now() + MCP_TOKEN_TTL_MS);
    const [row] = await ctx.db
      .insert(integrationMcpTokens)
      .values({
        accountId: ctx.accountId,
        ownerUserId: ctx.userId,
        workspaceId: input.workspaceId,
        tokenHash: hashToken(token),
        providers: input.providers,
        expiresAt,
      })
      .returning();
    return {
      id: row!.id,
      token,
      providers: input.providers,
      workspaceId: row!.workspaceId,
      expiresAt: expiresAt.toISOString(),
      revoked: false,
      revision: row!.revision,
    };
  }),
  revokeMcpToken: op(contracts.revokeIntegrationMcpToken, async (ctx, input): Promise<McpTokenView> => {
    const [row] = await ctx.db
      .select()
      .from(integrationMcpTokens)
      .where(
        and(
          eq(integrationMcpTokens.id, input.tokenId),
          eq(integrationMcpTokens.accountId, ctx.accountId),
          eq(integrationMcpTokens.ownerUserId, ctx.userId),
        ),
      )
      .for("update");
    if (!row) throw notFound("MCP token");
    if (row.revision !== input.expectedRevision) throw staleRevision("This MCP token");
    const [changed] = await ctx.db
      .update(integrationMcpTokens)
      .set({ revokedAt: new Date(), revision: row.revision + 1 })
      .where(eq(integrationMcpTokens.id, row.id))
      .returning();
    return {
      id: changed!.id,
      token: "",
      providers: changed!.providers as IntegrationProviderId[],
      workspaceId: changed!.workspaceId,
      expiresAt: changed!.expiresAt.toISOString(),
      revoked: true,
      revision: changed!.revision,
    };
  }),
  connectWithCredential: op(contracts.connectWithCredential, async (ctx, input) => {
    const saved = await credential.connectWithCredential(ctx, input);
    await ensureProjector(ctx);
    return view(saved);
  }),
  rotateCredential: op(contracts.rotateIntegrationCredential, async (ctx, input) =>
    view(await credential.rotateCredential(ctx, input)),
  ),
  checkConnection: op(contracts.checkIntegrationConnection, async (ctx, input) =>
    view(await credential.checkConnection(ctx, input)),
  ),
  removeConnection: op(contracts.removeIntegrationConnection, async (ctx, input) =>
    view(await credential.removeConnection(ctx, input)),
  ),
  searchItems: op(contracts.searchIntegrationItems, (ctx, input) => credential.searchItems(ctx, input)),
  importItems: op(contracts.importIntegrationItems, (ctx, input) => credential.importItems(ctx, input)),
  mcpServers: op(contracts.integrationMcpServers, async (ctx, input) => {
    const workspace = await requireOwnWorkspace(ctx.db, ctx, input.workspaceId);
    return mcpServersForUser(ctx.db, ctx.accountId, ctx.userId, workspace.projectId);
  }),
};

export const integrationsRouter = t.router({
  listProviders: asQuery(integrationOps.listProviders),
  listInstalls: asQuery(integrationOps.listInstalls),
  connect: asMutation(integrationOps.connect),
  disconnect: asMutation(integrationOps.disconnect),
  linkAccount: asMutation(integrationOps.linkAccount),
  unlinkAccount: asMutation(integrationOps.unlinkAccount),
  myLinks: asQuery(integrationOps.myLinks),
  mapChannel: asMutation(integrationOps.mapChannel),
  listMappings: asQuery(integrationOps.listMappings),
  listEvents: asQuery(integrationOps.listEvents),
  simulate: asMutation(integrationOps.simulate),
  importNotionPage: asMutation(integrationOps.importNotionPage),
  createMcpToken: asMutation(integrationOps.createMcpToken),
  revokeMcpToken: asMutation(integrationOps.revokeMcpToken),
  mcpServers: asQuery(integrationOps.mcpServers),
  connectWithCredential: asMutation(integrationOps.connectWithCredential),
  rotateCredential: asMutation(integrationOps.rotateCredential),
  checkConnection: asMutation(integrationOps.checkConnection),
  removeConnection: asMutation(integrationOps.removeConnection),
  searchItems: asQuery(integrationOps.searchItems),
  importItems: asMutation(integrationOps.importItems),
});

export const integrationJobs: Record<string, JobHandler> = {
  [INBOUND_JOB]: (db, job) => processInbound(db, job.accountId, job.payload),
  [credential.DELIVER_JOB]: (db, job) => deliverOutbound(db, job.accountId, str(job.payload.outboundId)),
  [PROJECTOR_JOB]: async (db, job) => {
    await runProjector(db, job.accountId);
    if (job.payload.periodic === true) {
      const previous = job.payload.nextAt ? Date.parse(str(job.payload.nextAt)) : Date.now();
      const nextAt = new Date((Number.isFinite(previous) ? previous : Date.now()) + PROJECTOR_INTERVAL_MS);
      await schedule(db, {
        accountId: job.accountId,
        kind: PROJECTOR_JOB,
        payload: { periodic: true, nextAt: nextAt.toISOString() },
        runAt: nextAt,
      });
    }
  },
};

export function registerIntegrationRoutes(app: FastifyInstance, db: Db) {
  registerIntegrationHooks(app, db);
  registerMcpBroker(app, db);
}
