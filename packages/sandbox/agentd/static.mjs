import { createReadStream } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};
const sensitive = (parts) =>
  parts.some(
    (part) => part.startsWith(".") || /(?:-key\.txt|\.key|\.pem)$/i.test(part) || /^credentials\.json$/i.test(part),
  );
const within = (root, file) => file === root || file.startsWith(`${root}${path.sep}`);
const escapeHtml = (value) =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

export async function createStaticServer(directory) {
  const root = await realpath(directory);
  if (!(await stat(root)).isDirectory()) throw new Error("The static preview needs a directory");
  return http.createServer(async (request, response) => {
    const fail = (code) => {
      response.writeHead(code);
      response.end(http.STATUS_CODES[code]);
    };
    if (!["GET", "HEAD"].includes(request.method ?? "")) return fail(405);
    try {
      const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
      const parts = pathname.split("/").filter(Boolean);
      if (parts.includes("..") || pathname.includes("\\") || sensitive(parts)) return fail(403);
      let file = await realpath(path.join(root, ...parts));
      if (!within(root, file) || sensitive(path.relative(root, file).split(path.sep))) return fail(403);
      let metadata = await stat(file);
      if (metadata.isDirectory()) {
        const index = path.join(file, "index.html");
        const indexTarget = await realpath(index).catch(() => null);
        if (indexTarget) {
          if (!within(root, indexTarget) || sensitive(path.relative(root, indexTarget).split(path.sep)))
            return fail(403);
          file = indexTarget;
          metadata = await stat(file);
        } else {
          const entries = (await readdir(file, { withFileTypes: true }))
            .filter((entry) => !sensitive([entry.name]) && !entry.isSymbolicLink())
            .sort((a, b) => a.name.localeCompare(b.name));
          const base = pathname.endsWith("/") ? pathname : `${pathname}/`;
          const html = `<!doctype html><meta charset="utf-8"><title>Preview files</title><h1>Preview files</h1><ul>${entries
            .map(
              (entry) =>
                `<li><a href="${escapeHtml(base)}${encodeURIComponent(entry.name)}${entry.isDirectory() ? "/" : ""}">${escapeHtml(entry.name)}${entry.isDirectory() ? "/" : ""}</a></li>`,
            )
            .join("")}</ul>`;
          response.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff" });
          return response.end(request.method === "HEAD" ? undefined : html);
        }
      }
      if (!metadata.isFile()) return fail(404);
      response.writeHead(200, {
        "content-type": CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
        "content-length": metadata.size,
        "x-content-type-options": "nosniff",
      });
      if (request.method === "HEAD") return response.end();
      createReadStream(file)
        .on("error", () => response.destroy())
        .pipe(response);
    } catch (error) {
      fail(error.code === "ENOENT" || error.code === "ENOTDIR" ? 404 : 400);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[3] ?? 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Use a valid static preview port");
  const server = await createStaticServer(process.argv[2]);
  server.listen(port, () => process.stdout.write(`VELTIC_STATIC_PORT=${server.address().port}\n`));
}
