import { createDb } from "@veltic/db";
import { buildApp } from "./app.ts";
import { loadConfig } from "./env.ts";
import { startWorker } from "./jobs.ts";
import { startLive } from "./live.ts";
// Hosting
import { loadEmailConfig } from "./instance-email.ts";
import { startTelemetry } from "./telemetry.ts";
// Self-host bootstrap
import { initializeInstanceConfig } from "./instance-config.ts";

initializeInstanceConfig(process.env, { log: (message) => process.stdout.write(`${message}\n`) });
const config = loadConfig();
const { db, pool } = createDb(config.databaseUrl);
const stopTelemetry = await startTelemetry(db);
const app = await buildApp({ db, config, logger: true });
if (!(await loadEmailConfig(db))) app.log.info("Email is not configured; messages stay in the outbox.");
const stopWorker = startWorker(db);
const stopLive = await startLive(db, app);
const close = async () => {
  stopWorker();
  await stopLive();
  await app.close();
  await stopTelemetry();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", close);
process.on("SIGTERM", close);
await app.listen({ port: config.port, host: process.env.API_HOST ?? "127.0.0.1" });
