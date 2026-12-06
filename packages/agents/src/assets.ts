import { readFileSync } from "node:fs";

/* The sample app's page, script and styles, served by the preview server on each
   workspace's own origin under /preview-app (cleanup area). */
export function previewAssets() {
  const read = (file: string) => readFileSync(new URL(`./preview-app/${file}`, import.meta.url), "utf8");
  return { html: read("index.html"), js: read("preview.js"), css: read("preview.css") };
}
