import { and, eq, isNull, or } from "drizzle-orm";
import type { Executor } from "./client.ts";
import { decryptSecret } from "./secrets.ts";
import { providerKeys } from "./schema/provider-keys.ts";
import { accountMembers } from "./schema/tenancy.ts";
import type { ModelKeyProvider } from "@veltic/shared";

type Owner = { accountId: string; ownerUserId: string };
async function usableProviderKeys(db: Executor, ctx: Owner) {
  const [member] = await db
    .select({ guest: accountMembers.guest })
    .from(accountMembers)
    .where(and(eq(accountMembers.accountId, ctx.accountId), eq(accountMembers.userId, ctx.ownerUserId)));
  if (!member || member.guest) return [];
  return db
    .select()
    .from(providerKeys)
    .where(
      and(
        eq(providerKeys.accountId, ctx.accountId),
        or(
          and(eq(providerKeys.scope, "personal"), eq(providerKeys.ownerUserId, ctx.ownerUserId)),
          and(eq(providerKeys.scope, "organization"), isNull(providerKeys.ownerUserId), eq(providerKeys.enabled, true)),
        ),
      ),
    );
}

// Internal server use only. The caller derives ownerUserId from the authorized workspace.
export async function resolveProviderKey(db: Executor, ctx: Owner & { provider: ModelKeyProvider }) {
  const matches = (await usableProviderKeys(db, ctx)).filter((key) => key.provider === ctx.provider);
  const row = matches.find((key) => key.scope === "personal") ?? matches.find((key) => key.scope === "organization");
  return row ? { key: decryptSecret(row), source: row.scope } : null;
}
export async function availableProviderKeys(db: Executor, ctx: Owner): Promise<ModelKeyProvider[]> {
  return [...new Set((await usableProviderKeys(db, ctx)).map((row) => row.provider))];
}
