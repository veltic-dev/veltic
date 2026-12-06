// Access tokens
import { resolveAccessToken, requireTokenScope } from "./access-tokens.ts";
import type { Db } from "@veltic/db";
import { VelticError } from "@veltic/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { resolveAuth, type Auth } from "./auth.ts";
import { authorizeClientOperation } from "./authorization.ts";
import { runMutation } from "./ledger.ts";
import { allOps, type Op } from "./registry.ts";

/* The versioned HTTP API for the iOS app, the CLI, MCP and the host daemon, generated
   from the same registry as tRPC. Path parameters come from the URL, queries take the
   rest of their input as query parameters, and mutations take a JSON body, an
   Idempotency-Key header and, where state is versioned, the expected revision as If-Match. */
const errorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const pathKeys = (path: string) => [...path.matchAll(/:(\w+)/g)].map((m) => m[1] as string);

function routeSchema(op: Op) {
  const { contract } = op;
  const shape = contract.input.shape as Record<string, z.ZodType>;
  const inPath = pathKeys(contract.path);
  const pick = (keys: string[]) =>
    Object.fromEntries(keys.filter((k) => k in shape).map((k) => [k, shape[k] as z.ZodType]));
  const versioned = "expectedRevision" in shape;
  // Product scheduler keeps revisions optional on the existing automation action API.
  const revisionHeader = z.string().regex(/^"?\d+"?$/);
  const ifMatch = shape.expectedRevision?.isOptional() ? revisionHeader.optional() : revisionHeader;
  const rest = Object.keys(shape).filter(
    (k) => !inPath.includes(k) && k !== "idempotencyKey" && k !== "expectedRevision",
  );
  const mutation = contract.kind === "mutation";
  return {
    operationId: contract.name,
    summary: contract.summary,
    tags: [contract.name.split(".")[0] as string],
    ...(inPath.length ? { params: z.object(pick(inPath)) } : {}),
    ...(!mutation && rest.length ? { querystring: z.object(pick(rest)) } : {}),
    ...(mutation ? { body: z.object(pick(rest)) } : {}),
    ...(mutation
      ? {
          headers: z.looseObject({
            "idempotency-key": z.string().min(8).max(128),
            ...(versioned ? { "if-match": ifMatch } : {}),
          }),
        }
      : {}),
    response: {
      200: contract.output,
      400: errorBody,
      401: errorBody,
      404: errorBody,
      409: errorBody,
      412: errorBody,
      422: errorBody,
    },
  };
}

export function registerV1(app: FastifyInstance, db: Db, auth: Auth) {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  for (const op of allOps) {
    typed.route({
      method: op.contract.method,
      url: `/v1${op.contract.path}`,
      bodyLimit: op.contract.name === "agents.send" ? 32 * 1024 * 1024 : 1024 * 1024,
      schema: routeSchema(op),
      handler: async (request) => {
        const token = await resolveAccessToken(db, request.headers.authorization);
        const caller = token ?? (await resolveAuth(auth, db, request.headers));
        if (!caller) throw new VelticError("UNAUTHORIZED", "Sign in to continue.");
        if (token) requireTokenScope(token, op.contract.name);
        await authorizeClientOperation({ ...caller, db }, op.contract.name, request.body);
        const headers = request.headers as Record<string, string | undefined>;
        const ifMatch = headers["if-match"]?.replaceAll('"', "");
        const input = op.contract.input.parse({
          ...(request.query as object),
          ...(request.body as object),
          ...(request.params as object),
          ...(op.contract.kind === "mutation" ? { idempotencyKey: headers["idempotency-key"] } : {}),
          ...(ifMatch ? { expectedRevision: Number(ifMatch) } : {}),
        });
        return op.contract.kind === "mutation"
          ? runMutation(db, caller, op, input as Parameters<typeof runMutation>[3])
          : op.run({ ...caller, db }, input);
      },
    });
  }
}
