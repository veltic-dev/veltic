import { ERROR_CODES, isVelticError } from "@veltic/shared";
import { TRPCError } from "@trpc/server";
import { ZodError } from "zod";

const TRPC_CODES = {
  UNAUTHORIZED: "UNAUTHORIZED",
  BAD_REQUEST: "BAD_REQUEST",
  NOT_FOUND: "NOT_FOUND",
  STALE_REVISION: "PRECONDITION_FAILED",
  IDEMPOTENCY_MISMATCH: "UNPROCESSABLE_CONTENT",
  IN_PROGRESS: "CONFLICT",
} as const;

export function toTRPCError(error: unknown): unknown {
  if (isVelticError(error))
    return new TRPCError({ code: TRPC_CODES[error.code], message: error.message, cause: error });
  if (error instanceof ZodError) return new TRPCError({ code: "BAD_REQUEST", message: "Invalid input", cause: error });
  return error;
}

/* The /v1 error body: one stable code clients can branch on. */
export function toHttpError(error: unknown) {
  if (isVelticError(error))
    return { status: ERROR_CODES[error.code], body: { error: { code: error.code, message: error.message } } };
  if (error instanceof ZodError)
    return { status: 400, body: { error: { code: "BAD_REQUEST", message: "Invalid input", issues: error.issues } } };
  return null;
}
