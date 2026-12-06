import { runnerDriver, runnerWorkspaceId, INSTANCE_RUNNER_ID } from "@veltic/sandbox";
import { issueWorkspaceToken, resolveBase } from "@veltic/gitsvc";
import {
  budgetStopReason,
  canSpend,
  liveMode,
  modelProgress,
  recordSpend,
  startLiveRunner,
  workspaceBackupModel,
} from "@veltic/agents";
import {
  forward,
  readGatewayToken,
  GatewayBudgetError,
  GatewayUnavailableError,
  failedRequestCost,
  providerRoute,
  isKeyProvider,
  ROUTES,
} from "@veltic/gateway";
import { schema, secretsLiveSecret, resolveProviderKey, requireAction, requireProjectModel, type Db } from "@veltic/db";
import {
  hostDriver,
  hostRefIds,
  prepareSandboxImage,
  registerSandboxConnector,
  registerSandboxDriver,
  sandboxDriver,
  sandboxToken,
} from "@veltic/sandbox";
import { eq, sql } from "drizzle-orm";
import { agentModel, COMPANIES, hostIdOf, isVelticError, type WorkspaceBody } from "@veltic/shared";
import type { FastifyInstance } from "fastify";
import { Readable } from "node:stream";
import { appHosts, hostListenAddress } from "./hosts/routes.ts";
import { liveIntegrationBroker } from "./domains/integrations/live-broker.ts";
import { createHostListener } from "./hosts/listener.ts";
/* cleanup area */
import { startPreviewServer } from "./preview-server.ts";
/* Live verification */
import { sandboxConnectivity } from "./sandbox-connectivity.ts";
import { buildSandboxServer } from "./sandbox-server.ts";
import { withAgentWorkspaceTelemetry } from "@veltic/agents";
import { traceGatewayCall, withTelemetryScope } from "./telemetry.ts";

/* Live mode (MODEL_MODE=live): the runner that drives real agents in real sandboxes.
   The preview server gives each workspace's app its own origin in every mode; in mock
   mode it is the only thing this module starts (cleanup area). */
const { agentWorkspaces } = schema;

/* One secret signs preview tickets and derives each sandbox's agentd token. */
export const liveSecret = secretsLiveSecret;

export async function startLive(db: Db, app: FastifyInstance, env = process.env) {
  if (!liveMode(env)) {
    const server = startPreviewServer(db, liveSecret(env), Number(env.PREVIEW_PORT ?? 8788));
    console.warn(`[preview] workspace previews on :${env.PREVIEW_PORT ?? 8788}`);
    return async () => {
      server.close();
    };
  }
  const connectivity = sandboxConnectivity(env);
  const internal = connectivity.listen ? await buildSandboxServer(db) : null;
  if (internal && connectivity.listen) await internal.listen(connectivity.listen);
  const integrationBroker = liveIntegrationBroker(db, env);
  const secret = liveSecret(env);
  const { hub, transport } = appHosts(app);
  const clearRunnerDriver =
    env.SANDBOX_DRIVER === "runner"
      ? registerSandboxDriver(runnerDriver(hub, (id) => sandboxToken(id, secret)))
      : () => {};
  const clearRunnerConnector = registerSandboxConnector("runner", (ref) =>
    hub.openStream(INSTANCE_RUNNER_ID, runnerWorkspaceId(ref)),
  );
  app.addHook("onClose", async () => {
    clearRunnerDriver();
    clearRunnerConnector();
  });
  const driver = sandboxDriver(env, (event) => app.log.info(event, `Fly machine ${event.action}`));
  const clearManagedDriver = registerSandboxDriver(driver);
  const clearDriver = registerSandboxDriver(hostDriver(hub, (id) => sandboxToken(id, secret)));
  const clearConnector = registerSandboxConnector("host", (ref) => {
    const ids = hostRefIds(ref);
    return hub.openStream(ids.hostId, ids.workspaceId);
  });
  const address = hostListenAddress(env);
  const listener = address ? createHostListener(db, hub, transport) : null;
  try {
    if (address) await listener!.listen(address);
  } catch (error) {
    await internal?.close();
    hub.close();
    clearDriver();
    clearManagedDriver();
    clearConnector();
    throw error;
  }
  /* pi (Veltic's agent harness) makes no calls of its own: no telemetry, version checks or
     catalog refreshes. Its model calls go only to the gateway. */
  process.env.PI_TELEMETRY = "0";
  process.env.PI_OFFLINE = "1";
  process.env.PI_SKIP_VERSION_CHECK = "1";
  registerGateway(app, db, secret);
  const gitCredentials = new Map<string, Awaited<ReturnType<typeof issueWorkspaceToken>>>();
  const runner = startLiveRunner(db, {
    // Sandbox safety and durability
    egressOrigins: [
      connectivity.gitOrigin,
      env.VELTIC_API_ORIGIN,
      env.API_ORIGIN,
      env.VELTIC_GATEWAY_ORIGIN,
      connectivity.brokerOrigin,
    ]
      .filter((origin): origin is string => Boolean(origin))
      .map((origin) => new URL(origin).origin),
    integrationBroker,
    hostedGit: async (workspaceId: string, repoId: string) => {
      const [workspace] = await db
        .select({
          id: agentWorkspaces.id,
          accountId: agentWorkspaces.accountId,
          ownerUserId: agentWorkspaces.ownerUserId,
          body: sql<WorkspaceBody>`jsonb_build_object('computeTarget', ${agentWorkspaces.body}->'computeTarget', 'baseSha', ${agentWorkspaces.body}->'baseSha')`,
        })
        .from(agentWorkspaces)
        .where(eq(agentWorkspaces.id, workspaceId));
      const [found] = await db.select().from(schema.repositories).where(eq(schema.repositories.id, repoId));
      if (!workspace || !found) throw new Error("Git workspace is unavailable");
      const body = workspace.body as WorkspaceBody;
      const origin = hostIdOf(body) ? connectivity.hostGitOrigin : connectivity.gitOrigin;
      if (!origin) return null;
      const repo = found;
      const key = `${workspaceId}:${repoId}`;
      let credential = gitCredentials.get(key);
      if (!credential || Date.parse(credential.expiresAt) < Date.now() + 15 * 60_000) {
        credential = await issueWorkspaceToken(
          db,
          { accountId: workspace.accountId, userId: workspace.ownerUserId },
          repoId,
          workspaceId,
        );
        gitCredentials.set(key, credential);
      }
      const base = resolveBase(repo, body.baseSha?.[repo.slug] ?? repo.sha);
      return {
        publishedUrl: `${origin}/git/${repoId}.git`,
        privateUrl: `${origin}/git/${repoId}/w/${workspaceId}.git`,
        token: credential.token,
        base,
        files: {},
      };
    },
    driver,
    hostState: (id) => ({ online: hub.online(id), paused: hub.state(id)?.paused ?? false }),
    secret,
    gatewayUrl: `http://127.0.0.1:${env.API_PORT ?? 8787}/gateway`,
    log: (m, e) => console.error(`[live] ${m}`, e ?? ""),
  });
  await runner.ready;
  const server = startPreviewServer(db, secret, Number(env.PREVIEW_PORT ?? 8788));
  console.warn(`[live] agents run on ${driver.name} sandboxes; previews on :${env.PREVIEW_PORT ?? 8788}`);
  void prepareSandboxImage(env, (line) => console.warn(`[live] ${line}`)).then(
    (image) => console.warn(`[live] sandbox image ${image} is ready`),
    (error: unknown) => console.error("[live] the sandbox image isn't ready", error),
  );
  return async () => {
    await runner.stop();
    server.close();
    hub.close();
    clearDriver();
    clearManagedDriver();
    clearConnector();
    await listener?.close();
    await internal?.close();
  };
}

/* The metered model gateway for live agents: OpenAI- or Anthropic-style requests carrying a
   workspace's gateway token go to the route's provider with the real key, and each call's
   tokens are billed to that workspace. A workspace that is paused, stopped or at its limit is
   refused before anything is sent. */
export function registerGateway(app: FastifyInstance, db: Db, secret: string) {
  app.post("/gateway/:route/*", { bodyLimit: 32 * 1024 * 1024 }, async (request, reply) => {
    const { route, "*": rest } = request.params as { route: string; "*": string };
    const token =
      (request.headers["x-api-key"] as string | undefined) ??
      (request.headers["x-goog-api-key"] as string | undefined) ??
      request.headers.authorization;
    const workspaceId = readGatewayToken(secret, token);
    const refuse = (status: number, message: string) =>
      reply.status(status).send({ type: "error", error: { type: "permission_error", message } });
    if (!workspaceId) return refuse(401, "This gateway token isn't valid.");
    const [workspace] = await db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, workspaceId));
    if (!workspace) return refuse(404, "This workspace is unavailable.");
    const source = (workspace.body as WorkspaceBody).aiAccess?.source ?? "veltic";
    const actor = { accountId: workspace.accountId, userId: workspace.ownerUserId };
    try {
      await requireAction(db, actor, "agent.start", { projectId: workspace.projectId });
      await requireProjectModel(db, actor, workspace.projectId, source, workspace.model);
    } catch (error) {
      if (isVelticError(error)) return refuse(403, error.message);
      throw error;
    }
    if (!request.body || typeof request.body !== "object" || Array.isArray(request.body))
      return refuse(400, "Send a model request object.");
    const model = agentModel(source, workspace.model);
    if (!model || model.provider !== route) return refuse(403, "This model route is unavailable for this workspace.");
    const paths =
      route === "anthropic"
        ? ["v1/messages"]
        : route === "openai"
          ? ["v1/responses", "v1/chat/completions"]
          : route === "openrouter"
            ? ["v1/chat/completions", "v1/messages"]
            : route === "google"
              ? []
              : ["v1/messages", "v1/chat/completions"];
    if (route !== "google" && !paths.includes(rest)) return refuse(404, "This model endpoint is unavailable.");
    if (route === "google" && !/^v1beta\/models\/[^/?]+:streamGenerateContent$/.test(rest))
      return refuse(404, "This model endpoint is unavailable.");
    const credential =
      isKeyProvider(route) || route === "fireworks"
        ? await resolveProviderKey(db, {
            accountId: workspace.accountId,
            ownerUserId: workspace.ownerUserId,
            provider: route,
          })
        : null;
    if (isKeyProvider(route) && !credential)
      return refuse(403, `Add your ${COMPANIES[route]?.name ?? route} key in Personal → API keys.`);
    const selectedRoute = isKeyProvider(route)
      ? providerRoute(route, workspace.model, model.id, model.cost)
      : {
          ...ROUTES.fireworks!,
          ...(workspace.model === ROUTES.fireworks!.catalogModel ? {} : { model: model.id, deployments: undefined }),
          catalogModel: workspace.model,
          price: model.cost,
        };
    const allowed = await canSpend(db, workspaceId, true);
    if (!allowed.ok) return refuse(allowed.status, allowed.message);
    const controller = new AbortController();
    request.raw.once("aborted", () => controller.abort());
    reply.raw.once("close", () => {
      if (!reply.raw.writableEnded) controller.abort();
    });
    let upstream;
    try {
      upstream = await withAgentWorkspaceTelemetry(workspaceId, () =>
        withTelemetryScope(
          {
            accountId: workspace.accountId,
            projectId: workspace.projectId,
            workspaceId,
          },
          async () =>
            traceGatewayCall(
              {
                route,
                path: `/${rest}`,
                body: request.body as Record<string, unknown>,
                headers: request.headers,
                selectedRoute,
                ...(credential ? { apiKey: credential.key } : {}),
                signal: controller.signal,
                backupModel: route === "fireworks" ? await workspaceBackupModel(db, workspace) : undefined,
                onProgress: (event) => modelProgress(db, workspaceId, event),
                log: (event) => request.log.warn(event, "Model provider attempt failed"),
                ...("maxCostUsd" in allowed ? { maxCostUsd: allowed.maxCostUsd } : {}),
              },
              forward,
            ),
        ),
      );
    } catch (error) {
      await recordSpend(
        db,
        workspaceId,
        {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          costUsd: failedRequestCost(error, allowed.maxCostUsd ?? 0),
          ...(credential ? { billing: "your key" as const } : {}),
        },
        budgetStopReason(allowed, error),
      );
      if (error instanceof GatewayUnavailableError)
        reply.header("retry-after", String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))));
      return refuse(
        error instanceof GatewayBudgetError ? 402 : error instanceof GatewayUnavailableError ? 503 : 502,
        error instanceof Error ? error.message : "The model request could not fit its reserved budget.",
      );
    }
    void upstream.usage
      .then(
        (usage) => recordSpend(db, workspaceId, usage),
        async (error: unknown) => {
          /* The response broke off before its usage arrived: record this request's own worst
             case, never the rest of the budget. */
          await recordSpend(db, workspaceId, {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            costUsd: Math.min(upstream.boundUsd, allowed.maxCostUsd ?? upstream.boundUsd),
            served: upstream.served,
            deployment: upstream.deployment,
            ...(credential ? { billing: "your key" as const } : {}),
          });
          request.log.error({ err: error }, "Couldn't determine model spend; recorded the request's worst case");
        },
      )
      .catch((error: unknown) => request.log.error({ err: error }, "Couldn't persist model spend"));
    reply.status(upstream.status).headers(upstream.headers);
    return reply.send(upstream.body ? Readable.fromWeb(upstream.body as never) : null);
  });
}
