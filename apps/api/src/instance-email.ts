import { decryptSecret, encryptSecret, schema, type Executor } from "@veltic/db";
import { eq } from "drizzle-orm";
import { emailConfig, type EmailConfig } from "./email.ts";

const binding = { id: "instance-email", accountId: "veltic-instance-email" };
type StoredEmail = Pick<
  typeof schema.instanceSettings.$inferSelect,
  "emailProvider" | "emailFrom" | "emailSecretCiphertext"
>;
export const encryptEmailSecret = (secret: string) => JSON.stringify(encryptSecret(secret, binding));
export function decryptEmailSecret(secret: string) {
  const encrypted = JSON.parse(secret) as ReturnType<typeof encryptSecret>;
  return decryptSecret({ ...encrypted, ...binding });
}

export async function loadEmailConfig(db: Executor, env = process.env): Promise<EmailConfig | null> {
  const explicit = emailConfig(env);
  if (explicit) return explicit;
  const [row] = await db.select().from(schema.instanceSettings).where(eq(schema.instanceSettings.id, "instance"));
  if (!row?.emailProvider || !row.emailFrom || !row.emailSecretCiphertext) return null;
  const provider = env.SMTP_URL ? "smtp" : env.RESEND_API_KEY ? "resend" : row.emailProvider;
  const from = env.EMAIL_FROM || row.emailFrom;
  const secret = env.SMTP_URL || env.RESEND_API_KEY || decryptEmailSecret(row.emailSecretCiphertext);
  const origins = {
    webOrigin: env.WEB_ORIGIN ?? "http://localhost:5180",
    apiOrigin: env.API_ORIGIN ?? env.WEB_ORIGIN ?? "http://localhost:5180",
  };
  return provider === "smtp"
    ? { provider, url: secret, from, ...origins }
    : { provider: "resend", key: secret, from, ...origins };
}

export function emailSettingsView(row: StoredEmail | undefined, env = process.env) {
  const explicit = emailConfig(env);
  const provider = env.SMTP_URL
    ? ("smtp" as const)
    : env.RESEND_API_KEY
      ? ("resend" as const)
      : (row?.emailProvider ?? null);
  const from = explicit?.from || env.EMAIL_FROM || row?.emailFrom || null;
  const secretAvailable = Boolean(env.SMTP_URL || env.RESEND_API_KEY || row?.emailSecretCiphertext);
  return {
    provider,
    from,
    configured: Boolean(provider && from && secretAvailable),
    source:
      explicit || env.SMTP_URL || env.RESEND_API_KEY
        ? ("environment" as const)
        : provider
          ? ("instance" as const)
          : ("none" as const),
  };
}
