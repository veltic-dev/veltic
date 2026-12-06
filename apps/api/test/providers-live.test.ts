import { schema } from "@veltic/db";
import { INTERNAL_MODEL_PROVIDERS } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { formatReports, PROVIDER_KEY_ENV, runProviderSmoke } from "../src/provider-smoke.ts";
import { cloneDatabase } from "./database.ts";

/* Real, capped provider calls through the gateway, only with PROVIDERS_IT=1 and a provider
   key in the environment. `pnpm smoke:providers` runs the same checks with a table. */
const enabled = process.env.PROVIDERS_IT === "1";

describe.skipIf(!enabled)("model providers through the metered gateway", () => {
  let database: Awaited<ReturnType<typeof cloneDatabase>>;
  let accountId: string;
  beforeAll(async () => {
    vi.stubEnv("MODEL_MODE", "live");
    for (const name of ["LIVE_MODEL", "LIVE_REASONING", "FIREWORKS_MODEL"]) vi.stubEnv(name, undefined);
    database = await cloneDatabase();
    const [member] = await database.db
      .select({ accountId: schema.accountMembers.accountId })
      .from(schema.accountMembers)
      .where(eq(schema.accountMembers.userId, "user_pawel"))
      .limit(1);
    accountId = member!.accountId;
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await database?.drop();
  });

  for (const provider of INTERNAL_MODEL_PROVIDERS)
    it.skipIf(!process.env[PROVIDER_KEY_ENV[provider]]?.trim())(
      `${provider} passes every gateway check`,
      async () => {
        const reports = await runProviderSmoke({
          db: database.db,
          accountId,
          userId: "user_pawel",
          providers: [provider],
        });
        process.stdout.write(`${formatReports(reports)}\n`);
        const failures = reports[0]!.checks
          .filter((result) => result.status === "fail")
          .map((result) => `${result.check}: ${result.note}`);
        expect(failures).toEqual([]);
      },
      180_000,
    );
});
