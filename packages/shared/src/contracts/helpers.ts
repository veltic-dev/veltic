import { z } from "zod";

/* The operation registry's contracts. Each product operation is declared once; its
   implementation lives in the owning package, and the tRPC and /v1 adapters are generated
   from the pair. Mutations carry an idempotency key, and the ones that change versioned
   state carry the revision the caller last saw. */
export type Scope = "account" | "project" | "owner";

export interface OperationContract<I extends z.ZodObject = z.ZodObject, O extends z.ZodType = z.ZodType> {
  name: string;
  kind: "query" | "mutation";
  method: "GET" | "POST";
  path: string;
  summary: string;
  scope: Scope;
  input: I;
  output: O;
}

export const idempotencyKey = z.string().min(8).max(128);

export const query = <I extends z.ZodObject, O extends z.ZodType>(
  c: Omit<OperationContract<I, O>, "kind" | "method">,
) => ({ ...c, kind: "query", method: "GET" }) as const satisfies OperationContract<I, O>;

export const mutation = <I extends z.ZodObject<{ idempotencyKey: typeof idempotencyKey }>, O extends z.ZodType>(
  c: Omit<OperationContract<I, O>, "kind" | "method">,
) => ({ ...c, kind: "mutation", method: "POST" }) as const satisfies OperationContract<I, O>;
