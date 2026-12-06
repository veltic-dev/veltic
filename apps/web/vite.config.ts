import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

/* The API runs on its own port; proxying keeps everything same-origin, so the session
   cookie and Better Auth's origin checks behave as in production. */
const api = process.env.API_URL ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "pwa-shell",
      apply: "build",
      async closeBundle() {
        const dist = resolve(import.meta.dirname, "dist");
        const html = await readFile(resolve(dist, "index.html"), "utf8");
        const worker = await readFile(resolve(dist, "sw.js"), "utf8");
        const assets = (await readdir(resolve(dist, "assets"))).sort().map((name) => `/assets/${name}`);
        const fonts = (await readdir(resolve(dist, "fonts")))
          .filter((name) => /\.woff2?$/.test(name))
          .sort()
          .map((name) => `/fonts/${name}`);
        const icons = [
          "/favicon.svg",
          "/icons/apple-touch-icon.png",
          "/icons/icon-192.png",
          "/icons/icon-512.png",
          "/icons/icon-maskable-512.png",
          "/icons/badge-96.png",
        ];
        const stable = [...fonts, ...icons];
        const hash = createHash("sha256").update(html).update(worker).update(assets.join("\n"));
        for (const bytes of await Promise.all(stable.map((name) => readFile(resolve(dist, `.${name}`)))))
          hash.update(bytes);
        const version = hash.digest("hex").slice(0, 16);
        await writeFile(
          resolve(dist, "sw.js"),
          worker
            .replace('const BUILD = "development";', `const BUILD = "${version}";`)
            .replace("const PRECACHE = [];", `const PRECACHE = ${JSON.stringify([...assets, ...stable])};`),
        );
      },
    },
  ],
  server: {
    port: Number(process.env.WEB_PORT ?? 5180),
    strictPort: true,
    proxy: {
      // Hosted Host
      "/hosts": { target: api, ws: true },
      "/host": api,
      "/mcp": api,
      "/api": api,
      "/trpc": { target: api, ws: true },
      "/ask": api,
      "/v1": api,
      "/preview-app": api,
      "/github": api,
      // Veltic Git over smart HTTP, so clone commands use the app's own origin.
      "^/git/": api,
    },
  },
});
