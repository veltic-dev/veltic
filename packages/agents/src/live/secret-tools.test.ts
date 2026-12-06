import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Agentd } from "@veltic/sandbox";
import {
  requestSecretInput,
  requestSecretsInput,
  requestSecretsInputJsonSchema,
  secretQuestionData,
} from "@veltic/shared";
import { describe, expect, it, vi } from "vitest";
import { velticTools, type VelticToolHost } from "./pi-tools.ts";
import { runTool, toolsFor } from "./tools.ts";

const invoke = (definition: ToolDefinition, params: Record<string, unknown>) =>
  definition.execute("test", params, undefined, undefined, {} as Parameters<ToolDefinition["execute"]>[4]);

describe("request_secret tools", () => {
  it("validates pi requests and sends only metadata to the host", async () => {
    const requestSecret = vi.fn<NonNullable<VelticToolHost["requestSecret"]>>(async () => {});
    const tool = velticTools({ requestSecret } as unknown as VelticToolHost).find(
      (item) => item.name === "request_secret",
    )!;
    const request = { name: "GITHUB_TOKEN", why: "Read issue details", hosts: ["api.github.com"] };
    const value = "private-value-not-a-tool-argument";
    const result = await invoke(tool, { ...request, value });
    expect(requestSecret).toHaveBeenCalledExactlyOnceWith(request);
    expect(JSON.stringify(result)).not.toContain(value);
    await expect(invoke(tool, { name: "invalid-key", why: "Read" })).rejects.toThrow(
      /uppercase environment variable name/,
    );
    expect(requestSecret).toHaveBeenCalledTimes(1);
  });

  it("supports the minimal loop without contacting agentd and validates hosts", async () => {
    expect(toolsFor().map((tool) => tool.function.name)).toContain("request_secret");
    const request = { name: "BRAVE_API_KEY", why: "Search", hosts: ["api.search.brave.com"] };
    const effect = await runTool(
      {} as Agentd,
      {
        id: "secret-request",
        type: "function",
        function: {
          name: "request_secret",
          arguments: JSON.stringify(request),
        },
      },
      [],
    );
    expect(effect.ask).toMatchObject({ secret: request, options: [] });
    expect(secretQuestionData(request, "workspace", 12)).toMatchObject({
      kind: "secret",
      questionId: "workspace:12",
      secret: request,
      live: true,
    });
    expect(requestSecretInput.safeParse({ ...request, hosts: ["api.openai.com/path"] }).success).toBe(false);
    const bad = await runTool(
      {} as Agentd,
      {
        id: "secret-request",
        type: "function",
        function: {
          name: "request_secret",
          arguments: JSON.stringify({ name: "bad-key", why: "Search" }),
        },
      },
      [],
    );
    expect(bad.ask).toBeUndefined();
    expect(bad.result).toMatch(/^Error:/);
  });
});

describe("request_secrets tools", () => {
  const secrets = [
    {
      name: "STRIPE_SECRET_KEY",
      why: "Take payments",
      hosts: ["api.stripe.com"],
      foundIn: [{ path: ".env.example", line: 4 }],
    },
    {
      name: "NEXT_PUBLIC_MAP_KEY",
      why: "Show maps",
      optional: true,
      mode: "app" as const,
      reason: "Built into the browser app.",
      foundIn: [{ path: "src/map.ts", line: 2 }],
    },
  ];
  it("opens all pi keys together, strips values, and allows independent work afterward", async () => {
    const requestSecrets = vi.fn<NonNullable<VelticToolHost["requestSecrets"]>>(async () => {});
    const tool = velticTools({ requestSecrets } as unknown as VelticToolHost).find(
      (item) => item.name === "request_secrets",
    )!;
    const value = "plural-secret-value-must-not-be-forwarded";
    const result = await invoke(tool, { secrets: secrets.map((item) => ({ ...item, value })), value });
    expect(requestSecrets).toHaveBeenCalledExactlyOnceWith(secrets, undefined);
    expect(JSON.stringify(result)).not.toContain(value);
    expect(JSON.stringify(result)).toContain("Continue work");
    expect(JSON.stringify(result)).not.toContain("End your turn");
    await expect(invoke(tool, { secrets: [] })).rejects.toThrow(/Request keys or network access/);
  });

  it("preserves plural requests and browser visibility in the minimal loop", async () => {
    expect(toolsFor().map((tool) => tool.function.name)).toContain("request_secrets");
    const effect = await runTool(
      {} as Agentd,
      {
        id: "keys",
        type: "function",
        function: { name: "request_secrets", arguments: JSON.stringify({ secrets }) },
      },
      [],
    );
    expect(effect.ask).toEqual({ question: "Asked for 2 keys", options: [], secrets });
    expect(effect.result).toContain("Continue installing");
    expect(secretQuestionData(secrets, "workspace", 12)).toMatchObject({
      kind: "secret",
      questionId: "workspace:12",
      requestRevision: 12,
      secrets,
    });
  });

  const network = [
    {
      host: "public.api.bsky.app",
      why: "Load public Bluesky posts",
      foundIn: [{ path: "mockups/lib/discovery.mjs", line: 42 }],
    },
  ];

  it("preserves combined keys and network metadata through pi and the minimal loop", async () => {
    const requestSecrets = vi.fn<NonNullable<VelticToolHost["requestSecrets"]>>(async () => {});
    const tool = velticTools({ requestSecrets } as unknown as VelticToolHost).find(
      (item) => item.name === "request_secrets",
    )!;
    expect(tool.parameters).toMatchObject(requestSecretsInputJsonSchema);
    const value = "must-never-be-in-request-metadata";
    const input = { secrets, network: network.map((item) => ({ ...item, value })) };
    const result = await invoke(tool, input);
    expect(requestSecrets).toHaveBeenCalledExactlyOnceWith(secrets, network);
    expect(JSON.stringify(result)).not.toContain(value);
    const effect = await runTool(
      {} as Agentd,
      {
        id: "keys-and-network",
        type: "function",
        function: { name: "request_secrets", arguments: JSON.stringify(input) },
      },
      [],
    );
    expect(effect.ask).toMatchObject({ secrets, network, question: "Asked for 2 keys and network access" });
    expect(JSON.stringify(effect)).not.toContain(value);
    expect(secretQuestionData(secrets, "workspace", 12, network)).toMatchObject({ secrets, network });
  });

  it("supports network-only requests and rejects malformed destinations before showing a panel", async () => {
    const requestSecrets = vi.fn<NonNullable<VelticToolHost["requestSecrets"]>>(async () => {});
    const tool = velticTools({ requestSecrets } as unknown as VelticToolHost).find(
      (item) => item.name === "request_secrets",
    )!;
    await invoke(tool, { network });
    expect(requestSecrets).toHaveBeenCalledExactlyOnceWith([], network);
    expect(requestSecretsInput.parse({ network })).toEqual({ secrets: [], network });
    const effect = await runTool(
      {} as Agentd,
      {
        id: "network",
        type: "function",
        function: { name: "request_secrets", arguments: JSON.stringify({ network }) },
      },
      [],
    );
    expect(effect.ask).toMatchObject({ secrets: [], network, question: "Asked for network access" });
    for (const host of [
      "https://digg.com",
      "digg.com/path",
      "*.digg.com",
      "127.0.0.1",
      "localhost",
      "invalid_host.com",
    ]) {
      const input = { network: [{ ...network[0], host }] };
      expect(requestSecretsInput.safeParse(input).success, host).toBe(false);
      await expect(invoke(tool, input)).rejects.toThrow(/Use an exact DNS hostname/);
      const invalid = await runTool(
        {} as Agentd,
        {
          id: "bad-network",
          type: "function",
          function: { name: "request_secrets", arguments: JSON.stringify(input) },
        },
        [],
      );
      expect(invalid.ask, host).toBeUndefined();
      expect(invalid.result, host).toMatch(/^Error:/);
    }
    expect(requestSecrets).toHaveBeenCalledOnce();
  });
});
