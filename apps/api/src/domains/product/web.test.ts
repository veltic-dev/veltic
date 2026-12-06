import { EventEmitter } from "node:events";
import https from "node:https";
import type { IncomingMessage, RequestOptions } from "node:http";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { publicFetch, readableText } from "./web.ts";

vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "93.184.216.34", family: 4 }],
}));
afterEach(() => vi.restoreAllMocks());

function respond(body: string) {
  vi.spyOn(https, "request").mockImplementation(((
    _url: string | URL,
    _options: RequestOptions,
    callback?: (response: IncomingMessage) => void,
  ) => {
    const request = Object.assign(new EventEmitter(), {
      setTimeout: vi.fn<() => void>(),
      destroy: (error: Error) => request.emit("error", error),
      end: () => {
        const response = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
        callback!(response as unknown as IncomingMessage);
        response.end(body);
      },
    });
    return request;
  }) as unknown as typeof https.request);
}

it("reads a complete modern changelog larger than 1 MB before extracting visible evidence", async () => {
  const text = "A published changelog entry with verifiable product details.";
  respond(`<script>${"x".repeat(1_600_000)}</script><main>${text}</main>`);
  const page = await publicFetch("https://example.com/changelog");
  expect(readableText(page.text)).toBe(text);
});

it("rejects oversized pages instead of accepting a truncated baseline", async () => {
  respond("x".repeat(4_000_001));
  await expect(publicFetch("https://example.com/changelog")).rejects.toThrow("size limit");
});
