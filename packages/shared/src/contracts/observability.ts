import { z } from "zod";
import { revision } from "../domain/common.ts";
import {
  observabilityHeaders,
  observabilityProtocol,
  observabilitySettings,
  observabilityTestResult,
} from "../domain/observability.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

const change = { expectedRevision: revision, idempotencyKey };
export const observabilityContracts = {
  observabilityGet: query({
    name: "observability.get",
    path: "/organization/observability",
    summary: "Organization telemetry settings and export status, without header values",
    scope: "account",
    input: z.object({}),
    output: observabilitySettings,
  }),
  observabilityUpdate: mutation({
    name: "observability.update",
    path: "/organization/observability/update",
    summary: "Enable organization Desk telemetry export",
    scope: "account",
    input: z.object({
      ...change,
      endpoint: z.url().max(2048),
      protocol: observabilityProtocol.default("http/json"),
      headers: observabilityHeaders.default([]),
      captureContent: z.boolean().default(false),
    }),
    output: observabilitySettings,
  }),
  observabilityDisable: mutation({
    name: "observability.disable",
    path: "/organization/observability/disable",
    summary: "Disable organization telemetry export and remove saved header values",
    scope: "account",
    input: z.object(change),
    output: observabilitySettings,
  }),
  observabilityTest: mutation({
    name: "observability.test",
    path: "/organization/observability/test",
    summary: "Send one test trace using the saved organization export settings",
    scope: "account",
    input: z.object(change),
    output: observabilityTestResult,
  }),
};
