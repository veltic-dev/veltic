import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCa } from "../agentd/egressca.mjs";
import { dockerDriver } from "./docker.ts";
import type { SandboxRef } from "./types.ts";

const mock = vi.hoisted(() => ({ command: vi.fn<(args: string[]) => Promise<{ stdout: string }>>() }));
vi.mock("node:child_process", async (original) => {
  const module = await original<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const execFile = Object.assign(vi.fn(), {
    [promisify.custom]: (_file: string, args: string[]) => mock.command(args),
  });
  return { ...module, execFile };
});
const name = "veltic-ws-123456789012";
const ref: SandboxRef = { driver: "docker", externalId: `${name}-egress`, url: "http://127.0.0.1:45000", headers: {} };
beforeEach(() => {
  mock.command.mockReset();
  mock.command.mockImplementation(async (args) => {
    if (args[0] === "run" || args[0] === "create")
      return { stdout: args.includes("VELTIC_EGRESS_MODE=proxy") ? "proxy-id" : "workspace-id" };
    if (args[0] === "port") return { stdout: "127.0.0.1:45000" };
    if (args[0] === "inspect" && args[2]?.includes("IPAddress")) return { stdout: "172.20.0.2" };
    if (args[0] === "inspect" && args[2]?.includes("Mounts")) return { stdout: name };
    if (args[0] === "inspect" && args[2]?.includes(".Name")) return { stdout: `/${name}-egress` };
    if (args[0] === "inspect" && args[2]?.includes("Labels")) return { stdout: `${name}-net` };
    return { stdout: "" };
  });
});
afterEach(() => vi.restoreAllMocks());

const ca = createCa();
it("isolates the workspace network from its separately credentialed egress proxy", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ pem: ca.cert, intercepting: true }));
  const deadline = Date.now() + 60_000;
  const created = await dockerDriver("test-image").create(
    { workspaceId: "123456789012", accountId: "account", ownerUserId: "owner", expiresAt: deadline },
    "workspace-token",
  );
  expect(mock.command).toHaveBeenCalledWith(expect.arrayContaining(["network", "create", "--internal"]));
  expect(mock.command).toHaveBeenCalledWith(
    expect.arrayContaining([
      "com.docker.network.bridge.gateway_mode_ipv4=isolated",
      "com.docker.network.bridge.gateway_mode_ipv6=isolated",
    ]),
  );
  const proxy = mock.command.mock.calls
    .map(([args]) => args)
    .find((args) => args.includes("VELTIC_EGRESS_MODE=proxy"))!;
  const workspace = mock.command.mock.calls
    .map(([args]) => args)
    .find((args) => args.includes("VELTIC_EGRESS_MODE=workspace"))!;
  expect(proxy).toContain("net.ipv4.ip_forward=0");
  expect(proxy).toEqual(expect.arrayContaining(["--add-host", "host.docker.internal:host-gateway"]));
  expect(workspace).toEqual(expect.arrayContaining(["--add-host", "host.docker.internal:host-gateway"]));
  expect(proxy).toContain(`VELTIC_EGRESS_ADMIN_TOKEN=${created.headers["x-veltic-egress-token"]}`);
  expect(proxy).not.toContain("VELTIC_AGENTD_TOKEN=workspace-token");
  expect(workspace.some((value) => value.includes("VELTIC_EGRESS_ADMIN_TOKEN"))).toBe(false);
  expect(workspace).toContain("VELTIC_AGENTD_TOKEN=workspace-token");
  expect(workspace).toContain("VELTIC_EGRESS_PROXY_IP=172.20.0.2");
  expect(workspace).toContain("no-new-privileges");
  expect(workspace[workspace.indexOf("--memory") + 1]).toBe("6144m");
  expect(workspace).toContain(`VELTIC_SANDBOX_EXPIRES_AT=${deadline}`);
  expect(proxy).toContain(`VELTIC_SANDBOX_EXPIRES_AT=${deadline}`);
  expect(created.externalId).toBe(`${name}-egress`);
  /* The secrets broker: the proxy keeps its CA key; the workspace gets only the certificate. */
  expect(proxy).toContain("VELTIC_EGRESS_INTERCEPT=1");
  expect(fetch).toHaveBeenCalledWith(
    "http://127.0.0.1:45000/egress/ca",
    expect.objectContaining({ headers: { "x-veltic-egress-token": created.headers["x-veltic-egress-token"] } }),
  );
  expect(workspace).toContain(`VELTIC_EGRESS_CA_PEM=${ca.cert}`);
  expect(workspace.join(" ")).not.toContain("PRIVATE KEY");
  expect(proxy.join(" ")).not.toContain("PRIVATE KEY");
});

it("removes a half-created sandbox when its proxy refuses the CA request", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("Forbidden", { status: 403 }));
  await expect(
    dockerDriver("test-image").create({ workspaceId: "123456789012", accountId: "a", ownerUserId: "o" }, "token"),
  ).rejects.toThrow("refused its CA request (403)");
  expect(mock.command.mock.calls.some(([args]) => args.includes("VELTIC_EGRESS_MODE=workspace"))).toBe(false);
  expect(mock.command).toHaveBeenCalledWith(["rm", "-f", "proxy-id"]);
  expect(mock.command).toHaveBeenCalledWith(["network", "rm", `${name}-net`]);
});

it("does not turn Docker daemon failures into a missing sandbox", async () => {
  mock.command.mockRejectedValue(new Error("Cannot connect to Docker daemon"));
  await expect(dockerDriver().status(ref)).rejects.toThrow("Cannot connect to Docker daemon");
  mock.command.mockRejectedValue(new Error("No such object: workspace"));
  expect(await dockerDriver().status(ref)).toBe("missing");
});

it("propagates failed destruction and retains remaining resources for a retry", async () => {
  const initial = mock.command.getMockImplementation()!;
  mock.command.mockImplementation(async (args) => {
    if (args[0] === "rm") throw new Error("Docker removal failed");
    return initial(args);
  });
  await expect(dockerDriver().destroy(ref)).rejects.toThrow("Docker removal failed");
  expect(mock.command.mock.calls.some(([args]) => args[0] === "volume" && args[1] === "rm")).toBe(false);
});

it("can finish cleanup when the proxy vanished before the destroy retry", async () => {
  const initial = mock.command.getMockImplementation()!;
  mock.command.mockImplementation(async (args) => {
    if (args[0] === "inspect" && args.at(-1) === ref.externalId) throw new Error("No such object: proxy");
    if (args[0] === "rm" && args.at(-1) === ref.externalId) throw new Error("No such container: proxy");
    return initial(args);
  });
  await dockerDriver().destroy(ref);
  expect(mock.command).toHaveBeenCalledWith(["rm", "-f", name]);
  expect(mock.command).toHaveBeenCalledWith(["network", "rm", `${name}-net`]);
  expect(mock.command).toHaveBeenCalledWith(["volume", "rm", "-f", name]);
});

it("can restore after the workspace, proxy, volume and network have all been lost", async () => {
  mock.command.mockImplementation(async (args) => {
    if (args[0] === "inspect") throw new Error("No such object: workspace");
    if (args[0] === "rm") throw new Error("No such container: workspace");
    if (args[0] === "network") throw new Error(`Error response from daemon: network ${name}-net not found`);
    if (args[0] === "volume") throw new Error(`get ${name}: no such volume`);
    return { stdout: "" };
  });
  await dockerDriver().destroy(ref);
  expect(mock.command).toHaveBeenCalledWith(["volume", "rm", "-f", name]);
});

it("uses the configured sandbox memory without changing its egress proxy", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ pem: ca.cert }));
  await dockerDriver("test-image", { SANDBOX_MEMORY_MB: "8192" }).create(
    { workspaceId: "123456789012", accountId: "a", ownerUserId: "o" },
    "token",
  );
  const calls = mock.command.mock.calls.map(([args]) => args);
  const workspace = calls.find((args) => args.includes("VELTIC_EGRESS_MODE=workspace"))!;
  const proxy = calls.find((args) => args.includes("VELTIC_EGRESS_MODE=proxy"))!;
  expect(workspace[workspace.indexOf("--memory") + 1]).toBe("8192m");
  expect(proxy[proxy.indexOf("--memory") + 1]).toBe("192m");
  expect(() => dockerDriver("test-image", { SANDBOX_MEMORY_MB: "0" })).toThrow("positive integer");
});

it("runs published runner sandboxes without host mounts and applies bounded resources", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ pem: ca.cert }));
  const created = await dockerDriver("published-image", {
    SANDBOX_BAKED_AGENTD: "1",
    RUNNER_NETWORK: "instance-control",
    RUNNER_RUNTIME: "runsc",
    SANDBOX_MEMORY_MB: "2048",
    SANDBOX_CPUS: "1.5",
    SANDBOX_PIDS: "256",
  }).create({ workspaceId: "123456789012", accountId: "a", ownerUserId: "u" }, "scoped-token");
  const calls = mock.command.mock.calls.map(([args]) => args);
  const workspace = calls.find((args) => args.includes("VELTIC_EGRESS_MODE=workspace"))!;
  const proxy = calls.find((args) => args.includes("VELTIC_EGRESS_MODE=proxy"))!;
  expect(workspace).toEqual(
    expect.arrayContaining([
      "--cap-drop",
      "ALL",
      "no-new-privileges",
      "--pids-limit",
      "256",
      "--cpus",
      "1.5",
      "--memory",
      "2048m",
      "--runtime",
      "runsc",
    ]),
  );
  expect(workspace).not.toContain("--privileged");
  expect(workspace.filter((arg) => arg.includes(":/") && arg.includes("/opt/veltic"))).toEqual([]);
  expect(workspace[workspace.indexOf("-v") + 1]).toBe(`${name}:/workspace`);
  expect(proxy).not.toContain("-v");
  expect(proxy).not.toContain("-p");
  expect(proxy).toContain("instance-control");
  expect(created.url).toBe(`http://${name}-egress:8080`);
});

/* Seen on the 4 GB test server: a stopped workspace started workspace-first took 172.22.0.1, its
   proxy's address from creation, and every Git checkpoint and final backup failed to connect. */
it("starts the egress proxy before the workspace so the proxy keeps its address", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ size: 0 }));
  await dockerDriver("test-image").start(ref);
  const starts = mock.command.mock.calls.map(([args]) => args).filter((args) => args[0] === "start");
  expect(starts).toEqual([
    ["start", `${name}-egress`],
    ["start", name],
  ]);
});

it("replaces runner compute without removing the workspace volume during an image upgrade", async () => {
  await dockerDriver("new-image").destroy(ref, { retainVolume: true });
  expect(mock.command).toHaveBeenCalledWith(["rm", "-f", name]);
  expect(mock.command).toHaveBeenCalledWith(["network", "rm", `${name}-net`]);
  expect(mock.command.mock.calls.some(([args]) => args[0] === "volume")).toBe(false);
});

it("counts writable container bytes and volume bytes, then stops compute at its disk quota", async () => {
  const initial = mock.command.getMockImplementation()!;
  mock.command.mockImplementation(async (args) => {
    if (args.includes("--size")) return { stdout: "524288" };
    if (args[0] === "exec") return { stdout: "524288\t/workspace\n" };
    if (args[0] === "inspect" && args[2] === "{{.State.Status}}") return { stdout: "running" };
    return initial(args);
  });
  const driver = dockerDriver("test-image", { SANDBOX_DISK_MB: "1" });
  expect(await driver.enforceResources!(ref)).toContain("1 MiB disk limit");
  expect(await driver.resourceNotice!(ref)).toContain("Files are retained");
  expect(mock.command).toHaveBeenCalledWith(["stop", "-t", "1", name]);
  expect(mock.command).toHaveBeenCalledWith(["stop", "-t", "1", ref.externalId]);
  expect(mock.command.mock.calls.some(([args]) => args[0] === "volume")).toBe(false);
});

it("fails closed when a running workspace hides or stalls disk accounting", async () => {
  const initial = mock.command.getMockImplementation()!;
  mock.command.mockImplementation(async (args) => {
    if (args[0] === "inspect" && args[2] === "{{.State.Status}}") return { stdout: "running" };
    if (args.includes("--size")) throw new Error("Disk accounting failed");
    return initial(args);
  });
  expect(await dockerDriver().enforceResources!(ref)).toContain("disk quota could not be checked");
  expect(mock.command).toHaveBeenCalledWith(["stop", "-t", "1", name]);
  expect(() => dockerDriver("test-image", { SANDBOX_DISK_MB: "0" })).toThrow("positive integer");
});

it.each([false, true])(
  "fences legacy proxies and migrates their network without losing volumes (partly moved: %s)",
  async (partlyMoved) => {
    const initial = mock.command.getMockImplementation()!;
    mock.command.mockImplementation(async (args) => {
      if (args[0] === "ps")
        return { stdout: args.includes("network=legacy-control") || partlyMoved ? "legacy-proxy" : "" };
      if (args[0] === "inspect" && args[2] === "{{json .Config}}")
        return {
          stdout: JSON.stringify({
            Labels: { "veltic.workspace": "123456789012" },
            Env: ["VELTIC_EGRESS_ADMIN_TOKEN=fake-root-token"],
          }),
        };
      return initial(args);
    });
    const recovered = await dockerDriver("published", {
      SANDBOX_BAKED_AGENTD: "1",
      RUNNER_NETWORK: "instance-egress",
      RUNNER_LEGACY_NETWORK: "legacy-control",
    }).recover!();
    expect(recovered).toHaveLength(1);
    expect(recovered[0]?.ref.externalId).toBe("legacy-proxy");
    const calls = mock.command.mock.calls.map(([args]) => args);
    const stop = calls.findIndex((args) => args[0] === "stop" && args.at(-1) === name);
    const connect = calls.findIndex((args) => args[0] === "network" && args[1] === "connect");
    const disconnect = calls.findIndex((args) => args[0] === "network" && args[1] === "disconnect");
    expect(stop).toBeGreaterThan(-1);
    expect(disconnect).toBeGreaterThan(stop);
    expect(partlyMoved ? connect === -1 : connect > stop && disconnect > connect).toBe(true);
    expect(calls.some((args) => args[0] === "rm" || args[0] === "volume")).toBe(false);
    for (const command of calls.filter((args) => args[0] === "ps"))
      expect(command).toContain("label=veltic.runner-instance=a87a1912-286c-4eaf-9736-a447530da880");
  },
);
