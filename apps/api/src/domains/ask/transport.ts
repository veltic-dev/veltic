import { toServerSentEventsResponse } from "@tanstack/ai";
import type { Db } from "@veltic/db";
import { askChatInput, askInput, VelticError } from "@veltic/shared";
import type { FastifyInstance } from "fastify";
import { resolveAuth, type Auth } from "../../auth.ts";
import { authorizeClientOperation } from "../../authorization.ts";
import { askTurn } from "./turn.ts";

export function registerAskChat(app: FastifyInstance, db: Db, auth: Auth, webOrigin: string) {
  const streams = new Set<AbortController>();
  app.addHook("preClose", async () => {
    for (const stream of streams) stream.abort();
  });
  app.post("/ask/chat", { bodyLimit: 64 * 1024, schema: { hide: true } }, async (request, reply) => {
    if (request.headers.origin && request.headers.origin !== webOrigin)
      return reply.code(403).send({ error: { code: "FORBIDDEN", message: "Origin is not allowed." } });
    const caller = await resolveAuth(auth, db, request.headers);
    if (!caller) throw new VelticError("UNAUTHORIZED", "Sign in to continue.");
    await authorizeClientOperation({ ...caller, db }, "raw.askChat");
    const body = askChatInput.parse(request.body);
    const last = body.messages.at(-1);
    if (last?.role !== "user") throw new VelticError("BAD_REQUEST", "Ask needs a user question.");
    const input = askInput.parse({ ...body.forwardedProps, question: last.content });
    const abortController = new AbortController();
    streams.add(abortController);
    const cleanup = () => {
      abortController.abort();
      streams.delete(abortController);
    };
    reply.raw.once("close", cleanup);
    const response = toServerSentEventsResponse(
      askTurn({ ...caller, db }, input, {
        threadId: body.threadId,
        runId: body.runId,
        abortController,
        log: (record) => request.log.warn({ scope: "ask", ...record }, "Ask gateway request"),
        revalidate: async () => {
          const current = await resolveAuth(auth, db, request.headers);
          if (
            !current ||
            current.userId !== caller.userId ||
            current.accountId !== caller.accountId ||
            current.sessionId !== caller.sessionId
          )
            throw new VelticError("UNAUTHORIZED", "Sign in to continue.");
        },
        onFirstText: (ms) => request.log.info({ scope: "ask", firstTextMs: ms }, "Ask first text"),
      }),
      { abortController, headers: { "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } },
    );
    return reply.send(response);
  });
}
