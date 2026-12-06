import { z } from "zod";
import { id, revision } from "../domain/common.ts";
import { sentrySetup } from "../domain/sentry.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

export const sentryContracts = {
  getSentrySetup: query({
    name: "sentrySetup.get",
    path: "/projects/:projectId/sentry",
    summary: "Sentry webhook setup without the signing secret",
    scope: "project",
    input: z.object({ projectId: id }),
    output: sentrySetup,
  }),
  connectSentry: mutation({
    name: "sentrySetup.connect",
    path: "/projects/:projectId/sentry/connect",
    summary: "Connect Sentry using an encrypted webhook signing secret",
    scope: "project",
    input: z.object({
      projectId: id,
      clientSecret: z.string().trim().min(1).max(4096),
      expectedRevision: revision,
      idempotencyKey,
    }),
    output: sentrySetup,
  }),
  disconnectSentry: mutation({
    name: "sentrySetup.disconnect",
    path: "/projects/:projectId/sentry/disconnect",
    summary: "Disconnect Sentry and remove its signing secret",
    scope: "project",
    input: z.object({ projectId: id, expectedRevision: revision, idempotencyKey }),
    output: sentrySetup,
  }),
};
