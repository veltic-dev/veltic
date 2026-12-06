import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
function worker() {
  const listeners: Record<string, (event: unknown) => void> = {};
  const self = {
    location: { origin: "https://app.veltic.dev" },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      listeners[type] = fn;
    },
    clients: { matchAll: vi.fn<() => Promise<unknown[]>>(), openWindow: vi.fn<(url: string) => Promise<unknown>>() },
  };
  const context = { self, URL, Response, Request };
  runInNewContext(source, context);
  return {
    ...context,
    listeners,
    strategy: (path: string, method = "GET") =>
      runInNewContext(
        `cacheStrategy(new URL(${JSON.stringify(path)}, self.location.origin), ${JSON.stringify(method)})`,
        context,
      ),
    cacheable: (response: Response) => runInNewContext("cacheable(response)", { ...context, response }),
  };
}
describe("worker cache boundaries", () => {
  it.each([
    "api/auth/get-session",
    "v1/me",
    "trpc/account.me",
    "ask/chat",
    "mcp",
    "hosts/connect",
    "health/ready",
    "git/private",
    "preview-app/w",
  ])("never caches /%s", (path) => expect(worker().strategy(`/${path}`)).toBe("network"));
  it("caches only same-origin GET assets and refreshes fonts and icons", () => {
    const sw = worker();
    expect(sw.strategy("/assets/index-B1234567.js")).toBe("cache");
    expect(sw.strategy("/assets/index-B1234567.js", "POST")).toBe("network");
    expect(sw.strategy("https://other.test/assets/index-B1234567.js")).toBe("network");
    expect(sw.strategy("/icons/icon-192.png")).toBe("refresh");
    expect(sw.strategy("/favicon.svg")).toBe("refresh");
    expect(sw.strategy("/fonts/geist.woff2")).toBe("refresh");
    expect(sw.cacheable(new Response("secret", { headers: { "cache-control": "private, no-store" } }))).toBe(false);
    expect(sw.cacheable(new Response("asset"))).toBe(true);
  });
});
it("navigates and focuses an existing window, falling back when it closes", async () => {
  const sw = worker();
  const window = {
    url: "https://app.veltic.dev/",
    navigate: vi.fn<(url: string) => Promise<unknown>>(),
    focus: vi.fn<() => Promise<void>>(),
  };
  window.navigate.mockResolvedValue(window);
  sw.self.clients.matchAll.mockResolvedValue([window]);
  let waiting: Promise<void> | undefined;
  const event = {
    notification: { close: vi.fn<() => void>(), data: { url: "/agents/w" } },
    waitUntil: (promise: Promise<void>) => {
      waiting = promise;
    },
  };
  sw.listeners.notificationclick!(event);
  await waiting;
  expect(window.navigate).toHaveBeenCalledWith("https://app.veltic.dev/agents/w");
  expect(window.focus).toHaveBeenCalledOnce();
  expect(sw.self.clients.openWindow).not.toHaveBeenCalled();
  window.navigate.mockResolvedValue(null);
  sw.listeners.notificationclick!(event);
  await waiting;
  expect(sw.self.clients.openWindow).toHaveBeenCalledWith("https://app.veltic.dev/agents/w");
});
