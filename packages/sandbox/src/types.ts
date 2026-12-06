import type { RunnerMemory } from "@veltic/shared";
/* A sandbox is one private workspace's compute (invariant 7): a container or VM running
   agentd, reachable only by the control plane with a token derived per workspace. Drivers
   create, start, stop and destroy it; the agentd client does everything inside. */
import type { KnownHost } from "@veltic/shared";

export interface SandboxScope {
  projectId?: string;
  purpose?: "review";
  expiresAt?: number;
  egress?: EgressPolicy;
  hostId?: string;
  workspaceId: string;
  accountId: string;
  ownerUserId: string;
}
export interface EgressPolicy {
  allowedHosts: string[];
  controlPlaneOrigins: string[];
  organizationAllowedHosts?: string[];
}
/* A secret the workspace never sees: its processes hold the placeholder, and the egress proxy
   swaps in the value only on HTTPS requests to the listed hosts (secrets broker). */
export interface BrokeredSecret {
  id: string;
  name: string;
  placeholder: string;
  value: string;
  hosts: string[];
}
export interface SecretUseEvent {
  seq: number;
  at: string;
  secretId: string;
  host: string;
  outcome: "injected" | "blocked";
  /* Uses folded into this event: the proxy reports a secret, host and outcome at most once at the
     start and once at the end of each ten-second window. Absent means 1. */
  count?: number;
  /* Why a use was blocked: "secret is not bound to this host" or "secrets are only sent over HTTPS". */
  reason?: string;
}
export interface EgressDeniedEvent {
  seq: number;
  at: string;
  host: string;
  reason: string;
  count?: number;
  kind?: "network-error";
  destination?: { protocol: string; port?: number; address?: string };
  knownHost?: KnownHost;
}
export interface SandboxRef {
  workspaceId?: string;
  driver: string;
  externalId: string;
  volumeId?: string | null;
  /** Where agentd answers, plus any routing headers the driver needs (Fly). */
  url: string;
  headers: Record<string, string>;
}
export type SandboxLifecycleLog = (event: {
  driver: "fly";
  action: "create" | "start" | "suspend" | "stop" | "destroy";
  machineId: string;
  workspaceId: string | null;
}) => void;
export interface SandboxDriver {
  readonly name: string;
  readonly isolation?: "none" | "vm" | "container" | "gvisor";
  recover?(): Promise<Array<{ workspaceId: string; ref: SandboxRef }>>;
  create(scope: SandboxScope, token: string): Promise<SandboxRef>;
  start(ref: SandboxRef): Promise<SandboxRef>;
  stop(ref: SandboxRef): Promise<void>;
  /* Stops compute but keeps memory, so the next start resumes where it left off, running apps
     included. Drivers without it stop instead. */
  suspend?(ref: SandboxRef): Promise<void>;
  destroy(ref: SandboxRef, options?: { retainVolume?: boolean }): Promise<void>;
  status(ref: SandboxRef): Promise<"running" | "stopped" | "missing">;
  /* Instance runner only: whether the runner is connected now. While it isn't (an update or
     restart of this server), every operation fails, so the live engine waits for it. */
  connected?(): boolean;
  enforceResources?(ref: SandboxRef): Promise<string | null>;
  resourceNotice?(ref: SandboxRef): Promise<string | null>;
  /* Instance runner only: host memory and what admission counts (capacity.ts in @veltic/shared). */
  memory?(): Promise<RunnerMemory>;
  /* Docker only: memory each workspace's containers use now (MB, egress proxy included), keyed by
     workspace id, and Veltic's own containers together. */
  memoryUsage?(): Promise<{ workspaces: Map<string, number>; servicesMb: number | null }>;
}

/* The instance runner refused a start because it lacks memory or workspace slots. Its message
   is safe to show; nothing was created. */
export class SandboxCapacityError extends Error {
  readonly capacity = true;
}
export const isCapacityError = (error: unknown): error is SandboxCapacityError =>
  error instanceof Error && (error as { capacity?: unknown }).capacity === true;
