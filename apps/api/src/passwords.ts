import { schema, type Executor } from "@veltic/db";
import { instancePassword, signinEmail } from "@veltic/shared";
import { hashPassword } from "better-auth/crypto";
import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { ApiConfig } from "./env.ts";

export async function passwordSigninEnabled(db: Executor, config: ApiConfig) {
  const [instance] = await db
    .select({ enabled: schema.instanceSettings.passwordSignin })
    .from(schema.instanceSettings)
    .where(eq(schema.instanceSettings.id, "instance"));
  return instance?.enabled ?? config.passwordSignin ?? config.devPasswords;
}

export async function setMemberPassword(db: Executor, input: { email: string; password: string }) {
  const email = signinEmail.parse(input.email);
  const password = await hashPassword(instancePassword.parse(input.password));
  return db.transaction(async (tx) => {
    const [person] = await tx
      .select({ id: schema.user.id })
      .from(schema.user)
      .innerJoin(schema.accountMembers, eq(schema.accountMembers.userId, schema.user.id))
      .where(sql`lower(${schema.user.email}) = ${email}`)
      .limit(1);
    if (!person) throw new Error("No existing user with organization membership");
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`password:${person.id}`}, 0))`);
    await tx
      .delete(schema.authAccount)
      .where(and(eq(schema.authAccount.userId, person.id), eq(schema.authAccount.providerId, "credential")));
    await tx
      .insert(schema.authAccount)
      .values({ id: randomUUID(), userId: person.id, accountId: person.id, providerId: "credential", password });
    await tx.delete(schema.session).where(eq(schema.session.userId, person.id));
    return { userId: person.id };
  });
}
