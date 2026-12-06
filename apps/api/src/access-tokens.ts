import { schema, type Db } from "@veltic/db";
import { VelticError, type AccessTokenScope, type AuthContext } from "@veltic/shared";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { createHash } from "node:crypto";

export const ACCESS_TOKEN_PREFIX = "vlt_pat_";
export const hashAccessToken = (value: string) => createHash("sha256").update(value).digest("hex");
export type TokenCaller = AuthContext & { accessTokenId: string; scopes: AccessTokenScope[] };

/* An explicit allowlist keeps settings, secrets, files and terminals outside token authority. */
const operationScopes: Record<string, AccessTokenScope> = {
  "projects.list": "read",
  "board.listTasks": "read",
  "board.getTask": "read",
  "agents.listMine": "read",
  "agents.get": "read",
  "agents.events": "read",
  "desks.morning": "read",
  "board.createTask": "tasks:write",
  "board.moveTask": "tasks:write",
  "board.commentOnTask": "tasks:write",
  "agents.answer": "agents:write",
  "agents.start": "agents:write",
  "agents.startDefault": "agents:write",
};
export function requireTokenScope(caller: TokenCaller, operation: string) {
  const required = operationScopes[operation];
  if (!required || !caller.scopes.includes(required))
    throw new VelticError("UNAUTHORIZED", "This access token does not allow that operation.");
}

export async function resolveAccessToken(db: Db, authorization?: string): Promise<TokenCaller | null> {
  const match = /^Bearer (vlt_pat_[A-Za-z0-9_-]{43})$/i.exec(authorization ?? "");
  if (!match) return null;
  const { accessTokens, accountMembers } = schema;
  const [row] = await db
    .update(accessTokens)
    .set({ lastUsedAt: new Date() })
    .where(
      and(
        eq(accessTokens.tokenHash, hashAccessToken(match[1]!)),
        isNull(accessTokens.revokedAt),
        or(isNull(accessTokens.expiresAt), gt(accessTokens.expiresAt, new Date())),
      ),
    )
    .returning();
  if (!row) return null;
  const [membership] = await db
    .select({ userId: accountMembers.userId })
    .from(accountMembers)
    .where(and(eq(accountMembers.accountId, row.accountId), eq(accountMembers.userId, row.ownerUserId)));
  return membership
    ? {
        accountId: row.accountId,
        userId: row.ownerUserId,
        accessTokenId: row.id,
        scopes: row.scopes,
      }
    : null;
}
