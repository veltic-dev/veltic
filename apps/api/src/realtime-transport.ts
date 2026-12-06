import { z } from "zod";
import { applyWSSHandler } from "@trpc/server/adapters/ws";
import type { Db } from "@veltic/db";
import { eventCursor, realtimeContracts, VelticError } from "@veltic/shared";
import type { FastifyInstance } from "fastify";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { once } from "node:events";
import { fromNodeHeaders } from "better-auth/node";
import { and, eq } from "drizzle-orm";
import { schema } from "@veltic/db";
import { WebSocketServer } from "ws";
import { resolveAuth, type Auth } from "./auth.ts";
import { toHttpError } from "./errors.ts";
import { authorizeStream, scopeEvents, streamIdentity, type EventSource } from "./realtime.ts";
import { appRouter } from "./trpc.ts";

export function registerRealtime(app: FastifyInstance, db: Db, auth: Auth, events: EventSource, webOrigin: string) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  applyWSSHandler({
    wss,
    router: appRouter,
    keepAlive: { enabled: true, pingMs: 20_000, pongWaitMs: 5000 },
    createContext: async ({ req, res }) => ({
      db,
      auth: await resolveAuth(auth, db, req.headers),
      events,
      reauthenticate: streamIdentity(auth, db, req.headers),
      closeSocket: () => res.close(1008, "Session ended"),
    }),
  });
  wss.on("connection", (socket, request) => {
    let userId: string | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const validate = async () => {
      const identity = await resolveAuth(auth, db, request.headers);
      userId = identity?.userId;
      if (!identity) {
        socket.close(1008, "Session ended");
        return;
      }
      const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
      if (socket.readyState !== socket.OPEN) return;
      clearTimeout(deadline);
      if (session)
        deadline = setTimeout(
          () => void validate().catch(() => socket.close(1011)),
          Math.min(2_147_483_647, Math.max(1, new Date(session.session.expiresAt).getTime() - Date.now())),
        );
    };
    void validate().catch(() => socket.close(1011));
    const unwatch = events.watch((wake) => {
      if (wake.resync || ("access" in wake && (!wake.user || !userId || wake.user === userId)))
        void validate().catch(() => socket.close(1011));
    });
    const expiry = setInterval(() => void validate().catch(() => socket.close(1011)), 20_000);
    socket.once("close", () => {
      unwatch();
      clearInterval(expiry);
      clearTimeout(deadline);
    });
  });
  const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (new URL(req.url ?? "/", "http://localhost").pathname !== "/trpc") return;
    void (async () => {
      if ((req.headers.origin && req.headers.origin !== webOrigin) || !(await resolveAuth(auth, db, req.headers))) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    })().catch(() => socket.destroy());
  };
  app.server.on("upgrade", upgrade);
  const streams = new Set<AbortController>();
  app.get(
    "/v1/events",
    {
      schema: {
        operationId: realtimeContracts.events.name,
        summary: realtimeContracts.events.summary,
        tags: ["realtime"],
        querystring: realtimeContracts.events.input,
        produces: ["text/event-stream"],
        headers: z.looseObject({ "last-event-id": eventCursor.optional() }),
        response: { 200: z.string().describe("SSE change frames with decimal cursor IDs; revoked terminates access") },
      },
    },
    async (request, reply) => {
      const caller = await resolveAuth(auth, db, request.headers);
      if (!caller) throw new VelticError("UNAUTHORIZED", "Sign in to continue.");
      const input = realtimeContracts.events.input.parse({
        ...(request.query as object),
        ...(request.headers["last-event-id"] ? { lastEventId: request.headers["last-event-id"] } : {}),
      });
      const ctx = { db, auth: caller, events, reauthenticate: streamIdentity(auth, db, request.headers) };
      await authorizeStream(ctx, input);
      const abort = new AbortController();
      streams.add(abort);
      reply.raw.on("close", () => abort.abort());
      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
        ...(reply.getHeader("access-control-allow-origin")
          ? {
              "access-control-allow-origin": String(reply.getHeader("access-control-allow-origin")),
              "access-control-allow-credentials": "true",
            }
          : {}),
      });
      reply.raw.write(": connected\n\n");
      let deadline: ReturnType<typeof setTimeout> | undefined;
      let validating = false;
      const validate = async () => {
        if (validating || abort.signal.aborted) return;
        validating = true;
        try {
          await authorizeStream(ctx, input);
          const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
          const [grant] = input.grantId
            ? await db
                .select()
                .from(schema.previewGrants)
                .where(
                  and(eq(schema.previewGrants.id, input.grantId), eq(schema.previewGrants.accountId, caller.accountId)),
                )
            : [];
          if (abort.signal.aborted) return;
          const expiresAt = Math.min(
            session ? new Date(session.session.expiresAt).getTime() : Date.now(),
            grant?.expiresAt.getTime() ?? Infinity,
          );
          clearTimeout(deadline);
          deadline = setTimeout(() => void validate(), Math.min(2_147_483_647, Math.max(1, expiresAt - Date.now())));
        } catch {
          if (!abort.signal.aborted) {
            reply.raw.write('event: revoked\ndata: {"code":"NOT_FOUND"}\n\n');
            reply.raw.end();
            abort.abort();
          }
        } finally {
          validating = false;
        }
      };
      const unwatch = events.watch((wake) => {
        if (
          wake.resync ||
          ("access" in wake &&
            (!wake.access || wake.access === caller.accountId) &&
            (!wake.user || wake.user === caller.userId))
        )
          void validate();
      });
      void validate();
      const heartbeat = setInterval(() => {
        void validate();
        if (!abort.signal.aborted && !reply.raw.writableNeedDrain) reply.raw.write(": heartbeat\n\n");
      }, 20_000);
      try {
        for await (const event of scopeEvents(ctx, input, abort.signal)) {
          if (!reply.raw.write(`id: ${event.cursor}\nevent: change\ndata: ${JSON.stringify(event)}\n\n`))
            await once(reply.raw, "drain", { signal: abort.signal });
        }
      } catch (error) {
        if (!abort.signal.aborted) {
          const mapped = toHttpError(error);
          reply.raw.write(
            `event: revoked\ndata: ${JSON.stringify({ code: mapped?.body.error.code ?? "UNAVAILABLE" })}\n\n`,
          );
        }
      } finally {
        clearInterval(heartbeat);
        clearTimeout(deadline);
        unwatch();
        streams.delete(abort);
        abort.abort();
        reply.raw.end();
      }
    },
  );
  app.addHook("preClose", async () => {
    streams.forEach((abort) => abort.abort());
    wss.clients.forEach((client) => client.terminate());
    app.server.removeListener("upgrade", upgrade);
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await events.close();
  });
}
