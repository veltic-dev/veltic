import { z } from "zod";
import { operatorMemory } from "../domain/capacity.ts";
import { revision } from "../domain/common.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

export const smtpUrl = z
  .string()
  .trim()
  .max(4096)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        ["smtp:", "smtps:"].includes(url.protocol) &&
        Boolean(url.hostname) &&
        !url.search &&
        !url.hash &&
        (!url.pathname || url.pathname === "/")
      );
    } catch {
      return false;
    }
  }, "Enter an smtp:// or smtps:// server URL without query options.");

export const instanceEmailInput = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("none") }),
  z.object({
    provider: z.literal("smtp"),
    from: z
      .string()
      .trim()
      .min(3)
      .max(320)
      .regex(/^[^\r\n]+@[^\r\n]+$/, "Enter a sender email address."),
    secret: smtpUrl.optional(),
  }),
  z.object({
    provider: z.literal("resend"),
    from: z
      .string()
      .trim()
      .min(3)
      .max(320)
      .regex(/^[^\r\n]+@[^\r\n]+$/, "Enter a sender email address."),
    secret: z.string().trim().min(1).max(4096).optional(),
  }),
]);

const emailSettings = z.object({
  provider: z.enum(["smtp", "resend"]).nullable(),
  from: z.string().nullable(),
  configured: z.boolean(),
  source: z.enum(["environment", "instance", "none"]),
});
const settings = z.object({ revision, passwordSignin: z.boolean(), email: emailSettings });
const runnerStatus = z.object({
  kind: z.literal("runner"),
  scope: z.literal("instance"),
  driver: z.literal("runner"),
  status: z.enum(["not_configured", "revoked", "connected", "offline"]),
  lastSeenAt: z.string().datetime().nullable(),
  isolation: z.enum(["none", "vm", "container", "gvisor"]).nullable(),
  sandboxImageDigest: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/)
    .nullable(),
  workspaceCount: z.number().int().nonnegative().nullable(),
});
const runnerInput = z.object({ expectedRevision: revision, idempotencyKey });
const runnerResult = z.object({ revision, runner: runnerStatus });

export const instanceContracts = {
  instanceAccess: query({
    name: "instance.access",
    path: "/instance/access",
    summary: "Instance operator access",
    scope: "account",
    input: z.object({}),
    output: z.object({ operator: z.boolean() }),
  }),
  instanceGet: query({
    name: "instance.get",
    path: "/instance",
    summary: "Instance status and settings",
    scope: "owner",
    input: z.object({}),
    output: z.object({
      version: z.string(),
      database: z.object({
        status: z.enum(["ready", "unavailable"]),
        migrations: z.enum(["current", "pending", "unavailable"]),
        applied: z.number().int().nullable(),
        expected: z.number().int().nullable(),
      }),
      configuration: z.array(
        z.object({ name: z.string(), source: z.enum(["explicit", "generated", "derived", "default"]) }),
      ),
      runner: runnerStatus,
      backup: z.object({ lastAt: z.string().nullable(), scope: z.literal("instance") }),
      settings,
    }),
  }),
  /* Separate from instance.get: the runner samples memory for about two seconds, and the rest
     of Organization → Instance must not wait for it. */
  instanceMemory: query({
    name: "instance.memory",
    path: "/instance/memory",
    summary: "Instance runner memory admission",
    scope: "owner",
    input: z.object({}),
    /* The runner's memory admission now, content-free; null when the runner is offline or slow. */
    output: z.object({ memory: operatorMemory.nullable() }),
  }),
  instanceUpdate: mutation({
    name: "instance.update",
    path: "/instance",
    summary: "Update instance sign-in and email",
    scope: "owner",
    input: z.object({
      expectedRevision: revision,
      idempotencyKey,
      passwordSignin: z.boolean().optional(),
      email: instanceEmailInput.optional(),
    }),
    output: settings,
  }),
  instanceRevokeRunner: mutation({
    name: "instance.revokeRunner",
    path: "/instance/runner/revoke",
    summary: "Revoke the current runner and prepare enrollment for restart",
    scope: "owner",
    input: runnerInput,
    output: runnerResult,
  }),
  instanceRotateEnrollment: mutation({
    name: "instance.rotateEnrollment",
    path: "/instance/runner/rotate-enrollment",
    summary: "Rotate instance runner enrollment",
    scope: "owner",
    input: runnerInput,
    output: runnerResult,
  }),
};
