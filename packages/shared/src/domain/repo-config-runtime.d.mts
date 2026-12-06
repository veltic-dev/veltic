import type { SecretMode, SecretFileDelivery } from "./secrets.ts";

export type RepoConfigurationSource = {
  path: string;
  line: number;
  kind: "env-template" | "code" | "readme" | "docker-compose" | "wrangler";
};
export type RepoSecretRequirement = {
  name: string;
  delivery?: SecretFileDelivery;
  why: string;
  required: boolean;
  optional: boolean;
  foundIn: RepoConfigurationSource[];
  mode: SecretMode;
  hosts: string[];
  reason: string;
};
export type RepoPlatformBinding = {
  name: string;
  type: "D1" | "KV" | "R2";
  foundIn: RepoConfigurationSource[];
  note: string;
};
export type RepoNetworkRequirement = {
  host: string;
  why?: string;
  foundIn: Array<{ path: string; line: number }>;
};
export type RepoConfiguration = {
  secrets: RepoSecretRequirement[];
  bindings: RepoPlatformBinding[];
  network: RepoNetworkRequirement[];
};
export type RepoConfigurationProvider = {
  names: string;
  flags?: string;
  mode: SecretMode;
  hosts: string[];
  reason: string;
};
export type RepoConfigurationOptions = {
  existingNames?: Iterable<string>;
  repository?: string;
  providers?: readonly RepoConfigurationProvider[];
};
export function isRepoConfigurationFile(path: string): boolean;
export function detectRepoConfiguration(
  files: Record<string, string>,
  options?: RepoConfigurationOptions,
): RepoConfiguration;
