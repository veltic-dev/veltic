import { KNOWN_SECRET_PROVIDERS } from "./secrets.ts";
import { detectRepoConfiguration as detect, type RepoConfigurationOptions } from "./repo-config-runtime.mjs";
import { z } from "zod";
import { secretHosts, secretMode, secretName, secretFileDelivery } from "./secrets.ts";
import { egressHostname } from "./sandboxes.ts";

export { isRepoConfigurationFile } from "./repo-config-runtime.mjs";
export type {
  RepoConfiguration,
  RepoConfigurationOptions,
  RepoConfigurationProvider,
  RepoConfigurationSource,
  RepoPlatformBinding,
  RepoNetworkRequirement,
  RepoSecretRequirement,
} from "./repo-config-runtime.mjs";

const repoConfigurationSource = z.object({
  path: z.string(),
  line: z.number().int().positive(),
  kind: z.enum(["env-template", "code", "readme", "docker-compose", "wrangler"]),
});
export const repoConfiguration = z.object({
  network: z
    .array(
      z.object({
        host: egressHostname,
        why: z.string().optional(),
        foundIn: z.array(z.object({ path: z.string(), line: z.number().int().positive() })),
      }),
    )
    .default([]),
  secrets: z.array(
    z.object({
      name: secretName,
      delivery: secretFileDelivery.optional(),
      why: z.string(),
      required: z.boolean(),
      optional: z.boolean(),
      foundIn: z.array(repoConfigurationSource),
      mode: secretMode,
      hosts: secretHosts,
      reason: z.string(),
    }),
  ),
  bindings: z.array(
    z.object({
      name: z.string(),
      type: z.enum(["D1", "KV", "R2"]),
      foundIn: z.array(repoConfigurationSource),
      note: z.string(),
    }),
  ),
});

/* The CLI MCP server ships the same import-free detector and this provider data. */
export const REPO_CONFIGURATION_PROVIDERS = KNOWN_SECRET_PROVIDERS.map(({ names, mode, hosts, reason }) => ({
  names: names.source,
  flags: names.flags,
  mode,
  hosts: [...hosts],
  reason,
}));

export function detectRepoConfiguration(files: Record<string, string>, options: RepoConfigurationOptions = {}) {
  return detect(files, { providers: REPO_CONFIGURATION_PROVIDERS, ...options });
}
