import { z } from "zod";
import { id, revision } from "./common.ts";

export const githubAppInstallation = z.object({
  id,
  installationId: z.string(),
  githubAccount: z.string(),
  accountType: z.string(),
  repositorySelection: z.enum(["all", "selected"]),
  status: z.enum(["connected", "suspended", "deleted", "disconnected"]),
  manageUrl: z.string(),
  revision,
});
export type GithubAppInstallation = z.infer<typeof githubAppInstallation>;
export const githubAppStatus = z.object({
  appAvailable: z.boolean(),
  isOperator: z.boolean(),
  canManage: z.boolean(),
  appSlug: z.string().nullable(),
  installations: z.array(githubAppInstallation),
});
export const githubAppRepository = z.object({
  id: z.number().int().positive(),
  installationId: z.string(),
  fullName: z.string(),
  name: z.string(),
  owner: z.string(),
  private: z.boolean(),
  defaultBranch: z.string(),
});
export type GithubAppRepository = z.infer<typeof githubAppRepository>;
export const githubAppRepositoryList = z.object({
  connected: z.boolean(),
  repositories: z.array(githubAppRepository),
  manageUrls: z.array(z.object({ githubAccount: z.string(), url: z.string() })),
});
