import { describe, expect, it } from "vitest";
import { friendlyModelError } from "./model-error.ts";

describe("conversation model errors", () => {
  it("extracts the cause from provider JSON without displaying the envelope", () => {
    expect(
      friendlyModelError(
        'Veltic: the model call failed (403 {"type":"error","error":{"type":"permission_error","message":"This model is unavailable"}}).',
      ),
    ).toBe("The model provider refused the request: This model is unavailable.");
    expect(friendlyModelError('model call failed (401 {"error":{"message":"Invalid API key."}})')).toBe(
      "The model provider refused the request: Invalid API key.",
    );
  });
  it("explains transport and provider outages separately", () => {
    expect(friendlyModelError("model call failed (fetch failed: ECONNREFUSED)")).toBe(
      "Couldn't reach the model provider; nothing was charged.",
    );
    expect(friendlyModelError("model call failed (503 Service Unavailable)")).toBe(
      "The model provider is temporarily unavailable. Try again shortly.",
    );
    expect(friendlyModelError("model call failed (429 too many requests)")).toContain("usage limit");
  });
  it("passes the gateway's spending-limit sentence through instead of calling it a provider refusal", () => {
    const sentence =
      "Stopped at limit. $0.0175 is left, but the next model call needs $0.0193 set aside before it is sent. Veltic sets aside the most a call could cost and charges only what it uses.";
    expect(
      friendlyModelError(
        `model call failed (402 ${JSON.stringify({ type: "error", error: { type: "permission_error", message: sentence } })})`,
      ),
    ).toBe(sentence);
  });
  it("keeps ordinary conversation events unchanged", () => {
    expect(friendlyModelError("The app preview is ready.")).toBeNull();
    expect(friendlyModelError("App data backup failed: no disk.")).toBeNull();
  });
});
