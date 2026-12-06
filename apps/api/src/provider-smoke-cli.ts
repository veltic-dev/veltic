import { randomBytes } from "node:crypto";
import { createDb, databaseUrl, schema } from "@veltic/db";
import { runMigrations } from "@veltic/db/migrate";
import { seed } from "@veltic/db/seed";
import { isInternalModelProvider, type InternalModelProvider } from "@veltic/shared";
import { eq } from "drizzle-orm";
import pg from "pg";
import {
  DEFAULT_PROVIDER_CAP_USD,
  formatReports,
  PROVIDER_KEY_ENV,
  runProviderSmoke,
  smokeFailed,
} from "./provider-smoke.ts";

/* pnpm smoke:providers [fireworks|anthropic|openai|openrouter …]
   Real, tiny, capped requests for each provider whose key is set. Metering lands in a
   scratch database created next to SMOKE_DATABASE_URL (or TEST_DATABASE_URL, or the local
   database server) and dropped afterwards; the named database itself is never written. */
const requested = process.argv.slice(2).filter((arg) => arg !== "--");
const unknown = requested.filter((name) => !isInternalModelProvider(name));
if (unknown.length) {
  console.error(`Unknown provider ${unknown.join(", ")}. Choose from ${Object.keys(PROVIDER_KEY_ENV).join(", ")}.`);
  process.exit(2);
}
const providers = (requested.length ? requested : Object.keys(PROVIDER_KEY_ENV)) as InternalModelProvider[];
const capUsd = Number(process.env.SMOKE_PROVIDER_CAP_USD ?? DEFAULT_PROVIDER_CAP_USD);
if (!Number.isFinite(capUsd) || capUsd <= 0 || capUsd > 1) {
  console.error("SMOKE_PROVIDER_CAP_USD must be between 0 and 1 dollar.");
  process.exit(2);
}

process.env.MODEL_MODE = "live";
// The scratch database's provider keys are encrypted with a throwaway key.
process.env.VELTIC_SECRETS_KEY = randomBytes(32).toString("base64");
for (const name of ["LIVE_MODEL", "LIVE_REASONING", "FIREWORKS_MODEL"]) delete process.env[name];

if (!providers.some((provider) => process.env[PROVIDER_KEY_ENV[provider]]?.trim())) {
  process.stdout.write(
    `${formatReports(providers.map((provider) => ({ provider, tested: false, checks: [], costUsd: 0, capUsd })))}\n`,
  );
  process.exit(0);
}

const server = new URL(process.env.SMOKE_DATABASE_URL ?? process.env.TEST_DATABASE_URL ?? databaseUrl());
const scratch = `veltic_smoke_${randomBytes(4).toString("hex")}`;
const at = (name: string) => Object.assign(new URL(server), { pathname: `/${name}` }).toString();
async function admin(query: string) {
  const client = new pg.Client({ connectionString: at("postgres") });
  await client.connect();
  try {
    await client.query(query);
  } finally {
    await client.end();
  }
}

let failed = true;
await admin(`create database ${scratch}`);
try {
  await runMigrations(at(scratch));
  const { db, pool } = createDb(at(scratch));
  try {
    await db.transaction((tx) => seed(tx));
    const [member] = await db
      .select({ accountId: schema.accountMembers.accountId })
      .from(schema.accountMembers)
      .where(eq(schema.accountMembers.userId, "user_pawel"))
      .limit(1);
    if (!member) throw new Error("The seed has no member to meter against.");
    const reports = await runProviderSmoke({
      db,
      accountId: member.accountId,
      userId: "user_pawel",
      providers,
      capUsd,
      onCheck: (provider, result) =>
        console.error(
          `${provider} ${result.check}: ${result.status}${result.status === "fail" ? ` (${result.note})` : ""}`,
        ),
    });
    process.stdout.write(`${formatReports(reports)}\n`);
    failed = smokeFailed(reports);
  } finally {
    await pool.end();
  }
} finally {
  await admin(`drop database if exists ${scratch} with (force)`);
}
process.exit(failed ? 1 : 0);
