import { z } from "zod";
import { accessTokenCreate, accessTokenMetadata } from "../domain/access-tokens.ts";
import { id, revision } from "../domain/common.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

export const accessTokenContracts = {
  listAccessTokens: query({
    name: "accessTokens.list",
    path: "/access-tokens",
    scope: "account",
    summary: "Your personal access token metadata",
    input: z.object({}),
    output: z.array(accessTokenMetadata),
  }),
  createAccessToken: mutation({
    name: "accessTokens.create",
    path: "/access-tokens",
    scope: "account",
    summary: "Create a personal access token, revealing its value once",
    input: accessTokenCreate.extend({ idempotencyKey }),
    output: z.object({ token: z.string().nullable(), metadata: accessTokenMetadata }),
  }),
  revokeAccessToken: mutation({
    name: "accessTokens.revoke",
    path: "/access-tokens/:tokenId/revoke",
    scope: "owner",
    summary: "Revoke one of your personal access tokens",
    input: z.object({ tokenId: id, expectedRevision: revision, idempotencyKey }),
    output: accessTokenMetadata,
  }),
};
