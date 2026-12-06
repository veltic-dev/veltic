import { VelticError, type SecretFileDelivery } from "@veltic/shared";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { and, eq, isNull, or } from "drizzle-orm";
import type { Executor } from "./client.ts";
import { secrets } from "./schema/secrets.ts";
import { productAgents } from "./schema/product.ts";
import { agentTranscripts } from "./schema/agents.ts";

export const SECRETS_KEY_VERSION = 1;
export const secretsLiveSecret = (env = process.env) => {
  if (env.LIVE_SECRET) return env.LIVE_SECRET;
  if (env.NODE_ENV === "production") throw new Error("LIVE_SECRET is required in production.");
  return "veltic-local-development-secret-not-for-production";
};
let warned = false;
export function secretsKey(env = process.env): Buffer {
  if (env.VELTIC_SECRETS_KEY) {
    const key = Buffer.from(env.VELTIC_SECRETS_KEY, "base64");
    if (key.length !== 32 || key.toString("base64") !== env.VELTIC_SECRETS_KEY)
      throw new VelticError("BAD_REQUEST", "VELTIC_SECRETS_KEY must be a base64-encoded 32-byte key.");
    return key;
  }
  if (env.NODE_ENV === "production")
    throw new VelticError("BAD_REQUEST", "VELTIC_SECRETS_KEY is required for secrets operations in production.");
  if (!warned) {
    warned = true;
    console.warn(
      "VELTIC_SECRETS_KEY is unset; using a development key derived from liveSecret(). Set a persistent encryption key before production.",
    );
  }
  return Buffer.from(hkdfSync("sha256", secretsLiveSecret(env), "", "veltic-secrets-v1", 32));
}
type Binding = { accountId: string; id: string };
type Encrypted = Binding & { ciphertext: string; iv: string; tag: string; keyVersion: number };
const aad = (row: Binding, version: number) => Buffer.from(`${row.accountId}:${row.id}:${version}`);
export function encryptSecret(value: string, row: Binding, env = process.env) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretsKey(env), iv);
  cipher.setAAD(aad(row, SECRETS_KEY_VERSION));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    keyVersion: SECRETS_KEY_VERSION,
  };
}
export function decryptSecret(row: Encrypted, env = process.env) {
  if (row.keyVersion !== SECRETS_KEY_VERSION) throw new Error(`Unsupported secrets key version ${row.keyVersion}.`);
  const decipher = createDecipheriv("aes-256-gcm", secretsKey(env), Buffer.from(row.iv, "base64"));
  decipher.setAAD(aad(row, row.keyVersion));
  decipher.setAuthTag(Buffer.from(row.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(row.ciphertext, "base64")), decipher.final()]).toString("utf8");
}
export type SecretContext = {
  accountId: string;
  projectId: string;
  ownerUserId: string;
  projectAgent?: boolean;
  workspaceId?: string;
};
export type SecretRow = typeof secrets.$inferSelect;
export const secretPrecedence = (row: Pick<SecretRow, "scope" | "projectId">) =>
  row.scope === "organization" ? 0 : row.scope === "project" ? 1 : row.projectId ? 3 : 2;
export function effectiveSecrets<T extends Pick<SecretRow, "name" | "scope" | "projectId">>(rows: T[]): T[] {
  const byName = new Map<string, T>();
  for (const row of [...rows].sort((a, b) => secretPrecedence(a) - secretPrecedence(b))) byName.set(row.name, row);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
/* Internal only. Callers authorize the workspace first. Product agents are excluded from
   personal values even when their workspace retains its creator as owner_user_id. */
export async function resolveSecretRows(db: Executor, ctx: SecretContext) {
  let projectAgent = ctx.projectAgent ?? false;
  if (!projectAgent) {
    const [agent] = await db
      .select({ id: productAgents.id })
      .from(productAgents)
      .where(and(eq(productAgents.accountId, ctx.accountId), eq(productAgents.serviceUserId, ctx.ownerUserId)))
      .limit(1);
    projectAgent = !!agent;
  }
  return db
    .select()
    .from(secrets)
    .where(
      and(
        eq(secrets.accountId, ctx.accountId),
        or(
          and(eq(secrets.scope, "organization"), isNull(secrets.projectId), isNull(secrets.ownerUserId)),
          and(eq(secrets.scope, "project"), eq(secrets.projectId, ctx.projectId), isNull(secrets.ownerUserId)),
          ...(!projectAgent
            ? [
                and(
                  eq(secrets.scope, "personal"),
                  eq(secrets.ownerUserId, ctx.ownerUserId),
                  or(isNull(secrets.projectId), eq(secrets.projectId, ctx.projectId)),
                ),
              ]
            : []),
        ),
      ),
    );
}
export async function resolveSecrets(db: Executor, ctx: SecretContext) {
  const rows = effectiveSecrets(await resolveSecretRows(db, ctx));
  return rows.map((row) => ({ ...row, value: decryptSecret(row) }));
}
export type RedactionSecret = {
  name: string;
  value: string;
  mode: "app" | "brokered";
  delivery?: SecretFileDelivery | null;
};
export function redactSecrets(text: string, values: readonly RedactionSecret[]) {
  const eligible = values.filter(
    (s) => s.value.length > 0 && (s.mode === "brokered" || s.delivery || s.value.length >= 8),
  );
  const matches = eligible
    .flatMap((secret) => {
      const encoded = JSON.stringify(secret.value).slice(1, -1);
      const fragments = secret.value.includes("\n")
        ? secret.value.split(/\r?\n/).filter((line) => line.length >= 8)
        : [];
      return [...new Set([secret.value, encoded, ...fragments])].map((value) => ({ ...secret, value }));
    })
    .sort((a, b) => b.value.length - a.value.length);
  if (!matches.length) return text;
  const replacements = new Map(matches.map((s) => [s.value, `[secret:${s.name}]`]));
  const pattern = new RegExp(
    [...replacements.keys()].map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
    "g",
  );
  return text.replace(pattern, (value) => replacements.get(value)!);
}
export function redactSecretData<T>(data: T, values: readonly RedactionSecret[]): T {
  if (typeof data === "string") return redactSecrets(data, values) as T;
  if (Array.isArray(data)) return data.map((value) => redactSecretData(value, values)) as T;
  if (data && typeof data === "object" && !(data instanceof Date))
    return Object.fromEntries(
      Object.entries(data).map(([key, value]) => [redactSecrets(key, values), redactSecretData(value, values)]),
    ) as T;
  return data;
}

interface DeliveredSecret extends Encrypted {
  name: string;
  mode: "brokered" | "app";
  delivery?: SecretFileDelivery | null;
  sourceSecretId: string;
  revision: number;
}
/* Retain old encrypted values while a workspace can still emit delayed logs or files.
   Rotating/deleting a secret revokes delivery without making old output unredactable. */
export async function recordDeliveredSecrets(
  db: Executor,
  workspace: { id: string; accountId: string; ownerUserId: string },
  values: Array<RedactionSecret & { id: string; revision: number }>,
) {
  if (!values.length) return;
  await db.transaction(async (tx) => {
    const [transcript] = await tx
      .select()
      .from(agentTranscripts)
      .where(
        and(
          eq(agentTranscripts.workspaceId, workspace.id),
          eq(agentTranscripts.accountId, workspace.accountId),
          eq(agentTranscripts.ownerUserId, workspace.ownerUserId),
        ),
      )
      .for("update");
    if (!transcript) throw new Error("Secrets cannot be delivered before workspace history is initialized.");
    const history = transcript.secretHistory as DeliveredSecret[];
    const pending = values.filter(
      (secret) => !history.some((entry) => entry.sourceSecretId === secret.id && entry.revision === secret.revision),
    );
    if (!pending.length) return;
    const added = pending.map((secret) => {
      const id = randomUUID();
      return {
        id,
        accountId: workspace.accountId,
        name: secret.name,
        mode: secret.mode,
        sourceSecretId: secret.id,
        delivery: secret.delivery ?? null,
        revision: secret.revision,
        ...encryptSecret(secret.value, { id: `${workspace.id}:${id}`, accountId: workspace.accountId }),
      };
    });
    await tx
      .update(agentTranscripts)
      .set({ secretHistory: [...history, ...added] })
      .where(eq(agentTranscripts.workspaceId, workspace.id));
  });
}
export async function resolveRedactionSecrets(db: Executor, ctx: SecretContext): Promise<RedactionSecret[]> {
  const current = await resolveSecrets(db, ctx);
  if (!ctx.workspaceId) return current;
  const [transcript] = await db
    .select({ secretHistory: agentTranscripts.secretHistory })
    .from(agentTranscripts)
    .where(
      and(
        eq(agentTranscripts.workspaceId, ctx.workspaceId),
        eq(agentTranscripts.accountId, ctx.accountId),
        eq(agentTranscripts.ownerUserId, ctx.ownerUserId),
      ),
    );
  const history = (transcript?.secretHistory ?? []) as DeliveredSecret[];
  return [
    ...current,
    ...history.map((entry) => ({
      name: entry.name,
      mode: entry.mode,
      delivery: entry.delivery ?? null,
      value: decryptSecret({ ...entry, id: `${ctx.workspaceId}:${entry.id}`, accountId: ctx.accountId }),
    })),
  ];
}
