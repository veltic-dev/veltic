import { type Db } from "@veltic/db";
import {
  beginGithubAppConnect,
  beginGithubAppSetup,
  completeGithubAppInstallation,
  completeGithubAppManifest,
  continueGithubAppAuthorization,
  disconnectGithubApp,
  getGithubApp,
  listGithubAppRepositories,
  receiveGithubAppWebhook,
} from "@veltic/gitsvc";
import { contracts } from "@veltic/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolveAuth, type Auth } from "../auth.ts";
import type { ApiConfig } from "../env.ts";
import { op } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";

const origin = () => process.env.API_ORIGIN ?? process.env.WEB_ORIGIN ?? "http://localhost:5180";

export const githubAppOps = {
  get: op(contracts.githubAppGet, (ctx) => getGithubApp(ctx)),
  beginSetup: op(contracts.githubAppBeginSetup, (ctx, input) => beginGithubAppSetup(ctx, input, { origin: origin() })),
  beginConnect: op(contracts.githubAppBeginConnect, (ctx) => beginGithubAppConnect(ctx, { origin: origin() })),
  disconnect: op(contracts.githubAppDisconnect, (ctx, input) => disconnectGithubApp(ctx, input)),
  repositories: op(contracts.githubAppRepositories, (ctx, input) => listGithubAppRepositories(ctx, input)),
};

export const githubAppRouter = t.router({
  get: asQuery(githubAppOps.get),
  beginSetup: asMutation(githubAppOps.beginSetup),
  beginConnect: asMutation(githubAppOps.beginConnect),
  disconnect: asMutation(githubAppOps.disconnect),
  repositories: asQuery(githubAppOps.repositories),
});

function queryValue(query: unknown, key: string) {
  if (!query || typeof query !== "object") return undefined;
  const value = (query as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 && value.length <= 4096 ? value : undefined;
}

export function registerGithubAppRoutes(app: FastifyInstance, db: Db, auth: Auth, config: ApiConfig) {
  const redirect = (reply: FastifyReply, result: "setup" | "connected" | "error") => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    return reply.redirect(`${config.webOrigin}/settings/organization/github?github=${result}`);
  };
  app.get("/github/manifest/callback", async (request, reply) => {
    const identity = await resolveAuth(auth, db, request.headers);
    if (!identity) return reply.code(401).send({ error: "Sign in to continue." });
    const state = queryValue(request.query, "state");
    const code = queryValue(request.query, "code");
    if (!state || !code) return redirect(reply, "error");
    try {
      await completeGithubAppManifest({ ...identity, db }, { state, code });
      return redirect(reply, "setup");
    } catch {
      return redirect(reply, "error");
    }
  });

  const installationCallback = async (request: FastifyRequest, reply: FastifyReply) => {
    const identity = await resolveAuth(auth, db, request.headers);
    if (!identity) return reply.code(401).send({ error: "Sign in to continue." });
    const state = queryValue(request.query, "state");
    const code = queryValue(request.query, "code");
    const installationId = queryValue(request.query, "installation_id");
    if (!state) return redirect(reply, "error");
    try {
      if (!code) {
        const result = await db.transaction((tx) =>
          continueGithubAppAuthorization({ ...identity, db: tx }, { state, installationId, origin: config.apiOrigin }),
        );
        reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
        return reply.redirect(result.url);
      }
      await completeGithubAppInstallation({ ...identity, db }, { state, code, installationId });
      return redirect(reply, "connected");
    } catch {
      return redirect(reply, "error");
    }
  };
  app.get("/github/setup", installationCallback);
  app.get("/github/callback", installationCallback);

  void app.register(async (hooks) => {
    hooks.addContentTypeParser("application/json", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    hooks.post("/github/webhook", { bodyLimit: 2 * 1024 * 1024 }, async (request, reply) => {
      const header = (name: string) => {
        const value = request.headers[name];
        return typeof value === "string" ? value : "";
      };
      if (!Buffer.isBuffer(request.body)) return reply.code(400).send({ ok: false });
      try {
        const result = await db.transaction((tx) =>
          receiveGithubAppWebhook(tx, {
            body: request.body as Buffer,
            signature: header("x-hub-signature-256"),
            deliveryId: header("x-github-delivery"),
            event: header("x-github-event"),
          }),
        );
        return reply.code(200).send(result);
      } catch {
        return reply.code(401).send({ ok: false });
      }
    });
  });
}
