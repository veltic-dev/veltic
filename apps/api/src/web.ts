import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".webmanifest": "application/manifest+json",
};

export async function registerWeb(app: FastifyInstance, dist: string) {
  const root = await realpath(dist);
  await stat(path.join(root, "index.html"));
  // Reserved transports include optional routes registered by startLive after buildApp.
  const transports = new Set([
    "api",
    "trpc",
    "v1",
    "git",
    "gateway",
    "integrations",
    "preview-app",
    "health",
    "docs",
    "ws",
  ]);
  app.addHook("onRoute", (route) => {
    const prefix = route.url.split("/")[1];
    if (prefix) transports.add(prefix);
  });
  app.setNotFoundHandler(async (request, reply) => {
    const missing = () => reply.code(404).send({ error: "Not found" });
    if (request.method !== "GET" && request.method !== "HEAD") return missing();
    let pathname: string;
    try {
      pathname = decodeURIComponent(request.url.split("?")[0]!);
    } catch {
      return missing();
    }
    const parts = pathname.split("/").filter(Boolean);
    if (parts.some((part) => part.startsWith(".")) || pathname.includes("\\") || transports.has(parts[0] ?? ""))
      return missing();
    const candidate = path.resolve(root, `.${pathname}`);
    const file = await realpath(candidate).catch(() => null);
    const exists = file && file.startsWith(`${root}${path.sep}`) && (await stat(file).catch(() => null))?.isFile();
    if (!exists && (path.extname(pathname) || parts[0] === "assets")) return missing();
    const target = exists ? file! : path.join(root, "index.html");
    reply.type(TYPES[path.extname(target)] ?? "application/octet-stream");
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("content-security-policy", "frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
    reply.header("referrer-policy", "no-referrer");
    reply.header(
      "cache-control",
      exists && /^\/assets\/.*-[\w-]{8,}\.[\w.]+$/.test(pathname) ? "public, max-age=31536000, immutable" : "no-cache",
    );
    return reply.send(request.method === "HEAD" ? undefined : await readFile(target));
  });
}
