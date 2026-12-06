import type { Db } from "@veltic/db";
import { contracts, isVelticError } from "@veltic/shared";
import { Transform } from "node:stream";
import type { FastifyInstance } from "fastify";
import { resolveAuth, type Auth } from "./auth.ts";
import { authorizeClientOperation } from "./authorization.ts";

export function redactRequestUrl(raw: string | undefined) {
  if (!raw) return raw;
  let url: URL;
  try {
    url = new URL(raw, "http://request");
  } catch {
    return "[invalid request URL]";
  }
  url.pathname = url.pathname
    .replace(/^(\/integrations\/sentry\/)[^/]+/, "$1[redacted]")
    .replace(/^(\/preview-app\/s\/)[^/]+/, "$1[redacted]");
  if (url.pathname.startsWith("/github/")) url.search = "";
  for (const key of [...url.searchParams.keys()])
    if (/^(token|access_token|refresh_token|code|user_code|device_code|state|__vt|s|password|secret)$/i.test(key))
      url.searchParams.set(key, "[redacted]");
  return `${url.pathname}${url.search}`;
}

const operationNames = new Set(Object.values(contracts).map((contract) => contract.name));

const rawOperations: Record<string, string> = {
  "/ask/chat": "raw.askChat",
  "/preview-app/w/:workspaceId": "agents.livePreview",
};
const authPaths = new Set([
  "/api/auth/get-session",
  "/api/auth/sign-out",
  "/api/auth/device/token",
  "/api/auth/device/session",
]);

// New raw routes inherit denial for restricted sessions until explicitly allowed here.
export function registerRawClientGuard(app: FastifyInstance, db: Db, auth: Auth) {
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0]!;
    if (path === "/trpc" || path.startsWith("/trpc/")) {
      if (request.method === "POST" && request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json")
        return reply.code(415).send({ error: { code: "BAD_REQUEST", message: "Use application/json." } });
      return;
    }
    const route = request.routeOptions.url;
    const operationId = (request.routeOptions.schema as { operationId?: string } | undefined)?.operationId;
    if (
      !route ||
      (path.startsWith("/v1/") && operationId && operationNames.has(operationId)) ||
      path === "/v1/events" ||
      path === "/health" ||
      path === "/health/ready" ||
      authPaths.has(path)
    )
      return;
    if (!request.headers.cookie && !request.headers.authorization) return;
    const caller = await resolveAuth(auth, db, request.headers);
    if (!caller) return;
    try {
      await authorizeClientOperation({ ...caller, db }, rawOperations[route] ?? "raw.denied");
    } catch (error) {
      if (path.startsWith("/api/auth/") && isVelticError(error) && error.code === "UNAUTHORIZED")
        return reply.code(403).send({ message: "Open Veltic in your browser to manage sign-in." });
      throw error;
    }
  });
  app.addHook("onRoute", (route) => {
    if (!route.url.startsWith("/trpc")) return;
    route.bodyLimit = 32 * 1024 * 1024;
    const hooks = route.preParsing ? (Array.isArray(route.preParsing) ? route.preParsing : [route.preParsing]) : [];
    route.preParsing = [
      ...hooks,
      async (request, _reply, payload) => {
        const procedures = request.url.split("?")[0]!.slice("/trpc/".length).split(",");
        if (procedures.length > 0 && procedures.every((name) => name === "agents.send")) return payload;
        const limited = Object.assign(
          new Transform({
            transform(chunk: Buffer, _encoding, done) {
              limited.receivedEncodedLength += chunk.length;
              if (limited.receivedEncodedLength > 1024 * 1024) {
                done(
                  Object.assign(new Error("Request body is too large."), {
                    code: "FST_ERR_CTP_BODY_TOO_LARGE",
                    statusCode: 413,
                  }),
                );
                return;
              }
              done(null, chunk);
            },
          }),
          { receivedEncodedLength: 0 },
        );
        return payload.pipe(limited);
      },
    ];
  });
}
