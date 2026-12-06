import { z } from "zod";
import { id, revision, timestamp } from "./common.ts";
import { hostArch, hostCapabilities, hostOs, hostPairingCode, hostReadings } from "./hosts.ts";

export const hostName = z.string().trim().min(1).max(60);
export const hostView = z.object({
  id,
  name: hostName,
  kind: z.literal("machine"),
  provider: z.literal("Veltic Host"),
  os: hostOs,
  arch: hostArch,
  osVersion: z.string(),
  version: z.string(),
  status: z.enum(["online", "offline", "paused", "revoked"]),
  capabilities: hostCapabilities.nullable(),
  readings: hostReadings.nullable(),
  lastSeenAt: timestamp.nullable(),
  createdAt: timestamp,
  revision,
  workspaces: z.array(z.object({ id, name: z.string(), slug: z.string(), projectId: id, status: z.string() })),
});
export type HostView = z.infer<typeof hostView>;
export const pairingView = z.object({ code: hostPairingCode, expiresAt: timestamp });
