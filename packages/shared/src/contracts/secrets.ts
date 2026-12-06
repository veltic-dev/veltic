import { z } from "zod";
import { id, revision, timestamp } from "../domain/common.ts";
import { egressHostname } from "../domain/sandboxes.ts";
import {
  secretScope,
  secretName,
  secretMode,
  secretHosts,
  secretValue,
  secretMetadata,
  secretFileDelivery,
} from "../domain/secrets.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

const target = { scope: secretScope, projectId: id.optional() };
export const secretItem = z.object({
  name: secretName,
  value: secretValue.optional(),
  mode: secretMode,
  hosts: secretHosts,
  delivery: secretFileDelivery.nullable().optional(),
  expectedRevision: revision.optional(),
});
export const secretContracts = {
  listSecrets: query({
    name: "secrets.list",
    path: "/secrets",
    scope: "owner",
    summary: "List visible secret metadata with precedence",
    input: z.object({ projectId: id.optional(), workspaceId: id.optional() }),
    output: z.array(secretMetadata),
  }),
  secretDeviceSummary: query({
    name: "secrets.deviceSummary",
    path: "/secrets/device-summary",
    scope: "owner",
    summary: "Count effective secrets unavailable on connected devices",
    input: z.object({ projectId: id }),
    output: z.object({ unavailableOnDevices: z.number().int().nonnegative() }),
  }),
  setSecret: mutation({
    name: "secrets.set",
    path: "/secrets/set",
    scope: "owner",
    summary: "Set a write-only secret",
    input: z.object({ ...target, ...secretItem.shape, idempotencyKey }),
    output: secretMetadata,
  }),
  deleteSecret: mutation({
    name: "secrets.delete",
    path: "/secrets/:id/delete",
    scope: "owner",
    summary: "Delete a secret",
    input: z.object({ id, expectedRevision: revision, idempotencyKey }),
    output: secretMetadata,
  }),
  importSecretEnv: mutation({
    name: "secrets.importEnv",
    path: "/secrets/import-env",
    scope: "owner",
    summary: "Preview environment import without storing values",
    input: z.object({ ...target, text: z.string().max(1048576), idempotencyKey }),
    output: z.array(
      z.object({
        name: secretName,
        mode: secretMode,
        hosts: secretHosts,
        reason: z.string(),
        wouldOverride: z.boolean(),
        existingRevision: revision.nullable(),
      }),
    ),
  }),
  setManySecrets: mutation({
    name: "secrets.setMany",
    path: "/secrets/set-many",
    scope: "owner",
    summary: "Save a confirmed environment import atomically",
    input: z.object({ ...target, items: z.array(secretItem).min(1).max(200), idempotencyKey }),
    output: z.array(secretMetadata),
  }),
  secretUses: query({
    name: "secrets.uses",
    path: "/secrets/:id/uses",
    scope: "owner",
    summary: "Recent secret use counts by host and day",
    input: z.object({ id }),
    output: z.array(
      z.object({
        day: z.string(),
        host: z.string(),
        injected: z.number(),
        blocked: z.number(),
        lastUsedAt: timestamp.nullable().optional(),
      }),
    ),
  }),
  answerSecret: mutation({
    name: "secrets.answer",
    path: "/secrets/questions/answer",
    scope: "owner",
    summary: "Securely save requested keys and resume the agent",
    input: z.object({
      questionId: z.string().max(100),
      expectedRevision: revision,
      skip: z.boolean().optional(),
      scope: z.enum(["personal", "project"]).optional(),
      projectId: id.optional(),
      items: z.array(secretItem).min(1).max(200).optional(),
      network: z.array(egressHostname).max(100).optional(),
      networkExpectedRevision: revision.optional(),
      idempotencyKey,
    }),
    output: z.object({ questionId: z.string(), workspaceId: id, message: z.string() }),
  }),
};
