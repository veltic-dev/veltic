import { z } from "zod";
import { revision } from "./common.ts";

export const observabilityProtocol = z.literal("http/json");
const reservedHeaders = new Set(["host", "content-length", "connection", "transfer-encoding", "upgrade"]);
export const observabilityHeader = z.object({
  name: z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(100)
    .regex(/^[!#$%&'*+.^_`|~0-9a-z-]+$/, "Enter a valid HTTP header name.")
    .refine((name) => !reservedHeaders.has(name), "This header is managed by the HTTP transport."),
  value: z
    .string()
    .max(16_384)
    .regex(/^[^\r\n\0]*$/, "Header values cannot contain line breaks.")
    .optional(),
});
export const observabilityHeaders = z
  .array(observabilityHeader)
  .max(32)
  .refine((headers) => new Set(headers.map((header) => header.name)).size === headers.length, {
    message: "Each header name must be unique.",
  });
export const observabilitySettings = z.object({
  enabled: z.boolean(),
  endpoint: z.string().nullable(),
  protocol: observabilityProtocol,
  headerNames: z.array(z.string()),
  captureContent: z.boolean(),
  revision,
  status: z.object({
    lastExportAt: z.iso.datetime().nullable(),
    spanCount: z.number().int().nonnegative(),
    lastError: z.string().nullable(),
  }),
});
export const observabilityTestResult = z.object({
  delivered: z.boolean(),
  durationMs: z.number().nonnegative(),
  error: z.string().nullable(),
});
export type ObservabilitySettings = z.infer<typeof observabilitySettings>;
export type ObservabilityTestResult = z.infer<typeof observabilityTestResult>;
