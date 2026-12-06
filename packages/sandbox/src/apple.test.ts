import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nativeBuildInputJsonSchema, simulatorInputJsonSchema } from "@veltic/shared";
// @ts-expect-error agentd ships dependency-free JavaScript to hosts
import { createApple } from "../agentd/apple.mjs";
// @ts-expect-error agentd ships dependency-free JavaScript to hosts
import { prepareHostEnvironment, ptyCommand } from "../agentd/host.mjs";
// @ts-expect-error generated worker schemas are JavaScript
import { nativeBuildSchema, simulatorSchema } from "../agentd/inputs.mjs";

const fake = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.FAKE_ROOT;
const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify([name, ...args]) + '\\n');
const print = (value) => console.log(JSON.stringify(value));
const deviceFile = path.join(root, 'device.json');
const device = fs.existsSync(deviceFile) ? JSON.parse(fs.readFileSync(deviceFile)) : null;
const runtime = 'com.apple.CoreSimulator.SimRuntime.iOS-27-0';
if (name === 'xcodebuild') {
  if (args.includes('-version')) console.log('Xcode 27.0\\nBuild version 27A1');
  else if (args.includes('-list')) print({project:{schemes:['Reader']},workspace:{schemes:['Reader']}});
  else if (args.includes('-showBuildSettings')) {
    const dir = args[args.indexOf('-derivedDataPath') + 1];
    const build = path.join(dir, 'Build/Products/Debug-iphonesimulator');
    print([{buildSettings:{PRODUCT_TYPE:'com.apple.product-type.application',TARGET_BUILD_DIR:build,FULL_PRODUCT_NAME:'Reader.app',PRODUCT_BUNDLE_IDENTIFIER:'dev.veltic.reader',EXECUTABLE_PATH:'Reader.app/Contents/MacOS/Reader'}}]);
  } else if (fs.existsSync(path.join(root, 'fail-build'))) { console.error('wall of output'); process.exitCode = 65; }
  else console.log('CompileSwift Reader.swift\\nBUILD SUCCEEDED');
} else if (name === 'xcrun') {
  if (args[0] === 'xcresulttool') print({errors:fs.existsSync(path.join(root, 'fail-build')) ? [{issueType:'Swift error',message:'Cannot find MissingView in scope'}] : [],warnings:[{issueType:'Warning',message:'Unused value'}]});
  else if (args[1] === 'list') print({devices:{[runtime]:[...(device?[device]:[]),{udid:'B0000000-0000-0000-0000-000000000002',name:'Another workspace',state:'Booted'}]},runtimes:[{name:'iOS 27.0',version:'27.0',identifier:runtime,isAvailable:true}],devicetypes:[{name:'iPhone 17 Pro',identifier:'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',mainScreenScale:3}]});
  else if (args[1] === 'create') { fs.writeFileSync(deviceFile, JSON.stringify({udid:'A0000000-0000-0000-0000-000000000001',name:args[2],state:'Shutdown',deviceTypeIdentifier:'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro'})); console.log('A0000000-0000-0000-0000-000000000001'); }
  else if (args[1] === 'boot') fs.writeFileSync(deviceFile,JSON.stringify({...device,state:'Booted'}));
  else if (args.includes('screenshot')) fs.writeFileSync(args.at(-1),'PNG');
} else if (name === 'axe') {
  if (args[0] === 'describe-ui') {
    const countFile = path.join(root, 'axe-count');
    const count = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile)) : 0;
    fs.writeFileSync(countFile, String(count + 1));
    if (fs.existsSync(path.join(root, 'slow-foreground')) && count < 2) print([{AXType:'Application',AXLabel:'SpringBoard',frame:{x:0,y:0,width:390,height:844},children:[]}]);
    else print([{AXType:'Application',AXLabel:'Reader',frame:{x:0,y:0,width:390,height:844},children:[{AXUniqueId:'next',AXLabel:'Next',frame:{width:100,height:40}}]}]);
  }
} else if (name === 'sips') {
  if (args.includes('--out')) fs.writeFileSync(args.at(-1), 'JPEG');
  else if (args.at(-1).endsWith('.jpg')) console.log('pixelWidth: 370\\npixelHeight: 800');
  else console.log('pixelWidth: 1170\\npixelHeight: 2532');
} else if (name === 'swiftc') {
  fs.writeFileSync(args.at(-1), '#!/usr/bin/env node\\nconsole.error("SCREEN_RECORDING_REQUIRED"); process.exit(2);'); fs.chmodSync(args.at(-1), 0o755);
} else if (name === 'swift') {
  if (args.includes('describe')) print({products:[{name:'ReaderPackage',type:{executable:null}},{name:'Utilities',type:{library:['automatic']}}]});
  else if (args.includes('--show-bin-path')) console.log(path.join(args[args.indexOf('--scratch-path') + 1], 'debug'));
  else console.log('Build complete!');
} else if (name === 'xcodegen') {
  if (args[0] === 'generate') { const dir = args[args.indexOf('--project') + 1]; fs.mkdirSync(path.join(dir, 'Sample.xcodeproj'), { recursive: true }); console.log('Created project'); }
} else if (name === 'serve-sim') {
  const port = Number(args[args.indexOf('--port') + 1]);
  require('node:http').createServer((req,res) => { res.writeHead(200, {'content-type':'multipart/x-mixed-replace; boundary=frame'}); res.write('--frame\\r\\nContent-Type: image/jpeg\\r\\n\\r\\nJPEG\\r\\n'); }).listen(port, '127.0.0.1');
}
`;

describe("Mac tooling with executable fakes", () => {
  let root: string;
  let children: ChildProcess[];
  let apple: ReturnType<typeof createApple>;
  let env: NodeJS.ProcessEnv;
  let processMap: Map<string, { pid?: number; status: string }>;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "veltic native "));
    const bin = path.join(root, "bin");
    await mkdir(bin);
    await mkdir(path.join(root, "reader/Reader.xcodeproj"), { recursive: true });
    for (const name of ["xcrun", "xcodebuild", "axe", "sips", "serve-sim", "swiftc", "swift", "xcodegen"])
      await writeFile(path.join(bin, name), fake, { mode: 0o755 });
    env = { ...process.env, FAKE_ROOT: root, PATH: `${bin}:${process.env.PATH}`, VELTIC_TOOLS_DIR: bin };
    children = [];
    processMap = new Map();
    apple = createApple({
      root,
      platform: "darwin",
      env,
      startProcess: ({ name, command }: { name: string; command: string }) => {
        const child = spawn("bash", ["-c", command], { env, stdio: "ignore" });
        children.push(child);
        const info = { status: "running", pid: child.pid };
        processMap.set(name, info);
        return info;
      },
      stopProcess: () => children.forEach((child) => child.kill("SIGTERM")),
      getProcess: (name: string) => processMap.get(name),
    });
  });
  afterEach(async () => {
    await apple.close();
    for (const child of children) child.kill("SIGTERM");
    await rm(root, { recursive: true, force: true });
  });
  const calls = async () =>
    (await readFile(path.join(root, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);

  it("reads screens and UI trees without creating or booting simulators", async () => {
    for (const action of ["screenshot", "describe"])
      await expect(apple.simulator({ action })).rejects.toThrow("Boot it first");
    expect((await calls()).some((c) => ["create", "boot", "bootstatus"].includes(c[2]!))).toBe(false);
    const device = await apple.ensureDevice();
    const commandsBefore = (await calls()).length;
    expect(await apple.simulator({ action: "screenshot", device: device.udid })).toMatchObject({
      device: { udid: device.udid },
      mimeType: "image/jpeg",
    });
    expect((await calls()).slice(commandsBefore).some((c) => ["create", "boot", "bootstatus"].includes(c[2]!))).toBe(
      false,
    );
    await expect(apple.simulator({ action: "screenshot", device: "OTHER-DEVICE" })).rejects.toThrow(
      "belongs to this workspace",
    );
  });

  it("reports tools, discovers schemes, builds with private caches and launches with logs", async () => {
    expect(await apple.health()).toMatchObject({ xcode: "Xcode 27.0\nBuild version 27A1", axe: true, serveSim: true });
    expect(await apple.discover()).toEqual([{ path: "reader/Reader.xcodeproj", kind: "project", schemes: ["Reader"] }]);
    const result = await apple.build({}, "test-build-0001");
    expect(result.status, result.summary).toBe("succeeded");
    expect(result.image).toMatchObject({
      mimeType: "image/jpeg",
      screen: { width: 390, height: 844 },
      viewport: { width: 370, height: 800 },
    });
    const commands = await calls();
    const build = commands.find((c) => c[0] === "xcodebuild" && c.at(-1) === "build")!;
    expect(build).toContain(`platform=iOS Simulator,id=${result.device.udid}`);
    expect(build[build.indexOf("-derivedDataPath") + 1]).toContain(`${root}/.veltic/apple/`);
    expect(build).toContain("-clonedSourcePackagesDirPath");
    expect(build).toContain("-resultBundlePath");
    expect(commands).toContainEqual([
      "xcrun",
      "xcresulttool",
      "get",
      "build-results",
      "--path",
      build[build.indexOf("-resultBundlePath") + 1],
    ]);
    expect(commands.find((c) => c.includes("launch"))).toContain("--terminate-running-process");
    expect(
      commands.find((c) => c.includes("launch"))?.some((arg) => arg.startsWith(`--stdout=${root}/.veltic/apple/`)),
    ).toBe(true);
    expect(commands.find((c) => c[0] === "serve-sim")).toContain("mjpeg");
    const stream = (await apple.state()).stream;
    expect(stream.longPress).toBe(false);
    expect(await fetch(`http://127.0.0.1:${stream.port}/`).then((r) => r.text())).toContain('src="/screen"');
    expect((await fetch(`http://127.0.0.1:${stream.port}/exec`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${stream.port}/helper/other/stream.mjpeg`)).status).toBe(404);
    const second = await apple.build({}, "test-build-0002");
    expect(second.status).toBe("succeeded");
    expect((await calls()).filter((c) => c[1] === "simctl" && c[2] === "create")).toHaveLength(1);
  });
  it("returns xcresult errors and never installs a failed build", async () => {
    await writeFile(path.join(root, "fail-build"), "1");
    const result = await apple.build({}, "test-build-fail");
    expect(result).toMatchObject({ status: "failed", summary: expect.stringContaining("Cannot find MissingView") });
    expect((await calls()).some((c) => c.includes("install"))).toBe(false);
    expect((await apple.state()).build.status).toBe("failed");
    await apple.build({}, "test-build-fail");
    expect((await calls()).filter((c) => c[0] === "xcodebuild" && c.at(-1) === "build")).toHaveLength(1);
  });
  it("discovers executable Swift products with SwiftPM's null discriminator", async () => {
    await mkdir(path.join(root, "package"));
    await writeFile(path.join(root, "package/Package.swift"), "// swift-tools-version: 6.0");
    expect(await apple.discover({ cwd: "package" })).toEqual([
      { path: "package/Package.swift", kind: "package", schemes: ["ReaderPackage"] },
    ]);
    const result = await apple.build({ project: "package/Package.swift", platform: "macos" }, "package-build-001");
    expect(result.status, result.summary).toBe("succeeded");
    expect(result.summary).toContain("no app window to capture");
    expect((await calls()).find((c) => c[0] === "swift" && c[1] === "build" && c.includes("--product"))).toContain(
      "ReaderPackage",
    );
  });
  it("acknowledges a background build after recording it and releases the lock on storage failure", async () => {
    await writeFile(path.join(root, ".veltic"), "cannot write a state directory here");
    await expect(apple.build({}, "storage-fail-001")).rejects.toThrow(/ENOTDIR|EEXIST/);
    await rm(path.join(root, ".veltic"));
    await writeFile(path.join(root, "fail-build"), "1");
    const started = new Promise<void>((resolve) => {
      const finished = apple.build({}, "background-0001", resolve);
      void finished.then(() => undefined);
    });
    await started;
    const stored = JSON.parse(await readFile(path.join(root, ".veltic/apple/build.json"), "utf8")) as {
      status: string;
    };
    expect(stored.status).toBe("running");
    await expect(apple.build({}, "another-build-01")).rejects.toThrow("already running");
    await expect.poll(async () => (await apple.state()).build.status).toBe("failed");
  });
  it("uses AXe point coordinates and refuses other simulators and paths", async () => {
    const device = await apple.ensureDevice();
    await apple.simulator({ action: "tap", device: device.udid, label: 'Continue "now"' });
    await apple.simulator({ action: "swipe", x: 10, y: 20, toX: 10, toY: 300, duration: 0.4 });
    await apple.simulator({ action: "type", text: "hello $(unsafe)" });
    await apple.simulator({ action: "button", button: "home" });
    expect(await apple.simulator({ action: "describe" })).toMatchObject({
      tree: expect.stringContaining('"AXLabel":"Reader"'),
    });
    expect(await calls()).toContainEqual(["axe", "tap", "--label", 'Continue "now"', "--udid", device.udid]);
    expect(await calls()).toContainEqual([
      "axe",
      "swipe",
      "--start-x",
      "10",
      "--start-y",
      "20",
      "--end-x",
      "10",
      "--end-y",
      "300",
      "--duration",
      "0.4",
      "--udid",
      device.udid,
    ]);
    await expect(apple.simulator({ action: "tap", device: "OTHER-DEVICE", x: 2, y: 4 })).rejects.toThrow(
      "does not belong",
    );
    await expect(apple.discover({ cwd: "/outside" })).rejects.toThrow("outside the workspace");
    await apple.simulator({ action: "logs", bundleId: "dev.veltic.reader" });
  });
  it("assigns shell tests an owned destination and scopes simctl to this workspace", async () => {
    const first = await apple.shellTool({ tool: "xcodebuild", args: ["-scheme", "Reader", "test"], cwd: root });
    const device = (await apple.state()).devices[0];
    expect(first.args).toEqual([
      "-scheme",
      "Reader",
      "test",
      "-destination",
      `platform=iOS Simulator,id=${device.udid}`,
    ]);
    const viaXcrun = await apple.shellTool({
      tool: "xcrun",
      args: ["--sdk", "iphonesimulator", "xcodebuild", "test-without-building"],
      cwd: root,
    });
    expect(viaXcrun.bin).toBe(path.join(root, "bin/xcodebuild"));
    expect(viaXcrun.args).toContain(`platform=iOS Simulator,id=${device.udid}`);
    for (const args of [
      ["test", "-destination", "platform=iOS Simulator,id=B0000000-0000-0000-0000-000000000002"],
      ["test", "-destination=id=B0000000-0000-0000-0000-000000000002"],
    ])
      await expect(apple.shellTool({ tool: "xcodebuild", args, cwd: root })).rejects.toThrow("does not belong");
    for (const target of ["all", "B0000000-0000-0000-0000-000000000002"])
      await expect(apple.shellTool({ tool: "xcrun", args: ["simctl", "shutdown", target], cwd: root })).rejects.toThrow(
        "does not belong",
      );
    expect(
      await apple.shellTool({ tool: "xcrun", args: ["simctl", "io", "booted", "screenshot", "screen.png"], cwd: root }),
    ).toMatchObject({ args: ["simctl", "io", device.udid, "screenshot", "screen.png"] });
    const listed = await apple.shellTool({ tool: "xcrun", args: ["simctl", "list", "--json"], cwd: root });
    expect(listed.stdout).toContain(device.udid);
    expect(listed.stdout).not.toContain("Another workspace");
    const mac = ["test", "-destination", "platform=macOS"];
    expect((await apple.shellTool({ tool: "xcodebuild", args: mac, cwd: root })).args).toEqual(mac);
    const clang = ["--sdk", "macosx", "clang", "--version"];
    expect((await apple.shellTool({ tool: "xcrun", args: clang, cwd: root })).args).toEqual(clang);
  });
  it("installs workspace shell wrappers without changing the Apple tools' original path", async () => {
    const originalPath = env.PATH;
    const original = await prepareHostEnvironment(root, env, "darwin");
    expect(env.TMPDIR).toBe(path.join(root, ".veltic/tmp"));
    expect(env.TMP).toBe(env.TMPDIR);
    expect(env.TEMP).toBe(env.TMPDIR);
    expect(env.PATH).toBe(`${root}/.veltic/bin:${originalPath}`);
    expect(original.PATH).toBe(originalPath);
    const script = await readFile(path.join(root, ".veltic/bin/xcodebuild"), "utf8");
    expect(script).toContain("apple-tool xcodebuild");
    expect(script).toContain('"$@"');
  });
  it("executes a shell test through the workspace wrapper with an explicit owned simulator", async () => {
    const original = await prepareHostEnvironment(root, env, "darwin");
    apple = createApple({ root, platform: "darwin", env: original });
    const socket = path.join(root, "shell.sock");
    env.VELTIC_AGENTD_SOCKET = socket;
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      try {
        res.end(JSON.stringify(await apple.shellTool(JSON.parse(Buffer.concat(chunks).toString("utf8")))));
      } catch (error) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: String(error) }));
      }
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    try {
      const child = spawn(path.join(root, ".veltic/bin/xcodebuild"), ["-scheme", "Reader", "test"], { env, cwd: root });
      children.push(child);
      let stderr = "";
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      expect(await new Promise((resolve) => child.on("close", resolve)), stderr).toBe(0);
      const called = (await calls()).find((c) => c[0] === "xcodebuild" && c.includes("test"));
      expect(called).toContain("platform=iOS Simulator,id=A0000000-0000-0000-0000-000000000001");
      expect(called).not.toContain("B0000000-0000-0000-0000-000000000002");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  it("names the Screen Recording permission and never supplies macOS input", async () => {
    const built = await apple.build({ platform: "macos" }, "mac-build-00001");
    expect(built.status).toBe("succeeded");
    expect(built.summary).toContain("Grant Screen Recording to Veltic Host in System Settings");
    const helper = await readFile(path.join(root, ".veltic/apple/capture.swift"), "utf8");
    expect(helper).toContain("owningApplication?.processID == Int32(CommandLine.arguments[2])");
    const app = JSON.parse(await readFile(path.join(root, ".veltic/apple/mac-app.json"), "utf8")) as { pid: number };
    await writeFile(
      path.join(root, ".veltic/apple/mac-app.json"),
      JSON.stringify({ ...app, pid: app.pid + 1, bundleId: "dev.veltic.reader" }),
    );
    await expect(apple.simulator({ action: "screenshot", platform: "macos" })).rejects.toThrow(
      "Its app process is not running",
    );
    await expect(apple.simulator({ action: "tap", platform: "macos", x: 1, y: 2 })).rejects.toThrow(
      "Synthetic input is unavailable",
    );
  });
  it("serializes fresh simulator creation and shuts down only its owned device", async () => {
    const [first, second] = await Promise.all([apple.ensureDevice(), apple.ensureDevice()]);
    expect(first.udid).toBe(second.udid);
    expect((await calls()).filter((c) => c[1] === "simctl" && c[2] === "create")).toHaveLength(1);
    expect((await calls()).filter((c) => c[1] === "simctl" && c[2] === "boot")).toHaveLength(1);
    await apple.close();
    expect((await calls()).filter((c) => c[1] === "simctl" && c[2] === "shutdown")).toEqual([
      ["xcrun", "simctl", "shutdown", first.udid],
    ]);
  });
  it("generates a missing Xcode project from project.yml before building", async () => {
    await mkdir(path.join(root, "gen"));
    await writeFile(path.join(root, "gen/project.yml"), "name: Sample\n");
    const result = await apple.build({ cwd: "gen" }, "gen-build-000001");
    expect(result.status, result.summary).toBe("succeeded");
    const commands = await calls();
    expect(commands.find((c) => c[0] === "xcodegen")).toContain("generate");
    expect(commands.findIndex((c) => c[0] === "xcodegen")).toBeLessThan(
      commands.findIndex((c) => c[0] === "xcodebuild" && c.at(-1) === "build"),
    );
  });
  it("does not regenerate when the Xcode project already exists", async () => {
    await writeFile(path.join(root, "reader/project.yml"), "name: Reader\n");
    const result = await apple.build({}, "gen-build-000002");
    expect(result.status, result.summary).toBe("succeeded");
    expect((await calls()).some((c) => c[0] === "xcodegen")).toBe(false);
  });

  it("waits for the app to reach the foreground before the build screenshot", async () => {
    await writeFile(path.join(root, "slow-foreground"), "1");
    const result = await apple.build({}, "test-build-foreground");
    expect(result.status, result.summary).toBe("succeeded");
    expect(result.image?.screen).toEqual({ width: 390, height: 844 });
    const describes = (await calls()).filter((c) => c[0] === "axe" && c[1] === "describe-ui");
    expect(describes.length).toBeGreaterThanOrEqual(3);
  });

  it("refuses Apple routes on Linux and preserves BSD and util-linux PTY syntax", async () => {
    const linux = createApple({ root, platform: "linux", env });
    expect(await linux.health()).toBeNull();
    await expect(linux.build()).rejects.toThrow("Needs a Mac with Xcode");
    await expect(linux.simulator({ action: "screenshot" })).rejects.toThrow("Needs a Mac with Xcode");
    expect(ptyCommand("echo hi", "darwin")).toBe("script -q /dev/null /bin/bash -c 'echo hi'");
    expect(ptyCommand("echo hi", "linux")).toBe("script -qfec 'echo hi' /dev/null");
    expect(nativeBuildSchema).toEqual(nativeBuildInputJsonSchema);
    expect(simulatorSchema).toEqual(simulatorInputJsonSchema);
  });
});
