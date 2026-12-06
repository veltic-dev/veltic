import { schema, type Executor } from "@veltic/db";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { ApiConfig } from "./env.ts";

// The self-serve sign-up path must use this gate before creating a user or organization.
export async function canRequestSignin(db: Executor, email: string, config: Pick<ApiConfig, "signups" | "production">) {
  if ((config.signups ?? (config.production ? "closed" : "open")) === "open") return true;
  const address = email.trim().toLowerCase();
  const [member] = await db
    .select({ id: schema.user.id })
    .from(schema.user)
    .innerJoin(schema.accountMembers, eq(schema.accountMembers.userId, schema.user.id))
    .where(sql`lower(${schema.user.email}) = ${address}`)
    .limit(1);
  if (member) return true;
  const invite = schema.orgInvitations;
  const [pending] = await db
    .select({ id: invite.id })
    .from(invite)
    .where(
      and(
        sql`lower(${invite.email}) = ${address}`,
        isNull(invite.acceptedAt),
        isNull(invite.revokedAt),
        gt(invite.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return Boolean(pending);
}
