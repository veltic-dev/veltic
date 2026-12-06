import { expect, it } from "vitest";
import { inboundSummary, outboundSummary } from "../src/domains/integrations/event-summary.ts";

it("describes board events without exposing provider methods or delivery identifiers", () => {
  expect(inboundSummary("delegated")).toBe("Received a delegated issue");
  expect(inboundSummary("mentioned")).toBe("Received a mention");
  expect(outboundSummary("task-event:private-id:review", "LUM-26")).toBe("Linked review to LUM-26");
  expect(outboundSummary("plan:workspace-id:hash", "LUM-26")).toBe("Posted progress on LUM-26");
  expect(outboundSummary("task-event:private-id:status", "LUM-26")).toBe("Posted progress on LUM-26");
  expect(inboundSummary("unknownApiName")).toBe("Received an event");
  expect(outboundSummary("unknownApiName:private-id", null)).toBe("Posted an update");
  expect(outboundSummary("link:task-id", "LUM-26")).toBe("Linked the source issue to LUM-26");
  expect(outboundSummary("notify:event-id", "LUM-26")).toBe("Posted LUM-26 to the channel");
});
