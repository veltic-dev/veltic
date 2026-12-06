import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { AGENTD_VERSION, type SandboxDriver } from "@veltic/sandbox";
import { RunnerRefusal, runnerRuntime, type HostMemory } from "./runtime.ts";
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const roomy: HostMemory = () => ({ totalMb: 32_000, availableMb: 24_000 });
async function fixture(
  env: NodeJS.ProcessEnv = {},
  host: HostMemory = roomy,
  usage?: () => Promise<{ workspaces: Map<string, number>; servicesMb: number | null }>,
) {
  const dir = await mkdtemp(join(tmpdir(), "runner-test-"));
  dirs.push(dir);
  const driver: SandboxDriver = {
    name: "docker",
    create: vi.fn<SandboxDriver["create"]>(async () => ({
      driver: "docker",
      externalId: "box-egress",
      url: "http://box-egress:8080",
      headers: { "x-veltic-egress-token": "scope-proxy-token" },
    })),
    start: vi.fn<SandboxDriver["start"]>(async (ref) => ref),
    stop: vi.fn<SandboxDriver["stop"]>(async () => {}),
    destroy: vi.fn<SandboxDriver["destroy"]>(async () => {}),
    status: vi.fn<SandboxDriver["status"]>(async () => "running" as const),
    ...(usage ? { memoryUsage: usage } : {}),
  };
  const file = join(dir, "state.json");
  return { driver, file, runtime: await runnerRuntime(driver, file, undefined, env, host) };
}
const startParams = () => ({
  workspaceId: randomUUID(),
  token: "scoped-token",
  agentd: { version: AGENTD_VERSION, files: {} },
  sandbox: { accountId: randomUUID(), ownerUserId: "owner" },
});

it("serializes concurrent starts and refuses memory overcommit before Docker creates compute", async () => {
  const { runtime, driver } = await fixture({ RUNNER_MEMORY_MB: "1000", SANDBOX_RESERVE_MB: "600" });
  const start = () => runtime.request({ method: "workspace.start", params: startParams() });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const results = await Promise.allSettled([start(), start()]);
  expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
  // The refusal is safe to show the member, and the operator's log says which limit applied.
  const refusal = (results[1] as PromiseRejectedResult).reason as RunnerRefusal;
  expect(refusal).toBeInstanceOf(RunnerRefusal);
  expect(refusal.code).toBe("capacity");
  expect(refusal.message).not.toMatch(/\.$/);
  expect(warn).toHaveBeenCalledWith(expect.stringMatching(/capacity \(budget\).*budget 1000 MB.*Short by 200 MB/));
  warn.mockRestore();
  expect(driver.create).toHaveBeenCalledTimes(1);
  expect(runtime.workspaces()).toHaveLength(1);
});

it("stops at the runner workspace ceiling even when memory is available", async () => {
  const { runtime, driver } = await fixture({ RUNNER_MAX_WORKSPACES: "1" });
  await runtime.request({ method: "workspace.start", params: startParams() });
  await expect(runtime.request({ method: "workspace.start", params: startParams() })).rejects.toThrow(
    "maximum of 1 workspaces",
  );
  expect(driver.create).toHaveBeenCalledTimes(1);
});

/* The founder's 4 GB server (Hetzner CPX22, 2026-11-13): 3809 MB total, 1536 MB per workspace,
   one finished agent using 174 MB with its proxy, then 2306 MB available. The old rule reserved
   the whole 1536 + 192 MB limit and wanted that plus 512 MB free, so the second agent was refused. */
it("admits a second and third light workspace on a 4 GB server and refuses the fourth", async () => {
  let available = 2306 + 174;
  const used = new Map<string, number>();
  const { runtime } = await fixture(
    { SANDBOX_MEMORY_MB: "1536" },
    () => ({ totalMb: 3809, availableMb: available }),
    async () => ({ workspaces: new Map(used), servicesMb: 760 }),
  );
  const run = async (mb: number) => {
    const params = startParams();
    await runtime.request({ method: "workspace.start", params });
    used.set(params.workspaceId, mb);
    available -= mb;
  };
  await run(174);
  const memory = await runtime.memory();
  expect(memory).toMatchObject({ totalMb: 3809, reserveMb: 640, headroomMb: 512, budgetMb: 2856, limitMb: 1536 });
  expect(memory.servicesMb).toBe(760);
  await run(300);
  await run(250);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(runtime.request({ method: "workspace.start", params: startParams() })).rejects.toMatchObject({
    code: "capacity",
  });
  expect(warn).toHaveBeenCalledWith(expect.stringMatching(/3 of 10 running, 1920 MB committed/));
  warn.mockRestore();
  expect((await runtime.memory()).lastRefusal).toMatchObject({ reason: "memory", running: 3, needMb: 640 });
});

it("counts a workspace that grew past its reservation at what it uses", async () => {
  let available = 2480;
  const used = new Map<string, number>();
  const { runtime } = await fixture(
    { SANDBOX_MEMORY_MB: "1536" },
    () => ({ totalMb: 3809, availableMb: available }),
    async () => ({ workspaces: new Map(used), servicesMb: null }),
  );
  const params = startParams();
  await runtime.request({ method: "workspace.start", params });
  used.set(params.workspaceId, 1400);
  available -= 1400;
  await expect(runtime.request({ method: "workspace.start", params: startParams() })).rejects.toMatchObject({
    code: "capacity",
  });
});

it("keeps Veltic's headroom free even when the budget would allow another workspace", async () => {
  const { runtime } = await fixture({ SANDBOX_MEMORY_MB: "1536" }, () => ({ totalMb: 3809, availableMb: 1100 }));
  await expect(runtime.request({ method: "workspace.start", params: startParams() })).rejects.toMatchObject({
    code: "capacity",
  });
  expect((await runtime.memory()).lastRefusal).toMatchObject({ reason: "memory", running: 0, shortMb: 52 });
});

it("persists disk quota stop notices across runner restarts", async () => {
  const { runtime, driver, file } = await fixture();
  const workspaceId = randomUUID();
  await runtime.request({
    method: "workspace.start",
    params: {
      workspaceId,
      token: "scoped-token",
      agentd: { version: AGENTD_VERSION, files: {} },
      sandbox: { accountId: randomUUID(), ownerUserId: "owner" },
    },
  });
  const notice = "Workspace stopped at its 10240 MiB disk limit. Files are retained.";
  driver.enforceResources = async () => notice;
  await runtime.checkResources();
  expect(runtime.workspaces()[0]).toMatchObject({ state: "stopped", error: notice });
  expect((await runnerRuntime(driver, file)).workspaces()[0]).toMatchObject({ state: "stopped", error: notice });
  expect(driver.destroy).not.toHaveBeenCalled();
});
it("persists scoped container references and reuses them after a runner restart", async () => {
  const { runtime, driver, file } = await fixture();
  const workspaceId = randomUUID();
  const request = {
    method: "workspace.start" as const,
    params: {
      workspaceId,
      token: "per-workspace-token",
      agentd: { version: AGENTD_VERSION, files: {} },
      sandbox: { accountId: randomUUID(), ownerUserId: "owner" },
    },
  };
  expect(await runtime.request(request)).toMatchObject({
    workspaceId,
    state: "running",
    connectionHeaders: { "x-veltic-egress-token": "scope-proxy-token" },
  });
  const restarted = await runnerRuntime(driver, file);
  await restarted.request(request);
  expect(driver.create).toHaveBeenCalledTimes(1);
  expect(driver.start).toHaveBeenCalledTimes(1);
  await restarted.stopAll();
  expect(driver.stop).toHaveBeenCalledTimes(1);
  await restarted.request({ method: "workspace.destroy", params: { workspaceId } });
  expect((await runnerRuntime(driver, file)).workspaces()).toEqual([]);
});
it("rejects unscoped, stale-version and unknown workspace commands", async () => {
  const { runtime, driver } = await fixture();
  const workspaceId = randomUUID();
  const params = { workspaceId, token: "per-workspace-token", agentd: { version: AGENTD_VERSION, files: {} } };
  await expect(runtime.request({ method: "workspace.start", params })).rejects.toThrow("scope");
  await expect(
    runtime.request({
      method: "workspace.start",
      params: {
        ...params,
        agentd: { version: "old", files: {} },
        sandbox: { accountId: randomUUID(), ownerUserId: "owner" },
      },
    }),
  ).rejects.toThrow("versions differ");
  await expect(runtime.request({ method: "workspace.stop", params: { workspaceId } })).rejects.toThrow(
    "Unknown workspace",
  );
  expect(await runtime.request({ method: "workspace.status", params: { workspaceId } })).toBeNull();
  expect(driver.create).not.toHaveBeenCalled();
});
it("propagates Docker failures and never records a failed launch as running", async () => {
  const { runtime, driver } = await fixture();
  vi.mocked(driver.create).mockRejectedValue(new Error("Docker unavailable"));
  await expect(
    runtime.request({
      method: "workspace.start",
      params: {
        workspaceId: randomUUID(),
        token: "per-workspace-token",
        agentd: { version: AGENTD_VERSION, files: {} },
        sandbox: { accountId: randomUUID(), ownerUserId: "owner" },
      },
    }),
  ).rejects.toThrow("Docker unavailable");
  expect(runtime.workspaces()).toEqual([]);
});

it("replaces outdated containers while retaining workspace data on image updates", async () => {
  const { runtime, driver, file } = await fixture();
  const request = {
    method: "workspace.start" as const,
    params: {
      workspaceId: randomUUID(),
      token: "per-workspace-token",
      agentd: { version: AGENTD_VERSION, files: {} },
      sandbox: { accountId: randomUUID(), ownerUserId: "owner" },
    },
  };
  await runtime.request(request);
  const updated = await runnerRuntime(driver, file, "published:v-next");
  await updated.request(request);
  expect(driver.destroy).toHaveBeenCalledWith(expect.anything(), { retainVolume: true });
  expect(driver.create).toHaveBeenCalledTimes(2);
});

it("recovers and fences containers created before a crash could persist local state", async () => {
  const { driver, file } = await fixture();
  const workspaceId = randomUUID();
  driver.recover = async () => [
    { workspaceId, ref: { driver: "docker", externalId: "recovered-proxy", url: "http://proxy:8080", headers: {} } },
  ];
  const runtime = await runnerRuntime(driver, file);
  await runtime.stopAll();
  expect(driver.stop).toHaveBeenCalledWith(expect.objectContaining({ externalId: "recovered-proxy" }));
  expect(runtime.workspaces()).toEqual([expect.objectContaining({ workspaceId, state: "stopped" })]);
});
