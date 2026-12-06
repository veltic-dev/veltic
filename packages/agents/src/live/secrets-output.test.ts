import { redactSecrets } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import { describe, expect, it, vi } from "vitest";
import { runTool } from "./tools.ts";
import { sandboxTools } from "./pi-tools.ts";

const value = "private_application_signing_value_12345";
const values = [{ name: "APP_KEY", value, mode: "app" as const }];
const sanitize = (text: string) => redactSecrets(text, values);
const agent = () => ({
  exec: vi.fn<Agentd["exec"]>(async () => ({
    code: 0,
    stdout: `${value}${"x".repeat(5995)}`,
    stderr: "",
    timedOut: false,
  })),
});

describe("secret redaction before output limits", () => {
  it("redacts command output and tool labels before truncation", async () => {
    const fake = agent();
    const command = `echo ${"x".repeat(68)}${value}`;
    const effect = await runTool(
      fake as unknown as Agentd,
      {
        id: "call",
        type: "function",
        function: { name: "run", arguments: JSON.stringify({ command, description: "Verify secret redaction" }) },
      },
      ["repo"],
      "/workspace",
      sanitize,
    );
    expect(fake.exec).toHaveBeenCalledWith(command, { cwd: "repo", timeoutMs: 180000 });
    expect(effect.result).not.toContain(value);
    expect(effect.result).not.toContain(value.slice(-6));
    expect(effect.note).not.toContain(value.slice(0, 6));
  });

  it("redacts pi bash output before pi applies its own output limits", async () => {
    const fake = agent();
    const bash = sandboxTools(fake as unknown as Agentd, "/workspace", async (text) => sanitize(text)).find(
      (tool) => tool.name === "bash",
    )!;
    const result = await bash.execute(
      "call",
      { command: "print-key", description: "Verify secret redaction" },
      undefined,
      undefined,
      undefined as never,
    );
    expect(JSON.stringify(result)).not.toContain(value);
    expect(JSON.stringify(result)).toContain("[secret:APP_KEY]");
  });
});
