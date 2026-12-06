import { redactSecrets, type RedactionSecret } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { redactWorkspaceOutput } from "../redaction.ts";
import { sandboxTools } from "./pi-tools.ts";

const mocks = vi.hoisted(() => ({ resolve: vi.fn<(...args: unknown[]) => Promise<RedactionSecret[]>>() }));
vi.mock("@veltic/db", async (original) => ({
  ...(await original<typeof import("@veltic/db")>()),
  resolveRedactionSecrets: mocks.resolve,
}));
const workspace = { id: "workspace", accountId: "account", projectId: "project", ownerUserId: "owner" };
const secrets: RedactionSecret[] = [
  { name: "APP", value: "private-signing-value", mode: "app" },
  { name: "SHORT", value: "qz", mode: "brokered" },
  { name: "MULTILINE", value: "private-first-line\nprivate-second-line", mode: "app" },
  { name: "OVERLAP", value: "signing-value-other", mode: "app" },
];
const sanitize = (text: string, partial = false) => redactWorkspaceOutput({} as never, workspace, text, partial);

beforeEach(() => mocks.resolve.mockResolvedValue(secrets));

describe("streamed shell output redaction", () => {
  it.each([
    "private-signing-value",
    "qz",
    "private-first-line\nprivate-second-line",
    "private-first-line\\nprivate-second-line",
    "private-first-line",
    "private-second-line",
    "private-signing-value-other",
  ])("never reveals a secret split at any output boundary: %s", async (value) => {
    const complete = `setup complete\n${value}\ndone\n`;
    const final = redactSecrets(complete, secrets);
    for (let boundary = 0; boundary <= complete.length; boundary += 1) {
      const snapshot = await sanitize(complete.slice(0, boundary), true);
      expect(final.startsWith(snapshot), `unsafe output at ${boundary}: ${snapshot}`).toBe(true);
    }
    expect(await sanitize(complete)).toBe(final);
    expect(mocks.resolve).toHaveBeenCalledWith(expect.anything(), { ...workspace, workspaceId: workspace.id });
  });

  it("streams safe snapshots before exit and gives pi the final output once", async () => {
    let finish!: () => void;
    const waiting = new Promise<void>((resolve) => (finish = resolve));
    let completed = false;
    const fake = {
      execStream: vi.fn<Agentd["execStream"]>(async (_command, _options, update) => {
        await update({ stdout: "setup complete\nprivate-sign", stderr: "", output: "setup complete\nprivate-sign" });
        await waiting;
        const output = "setup complete\nprivate-signing-value\ndone\n";
        await update({ stdout: output, stderr: "", output });
        completed = true;
        return { code: 0, stdout: output, stderr: "", timedOut: false };
      }),
      exec: vi.fn<Agentd["exec"]>(),
    };
    const bash = sandboxTools(
      fake as unknown as Agentd,
      "/workspace",
      (text) => sanitize(text),
      (text) => sanitize(text, true),
    ).find((definition) => definition.name === "bash")!;
    const updates: string[] = [];
    const result = bash.execute(
      "call",
      { command: "run", description: "Run checks", timeout: 20 },
      undefined,
      (update) => updates.push(JSON.stringify(update)),
      undefined as never,
    );
    await expect.poll(() => updates.length).toBeGreaterThan(0);
    expect(completed).toBe(false);
    expect(updates[0]).toContain("setup complete");
    expect(updates.join("")).not.toContain("private-sign");
    finish();
    const output = JSON.stringify(await result);
    expect(output).toContain("[secret:APP]");
    expect(output).not.toContain("private-sign");
    expect(updates).toHaveLength(2);
    expect(updates.at(-1)).toContain("[secret:APP]");
    expect(fake.exec).not.toHaveBeenCalled();
    expect(fake.execStream).toHaveBeenCalledWith("run", { cwd: ".", timeoutMs: 20_000 }, expect.any(Function));
  });

  it("retains buffered execution when no prefix-aware sanitizer is supplied", async () => {
    const fake = {
      exec: vi.fn<Agentd["exec"]>(async () => ({
        code: 0,
        stdout: "private-signing-value",
        stderr: "",
        timedOut: false,
      })),
      execStream: vi.fn<Agentd["execStream"]>(),
    };
    const bash = sandboxTools(fake as unknown as Agentd, "/workspace", (text) => sanitize(text)).find(
      (definition) => definition.name === "bash",
    )!;
    const output = await bash.execute(
      "call",
      { command: "run", description: "Run checks" },
      undefined,
      undefined,
      undefined as never,
    );
    expect(JSON.stringify(output)).toContain("[secret:APP]");
    expect(fake.execStream).not.toHaveBeenCalled();
  });

  it("withholds a secret cut at the output cap instead of exposing the buffered tail", async () => {
    const fake = {
      execStream: vi.fn<Agentd["execStream"]>(async (_command, _options, update) => {
        await update({
          stdout: "signing-value\n",
          stderr: "",
          output: "setup complete\nprivate-sign",
          truncated: true,
        });
        return { code: 0, stdout: "signing-value\n", stderr: "", timedOut: false };
      }),
    };
    const bash = sandboxTools(
      fake as unknown as Agentd,
      "/workspace",
      (text) => sanitize(text),
      (text) => sanitize(text, true),
    ).find((definition) => definition.name === "bash")!;
    const updates: string[] = [];
    const result = await bash.execute(
      "call",
      { command: "run", description: "Run checks" },
      undefined,
      (update) => updates.push(JSON.stringify(update)),
      undefined as never,
    );
    expect(updates.join("")).not.toContain("private-sign");
    const output = JSON.stringify(result);
    expect(output).toContain("command output truncated");
    expect(output).not.toContain("private-sign");
    expect(output).not.toContain("signing-value");
  });
});
