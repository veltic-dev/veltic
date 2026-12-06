import { z } from "zod";
import { id, revision } from "../domain/common.ts";
import { githubAppInstallation, githubAppRepositoryList, githubAppStatus } from "../domain/github-app.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

export const githubAppContracts = {
  githubAppGet: query({
    name: "githubApp.get",
    path: "/organization/github",
    summary: "GitHub App and organization installations",
    scope: "account",
    input: z.object({}),
    output: githubAppStatus,
  }),
  githubAppBeginSetup: mutation({
    name: "githubApp.beginSetup",
    path: "/organization/github/setup",
    summary: "Begin instance GitHub App setup",
    scope: "owner",
    input: z.object({
      accountType: z.enum(["organization", "personal"]),
      githubOrganization: z
        .string()
        .trim()
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/)
        .optional(),
      idempotencyKey,
    }),
    output: z.object({ url: z.string(), manifest: z.string(), state: z.string() }),
  }),
  githubAppBeginConnect: mutation({
    name: "githubApp.beginConnect",
    path: "/organization/github/connect",
    summary: "Connect a GitHub App installation",
    scope: "account",
    input: z.object({ idempotencyKey }),
    output: z.object({ url: z.string() }),
  }),
  githubAppDisconnect: mutation({
    name: "githubApp.disconnect",
    path: "/organization/github/:installationId/disconnect",
    summary: "Unlink a GitHub App installation",
    scope: "account",
    input: z.object({ installationId: id, expectedRevision: revision, idempotencyKey }),
    output: githubAppInstallation,
  }),
  githubAppRepositories: query({
    name: "githubApp.repositories",
    path: "/organization/github/repositories",
    summary: "Repositories selected on GitHub for this organization",
    scope: "account",
    input: z.object({ search: z.string().max(200).optional() }),
    output: githubAppRepositoryList,
  }),
};
