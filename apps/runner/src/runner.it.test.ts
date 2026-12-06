import { afterAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTD_VERSION, agentdFor, dockerDriver, sandboxToken, type SandboxRef } from "@veltic/sandbox";
import { runnerRuntime } from "./runtime.ts";
const command = promisify(execFile);
/* Docker-only gate. Build images/sandbox/Dockerfile from the repository root first. */
describe.runIf(process.env.RUNNER_IT === "1")("runner with real Docker", () => {
  let dir: string, ref: SandboxRef | undefined;
  const workspaceId = randomUUID();
  const secret = "runner-integration-only";
  const driver = dockerDriver(process.env.SANDBOX_IMAGE ?? "veltic-sandbox:it", {
    ...process.env,
    SANDBOX_BAKED_AGENTD: "1",
    SANDBOX_MEMORY_MB: "2048",
    SANDBOX_PIDS: "256",
    SANDBOX_DISK_MB: "32",
  });
  afterAll(async () => {
    if (ref) await driver.destroy(ref);
    if (dir) await rm(dir, { recursive: true, force: true });
  }, 120_000);
  it(
    "enforces limits and external egress isolation and retains workspace files across restart",
    { timeout: 240_000 },
    async () => {
      dir = await mkdtemp(join(tmpdir(), "runner-docker-it-"));
      const runtime = await runnerRuntime(
        {
          ...driver,
          create: async (scope, token) => {
            ref = await driver.create(scope, token);
            return ref;
          },
          // A restarted container gets a new published port, so follow the latest ref.
          start: async (previous) => {
            ref = await driver.start(previous);
            return ref;
          },
        },
        join(dir, "state.json"),
      );
      const start = {
        method: "workspace.start" as const,
        params: {
          workspaceId,
          token: sandboxToken(workspaceId, secret),
          agentd: { version: AGENTD_VERSION, files: {} },
          sandbox: {
            accountId: randomUUID(),
            ownerUserId: "test-owner",
            egress: { allowedHosts: ["registry.npmjs.org"], controlPlaneOrigins: [] },
          },
        },
      };
      await runtime.request(start);
      const agentd = agentdFor(ref!, workspaceId, secret);
      await agentd.ready();
      const containers = JSON.parse(
        (await command("docker", ["inspect", `veltic-ws-${workspaceId.slice(-12)}`])).stdout,
      ) as Array<{
        HostConfig: { Privileged: boolean; Binds: string[]; PidsLimit: number; Memory: number; CapDrop: string[] };
        Mounts: Array<{ Type: string }>;
      }>;
      expect(containers[0]!.HostConfig).toMatchObject({
        Privileged: false,
        PidsLimit: 256,
        Memory: 2147483648,
        MemorySwap: 2147483648,
        CapDrop: ["ALL"],
      });
      expect(containers[0]!.Mounts.every((mount) => mount.Type === "volume")).toBe(true);
      expect((await agentd.exec("id -u; grep CapEff /proc/self/status")).stdout).toContain("0000000000000000");
      expect((await agentd.exec("curl --fail --max-time 20 https://registry.npmjs.org/-/ping")).code).toBe(0);
      const direct = await agentd.exec(
        `node -e 'const s=require("net").connect(443,"1.1.1.1");s.on("connect",()=>process.exit(4));s.on("error",()=>process.exit(0));setTimeout(()=>{s.destroy();process.exit(0)},1500)'`,
      );
      expect(direct.code).toBe(0);
      await agentd.writeFiles({ "retained.txt": "persistent workspace" });
      await runtime.request({ method: "workspace.stop", params: { workspaceId } });
      await runtime.request(start);
      const restarted = agentdFor(ref!, workspaceId, secret);
      await restarted.ready();
      expect((await restarted.exec("cat retained.txt")).stdout).toContain("persistent workspace");
      expect(
        (await restarted.exec("dd if=/dev/zero of=quota-fill.bin bs=1M count=33", { timeoutMs: 15_000 })).code,
      ).toBe(0);
      await expect
        .poll(
          async () => {
            await runtime.checkResources();
            return runtime.workspaces()[0];
          },
          { timeout: 20_000, interval: 1000 },
        )
        .toMatchObject({ state: "stopped", error: expect.stringContaining("disk limit") });
      expect(await driver.status(ref!)).toBe("stopped");
    },
  );
});
