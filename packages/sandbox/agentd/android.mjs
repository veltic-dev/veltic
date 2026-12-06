/* Android tooling belongs to one workspace, mirroring apple.mjs. The AVD lives under the
   workspace's own .veltic/android directory (ANDROID_AVD_HOME), never ~/.android, and its
   name is derived from the workspace path. Commands use argv, not interpolated shell input. */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { executable, shellQuote } from "./host.mjs";

const NEEDS_SDK =
  "Needs a host with the Android SDK, an emulator system image and Java 17 or later. Run this workspace on a device with the Android SDK through Veltic Host.";
const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
const digest = (value) => createHash("sha256").update(value).digest("hex").slice(0, 12);
const lines = (text) => text.split(/\r?\n/).filter(Boolean).slice(-120);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------- Pure parsers (unit tested with recorded fixtures) ---------- */

/* `adb devices` output, skipping the header and daemon chatter. */
export function parseAdbDevices(text) {
  return text
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("*"))
    .map((line) => {
      const [serial, state] = line.split(/\s+/);
      return { serial, state: state ?? "unknown" };
    })
    .filter((d) => d.serial);
}

/* `emulator -list-avds` output: one AVD name per line, INFO lines are not names. */
export function parseAvdList(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("INFO") && !line.startsWith("|"));
}

export const isBootCompleted = (text) => text.trim() === "1";

/* `dumpsys window` focus lines name the foreground app's window or activity:
   "mCurrentFocus=Window{... u0 dev.veltic.sample/dev.veltic.sample.MainActivity}". */
export function isAppFocused(text, bundleId) {
  if (!bundleId) return false;
  return text
    .split(/\r?\n/)
    .some((line) => /mCurrentFocus=|mFocusedApp=/.test(line) && line.includes(`${bundleId}/`));
}

/* uiautomator bounds: "[0,0][1080,2400]". */
export function parseBounds(text) {
  const match = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(text ?? "");
  if (!match) return { x: 0, y: 0, width: 0, height: 0 };
  const [, x1, y1, x2, y2] = match.map(Number);
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

const xmlUnescape = (value) =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/* A uiautomator dump into the element shape the simulator describe action returns:
   label/id/type/value/frame/enabled, plus Android's own class and clickable. */
export function parseUiHierarchy(xml) {
  const roots = [];
  const stack = [];
  const tagPattern = /<node\b([^>]*?)(\/?)>|<\/node>/g;
  for (const match of xml.matchAll(tagPattern)) {
    if (match[0] === "</node>") {
      stack.pop();
      continue;
    }
    const attrs = {};
    for (const attr of match[1].matchAll(/([\w-]+)="([^"]*)"/g)) attrs[attr[1]] = xmlUnescape(attr[2]);
    const text = attrs.text ?? "";
    const element = {
      type: attrs.class ?? "",
      class: attrs.class ?? "",
      id: attrs["resource-id"] ?? "",
      label: text || (attrs["content-desc"] ?? ""),
      value: text,
      ...(attrs["content-desc"] ? { contentDesc: attrs["content-desc"] } : {}),
      frame: parseBounds(attrs.bounds),
      enabled: attrs.enabled !== "false",
      clickable: attrs.clickable === "true",
      children: [],
    };
    const parent = stack.at(-1);
    if (parent) parent.children.push(element);
    else roots.push(element);
    if (match[2] !== "/") stack.push(element);
  }
  const trim = (el) => (el.children.length ? { ...el, children: el.children.map(trim) } : { ...el, children: undefined });
  return roots.map((el) => JSON.parse(JSON.stringify(trim(el))));
}

/* Finds an element by resource id (full or the part after ":id/") or by visible label. */
export function findElement(tree, { id, label } = {}) {
  const matches = (el) =>
    id
      ? el.id === id || el.id.endsWith(`:id/${id}`) || el.id.endsWith(`/${id}`)
      : label
        ? el.label === label || el.value === label || el.contentDesc === label
        : false;
  const visit = (el) => (matches(el) ? el : (el.children ?? []).map(visit).find(Boolean));
  return (Array.isArray(tree) ? tree : [tree]).map(visit).find(Boolean) ?? null;
}

/* `wm size` output: "Physical size: 1080x2400" (an override line wins when present). */
export function parseWmSize(text) {
  const override = /Override size:\s*(\d+)x(\d+)/.exec(text);
  const physical = /Physical size:\s*(\d+)x(\d+)/.exec(text);
  const found = override ?? physical;
  return found ? { width: Number(found[1]), height: Number(found[2]) } : null;
}

/* `cmd package resolve-activity --brief` prints "pkg/activity" on its last line. */
export function parseMainActivity(text) {
  const found = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);
  return found && /^[A-Za-z0-9._-]+\//.test(found) ? found : null;
}

/* applicationId (or namespace) from a module's build.gradle or build.gradle.kts. */
export function parseApplicationId(text) {
  const appId = /applicationId\s*=?\s*"([^"]+)"/.exec(text)?.[1];
  if (appId) return appId;
  const suffix = /applicationIdSuffix\s*=?\s*"([^"]+)"/.exec(text)?.[1] ?? "";
  const namespace = /namespace\s*=?\s*"([^"]+)"/.exec(text)?.[1];
  if (namespace) return `${namespace}${suffix && !suffix.startsWith(".") ? `.${suffix}` : suffix}`;
  return /applicationId\s*=?\s*'([^']+)'/.exec(text)?.[1] ?? null;
}

/* Module names from settings.gradle(.kts): include(":app", ":lib") or include ':app'. */
export function parseGradleModules(text) {
  const modules = [];
  for (const call of text.matchAll(/include\s*\(([^)]*)\)|include\s+([^\n]+)/g)) {
    for (const quoted of (call[1] ?? call[2] ?? "").matchAll(/["']:?([A-Za-z0-9_:.-]+)["']/g))
      modules.push(quoted[1].split(":").filter(Boolean).join(":"));
  }
  return [...new Set(modules)];
}

/* Text for `adb shell input text`: spaces travel as %s, shell metacharacters escaped. */
export function escapeInputText(text) {
  return String(text)
    .replace(/[&|;'"\\$`()<>*?~#]/g, (ch) => `\\${ch}`)
    .replaceAll("%", "\\%")
    .replaceAll(" ", "%s");
}

/* PNG dimensions from the IHDR chunk, so a screencap needs no image tool. */
export function pngDimensions(buffer) {
  if (buffer.length < 24 || buffer.subarray(1, 4).toString("latin1") !== "PNG") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/* System image package paths ("system-images;android-36;google_apis;x86_64")
   ordered best first: highest API, the host ABI, Google APIs before AOSP. */
export function sortSystemImages(images, arch = process.arch) {
  const wantAbi = arch === "arm64" ? "arm64-v8a" : "x86_64";
  const score = (image) => {
    const parts = image.split(";");
    return {
      api: Number(parts[1]?.replace("android-", "")) || 0,
      abi: parts[3] === wantAbi ? 1 : 0,
      google: parts[2] === "google_apis" ? 1 : 0,
    };
  };
  return [...images].sort((a, b) => {
    const x = score(a);
    const y = score(b);
    return y.api - x.api || y.abi - x.abi || y.google - x.google;
  });
}

const runtimeLabel = (image) => {
  const parts = (image ?? "").split(";");
  const api = parts[1]?.replace("android-", "");
  return api ? `Android API ${api} (${parts[2] ?? "default"}/${parts[3] ?? ""})` : "Android";
};

export function createAndroid({
  root,
  platform = process.platform,
  env = process.env,
  startProcess,
  stopProcess,
  getProcess,
}) {
  const dir = path.join(root, ".veltic/android");
  const avdHome = path.join(dir, "avd");
  const gradleHome = path.join(dir, "gradle");
  let activeBuild = null;
  let capabilities;
  let healthValue = null;
  let discovery;
  const children = new Set();
  let closed = false;
  let deviceQueue = Promise.resolve();
  const inside = (relative = ".") => {
    const full = path.resolve(root, relative);
    if (full !== root && !full.startsWith(`${root}/`)) fail("Path is outside the workspace");
    return full;
  };
  const load = async (name, fallback) =>
    parse(await readFile(path.join(dir, name), "utf8").catch(() => "")) ?? fallback;
  const save = async (name, value) => {
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, name);
    const temp = `${file}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(value));
    await rename(temp, file);
  };
  const sdkEnv = (found) => ({
    ...env,
    ...(found?.sdk ? { ANDROID_HOME: found.sdk, ANDROID_SDK_ROOT: found.sdk } : {}),
    ...(found?.javaHome ? { JAVA_HOME: found.javaHome } : {}),
    ANDROID_AVD_HOME: avdHome,
    ANDROID_USER_HOME: path.join(dir, "user-home"),
  });
  async function spawnCollected(bin, args, { cwd = root, timeout = 120_000, output, cleanup = false, binary = false, extraEnv = {}, stdin } = {}) {
    if (closed && !cleanup) return { code: -1, stdout: binary ? Buffer.alloc(0) : "", stderr: "The workspace stopped." };
    const resolved = path.isAbsolute(bin) ? bin : await executable(bin, env);
    if (!resolved) return { code: -1, stdout: binary ? Buffer.alloc(0) : "", stderr: `${bin} is not installed or on PATH.` };
    return new Promise((resolve) => {
      const child = spawn(resolved, args.map(String), {
        cwd,
        env: { ...sdkEnv(healthValue), ...extraEnv, VELTIC_AGENTD_TOKEN: "", CI: "1", GIT_TERMINAL_PROMPT: "0" },
        detached: true,
        stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
      if (stdin !== undefined) {
        child.stdin.on("error", () => undefined);
        child.stdin.end(stdin);
      }
      children.add(child);
      let stdout = binary ? [] : "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        if (binary) stdout.push(chunk);
        else {
          stdout = (stdout + chunk).slice(-200_000);
          output?.(String(chunk));
        }
      });
      child.stderr.on("data", (chunk) => {
        stderr = (stderr + chunk).slice(-200_000);
        if (!binary) output?.(String(chunk));
      });
      const timer = setTimeout(() => {
        stderr += "\nCommand timed out.";
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {}
        setTimeout(() => {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {}
        }, 3000).unref();
      }, timeout);
      child.on("error", (error) => {
        clearTimeout(timer);
        resolve({ code: -1, stdout: binary ? Buffer.concat(stdout) : stdout, stderr: error.message });
      });
      child.on("close", (code) => {
        children.delete(child);
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout: binary ? Buffer.concat(stdout) : stdout, stderr });
      });
    });
  }
  const command = (bin, args, options) => spawnCollected(bin, args, options);
  async function checked(bin, args, options) {
    const result = await command(bin, args, options);
    if (result.code !== 0)
      fail(`${path.basename(bin)} failed: ${result.stderr || result.stdout || `exit ${result.code}`}`.slice(0, 1600));
    return result.stdout;
  }
  const isFile = async (file) =>
    access(file, 1).then(
      () => true,
      () => false,
    );
  async function findSdk() {
    const home = env.HOME ?? "";
    const candidates = [
      env.ANDROID_HOME,
      env.ANDROID_SDK_ROOT,
      home && path.join(home, "Android/Sdk"),
      home && path.join(home, "Library/Android/sdk"),
      home && path.join(home, ".local/opt/android-sdk"),
      "/opt/android-sdk",
      "/usr/lib/android-sdk",
    ].filter(Boolean);
    for (const candidate of candidates)
      if (await isFile(path.join(candidate, "platform-tools/adb"))) return candidate;
    return null;
  }
  async function findJava() {
    const home = env.HOME ?? "";
    const homes = [
      env.JAVA_HOME,
      home && path.join(home, ".local/opt/jdk-21"),
      home && path.join(home, ".local/opt/jdk-17"),
      "/usr/lib/jvm/default",
      "/usr/lib/jvm/java-21-openjdk",
      "/usr/lib/jvm/java-17-openjdk",
    ].filter(Boolean);
    for (const candidate of homes) {
      const java = path.join(candidate, "bin/java");
      if (await isFile(java)) return { javaHome: candidate, java };
    }
    const onPath = await executable("java", env);
    return onPath ? { javaHome: null, java: onPath } : { javaHome: null, java: null };
  }
  async function listSystemImages(sdk) {
    const images = [];
    const base = path.join(sdk, "system-images");
    for (const api of await readdir(base).catch(() => []))
      for (const tag of await readdir(path.join(base, api)).catch(() => []))
        for (const abi of await readdir(path.join(base, api, tag)).catch(() => []))
          images.push(`system-images;${api};${tag};${abi}`);
    return sortSystemImages(images);
  }
  async function health() {
    if (platform !== "linux" && platform !== "darwin") return null;
    capabilities ??= (async () => {
      const sdk = await findSdk();
      if (!sdk) return null;
      const { javaHome, java } = await findJava();
      let javaVersion = null;
      if (java) {
        const result = await command(java, ["-version"], { timeout: 10_000 });
        javaVersion = /version "([^"]+)"/.exec(`${result.stdout}\n${result.stderr}`)?.[1] ?? null;
      }
      const kvm =
        platform === "linux"
          ? await access("/dev/kvm", 6).then(
              () => true,
              () => false,
            )
          : null;
      const value = {
        sdk,
        adb: path.join(sdk, "platform-tools/adb"),
        emulator: (await isFile(path.join(sdk, "emulator/emulator"))) ? path.join(sdk, "emulator/emulator") : null,
        avdmanager: (await isFile(path.join(sdk, "cmdline-tools/latest/bin/avdmanager")))
          ? path.join(sdk, "cmdline-tools/latest/bin/avdmanager")
          : null,
        java: javaVersion,
        javaHome,
        kvm,
        systemImages: await listSystemImages(sdk),
      };
      healthValue = value;
      return value;
    })();
    return capabilities;
  }
  const usable = (value) => !!(value?.sdk && value.emulator && value.java && value.systemImages.length);
  async function requireSdk() {
    const value = await health();
    if (!usable(value)) fail(NEEDS_SDK);
    return value;
  }
  const adb = async (value, args, options) => checked(value.adb, args, options);
  async function onlineSerials(value) {
    const listed = parseAdbDevices(await command(value.adb, ["devices"], { timeout: 15_000 }).then((r) => r.stdout));
    const owned = [];
    for (const device of listed.filter((d) => d.state === "device" && d.serial.startsWith("emulator-"))) {
      let name = await command(value.adb, ["-s", device.serial, "shell", "getprop", "ro.boot.qemu.avd_name"], {
        timeout: 10_000,
      })
        .then((r) => r.stdout.trim())
        .catch(() => "");
      if (!name)
        name = await command(value.adb, ["-s", device.serial, "emu", "avd", "name"], { timeout: 10_000 })
          .then((r) => r.stdout.split(/\r?\n/)[0]?.trim() ?? "")
          .catch(() => "");
      owned.push({ serial: device.serial, avd: name });
    }
    return owned;
  }
  async function devices() {
    const value = await health();
    const manifest = await load("devices.json", []);
    if (!value) return manifest.map((d) => ({ ...publicDevice(d), state: "Shutdown" }));
    const created = value.emulator
      ? parseAvdList(await command(value.emulator, ["-list-avds"], { timeout: 15_000 }).then((r) => r.stdout))
      : [];
    const online = await onlineSerials(value).catch(() => []);
    return manifest.flatMap((owned) => {
      if (!created.includes(owned.udid)) return [];
      const live = online.find((o) => o.avd === owned.udid);
      return [{ ...publicDevice(owned), state: live ? "Booted" : "Shutdown", ...(live ? { serial: live.serial } : {}) }];
    });
  }
  const publicDevice = (owned) => ({
    udid: owned.udid,
    name: owned.name,
    runtime: owned.runtime,
    state: owned.state ?? "Shutdown",
    platform: "android",
  });
  function ensureDevice(requested) {
    const ready = deviceQueue.then(() => prepareDevice(requested));
    deviceQueue = ready.catch(() => undefined);
    return ready;
  }
  async function freeConsolePort() {
    for (let port = 5554; port <= 5584; port += 2) {
      const free = await new Promise((resolve) => {
        const server = net.createServer();
        server.once("error", () => resolve(false));
        server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
      });
      if (free) return port;
    }
    fail("No free emulator console port was found.");
  }
  async function prepareDevice(requested) {
    const value = await requireSdk();
    const owned = await devices();
    if (requested && !owned.some((d) => d.udid === requested))
      fail("That emulator does not belong to this workspace.");
    let device = requested ? owned.find((d) => d.udid === requested) : owned[0];
    if (!device) {
      if (!value.avdmanager) fail("Install the Android SDK command line tools (avdmanager) to create an emulator.");
      const image = value.systemImages[0];
      const name = `veltic_${digest(root)}`;
      await mkdir(avdHome, { recursive: true });
      await checked(
        value.avdmanager,
        ["create", "avd", "--force", "--name", name, "--package", image, "--path", path.join(avdHome, `${name}.avd`)],
        /* avdmanager asks about a custom hardware profile and breaks on a closed stdin. */
        { timeout: 120_000, stdin: "no\n" },
      );
      device = { udid: name, name: "Veltic Android", runtime: runtimeLabel(image), state: "Shutdown", platform: "android", image };
      await save("devices.json", [...(await load("devices.json", [])), { udid: name, name: device.name, runtime: device.runtime, image }]);
    }
    if (device.state !== "Booted") {
      const port = await freeConsolePort();
      const serial = `emulator-${port}`;
      /* No -no-snapshot flags: the emulator's quick-boot snapshot makes the next boot fast. */
      const args = [
        value.emulator,
        "-avd", device.udid,
        "-port", String(port),
        "-no-window",
        "-no-audio",
        "-gpu", "swiftshader_indirect",
        "-no-boot-anim",
        "-no-metrics",
      ];
      startProcess({
        name: "android-emulator",
        command: args.map(shellQuote).join(" "),
        env: { ANDROID_AVD_HOME: avdHome, ANDROID_USER_HOME: path.join(dir, "user-home"), ANDROID_HOME: value.sdk },
      });
      await waitForBoot(value, serial);
      const manifest = await load("devices.json", []);
      await save("devices.json", manifest.map((d) => (d.udid === device.udid ? { ...d, serial, port } : d)));
      device = { ...device, serial };
    }
    return { ...device, state: "Booted" };
  }
  async function waitForBoot(value, serial) {
    await command(value.adb, ["-s", serial, "wait-for-device"], { timeout: 120_000 });
    const deadline = Date.now() + 300_000;
    while (Date.now() < deadline) {
      const result = await command(value.adb, ["-s", serial, "shell", "getprop", "sys.boot_completed"], { timeout: 15_000 });
      if (isBootCompleted(result.stdout)) return;
      if (getProcess && getProcess("android-emulator")?.status !== "running")
        fail("The Android emulator exited while booting. Read the android-emulator process output with app_logs.");
      await sleep(2000);
    }
    fail("The Android emulator did not finish booting in five minutes.");
  }
  async function serialFor(value, device) {
    if (device.serial) return device.serial;
    const online = await onlineSerials(value);
    const live = online.find((o) => o.avd === device.udid);
    if (!live) fail("That emulator is not running. Boot it first.");
    return live.serial;
  }
  async function discover({ cwd = "." } = {}) {
    await requireSdk();
    const found = [];
    async function gradleProject(folder) {
      const names = await readdir(folder).catch(() => []);
      if (!names.includes("gradlew")) return null;
      const settings = names.find((n) => n === "settings.gradle.kts" || n === "settings.gradle");
      const modules = settings
        ? parseGradleModules(await readFile(path.join(folder, settings), "utf8").catch(() => ""))
        : [];
      const appModules = [];
      for (const mod of modules.length ? modules : ["app", "."]) {
        const modDir = mod === "." ? folder : path.join(folder, ...mod.split(":"));
        for (const candidate of ["build.gradle.kts", "build.gradle"]) {
          const text = await readFile(path.join(modDir, candidate), "utf8").catch(() => "");
          if (text && parseApplicationId(text)) {
            appModules.push(mod);
            break;
          }
        }
      }
      return {
        path: path.relative(root, folder) || ".",
        kind: "gradle",
        schemes: appModules.length ? appModules : modules.filter((m) => m === "app"),
        platform: "android",
      };
    }
    async function walk(folder, depth) {
      if (depth > 5 || found.length >= 30) return;
      const project = await gradleProject(folder);
      if (project) {
        found.push(project);
        return;
      }
      for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        if (/^(node_modules|\.git|\.veltic|build|\.gradle|\.idea)$/.test(entry.name)) continue;
        if (entry.isDirectory()) await walk(path.join(folder, entry.name), depth + 1);
      }
    }
    await walk(inside(cwd), 0);
    return found;
  }
  async function screenshot(device) {
    const value = await requireSdk();
    const serial = await serialFor(value, device);
    const result = await spawnCollected(value.adb, ["-s", serial, "exec-out", "screencap", "-p"], {
      timeout: 30_000,
      binary: true,
    });
    if (result.code !== 0 || !result.stdout.length)
      fail(`screencap failed: ${result.stderr || `exit ${result.code}`}`.slice(0, 800));
    const png = result.stdout;
    const size =
      pngDimensions(png) ??
      parseWmSize(await adb(value, ["-s", serial, "shell", "wm", "size"]).catch(() => "")) ??
      fail("Cannot determine emulator screen size.");
    /* Android input uses pixels, so screen points and screenshot pixels are the same space. */
    return {
      image: png.toString("base64"),
      mimeType: "image/png",
      screen: size,
      viewport: size,
      url: `emulator://${device.udid}`,
    };
  }
  async function describeUi(value, serial) {
    /* uiautomator can refuse while the UI is animating; a short retry settles most dumps. */
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await adb(value, ["-s", serial, "shell", "uiautomator", "dump", "/sdcard/window_dump.xml"], { timeout: 30_000 });
        const xml = await adb(value, ["-s", serial, "exec-out", "cat", "/sdcard/window_dump.xml"], { timeout: 30_000 });
        return parseUiHierarchy(xml);
      } catch (error) {
        lastError = error;
        await sleep(1000);
      }
    }
    throw lastError;
  }
  async function findApk(projectDir, scheme) {
    const moduleDir = scheme && scheme !== "." ? path.join(projectDir, ...scheme.split(":")) : projectDir;
    const debugDir = path.join(moduleDir, "build/outputs/apk/debug");
    const names = (await readdir(debugDir).catch(() => [])).filter((n) => n.endsWith(".apk"));
    const preferred = names.find((n) => n.endsWith("-debug.apk")) ?? names[0];
    if (preferred) return path.join(debugDir, preferred);
    const found = [];
    async function walk(folder, depth) {
      if (depth > 6) return;
      for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) await walk(full, depth + 1);
        else if (entry.name.endsWith("-debug.apk")) found.push(full);
      }
    }
    await walk(path.join(moduleDir, "build/outputs/apk"), 0);
    return found[0] ?? null;
  }
  async function applicationIdOf(projectDir, scheme, value, apk) {
    const moduleDir = scheme && scheme !== "." ? path.join(projectDir, ...scheme.split(":")) : projectDir;
    for (const candidate of ["build.gradle.kts", "build.gradle"]) {
      const text = await readFile(path.join(moduleDir, candidate), "utf8").catch(() => "");
      const id = text && parseApplicationId(text);
      if (id) return id;
    }
    const buildTools = (await readdir(path.join(value.sdk, "build-tools")).catch(() => [])).sort().at(-1);
    if (buildTools && apk) {
      const aapt2 = path.join(value.sdk, "build-tools", buildTools, "aapt2");
      const out = await command(aapt2, ["dump", "packagename", apk], { timeout: 30_000 }).then((r) => r.stdout.trim());
      if (/^[A-Za-z0-9._-]+$/.test(out)) return out;
    }
    return null;
  }
  async function launch(value, serial, bundleId) {
    if (!bundleId || !/^[A-Za-z0-9._-]+$/.test(bundleId)) fail("An Android application id is required.");
    await command(value.adb, ["-s", serial, "shell", "am", "force-stop", bundleId], { timeout: 30_000 });
    const resolved = await command(
      value.adb,
      [
        "-s", serial, "shell", "cmd", "package", "resolve-activity", "--brief",
        "-a", "android.intent.action.MAIN",
        "-c", "android.intent.category.LAUNCHER", bundleId,
      ],
      { timeout: 30_000 },
    ).then((r) => parseMainActivity(r.stdout));
    if (resolved) {
      await adb(value, ["-s", serial, "shell", "am", "start", "-n", resolved], { timeout: 30_000 });
      return resolved;
    }
    await adb(
      value,
      ["-s", serial, "shell", "monkey", "-p", bundleId, "-c", "android.intent.category.LAUNCHER", "1"],
      { timeout: 30_000 },
    );
    return null;
  }
  async function build(input = {}, id = randomUUID(), onStarted) {
    const value = await requireSdk();
    if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) fail("Invalid native build id.");
    if (activeBuild) fail("A native build is already running in this workspace.", 409);
    activeBuild = { id };
    try {
      const previous = await load("build.json", null);
      if (previous?.id === id && previous.status !== "running") {
        onStarted?.();
        return previous.result;
      }
      const state = { id, platform: "android", status: "running", summary: "Building the app", lines: [] };
      activeBuild = state;
      await save("build.json", state);
      onStarted?.();
      let write = Promise.resolve();
      let writeError;
      const output = (chunk) => {
        state.lines = [...state.lines, ...lines(chunk)].slice(-300);
        write = write
          .then(() => save("build.json", { ...state, lines: [...state.lines] }))
          .catch((error) => {
            writeError = error;
          });
      };
      let result;
      try {
        const projects = await discover({ cwd: input.cwd });
        const project = input.project
          ? projects.find((p) => p.path === (path.relative(root, inside(input.project)) || "."))
          : projects[0];
        if (!project) fail("No Gradle Android project (a folder with gradlew and an app module) was found.");
        const scheme = input.scheme ?? project.schemes[0];
        const projectDir = inside(project.path);
        const device = await ensureDevice(input.device);
        const serial = await serialFor(value, device);
        await mkdir(gradleHome, { recursive: true });
        const variant = input.configuration?.toLowerCase() === "release" ? "Release" : "Debug";
        const task = scheme && scheme !== "." ? `:${scheme}:assemble${variant}` : `assemble${variant}`;
        const gradlew = path.join(projectDir, "gradlew");
        const built = await spawnCollected("bash", [gradlew, task, "--console=plain"], {
          cwd: projectDir,
          timeout: 30 * 60_000,
          output,
          extraEnv: { GRADLE_USER_HOME: gradleHome },
        });
        if (built.code !== 0)
          fail(
            lines(`${built.stdout}\n${built.stderr}`)
              .filter((l) => /^e: |error:|FAILED|Exception|Could not|Execution failed/i.test(l))
              .slice(0, 12)
              .join("\n") || `Gradle build failed (${built.code}).`,
          );
        const apk = await findApk(projectDir, scheme);
        if (!apk) fail("Gradle succeeded but no debug APK was found under build/outputs/apk.");
        const bundleId = await applicationIdOf(projectDir, scheme, value, apk);
        if (!bundleId) fail("Could not read the app's applicationId from its Gradle build file or APK.");
        output(`Installing ${path.basename(apk)}`);
        await adb(value, ["-s", serial, "install", "-r", apk], { timeout: 300_000, output });
        const activity = await launch(value, serial, bundleId);
        await save("app.json", { device: device.udid, bundleId, activity });
        /* `am start` returns before the first frame; a screenshot taken at once can still
           show the launcher on a cold start. Wait (briefly, best effort) for focus. */
        for (let waited = 0; waited < 20_000; waited += 500) {
          const focus = await command(value.adb, ["-s", serial, "shell", "dumpsys", "window"], {
            timeout: 15_000,
          }).then((r) => r.stdout, () => "");
          if (isAppFocused(focus, bundleId)) break;
          await sleep(500);
        }
        result = {
          status: "succeeded",
          summary: "Android build succeeded. App installed and launched in the emulator.",
          device: publicDevice(device),
        };
        try {
          result.image = await screenshot(device);
        } catch (error) {
          result.summary += `\nScreenshot unavailable: ${error.message}`;
        }
      } catch (error) {
        result = { status: "failed", summary: error.message };
      }
      state.status = result.status;
      state.summary = result.summary;
      output(result.summary);
      await write;
      if (writeError) throw writeError;
      await save("build.json", { ...state, result: { ...result, image: undefined } });
      return { ...result, output: state.lines };
    } finally {
      activeBuild = null;
    }
  }
  async function emulator(input) {
    const value = await requireSdk();
    const reading = input.action === "screenshot" || input.action === "describe";
    const device = reading
      ? (await devices()).find((d) => d.state === "Booted" && (!input.device || d.udid === input.device))
      : await ensureDevice(input.device);
    if (!device) fail("No running Android emulator belongs to this workspace. Boot it first.");
    const serial = await serialFor(value, device);
    const shell = (args, options) => adb(value, ["-s", serial, "shell", ...args], { timeout: 30_000, ...options });
    const number = (name) => {
      const found = input[name];
      if (!Number.isFinite(found) || found < 0 || found > 10000) fail(`${name} must be a screen coordinate in pixels.`);
      return String(Math.round(found));
    };
    const shown = publicDevice(device);
    switch (input.action) {
      case "screenshot":
        return { summary: "Emulator screenshot. Coordinates use screen pixels.", device: shown, ...(await screenshot(device)) };
      case "describe": {
        const tree = await describeUi(value, serial);
        return { summary: "Emulator UI tree", device: shown, tree: JSON.stringify(tree).slice(0, 18000) };
      }
      case "tap": {
        if (input.id || input.label) {
          const element = findElement(await describeUi(value, serial), { id: input.id, label: input.label });
          if (!element) fail(`No UI element matches ${input.id ? `id ${input.id}` : `label ${input.label}`}.`);
          const { x, y, width, height } = element.frame;
          await shell(["input", "tap", String(Math.round(x + width / 2)), String(Math.round(y + height / 2))]);
        } else await shell(["input", "tap", number("x"), number("y")]);
        break;
      }
      case "swipe":
        await shell([
          "input", "swipe", number("x"), number("y"), number("toX"), number("toY"),
          String(Math.round((input.duration ?? 0.3) * 1000)),
        ]);
        break;
      case "type": {
        if (typeof input.text !== "string") fail("Text is required.");
        await shell(["input", "text", escapeInputText(input.text)]);
        break;
      }
      case "button": {
        const keys = { home: "3", back: "4", lock: "26", "side-button": "26" };
        const key = keys[input.button];
        if (!key) fail("Choose home, back, lock or side-button.");
        await shell(["input", "keyevent", key]);
        break;
      }
      case "boot":
        break;
      case "terminate": {
        const bundleId = input.bundleId ?? (await load("app.json", {})).bundleId;
        if (!bundleId) fail("No app has been launched in this workspace yet.");
        await shell(["am", "force-stop", bundleId]);
        break;
      }
      case "launch":
        await launch(value, serial, input.bundleId ?? (await load("app.json", {})).bundleId);
        break;
      case "logs": {
        const app = await load("app.json", {});
        const bundleId = input.bundleId ?? app.bundleId;
        let commandLine = [value.adb, "-s", serial, "logcat", "-v", "brief"].map(shellQuote).join(" ");
        if (bundleId) {
          const pid = await command(value.adb, ["-s", serial, "shell", "pidof", bundleId], { timeout: 15_000 })
            .then((r) => r.stdout.trim().split(/\s+/)[0])
            .catch(() => "");
          if (/^\d+$/.test(pid ?? "")) commandLine += ` --pid=${pid}`;
        }
        startProcess({ name: "android-logs", command: commandLine });
        return {
          summary: "App logs run as android-logs. Read them with app_logs.",
          device: shown,
        };
      }
      case "stream":
        fail("Live streaming is not available for Android. Preview uses refreshing screenshots.");
        break;
      default:
        fail("Unknown emulator action.");
    }
    return { summary: `${input.action} completed`, device: shown };
  }
  async function getState() {
    const value = await health();
    const available = usable(value);
    const stored = await load("build.json", { status: "idle", summary: "No native build has run yet.", lines: [] });
    if (stored.status === "running" && !activeBuild) {
      stored.status = "failed";
      stored.summary = "The native build was interrupted when the workspace stopped. Build and run again.";
      await save("build.json", stored);
    }
    if (available && (!discovery || discovery.until < Date.now()))
      discovery = { until: Date.now() + 30_000, value: discover() };
    return {
      available,
      message: available ? "" : NEEDS_SDK,
      devices: available ? (await devices()).map(publicDevice) : [],
      projects: available ? await discovery.value : [],
      build: {
        id: stored.id,
        platform: stored.platform,
        status: stored.status,
        summary: stored.summary,
        lines: stored.lines,
      },
      stream: null,
    };
  }
  async function readyBuild() {
    await requireSdk();
    if (activeBuild) fail("A native build is already running in this workspace.", 409);
  }
  async function close() {
    closed = true;
    const value = healthValue;
    if (value?.adb) {
      for (const owned of await load("devices.json", [])) {
        if (owned.serial)
          await command(value.adb, ["-s", owned.serial, "emu", "kill"], { timeout: 10_000, cleanup: true }).catch(() => undefined);
      }
    }
    stopProcess?.("android-emulator");
    stopProcess?.("android-logs");
    for (const child of children) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {}
    }
    setTimeout(() => {
      for (const child of children) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }
    }, 3000).unref();
  }
  /* Workspace destroy: stop the emulator and delete its AVD. The AVD files live under
     .veltic/android, so removing the folder afterwards leaves nothing behind. */
  async function destroy() {
    const value = await health().catch(() => null);
    await close();
    if (value?.avdmanager) {
      for (const owned of await load("devices.json", []))
        await spawnCollected(value.avdmanager, ["delete", "avd", "--name", owned.udid], {
          timeout: 60_000,
          cleanup: true,
        }).catch(() => undefined);
    }
    await rm(avdHome, { recursive: true, force: true }).catch(() => undefined);
    await save("devices.json", []).catch(() => undefined);
  }
  return { health, discover, build, emulator, simulator: emulator, state: getState, ensureDevice, screenshot, readyBuild, close, destroy };
}
