import { createHmac } from "node:crypto";
import { Agentd } from "./agentd.ts";
import { dockerDriver } from "./docker.ts";
import { flyConfig, flyDriver } from "./fly.ts";
import type { SandboxDriver, SandboxLifecycleLog, SandboxRef } from "./types.ts";

export * from "./types.ts";
export * from "./connectors.ts";
export * from "./host.ts";
// Instance runner
export * from "./runner.ts";
export { HostStream } from "./host-stream.ts";
export { dockerDriver, pullRunnerImage } from "./docker.ts";
// Sandbox durability
export {
  localBackupStore,
  deleteWorkspaceBackups,
  type BackupStore,
  type BackupScope,
  type BackupObject,
} from "./backup.ts";
export {
  Agentd,
  AGENTD_VERSION,
  /* android */
  hasAndroidSdk,
  type AndroidHealth,
  type BrowseInput,
  type BrowseResult,
  type BrowseStep,
  type ExecResult,
  type LogLines,
  type ProcessInfo,
  type ServeStaticInput,
  type RepoChanges,
  type WorkspaceHealth,
} from "./agentd.ts";
export { flySandboxImage, localSandboxImage, prepareSandboxImage, SANDBOX_IMAGE_TAG } from "./image.ts";
/* Live verification */
export { publicAddress } from "./egress.ts";

/* The configured driver: SANDBOX_DRIVER=docker (local) or fly. */
export function sandboxDriver(env = process.env, log?: SandboxLifecycleLog): SandboxDriver {
  const name = env.SANDBOX_DRIVER ?? "docker";
  if (name === "fly") {
    const config = flyConfig(env);
    if (!config) throw new Error("SANDBOX_DRIVER=fly needs FLY_API_TOKEN and FLY_SANDBOX_APP.");
    return flyDriver({ ...config, ...(log ? { log } : {}) });
  }
  if (drivers.has(name)) return drivers.get(name)!;
  if (name === "runner") throw new Error("The instance runner has not been registered.");
  if (name === "docker") return dockerDriver(env.SANDBOX_IMAGE, env);
  throw new Error(`Unknown SANDBOX_DRIVER ${name}`);
}
const drivers = new Map<string, SandboxDriver>();
export function registerSandboxDriver(driver: SandboxDriver) {
  drivers.set(driver.name, driver);
  return () => {
    if (drivers.get(driver.name) === driver) drivers.delete(driver.name);
  };
}
export const driverFor = (name: string, env = process.env) =>
  drivers.get(name) ?? sandboxDriver({ ...env, SANDBOX_DRIVER: name });

/* Each workspace's agentd token is derived from a server secret, so it's never stored. */
export const sandboxToken = (workspaceId: string, secret: string) =>
  createHmac("sha256", secret).update(`agentd:${workspaceId}`).digest("base64url");
export const agentdFor = (ref: SandboxRef, workspaceId: string, secret: string) =>
  new Agentd(ref, sandboxToken(workspaceId, secret));

// Organization network policy display.
export { DEFAULT_ALLOWED_HOSTS } from "./egress.ts";
// Secrets broker
export { NEVER_BROKERED_HOSTS, normalizeSecretHost, checkBrokeredSecrets } from "./egress.ts";
