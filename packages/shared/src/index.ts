import type { OperationContract } from "./contracts/helpers.ts";
import type { z } from "zod";

export * from "./contracts/index.ts";
export * from "./domain/index.ts";
export * from "./catalog/index.ts";
export * from "./errors.ts";
// Companion binary file transport
export * from "./files.ts";
// Hosting
export * from "./preview-origin.ts";
// Private network diagnostics
export * from "./network-housekeeping.ts";
// Setup agent network labels.
export * from "./known-hosts.ts";
// Model call failures, in plain words for every client.
export * from "./model-error.ts";

/* Who is calling. Adapters derive it from the server session; it is never client input. */
export interface AuthContext {
  userId: string;
  accountId: string;
  /* Preview tickets bind browser access to the originating database session. */
  sessionId?: string;
}
export type ContractInput<C extends OperationContract> = z.infer<C["input"]>;
export type ContractOutput<C extends OperationContract> = z.infer<C["output"]>;

// Access tokens and MCP
export * from "./default-agent-choice.ts";
export * from "./contracts/mcp.ts";
