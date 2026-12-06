import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { CONTAINER_WORKSPACE } from "./common.ts";
import { Discipline } from "./discipline.ts";
import { velticTools, type VelticToolHost } from "./pi-tools.ts";

const mac = {
  ...CONTAINER_WORKSPACE,
  os: "darwin",
  host: true,
  apple: { xcode: "Xcode 27.0", axe: true, serveSim: true },
};
const image = {
  image: "aW1hZ2U=",
  mimeType: "image/jpeg",
  url: "simulator://workspace-device",
  screen: { width: 402, height: 874 },
  viewport: { width: 368, height: 800 },
};
const host = () =>
  ({
    browse: vi.fn<VelticToolHost["browse"]>(),
    startApp: vi.fn<VelticToolHost["startApp"]>(),
    appLogs: vi.fn<VelticToolHost["appLogs"]>(),
    ask: vi.fn<VelticToolHost["ask"]>(),
    plan: vi.fn<VelticToolHost["plan"]>(),
    taskContext: vi.fn<VelticToolHost["taskContext"]>(),
    recordDecision: vi.fn<VelticToolHost["recordDecision"]>(),
    appleBuild: vi.fn<NonNullable<VelticToolHost["appleBuild"]>>(async () => ({
      status: "succeeded",
      summary: "Installed and launched App",
      image,
    })),
    simulator: vi.fn<NonNullable<VelticToolHost["simulator"]>>(async () => ({
      summary: "UI tree",
      tree: "Continue (button)",
      ...image,
    })),
  }) satisfies VelticToolHost;
const invoke = (definition: ToolDefinition, params: Record<string, unknown>) =>
  definition.execute("test", params, undefined, undefined, {} as Parameters<ToolDefinition["execute"]>[4]);

describe("native pi tools", () => {
  it("offers native tools only for a Mac with Xcode and a native tool host", () => {
    const names = (workspace = CONTAINER_WORKSPACE) => velticTools(host(), workspace).map((t) => t.name);
    expect(names()).not.toContain("simulator");
    expect(names(mac)).toContain("xcode_build_run");
    expect(names(mac)).toContain("simulator");
    expect(names({ ...mac, apple: null })).not.toContain("simulator");
    expect(names({ ...mac, os: "linux" })).not.toContain("simulator");
    expect(velticTools({ ...host(), simulator: undefined }, mac).map((t) => t.name)).not.toContain("simulator");
  });

  it("returns the actual build result and an image with point dimensions", async () => {
    const target = host();
    const build = velticTools(target, mac).find((t) => t.name === "xcode_build_run")!;
    const result = await invoke(build, { cwd: "app", scheme: "App" });
    expect(target.appleBuild).toHaveBeenCalledWith({ cwd: "app", scheme: "App" });
    expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("Build succeeded") });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining("402×874 points") });
    expect(result.content[1]).toEqual({ type: "image", data: image.image, mimeType: image.mimeType });
    target.appleBuild.mockResolvedValueOnce({ status: "failed", summary: "Swift compilation failed", image });
    const failed = await invoke(build, { cwd: "app" });
    expect(failed.content[0]).toMatchObject({ text: expect.stringContaining("Build failed") });
    expect(failed.content[0]).toMatchObject({ text: expect.stringContaining("Swift compilation failed") });
  });

  it("validates input once with the shared schema and returns UI and screenshot content", async () => {
    const target = host();
    const simulator = velticTools(target, mac).find((t) => t.name === "simulator")!;
    const result = await invoke(simulator, { action: "tap", x: 120, y: 300 });
    expect(target.simulator).toHaveBeenCalledWith({ action: "tap", x: 120, y: 300 });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining("Continue (button)") });
    expect(result.content[1]).toMatchObject({ type: "image", data: image.image });
    await expect(invoke(simulator, { action: "tap", x: -1 })).rejects.toThrow(/Too small/);
    expect(target.simulator).toHaveBeenCalledTimes(1);
  });

  it("allows observation and refuses builds and input in Plan and Discuss modes", () => {
    const d = new Discipline();
    for (const mode of ["plan", "discuss"] as const) {
      d.setMode(mode);
      expect(d.before("xcode_build_run")).toContain(mode === "plan" ? "Plan mode" : "Discuss mode");
      for (const action of ["screenshot", "describe", "logs"]) expect(d.before("simulator", { action })).toBeNull();
      for (const action of ["tap", "swipe", "type", "button", "boot", "launch", "terminate", "stream"])
        expect(d.before("simulator", { action })).not.toBeNull();
    }
    d.setMode("build");
    expect(d.before("xcode_build_run")).toBeNull();
    expect(d.before("simulator", { action: "tap" })).toBeNull();
  });
});
