import { schema, type Executor } from "@veltic/db";
import { signinEmail } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";

export async function bootstrapOwner(db: Executor, input: { email: string; name: string; org: string }) {
  const email = signinEmail.parse(input.email);
  const name = input.name.trim();
  const org = input.org.trim();
  if (!name || !org) throw new Error("Name and organization are required");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`owner:${email}`}, 0))`);
    let [person] = await tx
      .select()
      .from(schema.user)
      .where(sql`lower(${schema.user.email}) = ${email}`);
    if (!person) [person] = await tx.insert(schema.user).values({ id: randomUUID(), email, name }).returning();
    let [orgRow] = await tx
      .select()
      .from(schema.accounts)
      .where(and(eq(schema.accounts.ownerUserId, person!.id), eq(schema.accounts.name, org)));
    if (!orgRow) {
      const suffix = createHash("sha256").update(`${person!.id}:${org}`).digest("hex").slice(0, 12);
      const slug = `${
        org
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 48) || "org"
      }-${suffix}`;
      [orgRow] = await tx.insert(schema.accounts).values({ name: org, slug, ownerUserId: person!.id }).returning();
    }
    await tx
      .insert(schema.accountMembers)
      .values({ accountId: orgRow!.id, userId: person!.id, role: "owner" })
      .onConflictDoNothing();
    return { userId: person!.id, accountId: orgRow!.id };
  });
}
