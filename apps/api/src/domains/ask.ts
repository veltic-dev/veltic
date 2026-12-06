import { contracts } from "@veltic/shared";
import { op } from "../op.ts";
import { asMutation, t } from "../procedures.ts";
import { askOnce } from "./ask/turn.ts";

// Existing HTTP, launcher and companion callers retain the same metered answer pipeline.
export const askOps = { ask: op(contracts.ask, askOnce) };
export const askRouter = t.router({ ask: asMutation(askOps.ask) });
