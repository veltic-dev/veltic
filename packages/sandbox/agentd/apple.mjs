/* Apple tooling belongs to one workspace. Device ids come from its persisted manifest,
   never the host's other simulators. Commands use argv, not interpolated shell input. */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { executable, shellQuote } from "./host.mjs";

const NEEDS_MAC = "Needs a Mac with Xcode. Run this workspace on your Mac with Veltic Host.";
const permission =
  "Grant Screen Recording to Veltic Host in System Settings > Privacy & Security > Screen Recording, then restart Veltic Host.";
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

export function createApple({
  root,
  platform = process.platform,
  env = process.env,
  startProcess,
  stopProcess,
  getProcess,
}) {
  const dir = path.join(root, ".veltic/apple");
  let activeBuild = null;
  let stream = null;
  let streamServer = null;
  let capabilities;
  let discovery;
  const children = new Set();
  let closed = false;
  let captureQueue = Promise.resolve();
  let captureReady = false;
  let deviceQueue = Promise.resolve();
  let streamQueue = Promise.resolve();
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
  async function command(bin, args, { cwd = root, timeout = 120_000, output, cleanup = false } = {}) {
    if (closed && !cleanup) return { code: -1, stdout: "", stderr: "The workspace stopped." };
    const resolved = path.isAbsolute(bin) ? bin : await executable(bin, env);
    if (!resolved) return { code: -1, stdout: "", stderr: `${bin} is not installed or on PATH.` };
    return new Promise((resolve) => {
      const child = spawn(resolved, args.map(String), {
        cwd,
        env: { ...env, VELTIC_AGENTD_TOKEN: "", CI: "1", GIT_TERMINAL_PROMPT: "0" },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.add(child);
      let stdout = "",
        stderr = "";
      const take = (kind, chunk) => {
        if (kind === "stdout") stdout = (stdout + chunk).slice(-200_000);
        else stderr = (stderr + chunk).slice(-200_000);
        output?.(String(chunk));
      };
      child.stdout.on("data", (chunk) => take("stdout", chunk));
      child.stderr.on("data", (chunk) => take("stderr", chunk));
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
        resolve({ code: -1, stdout, stderr: error.message });
      });
      child.on("close", (code) => {
        children.delete(child);
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout, stderr });
      });
    });
  }
  async function checked(bin, args, options) {
    const result = await command(bin, args, options);
    if (result.code !== 0)
      fail(`${bin} failed: ${result.stderr || result.stdout || `exit ${result.code}`}`.slice(0, 1600));
    return result.stdout;
  }
  async function health() {
    if (platform !== "darwin") return null;
    capabilities ??= (async () => {
      const result = await command("xcodebuild", ["-version"], { timeout: 10_000 });
      return {
        xcode: result.code === 0 && /^Xcode /m.test(result.stdout) ? result.stdout.trim() : null,
        axe: !!(await executable("axe", env)),
        serveSim: !!(await executable("serve-sim", env)),
        xcodegen: !!(await executable("xcodegen", env)),
      };
    })();
    return capabilities;
  }
  async function requireMac() {
    if (!(await health())?.xcode) fail(NEEDS_MAC);
  }
  async function devices() {
    const manifest = await load("devices.json", []);
    const listed = parse(await checked("xcrun", ["simctl", "list", "devices", "available", "--json"]));
    const all = Object.entries(listed?.devices ?? {}).flatMap(([runtime, entries]) =>
      entries.map((d) => ({ ...d, runtime })),
    );
    return manifest.flatMap((owned) => {
      const actual = all.find((d) => d.udid === owned.udid);
      return actual ? [{ udid: actual.udid, name: actual.name, state: actual.state, runtime: actual.runtime }] : [];
    });
  }
  function ensureDevice(requested) {
    const ready = deviceQueue.then(() => prepareDevice(requested));
    deviceQueue = ready.catch(() => undefined);
    return ready;
  }
  async function prepareDevice(requested) {
    await requireMac();
    const owned = await devices();
    if (requested && !owned.some((d) => d.udid === requested))
      fail("That simulator does not belong to this workspace.");
    let device = requested ? owned.find((d) => d.udid === requested) : owned[0];
    if (!device) {
      const listed = parse(await checked("xcrun", ["simctl", "list", "--json"]));
      const runtime = (listed?.runtimes ?? [])
        .filter((r) => r.isAvailable && /iOS/.test(r.name))
        .sort((a, b) => String(b.version).localeCompare(String(a.version), undefined, { numeric: true }))[0];
      const type = (listed?.devicetypes ?? [])
        .filter((d) => /^iPhone \d/.test(d.name))
        .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))[0];
      if (!runtime || !type) fail("Install an iOS Simulator runtime in Xcode Settings > Components.");
      const name = `Veltic ${digest(root)}`;
      const udid = (await checked("xcrun", ["simctl", "create", name, type.identifier, runtime.identifier])).trim();
      if (!/^[A-Za-z0-9-]{8,64}$/.test(udid)) fail("simctl did not return a simulator id.");
      device = { udid, name, runtime: runtime.identifier, state: "Shutdown" };
      await save("devices.json", [...owned, device]);
    }
    if (device.state !== "Booted") await checked("xcrun", ["simctl", "boot", device.udid]);
    await checked("xcrun", ["simctl", "bootstatus", device.udid, "-b"], { timeout: 180_000 });
    return { ...device, state: "Booted" };
  }
  async function shellTool({ tool, args, cwd } = {}) {
    inside(cwd);
    if (
      !["xcodebuild", "xcrun"].includes(tool) ||
      !Array.isArray(args) ||
      args.length > 300 ||
      args.some((arg) => typeof arg !== "string" || arg.length > 10000)
    )
      fail("Invalid Apple tool command.");
    let commandArgs = [...args];
    let commandName = tool;
    if (tool === "xcrun") {
      let index = 0;
      while (index < args.length && args[index].startsWith("-"))
        index += ["--sdk", "-sdk", "--toolchain", "-toolchain"].includes(args[index]) ? 2 : 1;
      const action = args[index];
      if (["xcodebuild", "simctl"].includes(action) && args.slice(0, index).some((a) => ["--find", "-f"].includes(a)))
        return { stdout: `${path.join(root, ".veltic/bin", action)}\n` };
      if (action === "xcodebuild") {
        commandName = "xcodebuild";
        commandArgs = args.slice(index + 1);
        const sdk = args.findIndex((a) => ["--sdk", "-sdk"].includes(a));
        if (sdk >= 0) commandArgs.push("-sdk", args[sdk + 1]);
      } else if (action === "simctl") return shellSimulator(args.slice(index + 1));
    }
    if (commandName === "xcodebuild") commandArgs = await scopedBuildArgs(commandArgs);
    const bin = await executable(commandName, env);
    if (!bin) fail(`${commandName} is not installed or on PATH.`);
    return { bin, args: commandArgs };
  }
  async function scopedBuildArgs(args) {
    const destinations = [];
    const kept = [];
    for (let index = 0; index < args.length; index++) {
      if (args[index] === "-destination") destinations.push(args[++index] ?? "");
      else if (args[index].startsWith("-destination=")) destinations.push(args[index].slice(13));
      else kept.push(args[index]);
    }
    const sdkIndex = args.indexOf("-sdk");
    const sdk = sdkIndex >= 0 ? args[sdkIndex + 1] : "";
    const usesSimulator = destinations.some((d) => /platform=iOS Simulator/.test(d)) || /^iphonesimulator/.test(sdk);
    const otherTarget =
      destinations.some((d) => /platform=(?:macOS|iOS(?:,|$)|tvOS|watchOS|visionOS|DriverKit)/.test(d)) ||
      /^(?:macosx|iphoneos|appletv|watchos|xros)/.test(sdk);
    const testing = args.some((a) => ["test", "test-without-building", "build-for-testing"].includes(a));
    const defaultBuild = args.includes("build") && !destinations.length && !sdk;
    if (!usesSimulator && (otherTarget || (!testing && !defaultBuild))) return args;
    if (destinations.length > 1) fail("Use one simulator destination from this workspace per xcodebuild command.");
    const requested = /(?:^|,)id=([^,]+)/.exec(destinations[0] ?? "")?.[1];
    const device = await ensureDevice(requested === "booted" ? undefined : requested);
    return [...kept, "-destination", `platform=iOS Simulator,id=${device.udid}`];
  }
  async function shellSimulator(args) {
    await requireMac();
    const [action] = args;
    if (action === "list") {
      const listed = parse(await checked("xcrun", ["simctl", "list", "--json"]));
      const owned = new Set((await load("devices.json", [])).map((device) => device.udid));
      const scoped = Object.fromEntries(
        Object.entries(listed?.devices ?? {}).map(([runtime, entries]) => [
          runtime,
          entries.filter((device) => owned.has(device.udid) && (!args.includes("booted") || device.state === "Booted")),
        ]),
      );
      if (args.includes("--json") || args.includes("-j"))
        return { stdout: `${JSON.stringify({ ...listed, devices: scoped, pairs: {} })}\n` };
      if (["runtimes", "devicetypes"].includes(args[1]))
        return { bin: await executable("xcrun", env), args: ["simctl", ...args] };
      return {
        stdout: `== Devices ==\n${Object.values(scoped)
          .flat()
          .map((device) => `${device.name} (${device.udid}) (${device.state})`)
          .join("\n")}\n`,
      };
    }
    if (
      ![
        "boot",
        "bootstatus",
        "shutdown",
        "delete",
        "erase",
        "terminate",
        "launch",
        "install",
        "uninstall",
        "io",
        "spawn",
        "get_app_container",
        "openurl",
        "push",
        "privacy",
        "status_bar",
        "ui",
        "pbcopy",
        "pbpaste",
        "addmedia",
        "getenv",
      ].includes(action)
    )
      fail("Use this workspace's native tools to create and manage its simulators.");
    const deviceIndex = args.findIndex((arg, index) => index > 0 && !arg.startsWith("-"));
    const requested = args[deviceIndex];
    const owned = await devices();
    const device =
      requested === "booted" ? owned.find((d) => d.state === "Booted") : owned.find((d) => d.udid === requested);
    if (!device)
      fail("That simulator does not belong to this workspace. Build the app or boot its workspace simulator first.");
    const scoped = [...args];
    scoped[deviceIndex] = device.udid;
    return { bin: await executable("xcrun", env), args: ["simctl", ...scoped] };
  }
  async function discover({ cwd = "." } = {}) {
    await requireMac();
    const found = [];
    async function walk(folder, depth) {
      if (depth > 5 || found.length >= 30) return;
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        if (/^(node_modules|\.git|\.veltic|build|DerivedData|\.build|Pods)$/.test(entry.name)) continue;
        const full = path.join(folder, entry.name);
        if (entry.name.endsWith(".xcworkspace") || entry.name.endsWith(".xcodeproj")) {
          const kind = entry.name.endsWith(".xcworkspace") ? "workspace" : "project";
          const result = await command("xcodebuild", [`-${kind}`, full, "-list", "-json"], { timeout: 60_000 });
          const data = parse(result.stdout);
          found.push({ path: path.relative(root, full), kind, schemes: data?.[kind]?.schemes ?? [] });
        } else if (entry.name === "Package.swift") {
          const result = await command("swift", ["package", "--package-path", folder, "describe", "--type", "json"]);
          const data = parse(result.stdout);
          found.push({
            path: path.relative(root, full),
            kind: "package",
            schemes: (data?.products ?? []).filter((p) => Object.hasOwn(p.type ?? {}, "executable")).map((p) => p.name),
          });
        } else if (entry.isDirectory()) await walk(full, depth + 1);
      }
    }
    await walk(inside(cwd), 0);
    return found.sort((a, b) => (a.kind === "workspace" ? -1 : 1) - (b.kind === "workspace" ? -1 : 1));
  }
  async function screenshot(device) {
    await mkdir(dir, { recursive: true });
    const base = path.join(dir, randomUUID());
    const png = `${base}.png`,
      jpg = `${base}.jpg`;
    try {
      await checked("xcrun", ["simctl", "io", device.udid, "screenshot", "--type=png", png]);
      const size = await checked("sips", ["-g", "pixelWidth", "-g", "pixelHeight", png]);
      const pixelWidth = Number(/pixelWidth:\s*(\d+)/.exec(size)?.[1]);
      const pixelHeight = Number(/pixelHeight:\s*(\d+)/.exec(size)?.[1]);
      let screen;
      if ((await health()).axe) {
        const ui = parse((await command("axe", ["describe-ui", "--udid", device.udid])).stdout);
        const frames = (Array.isArray(ui) ? ui : [ui])
          .map((item) => item?.frame)
          .filter((f) => f?.width > 0 && f?.height > 0);
        screen = frames.sort((a, b) => b.width * b.height - a.width * a.height)[0];
      }
      /* simctl reports pixels; the device type declares the scale when AX is unavailable. */
      if (!screen) {
        const info = parse(await checked("xcrun", ["simctl", "list", "--json"]));
        const model = Object.values(info?.devices ?? {})
          .flat()
          .find((d) => d.udid === device.udid);
        const type = (info?.devicetypes ?? []).find((d) => d.identifier === model?.deviceTypeIdentifier);
        const scale = type?.mainScreenScale;
        if (!scale) fail("Cannot determine simulator screen size in points. Install AXe for screenshot coordinates.");
        screen = { width: pixelWidth / scale, height: pixelHeight / scale };
      }
      await checked("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "70", "-Z", "800", png, "--out", jpg]);
      const dimensions = await checked("sips", ["-g", "pixelWidth", "-g", "pixelHeight", jpg]);
      return {
        image: (await readFile(jpg)).toString("base64"),
        mimeType: "image/jpeg",
        screen: { width: screen.width, height: screen.height },
        viewport: {
          width: Number(/pixelWidth:\s*(\d+)/.exec(dimensions)?.[1]),
          height: Number(/pixelHeight:\s*(\d+)/.exec(dimensions)?.[1]),
        },
        url: `simulator://${device.udid}`,
      };
    } finally {
      await rm(png, { force: true });
      await rm(jpg, { force: true });
    }
  }
  async function build(input = {}, id = randomUUID(), onStarted) {
    await requireMac();
    if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) fail("Invalid native build id.");
    if (activeBuild) fail("A native build is already running in this workspace.", 409);
    activeBuild = { id };
    try {
      const previous = await load("build.json", null);
      if (previous?.id === id && previous.status !== "running") {
        onStarted?.();
        return previous.result;
      }
      const state = {
        id,
        platform: input.platform ?? "ios",
        status: "running",
        summary: "Building the app",
        lines: [],
      };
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
        let projects = await discover({ cwd: input.cwd });
        /* Agents edit XcodeGen YAML, not the project file. Generate the project when a
           project.yml exists, XcodeGen is installed, and no matching project was found yet. */
        if ((await health()).xcodegen) {
          const searchRoot = inside(input.cwd ?? ".");
          const specs = [];
          const collect = async (folder, depth) => {
            if (depth > 5 || specs.length >= 10) return;
            for (const entry of await readdir(folder, { withFileTypes: true })) {
              if (/^(node_modules|\.git|\.veltic|build|DerivedData|\.build|Pods)$/.test(entry.name)) continue;
              const full = path.join(folder, entry.name);
              if (entry.name === "project.yml") specs.push(folder);
              else if (entry.isDirectory()) await collect(full, depth + 1);
            }
          };
          await collect(searchRoot, 0).catch(() => undefined);
          let generated = false;
          for (const folder of specs) {
            const entries = await readdir(folder).catch(() => []);
            if (entries.some((name) => name.endsWith(".xcodeproj") || name.endsWith(".xcworkspace"))) continue;
            const made = await command("xcodegen", ["generate", "--spec", path.join(folder, "project.yml"), "--project", folder], {
              cwd: folder,
              timeout: 60_000,
              output,
            });
            if (made.code !== 0)
              output(lines(`XcodeGen failed: ${made.stderr || made.stdout}`).slice(0, 6).join("\n"));
            else generated = true;
          }
          if (generated) projects = await discover({ cwd: input.cwd });
        }
        const project = input.project
          ? projects.find((p) => p.path === path.relative(root, inside(input.project)))
          : projects[0];
        if (!project) fail("No Xcode project, workspace or executable Swift package was found.");
        const scheme = input.scheme ?? project.schemes[0];
        if (!scheme) fail("Choose an app scheme from xcodebuild -list.");
        const mac = input.platform === "macos";
        const device = mac ? undefined : await ensureDevice(input.device);
        const cache = path.join(dir, digest(project.path));
        const derived = path.join(cache, "DerivedData");
        const bundle = path.join(cache, "Results", `${id}.xcresult`);
        await mkdir(path.dirname(bundle), { recursive: true });
        let settings, app, executablePath, executableName, bundleId;
        if (project.kind === "package") {
          if (!mac)
            fail(
              "An iOS app needs an Xcode app project or workspace. Swift packages alone do not produce installable iOS apps.",
            );
          const scratch = path.join(cache, "SourcePackages");
          const built = await command(
            "swift",
            [
              "build",
              "--package-path",
              path.dirname(inside(project.path)),
              "--scratch-path",
              scratch,
              "--product",
              scheme,
            ],
            { timeout: 30 * 60_000, output },
          );
          if (built.code !== 0)
            fail(
              lines(`${built.stdout}\n${built.stderr}`)
                .filter((l) => /error:|warning:/i.test(l))
                .slice(0, 12)
                .join("\n") || `Swift build failed (${built.code}).`,
            );
          const bin = (
            await checked("swift", [
              "build",
              "--package-path",
              path.dirname(inside(project.path)),
              "--scratch-path",
              scratch,
              "--show-bin-path",
            ])
          ).trim();
          executablePath = path.join(bin, scheme);
        } else {
          const args = [
            `-${project.kind}`,
            inside(project.path),
            "-scheme",
            scheme,
            "-configuration",
            input.configuration ?? "Debug",
            "-destination",
            mac ? "platform=macOS" : `platform=iOS Simulator,id=${device.udid}`,
            "-derivedDataPath",
            derived,
            "-clonedSourcePackagesDirPath",
            path.join(cache, "SourcePackages"),
            "-skipMacroValidation",
            "-skipPackagePluginValidation",
            "CODE_SIGN_IDENTITY=-",
            "COMPILER_INDEX_STORE_ENABLE=NO",
          ];
          const built = await command("xcodebuild", [...args, "-resultBundlePath", bundle, "build"], {
            timeout: 30 * 60_000,
            output,
          });
          const errors = await command("xcrun", ["xcresulttool", "get", "build-results", "--path", bundle]);
          const data = parse(errors.stdout);
          const issues = [
            ...(data?.errors ?? data?.errorSummaries ?? []),
            ...(data?.warnings ?? data?.warningSummaries ?? []),
          ];
          const summary = issues
            .slice(0, 12)
            .map((e) => `${e.issueType ?? e.type ?? "Build"}: ${e.message ?? e.description ?? ""}`)
            .join("\n");
          if (built.code !== 0)
            fail(
              summary ||
                lines(`${built.stdout}\n${built.stderr}`)
                  .filter((l) => /error:|warning:|failed/i.test(l))
                  .slice(0, 12)
                  .join("\n") ||
                `Xcode build failed (${built.code}).`,
            );
          output(summary || "Xcode build succeeded.");
          settings = parse(await checked("xcodebuild", [...args, "-showBuildSettings", "-json"]));
          const target = settings?.find(
            (s) => s.buildSettings?.PRODUCT_TYPE === "com.apple.product-type.application",
          )?.buildSettings;
          if (!target?.TARGET_BUILD_DIR || !target?.FULL_PRODUCT_NAME || !target?.PRODUCT_BUNDLE_IDENTIFIER)
            fail("The selected scheme built no app bundle. Choose an application scheme.");
          app = path.join(target.TARGET_BUILD_DIR, target.FULL_PRODUCT_NAME);
          if (!app.startsWith(`${derived}/`)) fail("Xcode reported an app outside this workspace's DerivedData.");
          bundleId = target.PRODUCT_BUNDLE_IDENTIFIER;
          executableName = target.EXECUTABLE_NAME ?? target.PRODUCT_NAME ?? scheme;
          executablePath = path.join(
            target.TARGET_BUILD_DIR,
            target.EXECUTABLE_PATH ?? `${target.FULL_PRODUCT_NAME}/Contents/MacOS/${scheme}`,
          );
        }
        if (mac) {
          const launched = startProcess({
            name: "macos-app",
            command: `exec ${shellQuote(executablePath)}`,
            cwd: path.relative(root, path.dirname(executablePath)),
          });
          const launchedApp = { bundleId, pid: launched.pid };
          await save("mac-app.json", launchedApp);
          result = { status: "succeeded", summary: "macOS build succeeded. App process launched." };
          if (bundleId) {
            try {
              result.image = await macScreenshot(launchedApp);
            } catch (error) {
              result.summary += `\n${error.message}`;
            }
          } else result.summary += "\nThis Swift package has no app window to capture.";
        } else {
          await checked("xcrun", ["simctl", "install", device.udid, app]);
          await launch(device, bundleId);
          /* simctl launch returns before the app is foreground; without this wait the
             build's screenshot can catch the home screen on a first launch. */
          if ((await health()).axe) {
            for (let attempt = 0; attempt < 20; attempt++) {
              const ui = parse((await command("axe", ["describe-ui", "--udid", device.udid])).stdout);
              const top = Array.isArray(ui) ? ui[0] : ui;
              if (top?.AXLabel && top.AXLabel !== "SpringBoard") break;
              await new Promise((resolve) => setTimeout(resolve, 500));
            }
          }
          await save("app.json", { device: device.udid, bundleId, process: executableName });
          result = {
            status: "succeeded",
            summary: "iOS build succeeded. App installed and launched in the simulator.",
            device,
          };
          try {
            result.image = await screenshot(device);
          } catch (error) {
            result.summary += `\nScreenshot unavailable: ${error.message}`;
          }
          try {
            await startStream(device);
          } catch (error) {
            output(`Live stream unavailable: ${error.message}`);
          }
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
  async function launch(device, bundleId) {
    if (!bundleId || !/^[A-Za-z0-9.-]+$/.test(bundleId)) fail("An app bundle id is required.");
    await mkdir(dir, { recursive: true });
    for (const file of ["app.stdout.log", "app.stderr.log"]) await writeFile(path.join(dir, file), "", { flag: "a" });
    await checked("xcrun", [
      "simctl",
      "launch",
      "--terminate-running-process",
      `--stdout=${path.join(dir, "app.stdout.log")}`,
      `--stderr=${path.join(dir, "app.stderr.log")}`,
      device.udid,
      bundleId,
    ]);
  }
  async function simulator(input) {
    await requireMac();
    if (input.platform === "macos") {
      if (input.action !== "screenshot")
        fail("macOS apps support window capture only. Synthetic input is unavailable.");
      const app = await load("mac-app.json", {});
      if (!app.bundleId) fail("Build and run a macOS app bundle before capturing its window.");
      return { summary: "macOS app window", ...(await macScreenshot(app)) };
    }
    const reading = input.action === "screenshot" || input.action === "describe";
    const device = reading
      ? (await devices()).find((d) => d.state === "Booted" && (!input.device || d.udid === input.device))
      : await ensureDevice(input.device);
    if (!device) fail("No running simulator belongs to this workspace. Boot it first.");
    const args = ["--udid", device.udid];
    const number = (name) => {
      const value = input[name];
      if (!Number.isFinite(value) || value < 0 || value > 10000) fail(`${name} must be a screen coordinate in points.`);
      return String(value);
    };
    const axe = async (action, values = []) => {
      if (!(await health()).axe) fail("Install AXe through Veltic Host to inspect and control the simulator.");
      return checked("axe", [action, ...values, ...args]);
    };
    switch (input.action) {
      case "screenshot":
        return {
          summary: "Simulator screenshot. Coordinates use screen points.",
          device,
          ...(await screenshot(device)),
        };
      case "describe": {
        const data = parse(await axe("describe-ui"));
        const trim = (value) =>
          Array.isArray(value)
            ? value.slice(0, 150).map(trim)
            : value && typeof value === "object"
              ? Object.fromEntries(
                  Object.entries(value)
                    .filter(([k]) =>
                      [
                        "AXUniqueId",
                        "AXLabel",
                        "AXValue",
                        "AXType",
                        "type",
                        "label",
                        "id",
                        "value",
                        "frame",
                        "enabled",
                        "children",
                        "role",
                        "x",
                        "y",
                        "width",
                        "height",
                      ].includes(k),
                    )
                    .map(([k, v]) => [k, trim(v)]),
                )
              : value;
        return { summary: "Simulator accessibility tree", device, tree: JSON.stringify(trim(data)).slice(0, 18000) };
      }
      case "tap":
        await axe(
          "tap",
          input.id
            ? ["--id", String(input.id)]
            : input.label
              ? ["--label", String(input.label)]
              : ["-x", number("x"), "-y", number("y")],
        );
        break;
      case "swipe":
        await axe("swipe", [
          "--start-x",
          number("x"),
          "--start-y",
          number("y"),
          "--end-x",
          number("toX"),
          "--end-y",
          number("toY"),
          "--duration",
          String(input.duration ?? 0.3),
        ]);
        break;
      case "type": {
        if (typeof input.text !== "string") fail("Text is required.");
        await mkdir(dir, { recursive: true });
        const file = path.join(dir, `${randomUUID()}.txt`);
        try {
          await writeFile(file, input.text);
          await axe("type", ["--file", file]);
        } finally {
          await rm(file, { force: true });
        }
        break;
      }
      case "button":
        if (!["home", "lock", "side-button"].includes(input.button)) fail("Choose home, lock or side-button.");
        await axe("button", [input.button]);
        break;
      case "boot":
        break;
      case "terminate":
        await checked("xcrun", [
          "simctl",
          "terminate",
          device.udid,
          input.bundleId ?? (await load("app.json", {})).bundleId ?? "",
        ]);
        break;
      case "launch":
        await launch(device, input.bundleId ?? (await load("app.json", {})).bundleId);
        break;
      case "logs": {
        const bin = await executable("xcrun", env);
        const app = await load("app.json", {});
        const values = ["simctl", "spawn", device.udid, "log", "stream", "--style", "ndjson", "--level", "debug"];
        if (app.process && (!input.bundleId || input.bundleId === app.bundleId))
          values.push("--predicate", `process == ${JSON.stringify(app.process)}`);
        startProcess({ name: "ios-logs", command: [bin, ...values].map(shellQuote).join(" ") });
        const outputFiles = [path.join(dir, "app.stdout.log"), path.join(dir, "app.stderr.log")];
        for (const file of outputFiles) await writeFile(file, "", { flag: "a" });
        startProcess({
          name: "ios-output",
          command: ["tail", "-n", "100", "-F", ...outputFiles].map(shellQuote).join(" "),
        });
        return {
          summary: "System logs run as ios-logs; app stdout and stderr run as ios-output. Read both with app_logs.",
          device,
        };
      }
      case "stream":
        return { summary: "Live stream (MJPEG)", device, stream: await startStream(device) };
      default:
        fail("Unknown simulator action.");
    }
    return { summary: `${input.action} completed`, device };
  }
  async function freePort() {
    const server = net.createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    return port;
  }
  function startStream(device) {
    const ready = streamQueue.then(() => prepareStream(device));
    streamQueue = ready.catch(() => undefined);
    return ready;
  }
  async function prepareStream(device) {
    if (!(await health()).serveSim) fail("serve-sim is not installed. Preview uses refreshing screenshots.");
    if (stream?.udid === device.udid && (!getProcess || getProcess("serve-sim")?.status === "running")) return stream;
    stream = null;
    if (streamServer) {
      streamServer.closeAllConnections();
      await new Promise((resolve) => streamServer.close(resolve));
    }
    stopProcess("serve-sim");
    const port = await freePort();
    const bin = await executable("serve-sim", env);
    startProcess({
      name: "serve-sim",
      command: [
        bin,
        device.udid,
        "--port",
        port,
        "--codec",
        "mjpeg",
        "--mjpeg-fps",
        "20",
        "--mjpeg-quality",
        "0.7",
        "--max-dimension",
        "1280",
        "--quiet",
      ]
        .map(shellQuote)
        .join(" "),
    });
    const route = `/helper/${device.udid}/stream.mjpeg`;
    for (let attempt = 0; attempt < 30; attempt++) {
      const ready = await new Promise((resolve) => {
        const request = http.get({ host: "127.0.0.1", port, path: route }, (reply) => {
          const ok =
            reply.statusCode === 200 && /^multipart\/x-mixed-replace/.test(reply.headers["content-type"] ?? "");
          reply.destroy();
          resolve(ok);
        });
        request.on("error", () => resolve(false));
        request.setTimeout(1000, () => request.destroy());
      });
      if (ready) break;
      if (attempt === 29) {
        stopProcess("serve-sim");
        fail("serve-sim did not start. Preview uses refreshing screenshots.");
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    /* serve-sim's full viewer exposes /exec and other devices. Only this wrapper's video
       route is declared as a preview, so those host controls never reach a browser. */
    streamServer = http.createServer((req, res) => {
      if (req.method !== "GET") {
        res.writeHead(405);
        return res.end();
      }
      if (req.url === "/") {
        res.writeHead(200, {
          "content-type": "text/html",
          "content-security-policy":
            "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors *",
        });
        return res.end(
          `<!doctype html><meta name="viewport" content="width=device-width"><title>iOS simulator</title><style>html,body{height:100%;margin:0;background:#111}img{width:100%;height:100%;object-fit:contain}</style><img src="/screen" alt="Live iOS simulator"><script>document.querySelector('img').onerror=()=>parent.postMessage({type:'veltic-native-stream-error',udid:${JSON.stringify(device.udid)}},'*')</script>`,
        );
      }
      if (req.url !== "/screen") {
        res.writeHead(404);
        return res.end();
      }
      const upstream = http.get({ host: "127.0.0.1", port, path: route }, (reply) => {
        res.writeHead(reply.statusCode ?? 502, {
          "content-type": reply.headers["content-type"] ?? "multipart/x-mixed-replace",
          "cache-control": "no-store",
        });
        reply.pipe(res);
      });
      upstream.on("error", () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      res.on("close", () => upstream.destroy());
    });
    await new Promise((resolve) => streamServer.listen(0, "127.0.0.1", resolve));
    // TODO: Enable longPress after the pinned stream/input tools support a verified held touch.
    stream = { port: streamServer.address().port, udid: device.udid, longPress: false };
    return stream;
  }
  function macScreenshot(app) {
    const capture = captureQueue.then(() => captureMacWindow(app));
    captureQueue = capture.catch(() => undefined);
    return capture;
  }
  async function captureMacWindow({ bundleId, pid }) {
    const ownerProcess = getProcess?.("macos-app");
    if (!pid || ownerProcess?.pid !== pid || ownerProcess.status !== "running")
      fail("Build and run this workspace's macOS app before capturing its window. Its app process is not running.");
    const file = path.join(dir, "capture.swift"),
      png = path.join(dir, "mac-window.png"),
      jpg = path.join(dir, "mac-window.jpg");
    if (!captureReady) {
      await writeFile(
        file,
        `import AppKit\nimport ScreenCaptureKit\nimport CoreGraphics\n@main struct Capture { static func main() async throws {\n guard CGPreflightScreenCaptureAccess() else { fputs("SCREEN_RECORDING_REQUIRED", stderr); exit(2) }\n let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)\n guard let window = content.windows.first(where: { $0.owningApplication?.bundleIdentifier == CommandLine.arguments[1] && $0.owningApplication?.processID == Int32(CommandLine.arguments[2]) && $0.frame.width > 1 }) else { fputs("No app window is visible", stderr); exit(3) }\n let config = SCStreamConfiguration(); config.width = Int(window.frame.width); config.height = Int(window.frame.height)\n let image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: config)\n let rep = NSBitmapImageRep(cgImage: image); try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[3]))\n} }\n`,
      );
      const binary = path.join(dir, "capture-window");
      await checked("swiftc", ["-parse-as-library", file, "-o", binary]);
      captureReady = true;
    }
    const binary = path.join(dir, "capture-window");
    const result = await command(binary, [bundleId, String(pid), png]);
    if (result.code !== 0)
      fail(
        result.stderr.includes("SCREEN_RECORDING_REQUIRED")
          ? permission
          : `Window capture unavailable: ${result.stderr.slice(-800)}`,
      );
    const size = await checked("sips", ["-g", "pixelWidth", "-g", "pixelHeight", png]);
    const screen = {
      width: Number(/pixelWidth:\s*(\d+)/.exec(size)?.[1]),
      height: Number(/pixelHeight:\s*(\d+)/.exec(size)?.[1]),
    };
    await checked("sips", ["-s", "format", "jpeg", "-Z", "800", png, "--out", jpg]);
    const resized = await checked("sips", ["-g", "pixelWidth", "-g", "pixelHeight", jpg]);
    return {
      image: (await readFile(jpg)).toString("base64"),
      mimeType: "image/jpeg",
      screen,
      viewport: {
        width: Number(/pixelWidth:\s*(\d+)/.exec(resized)?.[1]),
        height: Number(/pixelHeight:\s*(\d+)/.exec(resized)?.[1]),
      },
      url: `macos://${bundleId}`,
    };
  }
  async function getState() {
    if (stream && getProcess && getProcess("serve-sim")?.status !== "running") {
      stream = null;
      streamServer?.closeAllConnections();
      streamServer?.close();
      streamServer = null;
    }
    const available = !!(await health())?.xcode;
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
      message: available ? "" : NEEDS_MAC,
      devices: available ? await devices() : [],
      projects: available ? await discovery.value : [],
      build: {
        id: stored.id,
        platform: stored.platform,
        status: stored.status,
        summary: stored.summary,
        lines: stored.lines,
      },
      stream,
    };
  }
  async function readyBuild() {
    await requireMac();
    if (activeBuild) fail("A native build is already running in this workspace.", 409);
  }
  async function close() {
    closed = true;
    stopProcess?.("serve-sim");
    if (streamServer) {
      streamServer.closeAllConnections();
      await new Promise((resolve) => streamServer.close(resolve));
    }
    for (const child of children) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {}
    }
    if (platform === "darwin") {
      for (const device of await load("devices.json", []))
        await command("xcrun", ["simctl", "shutdown", device.udid], { timeout: 5000, cleanup: true });
    }
    setTimeout(() => {
      for (const child of children) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }
    }, 3000).unref();
  }
  return {
    health,
    discover,
    build,
    simulator,
    state: getState,
    ensureDevice,
    screenshot,
    readyBuild,
    shellTool,
    close,
  };
}
