import { createHash } from "node:crypto";

/* Each checkout gets its own database and ports, so parallel worktrees don't collide.
   Override with APP_WEB_PORT, APP_API_PORT, APP_DATABASE and APP_DB_PORT. */
const checkout = new URL("../..", import.meta.url).pathname;
const slot = parseInt(createHash("sha256").update(checkout).digest("hex").slice(0, 4), 16) % 400;
export const WEB_PORT = Number(process.env.APP_WEB_PORT ?? 5300 + slot);
export const API_PORT = Number(process.env.APP_API_PORT ?? 9300 + slot);
export const GITHUB_PORT = Number(process.env.APP_GITHUB_PORT ?? 11300 + slot);
/* cleanup area: previews get their own per-workspace origins on a per-checkout port too. */
export const PREVIEW_PORT = Number(process.env.APP_PREVIEW_PORT ?? 10300 + slot);
export const PREVIEW_ORIGIN = `http://{id}.preview.localhost:${PREVIEW_PORT}`;
export const DATABASE = process.env.APP_DATABASE ?? `veltic_e2e_${slot}`;
export const DATABASE_URL = `postgres://veltic:veltic@127.0.0.1:${process.env.APP_DB_PORT ?? 54329}/${DATABASE}`;
export const WEB = `http://localhost:${WEB_PORT}`;
