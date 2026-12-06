import { z } from "zod";
import { id, revision, timestamp } from "./common.ts";

export const egressHostname = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .refine(
    (host) => /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host),
    "Use an exact DNS hostname, without a scheme, path, wildcard or IP address",
  );
export const sandboxEgressPolicy = z.object({
  allowedHosts: z.array(egressHostname).max(100).default([]),
  allowWorkspaceExtensions: z.boolean().default(true),
});
export type SandboxEgressPolicy = z.infer<typeof sandboxEgressPolicy>;
export const sandboxDataDeclaration = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
    kind: z.enum(["postgres", "sqlite"]),
    target: z.string().min(1).max(2048),
    prepareCommand: z.string().trim().min(1).max(2000).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.kind === "sqlite") {
      if (
        data.target.startsWith("/") ||
        data.target.split(/[\\/]/).some((part) => part === "..") ||
        [...data.target].some((character) => character.charCodeAt(0) < 32 || character === "\\")
      )
        ctx.addIssue({ code: "custom", path: ["target"], message: "Use a file path inside the workspace" });
      return;
    }
    try {
      const url = new URL(data.target);
      if (
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        url.search ||
        url.hash ||
        !url.pathname.slice(1)
      )
        throw new Error("not local");
    } catch {
      ctx.addIssue({ code: "custom", path: ["target"], message: "Use a local Postgres connection URL" });
    }
  });
export type SandboxDataDeclaration = z.infer<typeof sandboxDataDeclaration>;
export const sandboxDatabases = z
  .array(sandboxDataDeclaration)
  .max(16)
  .refine((items) => new Set(items.map((item) => item.name)).size === items.length, "Database names must be unique");
export interface SandboxBackupManifest {
  version: 1;
  reason: "scheduled" | "stop" | "manual";
  databases: Array<{ declaration: SandboxDataDeclaration; object: { name: string; bytes: number; sha256: string } }>;
  code?: Record<string, string>;
  mockData?: Record<string, unknown>;
}
export const sandboxWorkSettingsView = z.object({
  workspaceId: id,
  allowances: z.array(egressHostname),
  databases: sandboxDatabases,
  revision,
  policy: sandboxEgressPolicy,
  computeState: z.enum(["running", "stopped", "failed", "missing"]),
  stopPending: z.boolean(),
});
export const sandboxPolicyView = sandboxEgressPolicy.extend({
  revision,
  alwaysAllowed: z.object({ registries: z.array(z.string()), providers: z.array(z.string()) }),
});
export const sandboxBackupView = z.object({
  id,
  workspaceId: id,
  status: z.enum(["pending", "succeeded", "failed"]),
  databases: z.array(z.string()),
  checkpoints: z.record(z.string(), z.string()),
  // Sandbox backup sizes
  bytes: z.number().nonnegative().nullable().optional(),
  databaseSizes: z.record(z.string(), z.number().nonnegative()).optional(),
  error: z.string().nullable(),
  createdAt: timestamp,
  completedAt: timestamp.nullable(),
  restoredAt: timestamp.nullable(),
});
export const sandboxRestoreView = z.object({
  id,
  workspaceId: id,
  backupId: id.nullable(),
  status: z.enum(["pending", "running", "succeeded", "failed"]),
  report: z.record(z.string(), z.unknown()),
  error: z.string().nullable(),
  createdAt: timestamp,
  completedAt: timestamp.nullable(),
});
