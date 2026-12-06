import { registerPreviewTls } from "./runner/preview-tls.ts";
// Access tokens and MCP
import { registerMcp } from "./mcp.ts";
// Native sign-in
import { registerDeviceRoutes } from "./device-routes.ts";
// Realtime
import { createEventSource } from "./realtime.ts";
import { registerRealtime } from "./realtime-transport.ts";
import { backfillGit } from "@veltic/gitsvc";
/* cleanup area */
import { backfillComputeTargets, backfillWorkspaceFiles } from "@veltic/agents";
import { registerGit } from "./git.ts";
import cors from "@fastify/cors";
import swagger from "@fastify/swagger";
import { fastifyTRPCPlugin, type FastifyTRPCPluginOptions } from "@trpc/server/adapters/fastify";
import type { Db } from "@veltic/db";
import Fastify, { type FastifyServerOptions } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { createAuth } from "./auth.ts";
import { registerRawClientGuard, redactRequestUrl } from "./raw-clients.ts";
import type { ApiConfig } from "./env.ts";
/* cleanup area */
import { registerPreviewBounce } from "./domains/agents.ts";
/* integrations area */
import { registerIntegrationRoutes } from "./domains/integrations.ts";
// Sentry
import { registerSentryRoutes } from "./domains/sentry.ts";
// GitHub App
import { registerGithubAppRoutes } from "./domains/github-app.ts";
// Invitations.
import { registerInvitations } from "./domains/invitations.ts";
// Sign-in
import { forwardAuth, registerSignin } from "./domains/signin.ts";
import { toHttpError } from "./errors.ts";
import { appRouter, createTrpcContext, type AppRouter } from "./trpc.ts";
import { registerV1 } from "./v1.ts";
// Ask streaming
import { registerAskChat } from "./domains/ask/transport.ts";
// Hosting
import { registerWeb } from "./web.ts";
// Hosted Host
import { registerHosts } from "./hosts/routes.ts";
// Self-host bootstrap
import { createSetup } from "./setup.ts";

/* One Fastify app for runtime and tests: Better Auth, tRPC for the web app and the /v1
   API with its OpenAPI document. Process startup lives in main.ts. */
export async function buildApp({
  db,
  config,
  logger = false,
  setupLog,
}: {
  db: Db;
  config: ApiConfig;
  logger?: FastifyServerOptions["logger"];
  setupLog?: (message: string) => void;
}) {
  /* tRPC batches several procedures into one path segment; the default 100 is too short. */
  /* Messages can carry up to four images, scaled down by the composer. */
  const app = Fastify({
    logger: logger
      ? {
          ...(typeof logger === "object" ? logger : {}),
          serializers: {
            req: (request) => ({
              method: request.method,
              url: redactRequestUrl(request.url),
              hostname: request.hostname,
              remoteAddress: request.ip,
            }),
          },
        }
      : false,
    exposeHeadRoutes: false,
    bodyLimit: 1024 * 1024,
    routerOptions: { maxParamLength: 5000 },
    // Sign-in
    trustProxy: config.trustedProxies ?? false,
  });
  const setup = await createSetup(db, config, setupLog ?? ((message) => app.log.info(message)));
  setup.registerGuard(app);
  if (config.webDist) await registerWeb(app, config.webDist);
  await backfillGit(db);
  await backfillWorkspaceFiles(db);
  /* cleanup area: idempotent; rewrites legacy target fields on existing workspaces. */
  await backfillComputeTargets(db);
  const auth = createAuth(db, config);
  registerRawClientGuard(app, db, auth);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(cors, { origin: [config.webOrigin], credentials: true });
  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: { title: "Veltic API", version: "1" },
      components: { securitySchemes: { session: { type: "http", scheme: "bearer" } } },
      security: [{ session: [] }],
    },
    transform: (route) =>
      route.url.startsWith("/v1/") || route.url.startsWith("/api/auth/device/")
        ? jsonSchemaTransform(route)
        : { schema: { hide: true }, url: route.url },
  });

  app.setErrorHandler((error, request, reply) => {
    if ((error as { code?: string }).code === "FST_ERR_CTP_BODY_TOO_LARGE")
      return reply.status(413).send({ error: { code: "BAD_REQUEST", message: "Request body is too large." } });
    const mapped = toHttpError(error);
    if (mapped) return reply.status(mapped.status).send(mapped.body);
    if (hasZodFastifySchemaValidationErrors(error))
      return reply
        .status(400)
        .send({ error: { code: "BAD_REQUEST", message: "Invalid input", issues: error.validation } });
    request.log.error(error);
    return reply.status(500).send({ error: { code: "INTERNAL", message: "Something went wrong." } });
  });

  app.route({
    method: ["GET", "POST"],
    url: "/api/auth/*",
    schema: { hide: true },
    handler: (request, reply) => forwardAuth(auth, config, request, reply),
  });

  await app.register(fastifyTRPCPlugin, {
    prefix: "/trpc",
    trpcOptions: {
      router: appRouter,
      createContext: createTrpcContext(db, auth, setup),
    } satisfies FastifyTRPCPluginOptions<AppRouter>["trpcOptions"],
  });
  // Realtime
  const events = await createEventSource(db);
  registerRealtime(app, db, auth, events, config.webOrigin);
  await registerGit(app, db, auth);
  registerV1(app, db, auth);
  registerMcp(app, db, config);
  // Ask streaming
  registerAskChat(app, db, auth, config.webOrigin);
  registerPreviewBounce(app, db, auth);
  /* integrations area: signed webhook ingress and the MCP broker. */
  registerIntegrationRoutes(app, db);
  // Sentry
  registerSentryRoutes(app, db);
  // GitHub App
  registerGithubAppRoutes(app, db, auth, config);
  registerInvitations(app, db, auth, config);
  // Sign-in
  registerSignin(app, auth, config);
  // Native sign-in
  registerDeviceRoutes(app, auth, config);
  // Hosted Host
  await registerHosts(app, db, config);
  // Self-host preview certificate authorization
  registerPreviewTls(app, db);
  app.get("/v1/openapi.json", { schema: { hide: true } }, () => app.swagger());
  app.get("/health", { schema: { hide: true } }, () => ({ ok: true }));
  app.get("/health/ready", { schema: { hide: true } }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      await db.execute("select 1");
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });
  return app;
}
