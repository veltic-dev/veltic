import { describe, expect, it } from "vitest";
import { classifyKnownHost } from "./known-hosts.ts";

describe("known sandbox hosts", () => {
  it("labels optional Wrangler network calls without changing network policy", () => {
    expect(classifyKnownHost("SPARROW.CLOUDFLARE.COM.")).toEqual({
      label: "Wrangler telemetry", category: "telemetry", safeToKeepBlocked: true,
    });
    expect(classifyKnownHost("workers.cloudflare.com")).toEqual({
      label: "Wrangler update check", category: "update check", safeToKeepBlocked: true,
    });
    expect(classifyKnownHost("registry.npmjs.org")).toMatchObject({ category: "package registry", safeToKeepBlocked: false });
    expect(classifyKnownHost("api.openai.com")).toMatchObject({ category: "model provider", safeToKeepBlocked: false });
  });
  it("requires an exact host and leaves unknown hosts unclassified", () => {
    for (const host of ["sparrow.cloudflare.com.attacker.test", "unknown.test", "https://sparrow.cloudflare.com", "constructor"])
      expect(classifyKnownHost(host)).toBeNull();
  });
});
