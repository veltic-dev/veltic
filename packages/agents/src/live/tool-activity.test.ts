import { describe, expect, it } from "vitest";
import { toolFinished, toolStarted, toolUpdated } from "./tool-activity.ts";

const result = (text: string, code?: number) => ({
  content: [{ type: "text", text }],
  structuredContent: { exit_code: code },
});

describe("pi tool event shaping", () => {
  it("keeps a command and its identity through cumulative updates and its final exit", () => {
    const command = "pnpm test --filter " + "a-long-package-name/".repeat(12);
    const start = toolStarted("call-1", "bash", { command }, "/workspace", 1000);
    expect(start).toMatchObject({ id: "call-1", label: command, input: command, status: "running", output: "" });
    const update = toolUpdated(start, result("Installing\n"));
    const next = toolUpdated(update, result("Installing\nReady\n"));
    const end = toolFinished(next, result("Installing\nReady\nTests passed", 0), false, 2510);
    expect(end).toMatchObject({
      id: "call-1",
      status: "completed",
      exitCode: 0,
      durationMs: 2510,
      output: "Installing\nReady\nTests passed",
    });
    expect(start.output).toBe("");
    expect(toolUpdated(update, { content: [] })).toBe(update);
  });

  it("retains failed commands, exact exit codes and output without inventing success on timeout", () => {
    const start = toolStarted("call-2", "bash", { command: "pnpm test" }, "/workspace", 1000);
    expect(toolFinished(start, result("1 test failed", 2), true, undefined, 1200)).toMatchObject({
      status: "failed",
      exitCode: 2,
      durationMs: 200,
    });
    const timedOut = toolFinished(start, result("Command timed out"), true, 5000);
    expect(timedOut.status).toBe("failed");
    expect(timedOut).not.toHaveProperty("exitCode");
  });

  it.each(["read", "write", "edit", "ls", "grep", "browser", "start_app", "integration_lookup"])(
    "shapes %s as one tool activity with its input and output",
    (name) => {
      const start = toolStarted("call-3", name, { path: "/work/repo/src/app.ts", pattern: "token" }, "/work");
      const end = toolFinished(start, result("[secret:SESSION_SECRET]"), false, 15);
      expect(end.id).toBe(start.id);
      expect(end.output).toBe("[secret:SESSION_SECRET]");
    },
  );

  it("shows file paths relative to the workspace", () => {
    expect(toolStarted("read", "read", { path: "/work/repo/src/app.ts" }, "/work").label).toBe("Read repo/src/app.ts");
  });

  it("bounds text output and omits binary image bytes", () => {
    const start = toolStarted("call-4", "browser", {});
    const end = toolUpdated(start, {
      content: [
        { type: "image", data: "private-base64" },
        { type: "text", text: "a".repeat(50_000) },
      ],
    });
    expect(end.output.length).toBeLessThan(24_100);
    expect(end.output).toContain("Earlier output omitted");
    expect(JSON.stringify(end)).not.toContain("private-base64");
  });
});
