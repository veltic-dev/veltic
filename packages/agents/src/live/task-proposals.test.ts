import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Agentd } from "@veltic/sandbox";
import { describe, expect, it, vi } from "vitest";
import { velticTools, type VelticToolHost } from "./pi-tools.ts";
import { runTool, toolsFor } from "./tools.ts";

const call = (args: unknown) => ({
  id: "c1",
  type: "function" as const,
  function: { name: "suggest_tasks", arguments: JSON.stringify(args) },
});
const host = (suggestTasks?: VelticToolHost["suggestTasks"]) =>
  ({
    browse: vi.fn<VelticToolHost["browse"]>(),
    startApp: vi.fn<VelticToolHost["startApp"]>(),
    appLogs: vi.fn<VelticToolHost["appLogs"]>(),
    ask: vi.fn<VelticToolHost["ask"]>(),
    plan: vi.fn<VelticToolHost["plan"]>(),
    taskContext: vi.fn<VelticToolHost["taskContext"]>(),
    recordDecision: vi.fn<VelticToolHost["recordDecision"]>(),
    ...(suggestTasks ? { suggestTasks } : {}),
  }) satisfies VelticToolHost;
const invoke = (definition: ToolDefinition, params: unknown) =>
  definition.execute("test", params as never, undefined, undefined, {} as Parameters<ToolDefinition["execute"]>[4]);

describe("suggest_tasks", () => {
  it("hands validated tasks to the host in pi and never creates them itself", async () => {
    const suggestTasks = vi.fn<NonNullable<VelticToolHost["suggestTasks"]>>(async () => "Shown to the owner.");
    const tool = velticTools(host(suggestTasks)).find((t) => t.name === "suggest_tasks")!;
    const result = await invoke(tool, { tasks: [{ title: "  Add search  " }] });
    expect(suggestTasks).toHaveBeenCalledWith([{ title: "Add search", detail: "" }]);
    expect(result.content).toEqual([{ type: "text", text: "Shown to the owner." }]);
    await expect(invoke(tool, { tasks: [] })).rejects.toThrow(/expected array to have >=1/);
    const missing = velticTools(host()).find((t) => t.name === "suggest_tasks")!;
    await expect(invoke(missing, { tasks: [{ title: "x" }] })).rejects.toThrow(/unavailable/);
  });

  it("returns the proposal as an effect in the minimal loop", async () => {
    expect(toolsFor().some((t) => t.function.name === "suggest_tasks")).toBe(true);
    const effect = await runTool({} as Agentd, call({ tasks: [{ title: "A", detail: "B" }, { title: "C" }] }), []);
    expect(effect.suggest).toEqual([
      { title: "A", detail: "B" },
      { title: "C", detail: "" },
    ]);
    expect(effect.result).toContain("Nothing is added until they accept");
    const bad = await runTool({} as Agentd, call({ tasks: Array.from({ length: 6 }, () => ({ title: "x" })) }), []);
    expect(bad.result).toMatch(/^Error:/);
    expect(bad.suggest).toBeUndefined();
  });
});
