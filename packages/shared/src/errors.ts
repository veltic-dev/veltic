/* Domain errors every adapter maps the same way. A resource the caller may not see is
   NOT_FOUND, never FORBIDDEN, so its existence isn't revealed. */
export const ERROR_CODES = {
  UNAUTHORIZED: 401,
  BAD_REQUEST: 400,
  NOT_FOUND: 404,
  STALE_REVISION: 412,
  IDEMPOTENCY_MISMATCH: 422,
  IN_PROGRESS: 409,
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

export class VelticError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "VelticError";
    this.code = code;
  }
}

export const notFound = (what: string) => new VelticError("NOT_FOUND", `${what} not found`);
export const staleRevision = (what: string) =>
  new VelticError("STALE_REVISION", `${what} changed since you loaded it. Refresh and try again.`);
export const isVelticError = (error: unknown): error is VelticError => error instanceof VelticError;
