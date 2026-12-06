import { afterEach, describe, expect, it, vi } from "vitest";
import { chat, gatewayConfigured, withGatewayKey } from "./index.ts";
import { gatewayKey } from "./credentials.ts";
import { velticText } from "./tanstack.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("scoped internal model credentials", () => {
  it("keeps concurrent owner keys isolated and never writes them to process.env", async () => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("FIREWORKS_API_KEY", "");
    const received = new Map<string, string>();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
        const request = JSON.parse(String(init?.body));
        received.set(request.messages[0].content, (init!.headers as Record<string, string>).authorization!);
        return Response.json({
          choices: [{ message: { role: "assistant", content: "Done" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        });
      }),
    );
    expect(gatewayConfigured()).toBe(false);
    await Promise.all(
      ["first", "second"].map((owner) =>
        withGatewayKey(`private-${owner}`, async () => {
          await Promise.resolve();
          expect(gatewayConfigured()).toBe(true);
          await chat({ messages: [{ role: "user", content: owner }] });
        }),
      ),
    );
    expect(received.get("first")).toBe("Bearer private-first");
    expect(received.get("second")).toBe("Bearer private-second");
    expect(gatewayKey()).toBeUndefined();
    expect(process.env.FIREWORKS_API_KEY).toBe("");
  });

  it("restores the caller's credential after a failing nested scope", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "managed-key");
    await withGatewayKey("personal-key", async () => {
      await expect(
        withGatewayKey("other-key", async () => {
          throw new Error("failure");
        }),
      ).rejects.toThrow("failure");
      expect(gatewayKey()).toBe("personal-key");
      expect(withGatewayKey(undefined, () => gatewayKey())).toBe("managed-key");
    });
    expect(gatewayKey()).toBe("managed-key");
  });

  it("fails clearly in live mode when no model key exists", async () => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("FIREWORKS_API_KEY", "");
    expect(() => velticText({ label: "test", reserve: async () => ({ ok: true }), record: () => {} })).toThrow(
      "Fireworks key",
    );
    await expect(chat({ messages: [{ role: "user", content: "Hello" }] })).rejects.toThrow("Fireworks key");
  });
});
