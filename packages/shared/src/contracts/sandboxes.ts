import { z } from "zod";
import { id, revision } from "../domain/common.ts";
import {
  egressHostname,
  sandboxBackupView,
  sandboxDatabases,
  sandboxEgressPolicy,
  sandboxPolicyView,
  sandboxRestoreView,
  sandboxWorkSettingsView,
} from "../domain/sandboxes.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

const ownerMutation = { workspaceId: id, expectedRevision: revision, idempotencyKey };
export const sandboxContracts = {
  sandboxSettings: query({
    name: "sandboxes.settings",
    path: "/workspaces/:workspaceId/sandbox/settings",
    scope: "owner",
    summary: "Your workspace's network allowances and backup declarations",
    input: z.object({ workspaceId: id }),
    output: sandboxWorkSettingsView,
  }),
  sandboxAllow: mutation({
    name: "sandboxes.allow",
    path: "/workspaces/:workspaceId/sandbox/allow",
    scope: "owner",
    summary: "Add or remove an exact hostname allowance for this workspace",
    input: z.object({ ...ownerMutation, hostname: egressHostname, allowed: z.boolean().optional() }),
    output: sandboxWorkSettingsView,
  }),
  sandboxDeclareData: mutation({
    name: "sandboxes.declareData",
    path: "/workspaces/:workspaceId/sandbox/databases",
    scope: "owner",
    summary: "Declare local app databases for backup and restore",
    input: z.object({ ...ownerMutation, databases: sandboxDatabases }),
    output: sandboxWorkSettingsView,
  }),
  sandboxPolicy: query({
    name: "sandboxes.policy",
    path: "/sandbox/policy",
    scope: "account",
    summary: "Organization sandbox network policy",
    input: z.object({}),
    output: sandboxPolicyView,
  }),
  sandboxSetPolicy: mutation({
    name: "sandboxes.setPolicy",
    path: "/sandbox/policy",
    scope: "account",
    summary: "Set organization sandbox network policy",
    input: z.object({ expectedRevision: revision, idempotencyKey, policy: sandboxEgressPolicy }),
    output: sandboxPolicyView,
  }),
  sandboxBackups: query({
    name: "sandboxes.backups",
    path: "/workspaces/:workspaceId/sandbox/backups",
    scope: "owner",
    summary: "Your workspace backup history",
    input: z.object({ workspaceId: id }),
    output: z.array(sandboxBackupView),
  }),
  sandboxBackup: mutation({
    name: "sandboxes.backup",
    path: "/workspaces/:workspaceId/sandbox/backups",
    scope: "owner",
    summary: "Queue a backup of declared app data and code",
    input: z.object(ownerMutation),
    output: sandboxBackupView,
  }),
  sandboxRestore: mutation({
    name: "sandboxes.restore",
    path: "/workspaces/:workspaceId/sandbox/restore",
    scope: "owner",
    summary: "Recreate compute from the last code checkpoint and app-data dump",
    input: z.object({ ...ownerMutation, backupId: id.optional() }),
    output: sandboxRestoreView,
  }),
  sandboxRestores: query({
    name: "sandboxes.restores",
    path: "/workspaces/:workspaceId/sandbox/restores",
    scope: "owner",
    summary: "Your workspace restore results and timestamps",
    input: z.object({ workspaceId: id }),
    output: z.array(sandboxRestoreView),
  }),
};
