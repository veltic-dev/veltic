import type { Db } from "@veltic/db";
import type { FastifyInstance } from "fastify";
import { ServerResponse, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { ApiConfig } from "../env.ts";
import { HostHub, setHostHub } from "./hub.ts";
import { runnerEnrollmentStore } from "../runner/enrollment.ts";
import { basename, dirname, join } from "node:path";
import { createHostTransport, enrollHost } from "./listener.ts";

const services = new WeakMap<FastifyInstance, { hub: HostHub; transport: ReturnType<typeof createHostTransport> }>();
export const appHosts = (app: FastifyInstance) => services.get(app)!;

export function hostListenAddress(env = process.env) {
  return env.HOST_LISTEN || (env.NODE_ENV === "production" ? undefined : "127.0.0.1:8790");
}

export async function registerHosts(app: FastifyInstance, db: Db, config: ApiConfig) {
  const enabled = config.hostsEnabled ?? !config.production;
  const hub = new HostHub(db, (error) => app.log.error({ err: error }, "Device connection failed"), {
    enabled,
    serverAddress: new URL(config.apiOrigin).origin,
  });
  if (process.env.SANDBOX_DRIVER === "runner") {
    const file =
      process.env.RUNNER_ENROLLMENT_FILE ??
      join(dirname(process.env.VELTIC_GIT_DIR ?? "/data/git"), "instance", "runner", "runner-enrollment");
    hub.runnerEnrollment = await runnerEnrollmentStore(dirname(file), basename(file));
  }
  const clearHub = setHostHub(hub);
  const transport = createHostTransport(db, hub);
  services.set(app, { hub, transport });
  const upgrades = new WeakMap<IncomingMessage, { socket: Duplex; head: Buffer }>();
  const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (req.url?.split("?")[0] !== "/hosts/connect") return;
    socket.on("error", () => socket.destroy());
    const response = new ServerResponse(req);
    response.assignSocket(socket as Socket);
    response.setHeader("connection", "close");
    response.once("finish", () => socket.end());
    upgrades.set(req, { socket, head });
    // Dispatch through Fastify so request.ip follows the configured trusted proxy policy.
    app.routing(req, response);
  };
  app.server.on("upgrade", upgrade);
  app.get("/hosts/connect", async (request, reply) => {
    if (!enabled && (!hub.runnerEnrollment || !request.headers.authorization?.startsWith("Bearer vr_")))
      return reply.code(404).send({ error: "Devices are not enabled on this instance." });
    const pending = upgrades.get(request.raw);
    if (!pending) return reply.code(426).header("upgrade", "websocket").send({ error: "WebSocket required." });
    upgrades.delete(request.raw);
    reply.hijack();
    reply.raw.detachSocket(pending.socket as Socket);
    await transport.upgrade(request.raw, pending.socket, pending.head, request.ip);
  });
  app.post(
    "/host/v1/enroll",
    {
      bodyLimit: 16_384,
      onRequest: async (request, reply) => {
        reply.header("cache-control", "no-store");
        if (!enabled) return reply.code(404).send({ error: "Devices are not enabled on this instance." });
        if (!transport.pairAttempt(request.ip))
          return reply
            .code(429)
            .header("retry-after", "60")
            .send({ error: "Too many pairing attempts. Try again in a minute." });
        if (request.headers.origin !== undefined)
          return reply.code(403).send({ error: "Use the Veltic Host app to pair a device." });
      },
    },
    async (request, reply) => {
      try {
        const result = await enrollHost(db, request.body);
        return (
          result ??
          reply
            .code(401)
            .send({ error: "This pairing code expired or was already used. Generate a new one in Veltic." })
        );
      } catch {
        return reply.code(400).send({ error: "Invalid enrollment request." });
      }
    },
  );
  app.addHook("preClose", async () => {
    app.server.removeListener("upgrade", upgrade);
    hub.close();
    clearHub();
    services.delete(app);
    await transport.close();
  });
}
