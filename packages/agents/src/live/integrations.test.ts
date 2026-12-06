import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIS } from "./cli/specs.ts";
import {
  IntegrationBrokerLease,
  integrationTools,
  type IntegrationBrokerFactory,
  type LiveIntegrationBroker,
  type LiveIntegrationServer,
} from "./integrations.ts";

const server: LiveIntegrationServer = {
  provider: "linear",
  name: "Linear (via Veltic)",
  url: "https://control.test/integrations/mcp/linear",
  token: "vmcp_run_only",
};
const invoke = (tool: ToolDefinition, params: Record<string, unknown> = {}) =>
  tool.execute("test", params, undefined, undefined, {} as Parameters<ToolDefinition["execute"]>[4]);
const reply = (result: Record<string, unknown>) => Response.json({ jsonrpc: "2.0", id: 1, result });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("per-run integration broker lease", () => {
  it("keeps mock mode and an unconfigured harness disconnected", async () => {
    const factory = vi.fn<IntegrationBrokerFactory>(async () => ({
      servers: [server],
      revoke: vi.fn<() => Promise<void>>(),
    }));
    expect(await new IntegrationBrokerLease(factory, "workspace").open({ MODEL_MODE: "mock" })).toEqual([]);
    expect(await new IntegrationBrokerLease(undefined, "workspace").open({ MODEL_MODE: "live" })).toEqual([]);
    expect(factory).not.toHaveBeenCalled();
  });

  it("issues only for the exact workspace and revokes once on close", async () => {
    const revoke = vi.fn<() => Promise<void>>(async () => undefined);
    const factory = vi.fn<IntegrationBrokerFactory>(async () => ({ servers: [server], revoke }));
    const lease = new IntegrationBrokerLease(factory, "private-workspace");
    expect(await lease.open({ MODEL_MODE: "live" })).toEqual([server]);
    expect(factory).toHaveBeenCalledExactlyOnceWith("private-workspace");
    await lease.close();
    await lease.close();
    expect(revoke).toHaveBeenCalledOnce();
    expect(await lease.open({ MODEL_MODE: "live" })).toEqual([]);
  });

  it("revokes tokens issued while the agent is being stopped", async () => {
    let issue!: (broker: LiveIntegrationBroker) => void;
    const revoke = vi.fn<() => Promise<void>>(async () => undefined);
    const lease = new IntegrationBrokerLease(
      () =>
        new Promise<LiveIntegrationBroker>((resolve) => {
          issue = resolve;
        }),
      "private-workspace",
    );
    const opened = lease.open({ MODEL_MODE: "live" });
    await lease.close();
    issue({ servers: [server], revoke });
    expect(await opened).toEqual([]);
    expect(revoke).toHaveBeenCalledOnce();
  });

  it("offers no tools when the owner has no linked provider", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const lease = new IntegrationBrokerLease(async () => null, "private-workspace");
    expect(await integrationTools(await lease.open({ MODEL_MODE: "live" }), () => "build")).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("integration MCP configuration", () => {
  it("adds owner-scoped HTTP entries beside the existing Veltic server", () => {
    const files = CLIS.claude.setup("notes", undefined, [server]);
    const config = JSON.parse(files[".claude/mcp.json"]!);
    expect(config.mcpServers.veltic.command).toBe("node");
    expect(config.mcpServers.linear_via_veltic).toEqual({
      type: "http",
      url: server.url,
      headers: { Authorization: `Bearer ${server.token}` },
    });
    for (const cli of [CLIS.codex, CLIS.grok]) {
      const cliConfig = Object.values(cli.setup("notes", undefined, [server])).find((value) =>
        value.includes("mcp_servers"),
      )!;
      expect(cliConfig).toContain('[mcp_servers."linear_via_veltic"]');
      expect(cliConfig).toContain(
        `[mcp_servers."linear_via_veltic".${cli.id === "codex" ? "http_headers" : "headers"}]`,
      );
      expect(cliConfig).toContain(`url = ${JSON.stringify(server.url)}`);
      expect(cliConfig).toContain(`Authorization = ${JSON.stringify(`Bearer ${server.token}`)}`);
    }
  });

  it("quotes URL and token values without making executable commands or TOML sections", () => {
    const unusual = { ...server, url: 'https://control.test/"\\path\n[fake]', token: 'vmcp_"\\\n[fake]' };
    for (const cli of [CLIS.codex, CLIS.grok]) {
      const config = Object.values(cli.setup("notes", undefined, [unusual])).find((value) =>
        value.includes("mcp_servers"),
      )!;
      const value = (name: string) =>
        JSON.parse(
          config
            .split("\n")
            .find((line) => line.startsWith(`${name} = `))!
            .slice(name.length + 3),
        );
      expect(value("url")).toBe(unusual.url);
      expect(value("Authorization")).toBe(`Bearer ${unusual.token}`);
      expect(config.split("\n")).not.toContain("[fake]");
    }
    const config = JSON.parse(CLIS.claude.setup("notes", undefined, [unusual])[".claude/mcp.json"]!);
    expect(config.mcpServers.linear_via_veltic.url).toBe(unusual.url);
    expect(config.mcpServers.veltic.args).toEqual(["/opt/veltic/mcp.mjs"]);
    expect(JSON.stringify(CLIS.claude.setup("notes"))).not.toContain(server.token);
  });
});

describe("pi integration tools", () => {
  it("uses the host-side broker URL for Pi while CLI configuration retains the sandbox URL", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply({ tools: [] }));
    vi.stubGlobal("fetch", fetcher);
    const local = { ...server, controlPlaneUrl: "http://127.0.0.1:9395/integrations/mcp/linear" };
    await integrationTools([local], () => "build");
    expect(fetcher).toHaveBeenCalledWith(local.controlPlaneUrl, expect.any(Object));
    const config = JSON.parse(CLIS.claude.setup("notes", undefined, [local])[".claude/mcp.json"]!);
    expect(config.mcpServers.linear_via_veltic.url).toBe(server.url);
    expect(JSON.stringify(config)).not.toContain(local.controlPlaneUrl);
  });

  it("discovers and calls the broker while keeping bearer tokens out of model tools", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        reply({
          tools: [{ name: "list_issues", description: "List Linear issues", annotations: { readOnlyHint: true } }],
        }),
      )
      .mockResolvedValueOnce(reply({ content: [{ type: "text", text: "ENG-1042" }] }));
    vi.stubGlobal("fetch", fetcher);
    const tools = await integrationTools([server], () => "discuss");
    expect(tools[0]).toMatchObject({
      name: "integration_linear_list_issues",
      label: "Linear (via Veltic): list_issues",
    });
    expect(JSON.stringify(tools)).not.toContain(server.token);
    expect(JSON.stringify(tools)).not.toContain(server.url);
    expect(await invoke(tools[0]!)).toMatchObject({ content: [{ type: "text", text: "ENG-1042" }] });
    expect(fetcher).toHaveBeenLastCalledWith(
      server.url,
      expect.objectContaining({
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
          authorization: `Bearer ${server.token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_issues", arguments: {} },
        }),
      }),
    );
  });

  it("refuses unclassified provider tools outside Build mode", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply({ tools: [{ name: "update_issue" }] }));
    vi.stubGlobal("fetch", fetcher);
    let mode: "plan" | "discuss" | "build" = "plan";
    const [tool] = await integrationTools([server], () => mode);
    await expect(invoke(tool!)).rejects.toThrow("Switch to Build mode");
    mode = "discuss";
    await expect(invoke(tool!)).rejects.toThrow("Switch to Build mode");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("reports revoked access and protocol errors without echoing broker credentials", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ tools: [{ name: "list_issues" }] }))
      .mockResolvedValueOnce(new Response(server.token, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ error: { message: server.token } }));
    vi.stubGlobal("fetch", fetcher);
    const [tool] = await integrationTools([server], () => "build");
    await expect(invoke(tool!)).rejects.toThrow("Linear (via Veltic) is unavailable (401).");
    await expect(invoke(tool!)).rejects.toThrow("Linear (via Veltic) could not complete this tool call.");
  });
});
