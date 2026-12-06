import { describe, expect, it } from "vitest";
import type { LiveState } from "@veltic/shared";
import { modelCallStatus } from "./model-status.ts";

const call: NonNullable<LiveState["modelCall"]> = {
  id: "call-1",
  startedAt: 1000,
  model: "DeepSeek V4.1 Flash",
  provider: "Fireworks",
  phase: "waiting",
};

describe("model call waiting text", () => {
  it("keeps the current action until the provider has taken more than ten seconds", () => {
    expect(modelCallStatus(undefined, 0)).toBeNull();
    expect(modelCallStatus(call, 11_000)).toBeNull();
    expect(modelCallStatus(call, 33_000)).toBe("Waiting for DeepSeek V4.1 Flash · 32 s");
    expect(modelCallStatus(call, 34_000)).toBe("Waiting for DeepSeek V4.1 Flash · 33 s");
  });

  it("names the slow provider after 45 seconds", () => {
    expect(modelCallStatus(call, 46_000)).toBe("Waiting for DeepSeek V4.1 Flash · 45 s · slow response from Fireworks");
  });

  it("makes retries and unavailability explicit", () => {
    expect(modelCallStatus({ ...call, phase: "retrying", attempt: 1 }, 3000)).toBe("Retrying the model call (1 of 1)");
    expect(modelCallStatus({ ...call, phase: "unavailable" }, 90_000)).toBe(
      "Waiting for DeepSeek V4.1 Flash · Fireworks is unavailable",
    );
    expect(modelCallStatus({ ...call, model: "GLM-5.3 Flash" }, 33_000)).toBe("Waiting for GLM-5.3 Flash · 32 s");
  });
});
