import { askInput, askReply } from "../domain/ask.ts";
import { idempotencyKey, mutation } from "./helpers.ts";

export const askContracts = {
  ask: mutation({
    name: "ask.ask",
    path: "/ask",
    summary: "Ask Veltic about your projects, agents and tasks; actions come back as plans to approve",
    scope: "account",
    input: askInput.extend({ idempotencyKey }),
    output: askReply,
  }),
};
