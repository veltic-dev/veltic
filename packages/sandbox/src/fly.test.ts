import { afterEach, expect, it, vi } from "vitest";
import { flyDriver } from "./fly.ts";
import type { SandboxLifecycleLog, SandboxRef } from "./types.ts";

const driver = () =>
  flyDriver({ token: "provider-token", app: "test", region: "cdg", image: "test-image", memoryMb: 2048 });
const ref: SandboxRef = {
  driver: "fly",
  externalId: "machine",
  url: "https://test.fly.dev",
  headers: { "x-veltic-egress-token": "root-secret" },
};
afterEach(() => vi.restoreAllMocks());

it("provisions the root networking entrypoint and keeps its credential separate", async () => {
  let config: Record<string, unknown> | undefined;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.endsWith("/volumes")) return Response.json({ id: "volume" });
    if (path.endsWith("/machines")) {
      config = JSON.parse(String(init?.body)).config;
      return Response.json({ id: "machine" });
    }
    return Response.json({});
  });
  const created = await driver().create(
    {
      workspaceId: "workspace",
      accountId: "account",
      ownerUserId: "owner",
      expiresAt: Date.now() + 60_000,
      egress: { allowedHosts: ["api.stripe.com"], controlPlaneOrigins: ["https://veltic.test"] },
    },
    "workspace-token",
  );
  const env = config?.env as Record<string, string>;
  expect(config?.init).toEqual({ cmd: ["node", "/opt/veltic/egressinit.mjs"] });
  expect(env.VELTIC_AGENTD_TOKEN).toBe("workspace-token");
  expect(env.VELTIC_EGRESS_ADMIN_TOKEN).toBe(created.headers["x-veltic-egress-token"]);
  expect(env.VELTIC_EGRESS_ADMIN_TOKEN).not.toBe("workspace-token");
  expect(env.VELTIC_SANDBOX_EXPIRES_AT).toBeTruthy();
  expect(JSON.parse(env.VELTIC_EGRESS_POLICY!)).toEqual({
    allowedHosts: ["api.stripe.com"],
    controlPlaneOrigins: ["https://veltic.test"],
  });
});

it("treats 404 as missing and propagates provider and authentication failures", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("gone", { status: 404 }));
  expect(await driver().status(ref)).toBe("missing");
  fetch.mockResolvedValue(new Response("permission denied", { status: 401 }));
  await expect(driver().status(ref)).rejects.toThrow("401");
  fetch.mockRejectedValue(new Error("network unreachable"));
  await expect(driver().status(ref)).rejects.toThrow("network unreachable");
});

it("does not report stop success when the provider cannot confirm it", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
    String(url).includes("/wait?") ? new Response("wait failed", { status: 503 }) : Response.json({}),
  );
  await expect(driver().stop(ref)).rejects.toThrow("503");
});

it("retains a failed destroy so a durable job can retry it", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("provider unavailable", { status: 503 }));
  await expect(driver().destroy(ref)).rejects.toThrow("503");
  fetch.mockResolvedValue(new Response("gone", { status: 404 }));
  await expect(driver().destroy(ref)).resolves.toBeUndefined();
});

it("clears brokered secrets before Fly writes a suspended Machine's memory to storage", async () => {
  const calls: Array<{ path: string; body?: string }> = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    calls.push({ path: String(url), body: init?.body ? String(init.body) : undefined });
    return Response.json({ ok: true, intercepting: true });
  });
  await driver().suspend!(ref);
  expect(calls[0]).toEqual({ path: "https://test.fly.dev/egress/secrets", body: JSON.stringify({ secrets: [] }) });
  expect(calls.map((call) => call.path)).toContain("https://api.machines.dev/v1/apps/test/machines/machine/suspend");

  calls.length = 0;
  fetch.mockImplementation(async (url) => {
    calls.push({ path: String(url) });
    if (String(url).endsWith("/egress/secrets")) return new Response("unavailable", { status: 502 });
    return Response.json({});
  });
  await driver().suspend!(ref);
  expect(calls.map((call) => call.path)).toContain("https://api.machines.dev/v1/apps/test/machines/machine/stop");
  expect(calls.map((call) => call.path)).not.toContain(
    "https://api.machines.dev/v1/apps/test/machines/machine/suspend",
  );
});

it("ships the secrets broker's modules to the Machine", async () => {
  let config: Record<string, unknown> | undefined;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).endsWith("/machines")) config = JSON.parse(String(init?.body)).config;
    return Response.json({ id: "x" });
  });
  await driver().create({ workspaceId: "workspace", accountId: "account", ownerUserId: "owner" }, "workspace-token");
  const files = (config!.files as Array<{ guest_path: string }>).map((file) => file.guest_path);
  for (const name of ["egressca.mjs", "egresssecrets.mjs", "egressadmin.mjs", "egressproxy.mjs"])
    expect(files).toContain(`/opt/veltic/${name}`);
});

it("logs every lifecycle action with machine and workspace ids, without credentials", async () => {
  const events: Array<Parameters<SandboxLifecycleLog>[0]> = [];
  const logged = flyDriver({
    token: "provider-token",
    app: "test",
    region: "cdg",
    image: "test-image",
    memoryMb: 2048,
    log: (event) => events.push(event),
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).endsWith("/volumes")) return Response.json({ id: "volume" });
    if (String(url).endsWith("/machines")) return Response.json({ id: "machine" });
    if (String(url).endsWith("/machines/machine"))
      return Response.json({
        state: "suspended",
        config: { image: "test-image", metadata: { veltic_workspace: "workspace" } },
      });
    return Response.json({});
  });
  const created = await logged.create(
    { workspaceId: "workspace", ownerUserId: "owner", accountId: "account" },
    "workspace-token",
  );
  const started = await logged.start(created);
  await logged.suspend!(started);
  await logged.stop(started);
  await logged.destroy({ ...started, volumeId: null });
  expect(events.map((event) => event.action)).toEqual(["create", "start", "start", "suspend", "stop", "destroy"]);
  expect(
    events.every(
      (event) => event.driver === "fly" && event.machineId === "machine" && event.workspaceId === "workspace",
    ),
  ).toBe(true);
  for (const secret of ["provider-token", "workspace-token", created.headers["x-veltic-egress-token"]!])
    expect(JSON.stringify(events)).not.toContain(secret);
});

it("recovers workspace attribution from legacy Machine metadata and logs a failed stop", async () => {
  const log = vi.fn<SandboxLifecycleLog>();
  const logged = flyDriver({
    token: "provider-token",
    app: "test",
    region: "cdg",
    image: "test-image",
    memoryMb: 2048,
    log,
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
    String(url).endsWith("/machines/machine")
      ? Response.json({ config: { metadata: { veltic_workspace: "workspace" } } })
      : new Response("provider unavailable", { status: 503 }),
  );
  await expect(logged.stop(ref)).rejects.toThrow("503");
  expect(log).toHaveBeenCalledExactlyOnceWith({
    driver: "fly",
    action: "stop",
    machineId: "machine",
    workspaceId: "workspace",
  });
});
