import { z } from "zod";
import { id, revision, timestamp } from "./common.ts";

export const accessTokenScope = z.enum(["read", "tasks:write", "agents:write"]);
export const ACCESS_TOKEN_SCOPES = {
  read: "Read projects, tasks and agents",
  "tasks:write": "Change tasks",
  "agents:write": "Answer and start agents",
} as const;
export const accessTokenCreate = z.object({
  name: z.string().trim().min(1, "Give the token a name.").max(80),
  expiry: z.enum(["30", "90", "none"]),
  scopes: z.array(accessTokenScope).min(1, "Choose at least one scope.").max(3),
});
export const accessTokenMetadata = z.object({
  id,
  name: z.string(),
  scopes: z.array(accessTokenScope),
  createdAt: timestamp,
  lastUsedAt: timestamp.nullable(),
  expiresAt: timestamp.nullable(),
  revokedAt: timestamp.nullable(),
  revision,
});
export type AccessTokenScope = z.infer<typeof accessTokenScope>;
export type AccessTokenMetadata = z.infer<typeof accessTokenMetadata>;
