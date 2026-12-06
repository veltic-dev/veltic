import { contracts, signinPublicContracts } from "@veltic/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Auth } from "../auth.ts";
import type { ApiConfig } from "../env.ts";
import { op } from "../op.ts";
import { asQuery, t } from "../procedures.ts";
import { asMutation } from "../procedures.ts";
import { respondOwnInvitation } from "./invitations.ts";
import { pendingInvitations } from "../signin-invitations.ts";

export const signinOps = {
  respondInvitation: op(contracts.respondSigninInvitation, respondOwnInvitation),
  pendingInvitations: op(contracts.pendingSigninInvitations, (ctx) => pendingInvitations(ctx.db, ctx.userId)),
};
export const signinRouter = t.router({
  pendingInvitations: asQuery(signinOps.pendingInvitations),
  respondInvitation: asMutation(signinOps.respondInvitation),
});

// Both transports enter Better Auth with a real Request, retaining its CSRF and cookie handling.
export async function forwardAuth(
  auth: Auth,
  config: ApiConfig,
  request: FastifyRequest,
  reply: FastifyReply,
  path = request.url,
) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers)) if (value) headers.append(key, String(value));
  headers.set("x-veltic-client-ip", request.ip);
  const response = await auth.handler(
    new Request(new URL(path, config.apiOrigin), {
      method: request.method,
      headers,
      ...(request.body ? { body: JSON.stringify(request.body) } : {}),
    }),
  );
  reply.status(response.status);
  response.headers.forEach((value, key) => key !== "set-cookie" && reply.header(key, value));
  const cookies = response.headers.getSetCookie();
  if (cookies.length) reply.header("set-cookie", cookies);
  if (path.includes("/passwordless/")) reply.header("referrer-policy", "no-referrer");
  return reply.send(response.body ? await response.text() : null);
}

export function registerSignin(app: FastifyInstance, auth: Auth, config: ApiConfig) {
  for (const contract of Object.values(signinPublicContracts)) {
    app.post(
      `/v1${contract.path}`,
      {
        schema: {
          operationId: contract.name,
          summary: contract.summary,
          tags: ["signin"],
          security: [],
          body: contract.input,
          response: { 200: contract.output },
        },
      },
      (request, reply) => forwardAuth(auth, config, request, reply, `/api/auth${contract.authPath}`),
    );
  }
}
