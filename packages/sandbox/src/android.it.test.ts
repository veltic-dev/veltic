import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, rm, stat } from "node:fs/promises";
import http from "node:http";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Agentd } from "./agentd.ts";

/* Real emulator end to end, only with ANDROID_IT=1 on a host with the Android SDK, an
   x86_64 system image, Java and (on Linux) KVM. Drives a real agentd process whose
   workspace holds fixtures/android-sample. Gradle downloads its distribution and the
   Compose dependencies on the first build, so this needs the network and patience. */
const enabled = process.env.ANDROID_IT === "1";
const TOKEN = "android-integration-test-token";

const freePort = async () => {
  const server = http.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
};
const exists = (file: string) => stat(file).then(() => true, () => false);
const until = async <T,>(read: () => Promise<T>, ok: (value: T) => boolean, label: string, ms = 60_000) => {
  const deadline = Date.now() + ms;
  let last: T;
  do {
    last = await read();
    if (ok(last)) return last;
    await new Promise((r) => setTimeout(r, 2000));
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last).slice(0, 500)}`);
};

describe.runIf(enabled)("a real Android emulator through agentd", () => {
  let root: string;
  let daemon: ChildProcess;
  let agentd: Agentd;
  let port: number;
  const agentdDir = new URL("../agentd/", import.meta.url).pathname;

  const startDaemon = async () => {
    daemon = spawn(process.execPath, [path.join(agentdDir, "agentd.mjs")], {
      env: {
        ...process.env,
        VELTIC_HOST: "1",
        VELTIC_ROOT: root,
        VELTIC_AGENTD_DIR: agentdDir,
        VELTIC_AGENTD_PORT: String(port),
        VELTIC_AGENTD_HOST: "127.0.0.1",
        VELTIC_AGENTD_SOCKET: path.join(root, "agentd.sock"),
        VELTIC_AGENTD_TOKEN: TOKEN,
      },
      stdio: "ignore",
    });
    agentd = new Agentd({ driver: "local", externalId: "android-it", url: `http://127.0.0.1:${port}`, headers: {} }, TOKEN);
    await agentd.ready(30_000);
  };
  const stopDaemon = async () => {
    if (!daemon || daemon.exitCode !== null) return;
    const exited = once(daemon, "exit");
    daemon.kill("SIGTERM");
    await exited;
  };

  afterAll(async () => {
    await stopDaemon();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it(
    "boots its own AVD, builds and installs the sample, taps its button and screenshots it",
    { timeout: 20 * 60_000 },
    async () => {
      root = await mkdtemp(path.join(tmpdir(), "veltic-android-it-"));
      port = await freePort();
      await cp(new URL("../fixtures/android-sample/", import.meta.url).pathname, path.join(root, "sample"), {
        recursive: true,
      });
      await startDaemon();
      const health = await agentd.workspaceHealth();
      expect(health.android?.sdk, "the Android SDK is installed").toBeTruthy();
      expect(health.android?.systemImages.length).toBeGreaterThan(0);
      expect((await agentd.androidState()).available).toBe(true);
      expect(await agentd.androidDiscover()).toMatchObject([{ path: "sample", kind: "gradle", schemes: ["app"] }]);

      const timings: Record<string, number> = {};
      let started = Date.now();
      const booted = await agentd.emulator({ action: "boot", platform: "android" });
      timings.coldBootMs = Date.now() - started;
      const avdName = booted.device!.udid;
      expect(await exists(path.join(root, ".veltic/android/avd", `${avdName}.avd`))).toBe(true);
      expect(await exists(path.join(homedir(), ".android/avd", `${avdName}.ini`))).toBe(false);

      started = Date.now();
      const built = await agentd.androidBuild({ project: "sample", platform: "android" });
      timings.buildInstallMs = Date.now() - started;
      expect(built.status, built.summary).toBe("succeeded");
      expect(built.image?.mimeType).toBe("image/png");

      const describeUi = () =>
        agentd.emulator({ action: "describe", platform: "android" }).then((r) => r.tree ?? "");
      await until(describeUi, (tree) => tree.includes("Tap me"), "the sample button");
      await agentd.emulator({ action: "tap", platform: "android", label: "Tap me" });
      await until(describeUi, (tree) => tree.includes("Button tapped"), "the tapped text");

      const shot = await agentd.emulator({ action: "screenshot", platform: "android" });
      expect(shot.mimeType).toBe("image/png");
      expect(shot.screen!.width).toBeGreaterThan(0);
      expect(Buffer.from(shot.image!, "base64").length).toBeGreaterThan(1_000);

      /* A fresh agentd on the same workspace boots from the quick-boot snapshot. */
      await stopDaemon();
      await startDaemon();
      started = Date.now();
      await agentd.emulator({ action: "boot", platform: "android" });
      timings.warmBootMs = Date.now() - started;
      started = Date.now();
      const rebuilt = await agentd.androidBuild({ project: "sample", platform: "android" });
      timings.rebuildInstallMs = Date.now() - started;
      expect(rebuilt.status, rebuilt.summary).toBe("succeeded");

      console.warn(`android.it timings ${JSON.stringify(timings)}`);
      expect(timings.coldBootMs).toBeGreaterThan(0);
      expect(timings.warmBootMs).toBeGreaterThan(0);
    },
  );
});
