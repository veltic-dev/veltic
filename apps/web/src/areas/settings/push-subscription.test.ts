import { describe, expect, it, vi } from "vitest";
import { browserSubscription, pushKeyBytes, samePushKey } from "./push-subscription.ts";

const saved = { endpoint: "https://push.example.test/device", keys: { p256dh: "public-key", auth: "auth-key" } };
const subscription = (key: number[], json = saved) => ({
  options: { applicationServerKey: new Uint8Array(key).buffer },
  unsubscribe: vi.fn<() => Promise<boolean>>(async () => true),
  toJSON: () => json,
});
describe("browser push registration", () => {
  it("decodes URL-safe VAPID keys and compares full key lengths", () => {
    expect([...pushKeyBytes("-_8")]).toEqual([251, 255]);
    expect(samePushKey(new Uint8Array([1]).buffer, new Uint8Array([1, 2]))).toBe(false);
  });
  it("reuses an existing matching subscription", async () => {
    const before = subscription([1, 2]);
    const manager = {
      getSubscription: vi.fn<() => Promise<unknown>>(async () => before),
      subscribe: vi.fn<PushManager["subscribe"]>(),
    };
    expect(await browserSubscription(manager as unknown as PushManager, new Uint8Array([1, 2]))).toEqual(saved);
    expect(manager.subscribe).not.toHaveBeenCalled();
    expect(before.unsubscribe).not.toHaveBeenCalled();
  });
  it("replaces a subscription when the instance VAPID identity changes", async () => {
    const before = subscription([1, 2]);
    const after = subscription([3, 4]);
    const manager = {
      getSubscription: vi.fn<() => Promise<unknown>>(async () => before),
      subscribe: vi.fn<PushManager["subscribe"]>(async () => after as unknown as PushSubscription),
    };
    expect(await browserSubscription(manager as unknown as PushManager, new Uint8Array([3, 4]))).toEqual(saved);
    expect(before.unsubscribe).toHaveBeenCalledOnce();
    expect(manager.subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: new Uint8Array([3, 4]),
    });
  });
  it("rejects an incomplete browser response before persisting anything", async () => {
    const manager = {
      getSubscription: vi.fn<() => Promise<unknown>>(async () => ({
        ...subscription([1]),
        toJSON: () => ({ endpoint: saved.endpoint }),
      })),
    };
    await expect(browserSubscription(manager as unknown as PushManager, new Uint8Array([1]))).rejects.toThrow(
      "Subscription unavailable.",
    );
  });
});
