import type { Db } from "@veltic/db";
import Fastify from "fastify";
import { registerMcpBroker } from "./domains/integrations/mcp.ts";
import { registerGit } from "./git.ts";

/* Containers need scoped Git and MCP, never the session-authorized control plane. */
export async function buildSandboxServer(db: Db) {
  const app = Fastify({ exposeHeadRoutes: false, bodyLimit: 32 * 1024 * 1024 });
  app.setErrorHandler((error, request, reply) => {
    request.log.error(error);
    const code = error instanceof Error && "statusCode" in error ? error.statusCode : 500;
    const status = typeof code === "number" && code >= 400 && code < 500 ? code : 500;
    return reply.code(status).send({ error: status === 500 ? "Sandbox service unavailable" : "Invalid request" });
  });
  await registerGit(app, db);
  registerMcpBroker(app, db);
  app.get("/health", () => ({ ok: true }));
  return app;
}
