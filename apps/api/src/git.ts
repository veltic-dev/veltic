import type { Db } from "@veltic/db";
import { schema } from "@veltic/db";
import {
  CLONE_TOKEN_PREFIX,
  GitCommandError,
  authorizeCloneToken,
  authorizeGitToken,
  ensurePrivate,
  gitCommand,
  hydrateRepository,
  publishedPath,
  installWorkHook,
} from "@veltic/gitsvc";
import { requireAction } from "@veltic/db";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { gunzipSync } from "node:zlib";
import { resolveAuth, type Auth } from "./auth.ts";
import { authorizeClientOperation } from "./authorization.ts";

const packet = (text: string) => Buffer.from(`${(Buffer.byteLength(text) + 4).toString(16).padStart(4, "0")}${text}`);
const credential = (authorization: string | undefined) => {
  if (authorization?.startsWith("Basic ")) {
    const decoded = Buffer.from(authorization.slice(6), "base64").toString();
    return decoded.slice(decoded.indexOf(":") + 1);
  }
  return authorization?.replace(/^Bearer /i, "");
};

export async function registerGit(app: FastifyInstance, db: Db, auth?: Auth) {
  await app.register(async (gitApp) => {
    gitApp.addContentTypeParser(
      ["application/x-git-upload-pack-request", "application/x-git-receive-pack-request"],
      { parseAs: "buffer" },
      (_request, body, done) => done(null, body),
    );
    gitApp.route({
      method: ["GET", "POST"],
      url: "/git/*",
      bodyLimit: 32 * 1024 * 1024,
      async handler(request, reply) {
        reply.header("cache-control", "no-store");
        const url = new URL(request.url, "http://git");
        const match =
          /^\/git\/([0-9a-f-]{36})(?:\.git|\/w\/([0-9a-f-]{36})\.git)\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(
            url.pathname,
          );
        if (!match) return reply.code(404).send();
        const [, repoId, workspaceId, action] = match;
        const service = action === "info/refs" ? url.searchParams.get("service") : action;
        if (service !== "git-upload-pack" && service !== "git-receive-pack") return reply.code(404).send();
        if ((action === "info/refs") !== (request.method === "GET")) return reply.code(405).send();
        const token = credential(request.headers.authorization);
        if (!token && !request.headers.cookie)
          return reply.header("www-authenticate", 'Basic realm="Veltic Git"').code(401).send();
        /* A clone credential reads published history only: never a workspace's private
           repository, never a push. */
        const clone = Boolean(token?.startsWith(CLONE_TOKEN_PREFIX));
        if (clone && workspaceId) return reply.code(404).send();
        if (clone && service !== "git-upload-pack") return reply.code(403).send();
        let row;
        try {
          const ctx = clone
            ? await authorizeCloneToken(db, token!, repoId!)
            : token?.startsWith("vg_")
              ? await authorizeGitToken(db, token, repoId!, workspaceId, { write: service === "git-receive-pack" })
              : workspaceId || !auth
                ? null
                : await resolveAuth(auth, db, request.headers);
          if (!ctx) return reply.code(404).send();
          if (!clone && !token?.startsWith("vg_")) await authorizeClientOperation({ ...ctx, db }, "raw.git");
          const [found] = await db.select().from(schema.repositories).where(eq(schema.repositories.id, repoId!));
          if (!found || found.accountId !== ctx.accountId) return reply.code(404).send();
          await requireAction(db, ctx, "project.read", { projectId: found.projectId });
          row = await hydrateRepository(db, found);
        } catch {
          return reply.code(404).send();
        }
        if (service === "git-receive-pack" && (!workspaceId || !token?.startsWith("vg_")))
          return reply.code(403).send();
        const dir = workspaceId ? await ensurePrivate(row.id, workspaceId, row.branch) : publishedPath(row.id);
        const receive = service === "git-receive-pack";
        const args = receive ? ["-c", `core.hooksPath=${await installWorkHook(dir)}`] : [];
        /* A clone credential sees only the published branch. */
        if (clone) args.push("-c", "uploadpack.hideRefs=refs/", "-c", `uploadpack.hideRefs=!refs/heads/${row.branch}`);
        args.push(receive ? "receive-pack" : "upload-pack", "--stateless-rpc");
        const advertise = action === "info/refs";
        if (advertise) args.push("--advertise-refs");
        args.push(dir);
        let input = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
        if (request.headers["content-encoding"] === "gzip")
          input = gunzipSync(input, { maxOutputLength: 32 * 1024 * 1024 });
        const output = await gitCommand(args, {
          input,
          env: {
            ...(request.headers["git-protocol"] === "version=2" ? { GIT_PROTOCOL: "version=2" } : {}),
            ...(receive ? { VELTIC_WORKSPACE_PUSH: "1" } : {}),
          },
        }).catch((error: unknown) => {
          if (!(error instanceof GitCommandError)) throw error;
          return error.output.length ? error.output : packet(`ERR ${error.message.split("\n")[0]?.slice(0, 1000)}\n`);
        });
        reply.type(`application/x-${service}-${advertise ? "advertisement" : "result"}`);
        return reply.send(
          advertise ? Buffer.concat([packet(`# service=${service}\n`), Buffer.from("0000"), output]) : output,
        );
      },
    });
  });
}
