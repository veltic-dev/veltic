import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CodingCli } from "@veltic/shared";
import { signinDetails } from "./run.ts";
import { changesFiles, MUSE_UNMETERED, parseLines, parserFor, toolLabel, type CliEvent } from "./parse.ts";
import { cliEnv, CLIS, quote } from "./specs.ts";

/* Real streams from each CLI doing the same small task: write hello.txt, cat it, say so. */
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.jsonl`, import.meta.url), "utf8");
const run = (cli: CodingCli) => {
  const parser = parserFor(cli);
  return [...parseLines(parser, fixture(cli)), ...parser.flush()];
};
const of = <T extends CliEvent["type"]>(events: CliEvent[], type: T) =>
  events.filter((e): e is Extract<CliEvent, { type: T }> => e.type === type);

describe("CLI event streams", () => {
  it("reads Claude Code's session, tools, reply, limits and usage", () => {
    const events = run("claude");
    expect(of(events, "session")[0]?.id).toBe("c443d253-441a-43d3-8ff4-652e6ebd45d9");
    const [tool] = of(events, "tool");
    expect(tool?.name).toBe("Bash");
    expect(toolLabel(tool!.name, tool!.input)).toMatch(/^Ran printf/);
    expect(of(events, "tool_end")).toEqual([{ type: "tool_end", id: tool!.id, failed: false }]);
    expect(
      of(events, "delta")
        .map((d) => d.text)
        .join(""),
    ).toContain("I created `hello.txt`");
    expect(of(events, "message").at(-1)?.text).toContain("which printed `hi`");
    expect(of(events, "limits")[0]).toMatchObject({ fiveHour: 0.13, week: 0.69 });
    expect(of(events, "usage")[0]).toMatchObject({ output: 163, cacheRead: 27032 });
    expect(events.at(-1)).toEqual({ type: "end", ok: true });
  });

  it("reads Codex's thread, commands, replies and usage", () => {
    const events = run("codex");
    expect(of(events, "session")[0]?.id).toBe("01a12e19-6836-7c62-9dd4-fce74aedae15");
    const tools = of(events, "tool");
    expect(tools.map((t) => toolLabel(t.name, t.input))).toEqual([
      "Ran printf 'hi\\\\n' > hello.txt",
      "Ran cat hello.txt",
    ]);
    expect(of(events, "tool_end").every((t) => !t.failed)).toBe(true);
    expect(of(events, "message").map((m) => m.text)).toHaveLength(2);
    expect(of(events, "usage")[0]).toMatchObject({ input: 2492, output: 109, cacheRead: 26496 });
    expect(events.at(-1)).toEqual({ type: "end", ok: true });
  });

  it("reads Grok Build's chunks as whole messages, its tools and its session", () => {
    const events = run("grok");
    expect(of(events, "message").map((m) => m.text)).toEqual([
      "I'll create `hello.txt` with the word hi, then show its contents.",
      "I created `hello.txt` containing the word hi and confirmed it with `cat hello.txt`.",
    ]);
    expect(of(events, "tool").map((t) => toolLabel(t.name, t.input))).toEqual([
      "Wrote probe/hello.txt",
      "Ran cat hello.txt",
    ]);
    expect(of(events, "tool_end")).toHaveLength(2);
    expect(of(events, "session")[0]?.id).toBe("01a12e19-9fc9-7e50-94c9-6e4435941089");
    expect(events.at(-1)).toEqual({ type: "end", ok: true });
  });

  it("skips lines that aren't events", () => {
    expect(parseLines(parserFor("codex"), "warning: something\n\n{not json")).toEqual([]);
  });

  it("reads Muse's MSP replies, edit facts, tools and session without inventing usage", () => {
    const events = run("muse");
    expect(of(events, "session")).toEqual([{ type: "session", id: "id-2" }]);
    expect(of(events, "message")).toEqual([{ type: "message", text: "ok" }]);
    expect(of(events, "delta")).toEqual([{ type: "delta", text: "ok" }]);
    expect(of(events, "tool").map((t) => toolLabel(t.name, t.input))).toEqual(["Wrote hello.txt", "Read a file"]);
    expect(of(events, "tool_end").every((e) => !e.failed)).toBe(true);
    expect(changesFiles("write_file")).toBe(true);
    expect(changesFiles("edit_file")).toBe(true);
    expect(of(events, "usage")).toEqual([]);
    expect(of(events, "unmetered")).toEqual([{ type: "unmetered", note: MUSE_UNMETERED }]);
    expect(events.at(-1)).toEqual({ type: "end", ok: true });
  });

  it("reports Muse's real MCP startup error and incomplete telemetry", () => {
    const parser = parserFor("muse");
    const events = parseLines(parser, fixture("muse-error"));
    expect(events.at(-1)).toMatchObject({
      type: "end",
      ok: false,
      message: expect.stringContaining("Required MCP server"),
    });
    expect(of(events, "unmetered")).toHaveLength(1);
    expect(parser.flush()).toEqual([]);
    const interrupted = parserFor("muse");
    parseLines(interrupted, fixture("muse").split("\n").slice(0, -2).join("\n"));
    expect(of(interrupted.flush(), "unmetered")).toHaveLength(1);
  });

  it("detects Muse's device page and code, including terminal formatting", () => {
    expect(
      signinDetails(
        CLIS.muse,
        "Open this page to sign in:\n\x1b[94mhttps://auth.meta.com/device?user_code=ABCD-EFGH\x1b[0m\nConfirm this code matches:\n  ABCD-EFGH",
      ),
    ).toEqual({
      url: "https://auth.meta.com/device?user_code=ABCD-EFGH",
      code: "ABCD-EFGH",
    });
    expect(signinDetails(CLIS.muse, "https://auth.meta.com.attacker.test/device ABCD-EFGH").url).toBeUndefined();
  });

  it("turns todo tools into Veltic's plan", () => {
    const parser = parserFor("claude");
    const line = JSON.stringify({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "TodoWrite",
            input: {
              todos: [
                { content: "Read the code", status: "completed" },
                { content: "Fix the bug", status: "in_progress" },
                { content: "Test it", status: "pending" },
              ],
            },
          },
        ],
      },
    });
    expect(of(parser.line(line), "plan")[0]?.items).toEqual([
      { text: "Read the code", status: "done" },
      { text: "Fix the bug", status: "in_progress" },
      { text: "Test it", status: "pending" },
    ]);
  });

  it("labels Veltic's MCP tools like Veltic's own agent", () => {
    expect(toolLabel("mcp__veltic__browser", { path: "/", viewport: "mobile" })).toBe("Looked at / on mobile");
    expect(toolLabel("mcp__veltic__start_app", { name: "web", port: 3000 })).toBe("Started web on port 3000");
  });
});

describe("CLI commands", () => {
  const files = { prompt: "/workspace/.veltic/cli/prompt-1.md", out: "/o.jsonl", err: "/o.err" };
  const base = { n: 1, model: undefined, mode: "build" as const, extraDirs: [], images: [] };

  it("starts Claude Code with a chosen session, then resumes it", () => {
    const first = CLIS.claude.command({ ...base, session: "s-1", resume: false, model: "claude-opus-5-5" }, files);
    expect(first).toContain("--session-id 's-1'");
    expect(first).toContain("--permission-mode bypassPermissions");
    expect(first).toContain("--model 'claude-opus-5-5'");
    expect(CLIS.claude.command({ ...base, session: "s-1", resume: true }, files)).toContain("--resume 's-1'");
  });

  it("runs Codex read-only outside Build mode, on resume too", () => {
    const resumed = CLIS.codex.command({ ...base, session: "th-1", resume: true, mode: "plan" }, files);
    expect(resumed).toMatch(/^codex exec resume 'th-1' --json/);
    expect(resumed).toContain(`-c ${quote('sandbox_mode="read-only"')}`);
    expect(resumed).not.toContain("dangerously");
  });

  it("quotes for the shell", () => {
    expect(quote("it's")).toBe(`'it'\\''s'`);
  });

  it("runs Muse headless and continues with the same session, images and all repositories", () => {
    const first = CLIS.muse.command(
      { ...base, session: "session-1", resume: false, extraDirs: ["/workspace/other"], images: ["/workspace/a'b.png"] },
      files,
    );
    expect(first).toContain("muse exec --json --approval-mode never --disable-sandbox");
    expect(first).toContain("--user-input-auto-resolve");
    expect(first).toContain("--model 'muse-wonder-full-1.0'");
    expect(first).toContain("--session-id 'session-1'");
    expect(first).toContain("--workspace '/workspace'");
    expect(first).toContain(`--image ${quote("/workspace/a'b.png")}`);
    expect(CLIS.muse.command({ ...base, session: "session-1", resume: true }, files)).toBe(
      first.replace(` --image ${quote("/workspace/a'b.png")}`, ""),
    );
    for (const mode of ["plan", "discuss"] as const) {
      const command = CLIS.muse.command({ ...base, session: "session-1", resume: true, mode }, files);
      expect(command).toContain("--disable-write --disable-shell");
      expect(command).toContain(`--reasoning-effort ${mode === "discuss" ? "medium" : "high"}`);
    }
    expect(cliEnv(CLIS.muse).MUSE_AUTH_PATH).toBe("/workspace/.veltic/home/.config/muse/auth.json");
    const settings = JSON.parse(CLIS.muse.setup("notes")[".config/muse/settings.json"]!);
    expect(settings).toMatchObject({
      schema_version: 1,
      mcpServers: { veltic: { type: "stdio", command: "node", args: ["/opt/veltic/mcp.mjs"], mode: "required" } },
    });
  });
});

it("recognizes edits through described MCP commands and nested MCP failures", () => {
  expect(changesFiles("mcp__veltic__run_command")).toBe(true);
  const parser = parserFor("codex");
  const events = parser.line(
    JSON.stringify({
      type: "item.completed",
      item: {
        id: "failed-mcp",
        type: "mcp_tool_call",
        server: "veltic",
        tool: "run_command",
        arguments: { command: "false", description: "Run check" },
        result: { isError: true },
        status: "completed",
      },
    }),
  );
  expect(events).toContainEqual({ type: "tool_end", id: "failed-mcp", failed: true });
});
