import { schema, type Executor } from "@veltic/db";
import { eq, sql } from "drizzle-orm";
import { createHmac } from "node:crypto";

const keyFor = (secret: string, email: string) =>
  createHmac("sha256", secret).update(`password:email:${email.trim().toLowerCase()}`).digest("hex");
const limits = schema.signinRateLimits;

// Rejected attempts never extend the deadline. A quiet period and a successful login reset it.
export async function reservePasswordAttempt(db: Executor, secret: string, email: string, now = new Date()) {
  const quiet = new Date(now.getTime() - 15 * 60_000);
  const count = sql`case when ${limits.expiresAt} < ${quiet} then 1 else least(${limits.count} + 1, 10) end`;
  const [accepted] = await db
    .insert(limits)
    .values({ key: keyFor(secret, email), count: 1, expiresAt: now })
    .onConflictDoUpdate({
      target: limits.key,
      set: {
        count,
        expiresAt: sql`${now}::timestamptz + (case when (${count}) < 3 then 0 else least(power(2, (${count}) - 3), 60) end) * interval '1 second'`,
      },
      setWhere: sql`${limits.expiresAt} <= ${now}`,
    })
    .returning({ key: limits.key });
  return Boolean(accepted);
}

export function resetPasswordBackoff(db: Executor, secret: string, email: string) {
  return db.delete(limits).where(eq(limits.key, keyFor(secret, email)));
}
