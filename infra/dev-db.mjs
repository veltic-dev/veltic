#!/usr/bin/env node
// Local Postgres 18 for development and tests, with plain `docker run` so it works
// where Docker Compose isn't installed. Usage: node infra/dev-db.mjs up|down|reset
import { execFileSync } from "node:child_process";

const NAME = "veltic-postgres";
const VOLUME = "veltic-postgres";
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const exists = () => docker("ps", "-a", "--filter", `name=^${NAME}$`, "--format", "{{.Names}}") === NAME;
const running = () => docker("ps", "--filter", `name=^${NAME}$`, "--format", "{{.Names}}") === NAME;

function up() {
  if (running()) return console.log(`${NAME} is running on 127.0.0.1:54329`);
  if (exists()) docker("start", NAME);
  else
    docker(
      "run",
      "-d",
      "--name",
      NAME,
      "-e",
      "POSTGRES_USER=veltic",
      "-e",
      "POSTGRES_PASSWORD=veltic",
      "-e",
      "POSTGRES_DB=veltic",
      "-p",
      "127.0.0.1:54329:5432",
      "-v",
      `${VOLUME}:/var/lib/postgresql`,
      "postgres:18-alpine",
    );
  for (let i = 0; i < 60; i++) {
    try {
      docker("exec", NAME, "pg_isready", "-U", "veltic", "-q");
      return console.log(`${NAME} is ready on 127.0.0.1:54329`);
    } catch {
      execFileSync("sleep", ["0.5"]);
    }
  }
  throw new Error(`${NAME} did not become ready`);
}
function down() {
  if (exists()) docker("rm", "-f", NAME);
  console.log(`${NAME} removed; data stays in the ${VOLUME} volume`);
}
function reset() {
  if (exists()) docker("rm", "-f", NAME);
  try {
    docker("volume", "rm", VOLUME);
  } catch {}
  up();
}

const command = { up, down, reset }[process.argv[2]];
if (command) command();
else console.error("Usage: node infra/dev-db.mjs up|down|reset");
