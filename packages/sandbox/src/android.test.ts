import { spawn, type ChildProcess } from "node:child_process";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error agentd ships dependency-free JavaScript to hosts
import { createAndroid, escapeInputText, findElement, isBootCompleted } from "../agentd/android.mjs";
// @ts-expect-error agentd ships dependency-free JavaScript to hosts
import { parseAdbDevices, parseApplicationId, parseAvdList, parseBounds } from "../agentd/android.mjs";
// @ts-expect-error agentd ships dependency-free JavaScript to hosts
import { parseGradleModules, parseMainActivity, parseUiHierarchy, parseWmSize } from "../agentd/android.mjs";
// @ts-expect-error agentd ships dependency-free JavaScript to hosts
import { isAppFocused, pngDimensions, sortSystemImages } from "../agentd/android.mjs";

const UI_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="dev.veltic.sample" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,0][1080,2400]"><node index="0" text="Hello from Veltic" resource-id="" class="android.widget.TextView" package="dev.veltic.sample" content-desc="" clickable="false" enabled="true" bounds="[340,1100][740,1160]" /><node index="1" text="" resource-id="" class="android.view.View" package="dev.veltic.sample" content-desc="" clickable="true" enabled="true" bounds="[440,1200][640,1300]"><node index="0" text="Tap me" resource-id="dev.veltic.sample:id/tap_button" class="android.widget.TextView" package="dev.veltic.sample" content-desc="" clickable="false" enabled="true" bounds="[480,1230][600,1270]" /></node></node></hierarchy>`;

describe("Android output parsers", () => {
  it("parses adb devices, AVD lists and boot state", () => {
    expect(parseAdbDevices("List of devices attached\nemulator-5554\tdevice\nemulator-5556\toffline\n\n")).toEqual([
      { serial: "emulator-5554", state: "device" },
      { serial: "emulator-5556", state: "offline" },
    ]);
    expect(parseAdbDevices("List of devices attached\n* daemon started successfully\n")).toEqual([]);
    expect(parseAvdList("veltic_abc123\nINFO | something\nPixel_9\n")).toEqual(["veltic_abc123", "Pixel_9"]);
    expect(isBootCompleted("1\n")).toBe(true);
    expect(isBootCompleted("")).toBe(false);
    expect(isBootCompleted("0")).toBe(false);
  });
  it("detects the launched app in the window focus lines", () => {
    const focused =
      "  mCurrentFocus=Window{15526c6 u0 dev.veltic.sample/dev.veltic.sample.MainActivity}\n  mFocusedApp=ActivityRecord{88767790 u0 dev.veltic.sample/.MainActivity t10}\n";
    const launcher =
      "  mCurrentFocus=Window{9f31a2 u0 com.google.android.apps.nexuslauncher/com.google.android.apps.nexuslauncher.NexusLauncherActivity}\n";
    expect(isAppFocused(focused, "dev.veltic.sample")).toBe(true);
    expect(isAppFocused(launcher, "dev.veltic.sample")).toBe(false);
    expect(isAppFocused(focused, "")).toBe(false);
    expect(isAppFocused("", "dev.veltic.sample")).toBe(false);
  });
  it("parses the uiautomator tree into the simulator element shape", () => {
    const tree = parseUiHierarchy(UI_XML);
    const greeting = findElement(tree, { label: "Hello from Veltic" });
    expect(greeting).toMatchObject({ type: "android.widget.TextView", frame: { x: 340, y: 1100, width: 400, height: 60 } });
    const button = findElement(tree, { label: "Tap me" });
    expect(button).toMatchObject({ id: "dev.veltic.sample:id/tap_button", value: "Tap me" });
    expect(findElement(tree, { id: "tap_button" })).toBe(button);
    expect(findElement(tree, { id: "dev.veltic.sample:id/tap_button" })).toBe(button);
    expect(findElement(tree, { label: "Missing" })).toBeNull();
    expect(parseBounds("[10,20][110,220]")).toEqual({ x: 10, y: 20, width: 100, height: 200 });
    expect(parseBounds("junk")).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });
  it("parses screen size, launcher activity, ids and modules", () => {
    expect(parseWmSize("Physical size: 1080x2400\n")).toEqual({ width: 1080, height: 2400 });
    expect(parseWmSize("Physical size: 1080x2400\nOverride size: 720x1600\n")).toEqual({ width: 720, height: 1600 });
    expect(
      parseMainActivity("priority=0 preferredOrder=0 match=0x108000 isDefault=true\ndev.veltic.sample/.MainActivity\n"),
    ).toBe("dev.veltic.sample/.MainActivity");
    expect(parseMainActivity("No activity found")).toBeNull();
    expect(parseApplicationId(`android { defaultConfig { applicationId = "dev.veltic.sample" } }`)).toBe(
      "dev.veltic.sample",
    );
    expect(parseApplicationId(`android { namespace = "dev.veltic.ns" }`)).toBe("dev.veltic.ns");
    expect(parseApplicationId("nothing here")).toBeNull();
    expect(parseGradleModules(`include(":app", ":feature:home")\ninclude(":core")`)).toEqual([
      "app",
      "feature:home",
      "core",
    ]);
    expect(parseGradleModules(`include ':app'`)).toEqual(["app"]);
  });
  it("escapes input text and reads PNG sizes", () => {
    expect(escapeInputText("hello world")).toBe("hello%sworld");
    expect(escapeInputText("a&b;c")).toBe("a\\&b\\;c");
    expect(escapeInputText("100% sure")).toBe("100\\%%ssure");
    const png = Buffer.alloc(24);
    png.write("\x89PNG\r\n\x1a\n", 0, "latin1");
    png.writeUInt32BE(1080, 16);
    png.writeUInt32BE(2400, 20);
    expect(pngDimensions(png)).toEqual({ width: 1080, height: 2400 });
    expect(pngDimensions(Buffer.from("not png"))).toBeNull();
  });
  it("orders system images by API, host ABI, then Google APIs", () => {
    const images = [
      "system-images;android-34;google_apis;x86_64",
      "system-images;android-36;default;x86_64",
      "system-images;android-36;google_apis;arm64-v8a",
      "system-images;android-36;google_apis;x86_64",
    ];
    expect(sortSystemImages(images, "x64")[0]).toBe("system-images;android-36;google_apis;x86_64");
    expect(sortSystemImages(images, "arm64")[0]).toBe("system-images;android-36;google_apis;arm64-v8a");
  });
});

const fake = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.FAKE_ROOT;
const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify([name, ...args]) + '\\n');
const avdNameFile = path.join(root, 'avd-name');
const avdName = () => (fs.existsSync(avdNameFile) ? fs.readFileSync(avdNameFile, 'utf8').trim() : '');
if (name === 'java') {
  console.error('openjdk version "21.0.12.1" 2026-08-18 LTS');
} else if (name === 'avdmanager') {
  const avd = args[args.indexOf('--name') + 1];
  if (args[0] === 'create') {
    fs.mkdirSync(args[args.indexOf('--path') + 1], { recursive: true });
    fs.writeFileSync(avdNameFile, avd);
    console.log('Auto-selecting single ABI');
  } else if (args[0] === 'delete') {
    fs.rmSync(path.join(process.env.ANDROID_AVD_HOME ?? '', avd + '.avd'), { recursive: true, force: true });
  }
} else if (name === 'emulator') {
  if (args.includes('-list-avds')) {
    const home = process.env.ANDROID_AVD_HOME ?? '';
    const names = fs.existsSync(home) ? fs.readdirSync(home).filter((n) => n.endsWith('.avd')).map((n) => n.slice(0, -4)) : [];
    console.log(names.join('\\n'));
  } else {
    setInterval(() => {}, 1000);
  }
} else if (name === 'adb') {
  const rest = args[0] === '-s' ? args.slice(2) : args;
  const joined = rest.join(' ');
  if (rest[0] === 'devices') console.log('List of devices attached' + (avdName() ? '\\nemulator-5554\\tdevice' : ''));
  else if (rest[0] === 'install') console.log('Success');
  else if (rest[0] === 'exec-out' && rest[1] === 'screencap') {
    const png = Buffer.alloc(64);
    png.write('\\x89PNG\\r\\n\\x1a\\n', 0, 'latin1');
    png.writeUInt32BE(1080, 16);
    png.writeUInt32BE(2400, 20);
    process.stdout.write(png);
  } else if (rest[0] === 'exec-out' && rest[1] === 'cat') console.log(process.env.FAKE_UI_XML);
  else if (joined.includes('getprop sys.boot_completed')) console.log('1');
  else if (joined.includes('getprop ro.boot.qemu.avd_name')) console.log(avdName());
  else if (joined.includes('resolve-activity')) console.log('priority=0 isDefault=true\\ndev.veltic.sample/.MainActivity');
  else if (joined.includes('wm size')) console.log('Physical size: 1080x2400');
  else if (joined.includes('pidof')) console.log('4242');
  else if (joined.includes('uiautomator dump')) console.log('UI hierchary dumped to: /sdcard/window_dump.xml');
  else if (joined.includes('dumpsys window')) console.log('  mCurrentFocus=Window{1 u0 dev.veltic.sample/dev.veltic.sample.MainActivity}');
}
`;

describe("Android tooling with executable fakes", () => {
  let root: string;
  let children: ChildProcess[];
  let android: ReturnType<typeof createAndroid>;
  let env: NodeJS.ProcessEnv;
  let processMap: Map<string, { pid?: number; status: string }>;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "veltic android "));
    const sdk = path.join(root, "sdk");
    const jdk = path.join(root, "jdk");
    await mkdir(path.join(sdk, "platform-tools"), { recursive: true });
    await mkdir(path.join(sdk, "emulator"), { recursive: true });
    await mkdir(path.join(sdk, "cmdline-tools/latest/bin"), { recursive: true });
    await mkdir(path.join(sdk, "system-images/android-36/google_apis/x86_64"), { recursive: true });
    await mkdir(path.join(jdk, "bin"), { recursive: true });
    await writeFile(path.join(sdk, "platform-tools/adb"), fake, { mode: 0o755 });
    await writeFile(path.join(sdk, "emulator/emulator"), fake, { mode: 0o755 });
    await writeFile(path.join(sdk, "cmdline-tools/latest/bin/avdmanager"), fake, { mode: 0o755 });
    await writeFile(path.join(jdk, "bin/java"), fake, { mode: 0o755 });
    await mkdir(path.join(root, "sample/app"), { recursive: true });
    await writeFile(
      path.join(root, "sample/gradlew"),
      "#!/bin/bash\nmkdir -p app/build/outputs/apk/debug\nprintf APK > app/build/outputs/apk/debug/app-debug.apk\necho BUILD SUCCESSFUL\n",
      { mode: 0o755 },
    );
    await writeFile(path.join(root, "sample/settings.gradle.kts"), `rootProject.name = "Sample"\ninclude(":app")\n`);
    await writeFile(
      path.join(root, "sample/app/build.gradle.kts"),
      `android { defaultConfig { applicationId = "dev.veltic.sample" } }\n`,
    );
    env = {
      ...process.env,
      FAKE_ROOT: root,
      FAKE_UI_XML: UI_XML,
      ANDROID_HOME: sdk,
      JAVA_HOME: jdk,
      HOME: root,
    };
    children = [];
    processMap = new Map();
    android = createAndroid({
      root,
      platform: "linux",
      env,
      startProcess: ({ name, command, env: extra }: { name: string; command: string; env?: Record<string, string> }) => {
        const child = spawn("bash", ["-c", command], { env: { ...env, ...extra }, stdio: "ignore" });
        children.push(child);
        const info = { status: "running", pid: child.pid };
        processMap.set(name, info);
        child.on("close", () => processMap.set(name, { status: "exited", pid: child.pid }));
        return info;
      },
      stopProcess: () => children.forEach((child) => child.kill("SIGTERM")),
      getProcess: (name: string) => processMap.get(name),
    });
  });
  afterEach(async () => {
    await android.close();
    for (const child of children) child.kill("SIGTERM");
    await rm(root, { recursive: true, force: true });
  });
  const calls = async () =>
    (await readFile(path.join(root, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);

  it("never creates or boots a device when reading its screen or UI tree", async () => {
    for (const action of ["screenshot", "describe"])
      await expect(android.emulator({ action })).rejects.toThrow("Boot it first");
    expect((await calls()).some((c) => c[0] === "avdmanager")).toBe(false);
    expect(children).toHaveLength(0);

    const device = await android.ensureDevice();
    expect(await android.emulator({ action: "screenshot", device: device.udid })).toMatchObject({
      device: { udid: device.udid },
      mimeType: "image/png",
    });
    await expect(android.emulator({ action: "screenshot", device: "other_avd" })).rejects.toThrow("belongs to this workspace");
  });

  it("reports the SDK, discovers the Gradle project and builds, installs and launches it", async () => {
    expect(await android.health()).toMatchObject({
      java: "21.0.12.1",
      systemImages: ["system-images;android-36;google_apis;x86_64"],
    });
    expect(await android.discover()).toEqual([{ path: "sample", kind: "gradle", schemes: ["app"], platform: "android" }]);
    const result = await android.build({}, "test-build-0001");
    expect(result.status, result.summary).toBe("succeeded");
    expect(result.image).toMatchObject({
      mimeType: "image/png",
      screen: { width: 1080, height: 2400 },
      viewport: { width: 1080, height: 2400 },
    });
    expect(result.device.platform).toBe("android");
    const commands = await calls();
    const create = commands.find((c) => c[0] === "avdmanager" && c[1] === "create")!;
    expect(create).toContain("system-images;android-36;google_apis;x86_64");
    expect(create[create.indexOf("--path") + 1]).toContain(`${root}/.veltic/android/avd/`);
    expect(commands.some((c) => c[0] === "adb" && c.includes("install") && c.includes("-r"))).toBe(true);
    expect(commands.some((c) => c.includes("am") && c.includes("start"))).toBe(true);
    expect(processMap.get("android-emulator")?.status).toBe("running");
    const second = await android.build({}, "test-build-0002");
    expect(second.status).toBe("succeeded");
    expect((await calls()).filter((c) => c[0] === "avdmanager" && c[1] === "create")).toHaveLength(1);
    expect((await android.state()).devices).toMatchObject([{ platform: "android", state: "Booted" }]);
  });

  it("taps by label through the UI tree, types, presses Back and refuses foreign devices", async () => {
    const device = await android.ensureDevice();
    const described = await android.emulator({ action: "describe" });
    expect(described.tree).toContain("Hello from Veltic");
    await android.emulator({ action: "tap", label: "Tap me" });
    /* The button view is [440,1200][640,1300]; its text is tapped via the label match at its center. */
    expect(await calls()).toContainEqual(["adb", "-s", "emulator-5554", "shell", "input", "tap", "540", "1250"]);
    await android.emulator({ action: "type", text: "hello world" });
    expect(await calls()).toContainEqual(["adb", "-s", "emulator-5554", "shell", "input", "text", "hello%sworld"]);
    await android.emulator({ action: "button", button: "back" });
    expect(await calls()).toContainEqual(["adb", "-s", "emulator-5554", "shell", "input", "keyevent", "4"]);
    await android.emulator({ action: "button", button: "home" });
    expect(await calls()).toContainEqual(["adb", "-s", "emulator-5554", "shell", "input", "keyevent", "3"]);
    await android.emulator({ action: "swipe", x: 100, y: 2000, toX: 100, toY: 500, duration: 0.5 });
    expect(await calls()).toContainEqual([
      "adb", "-s", "emulator-5554", "shell", "input", "swipe", "100", "2000", "100", "500", "500",
    ]);
    await expect(android.emulator({ action: "tap", device: "other_avd", x: 1, y: 2 })).rejects.toThrow(
      "does not belong",
    );
    expect(device.udid).toMatch(/^veltic_/);
  });

  it("deletes the workspace AVD on destroy and refuses hosts without the SDK", async () => {
    const device = await android.ensureDevice();
    const avdDir = path.join(root, ".veltic/android/avd", `${device.udid}.avd`);
    await access(avdDir);
    await android.destroy();
    await expect(access(avdDir)).rejects.toThrow("ENOENT");
    expect((await calls()).some((c) => c[0] === "avdmanager" && c[1] === "delete")).toBe(true);
    const bare = createAndroid({
      root,
      platform: "linux",
      env: { HOME: path.join(root, "nowhere"), PATH: "/usr/bin:/bin" },
    });
    expect(await bare.health()).toBeNull();
    await expect(bare.build({}, "no-sdk-build-01")).rejects.toThrow("Android SDK");
    await bare.close();
  });
});
