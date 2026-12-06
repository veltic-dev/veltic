import { afterEach, expect, it, vi } from "vitest";
import { chat, resetGatewayHealth } from "./index.ts";

afterEach(() => {
  resetGatewayHealth();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("retains provider cache reads for model telemetry", async () => {
  vi.stubEnv("FIREWORKS_API_KEY", "provider-fixture-key");
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        choices: [{ message: { role: "assistant", content: "Done" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 80 } },
      }),
    ),
  );
  const result = await chat({ messages: [{ role: "user", content: "fixture prompt" }] });
  expect(result.usage).toEqual({ prompt: 100, completion: 20, cacheRead: 80 });
});
