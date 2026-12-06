import { createDb } from "@veltic/db";
import { runMigrations } from "@veltic/db/migrate";
import pg from "pg";
import { buildApp } from "../../apps/api/src/app.ts";
import { loadConfig } from "../../apps/api/src/env.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { appHosts } from "../../apps/api/src/hosts/routes.ts";
import { connectRunnerPeer } from "../../apps/api/test/runner-peer.ts";
import { instanceRunnerStatus } from "../../apps/api/src/runner/operator.ts";

const url = new URL(process.env.DATABASE_URL!);
const name = url.pathname.slice(1);
if (process.env.MODEL_MODE !== "mock" || url.hostname !== "127.0.0.1" || !/^veltic_e2e_\d+_bootstrap$/.test(name))
  throw new Error("Setup browser tests require an isolated mock database.");
const adminUrl = new URL(url);
adminUrl.pathname = "/postgres";
const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();
await admin.query(`drop database if exists ${name} with (force)`);
await admin.query(`create database ${name}`);
await runMigrations(url.toString());
const { db, pool } = createDb(url.toString());
let code = "";
const app = await buildApp({
  db,
  config: loadConfig(),
  setupLog: (message) => {
    code = message.match(/code: ([A-Z2-9-]+)/)![1]!;
  },
});
await app.listen({ host: "127.0.0.1", port: 0 });
const address = app.server.address();
if (!address || typeof address === "string") throw new Error("No setup API address");
let runner: Awaited<ReturnType<typeof connectRunnerPeer>> | undefined;
const connectRunner = async () => {
  runner = await connectRunnerPeer(
    `http://127.0.0.1:${address.port}`,
    (await readFile(appHosts(app).hub.runnerEnrollment!.file, "utf8")).trim(),
  );
  process.send?.({ type: "runner-connected", runner: await instanceRunnerStatus(appHosts(app).hub) });
};
process.on("message", (message) => {
  if (message !== "connect-runner") return;
  void connectRunner().catch(() => process.send?.("runner-failed"));
});
const vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1"], {
  cwd: new URL("../../apps/web", import.meta.url),
  env: { ...process.env, API_URL: `http://127.0.0.1:${address.port}` },
  stdio: "ignore",
});
process.send?.({ code, api: `http://127.0.0.1:${address.port}` });
let closing = false;
const close = async () => {
  if (closing) return;
  closing = true;
  runner?.terminate();
  vite.kill("SIGTERM");
  await once(vite, "exit").catch(() => undefined);
  await app.close();
  await pool.end();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
  process.exit(0);
};
process.on("SIGTERM", () => void close());
process.on("SIGINT", () => void close());
process.on("disconnect", () => void close());
