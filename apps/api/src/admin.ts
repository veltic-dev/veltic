import { createDb, schema } from "@veltic/db";
import { signinEmail } from "@veltic/shared";
import { eq, sql } from "drizzle-orm";
import { parseArgs } from "node:util";
import { bootstrapOwner } from "./admin-owner.ts";
import { issueSigninLink } from "./signin-auth.ts";
import { loadConfig } from "./env.ts";
import { setMemberPassword } from "./passwords.ts";
import { instancePassword } from "@veltic/shared";
import { readFileSync } from "node:fs";

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const { positionals, values } = parseArgs({
    options: {
      email: { type: "string" },
      name: { type: "string" },
      org: { type: "string" },
      "password-stdin": { type: "boolean" },
    },
    allowPositionals: true,
  });
  const [command] = positionals;
  if (positionals.length !== 1 || !["owner", "signin-link", "reset-password"].includes(command ?? "") || !values.email)
    throw new Error(
      "Use admin owner --email --name --org, admin signin-link --email, or admin reset-password --email --password-stdin",
    );
  const email = signinEmail.safeParse(values.email);
  if (!email.success) throw new Error("A valid email is required");
  if (command === "owner" && (!values.name?.trim() || !values.org?.trim()))
    throw new Error("Name and organization are required");
  const config = command === "signin-link" ? loadConfig() : null;
  if (command === "reset-password" && !values["password-stdin"])
    throw new Error("Use admin reset-password --email --password-stdin");
  const parsedPassword =
    command === "reset-password" ? instancePassword.safeParse(readFileSync(0, "utf8").replace(/\r?\n$/, "")) : null;
  if (parsedPassword && !parsedPassword.success)
    throw new Error(`Password: ${parsedPassword.error.issues[0]?.message ?? "Choose a stronger password."}`);
  const password = parsedPassword?.success ? parsedPassword.data : null;
  const { db, pool } = createDb(process.env.DATABASE_URL);
  try {
    if (command === "reset-password") {
      await setMemberPassword(db, { email: email.data, password: password! });
      process.stdout.write("Password reset. Existing sessions were revoked.\n");
      return;
    }
    if (command === "owner") {
      await bootstrapOwner(db, { email: email.data, name: values.name!, org: values.org! });
      process.stdout.write("Owner and organization are ready.\n");
      return;
    }
    const link = await db.transaction(async (tx) => {
      const [member] = await tx
        .select({ id: schema.user.id })
        .from(schema.user)
        .innerJoin(schema.accountMembers, eq(schema.accountMembers.userId, schema.user.id))
        .where(sql`lower(${schema.user.email}) = ${email.data}`)
        .limit(1);
      if (!member) throw new Error("No existing user with organization membership");
      return issueSigninLink(tx, config!, email.data);
    });
    if (!link) throw new Error("No existing user with organization membership");
    process.stdout.write(`${link}\n`);
  } finally {
    await pool.end();
  }
}

// Database and provider errors can contain credentials; only explicit usage errors are printed.
main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "";
  const safe =
    /^(DATABASE_URL|BETTER_AUTH_SECRET|API_ORIGIN|Production API_ORIGIN|VELTIC_SIGNUPS|Use admin|A valid email|Name and organization|No existing user|Password:)/.test(
      message,
    );
  console.error(safe ? message : "Admin command failed. Check database connectivity and configuration.");
  process.exitCode = 1;
});
