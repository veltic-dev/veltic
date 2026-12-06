import { readFile } from "node:fs/promises";
import { release } from "node:os";
import { dockerDriver, pullRunnerImage, AGENTD_VERSION, INSTANCE_RUNNER_ID } from "@veltic/sandbox";
import { HOST_PROTOCOL } from "@veltic/shared";
import { WebSocket } from "ws";
import { runnerRuntime } from "./runtime.ts";

const origin = new URL(process.env.RUNNER_API_URL ?? "http://veltic:8787");
if (origin.username || origin.password) throw new Error("RUNNER_API_URL cannot contain credentials.");
if (!["https:", "http:"].includes(origin.protocol)) throw new Error("RUNNER_API_URL must be HTTP or HTTPS.");
if (origin.protocol === "http:" && !["veltic", "127.0.0.1", "localhost"].includes(origin.hostname))
  throw new Error("Remote runners require HTTPS.");
if (!process.env.SANDBOX_IMAGE) throw new Error("SANDBOX_IMAGE must name the published sandbox image.");
const dockerEnv = {
  ...process.env,
  SANDBOX_BAKED_AGENTD: "1",
  SANDBOX_MEMORY_MB: process.env.SANDBOX_MEMORY_MB ?? "2048",
};
const stateFile = process.env.RUNNER_STATE_FILE ?? "/runner-data/state.json";
let runtime = await runnerRuntime(dockerDriver(process.env.SANDBOX_IMAGE, dockerEnv), stateFile);
await runtime.stopAll();
let exiting = false;
let socket: WebSocket | undefined;
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    exiting = true;
    socket?.close();
    void runtime.stopAll().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
const image = await pullRunnerImage(process.env.SANDBOX_IMAGE);
const driver = dockerDriver(image, dockerEnv);
runtime = await runnerRuntime(driver, stateFile, image);
let resourceCheckRunning = false;
const resourceWatchdog = setInterval(() => {
  if (resourceCheckRunning) return;
  resourceCheckRunning = true;
  void runtime
    .checkResources()
    .catch(() => console.error("Runner disk quota check failed; inspect runner and Docker health."))
    .finally(() => {
      resourceCheckRunning = false;
    });
}, 10_000);
resourceWatchdog.unref();
// Only a restart picks up replacement enrollment after revocation or rotation.
const token = (await readFile(process.env.RUNNER_ENROLLMENT_FILE ?? "/enrollment/runner-enrollment", "utf8")).trim();
if (!/^vr_[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("Runner enrollment is revoked or unavailable.");
while (true) {
  if (exiting) break;
  try {
    const url = new URL("/hosts/connect", origin);
    url.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
    socket = new WebSocket(url, {
      headers: { authorization: `Bearer ${token}` },
      maxPayload: 1024 * 1024,
      handshakeTimeout: 10_000,
    });
    const session = runtime.connect(socket);
    socket.on("open", () =>
      session.send({
        type: "hello",
        protocol: HOST_PROTOCOL,
        hostId: INSTANCE_RUNNER_ID,
        name: "Instance runner",
        version: "0.1.0",
        os: "linux",
        arch: process.arch,
        osVersion: release(),
        paused: false,
        capabilities: {
          node: { version: process.version, path: process.execPath },
          git: null,
          xcode: null,
          simulators: [],
          android: null,
          clis: { claude: null, codex: null, grok: null },
          isolation: process.env.RUNNER_RUNTIME === "runsc" ? "gvisor" : "container",
          sandboxImageDigest: image.match(/sha256:[a-f0-9]{64}$/)?.[0],
          tools: { agentd: AGENTD_VERSION },
        },
        workspaces: runtime.workspaces(),
      }),
    );
    await new Promise<void>((resolve) => socket!.once("close", () => resolve()));
    await runtime.stopAll();
  } catch {
    console.error("Runner disconnected. Check enrollment, API reachability and Docker access.");
  }
  if (!exiting) await new Promise((resolve) => setTimeout(resolve, 5000));
}
