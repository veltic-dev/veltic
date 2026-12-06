import { decryptSecret, resolveProviderKey, schema, type Executor } from "@veltic/db";
import type { GatewayCredential } from "@veltic/gateway";
import { INTERNAL_MODEL_PROVIDERS, type InternalModelProvider } from "@veltic/shared";
import { and, eq, isNull } from "drizzle-orm";

async function organizationKey(db: Executor, accountId: string, provider: InternalModelProvider) {
  const [row] = await db
    .select()
    .from(schema.providerKeys)
    .where(
      and(
        eq(schema.providerKeys.accountId, accountId),
        eq(schema.providerKeys.provider, provider),
        eq(schema.providerKeys.scope, "organization"),
        isNull(schema.providerKeys.ownerUserId),
        eq(schema.providerKeys.enabled, true),
      ),
    )
    .limit(1);
  return row ? decryptSecret(row) : undefined;
}

/* The key behind Ask, Desks and other calls Veltic's own agents make (INTERNAL_MODELS).
   Shared automations use organization keys; only personal calls can use the owner's key.
   Fireworks comes first, then the operator's managed Fireworks key (undefined here, so the
   gateway uses it), then Anthropic, OpenAI and OpenRouter. Never a coding CLI sign-in. */
export async function internalModelKey(
  db: Executor,
  scope: { accountId: string; ownerUserId?: string },
  env = process.env,
): Promise<GatewayCredential | undefined> {
  for (const provider of INTERNAL_MODEL_PROVIDERS) {
    const key = scope.ownerUserId
      ? (await resolveProviderKey(db, { accountId: scope.accountId, ownerUserId: scope.ownerUserId, provider }))?.key
      : await organizationKey(db, scope.accountId, provider);
    if (key) return { provider, key };
    if (provider === "fireworks" && env.FIREWORKS_API_KEY) return undefined;
  }
  return undefined;
}
