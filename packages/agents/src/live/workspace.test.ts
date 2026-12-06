import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Agentd } from "@veltic/sandbox";
import type { WorkspaceBody } from "@veltic/shared";
import { describe, expect, it, vi } from "vitest";
import { CONTAINER_WORKSPACE, hasXcode, relativePath, type WorkspaceEnvironment } from "./common.ts";
import { CLIS, cliHome, velticNotes } from "./cli/specs.ts";
import { toolLabel } from "./cli/parse.ts";
import { repoOutline } from "./outline.ts";
import { sandboxTools } from "./pi-tools.ts";
import { systemPrompt } from "./prompt.ts";
import { runTool, TOOLS, toolsFor } from "./tools.ts";

const mac: WorkspaceEnvironment = {
  root: "/Users/builder/Library/Developer/Veltic/workspaces/w-1",
  agentdDir: "/Users/builder/Library/Application Support/Veltic Host/agentd",
  os: "darwin",
  arch: "arm64",
  host: true,
  apple: { xcode: "Xcode 27.0", axe: true, serveSim: true },
  android: null,
};
const execResult = { code: 0, stdout: "repo/file.ts:1:hello", stderr: "", timedOut: false };
const body: WorkspaceBody = {
  repos: ["repo"],
  branch: "private",
  collaborators: [],
  progress: "",
  usage: { model: 0, compute: 0, limit: 10 },
  files: {},
  terminals: [],
};
const invoke = (definition: ToolDefinition, params: Record<string, unknown>) =>
  definition.execute("test", params, undefined, undefined, {
    sessionManager: { getSessionId: () => "test", getSessionFile: () => undefined },
  } as unknown as Parameters<ToolDefinition["execute"]>[4]);

describe("workspace paths", () => {
  it("keeps container roots and strips only complete root prefixes", () => {
    expect(CONTAINER_WORKSPACE.root).toBe("/workspace");
    expect(CONTAINER_WORKSPACE.agentdDir).toBe("/opt/veltic");
    expect(relativePath("/workspace/repo/a.ts")).toBe("repo/a.ts");
    expect(relativePath(mac.root, mac.root)).toBe(".");
    expect(relativePath(`${mac.root}/repo/a.ts`, mac.root)).toBe("repo/a.ts");
    expect(relativePath(`${mac.root}-other/repo/a.ts`, mac.root)).toBe(`${mac.root}-other/repo/a.ts`);
  });

  it("uses the host root for pi reads, writes, shell commands and search", async () => {
    const fake = {
      exec: vi.fn<Agentd["exec"]>(async () => execResult),
      readFile: vi.fn<Agentd["readFile"]>(async () => ({ content: "hello\n" })),
      writeFiles: vi.fn<Agentd["writeFiles"]>(async () => ({ ok: true })),
    };
    const tools = sandboxTools(fake as unknown as Agentd, mac.root);
    const named = (name: string) => tools.find((t) => t.name === name)!;
    await invoke(named("read"), { path: `${mac.root}/repo/a.ts` });
    expect(fake.readFile).toHaveBeenCalledWith("repo/a.ts", { binary: false });
    await invoke(named("write"), { path: `${mac.root}/repo/b.ts`, content: "new" });
    expect(fake.writeFiles).toHaveBeenCalledWith({ "repo/b.ts": "new" });
    await invoke(named("bash"), { command: "pwd", description: "Show working directory" });
    expect(fake.exec).toHaveBeenCalledWith("pwd", { cwd: ".", timeoutMs: 600_000 });
    await invoke(named("grep"), { pattern: "hello", path: `${mac.root}/repo` });
    const search = fake.exec.mock.calls.at(-1)?.[0];
    expect(search).toContain("-e 'hello' 'repo'");
    expect(search).not.toContain("/workspace");
  });

  it("uses host paths in the legacy tools and repository outline", async () => {
    const fake = { readFile: vi.fn<Agentd["readFile"]>(async () => ({ content: "hello" })) };
    await runTool(
      fake as unknown as Agentd,
      {
        id: "read",
        type: "function",
        function: { name: "read_file", arguments: JSON.stringify({ path: `${mac.root}/repo/a.ts` }) },
      },
      ["repo"],
      mac.root,
    );
    expect(fake.readFile).toHaveBeenCalledWith("repo/a.ts");
    expect(repoOutline(["repo"], {}, mac.root)).toBe(`${mac.root}/repo: empty`);
    expect(toolLabel("write", { path: `${mac.root}/repo/a.ts` }, mac.root)).toBe("Wrote repo/a.ts");
    expect(toolsFor()).toEqual(TOOLS);
    expect(JSON.stringify(toolsFor(mac.root)).replaceAll(mac.root, "<host root>")).not.toContain("/workspace");
  });

  it("keeps repository ports and loopback binding with truthful network instructions", () => {
    const prompt = systemPrompt({ agentName: "Builder", projectName: "Web", repos: [], body });
    expect(prompt).toContain("repository's own command and declared port");
    expect(prompt).toContain("loopback binding");
    expect(prompt).toContain("outbound traffic is blocked by default except allowed hosts");
    expect(prompt).toContain("request_secrets");
    expect(prompt).toContain("network list");
    expect(prompt).not.toContain("Allow action");
    expect(prompt).not.toContain("on port 3000");
    const notes = velticNotes();
    expect(notes).toContain("declared port");
    expect(notes).toContain("loopback binding");
    expect(notes).toContain("outbound traffic is blocked by default");
  });

  it("does not describe a host as a container or promise the image's installed tools", () => {
    const prompt = systemPrompt({ agentName: "Builder", projectName: "Native", repos: [], body, workspace: mac });
    expect(prompt).toContain("runs on your Mac");
    expect(prompt).toContain(`Tool paths are relative to ${mac.root}`);
    expect(prompt).not.toContain("Linux sandbox");
    const linux = systemPrompt({
      agentName: "Builder",
      projectName: "Native",
      repos: [],
      body,
      workspace: { ...mac, os: "linux", apple: null },
    });
    expect(linux).toContain("runs on your Linux host");
  });
});

describe("official CLI paths", () => {
  it("keeps the container's MCP configuration and command unchanged", () => {
    expect(cliHome()).toBe("/workspace/.veltic/home");
    expect(CLIS.claude.setup("notes")).toEqual({
      ".claude/CLAUDE.md": "notes",
      ".claude/mcp.json": '{"mcpServers":{"veltic":{"command":"node","args":["/opt/veltic/mcp.mjs"]}}}',
    });
    expect(
      CLIS.claude.command(
        { n: 1, session: undefined, resume: false, model: undefined, mode: "build", extraDirs: [], images: [] },
        { prompt: "/workspace/.veltic/cli/prompt-1.md", out: "/o.jsonl", err: "/o.err" },
      ),
    ).toBe(
      "claude -p --output-format stream-json --verbose --include-partial-messages --permission-mode bypassPermissions --mcp-config '/workspace/.veltic/home/.claude/mcp.json' --strict-mcp-config < '/workspace/.veltic/cli/prompt-1.md' > '/o.jsonl' 2> '/o.err'",
    );
  });

  it("points every CLI at the host's MCP file and keeps HOME in the workspace", () => {
    expect(cliHome(mac)).toBe(`${mac.root}/.veltic/home`);
    const claude = CLIS.claude.setup("notes", mac);
    expect(JSON.parse(claude[".claude/mcp.json"]!).mcpServers.veltic.args).toEqual([`${mac.agentdDir}/mcp.mjs`]);
    for (const cli of [CLIS.codex, CLIS.grok]) {
      const config = Object.entries(cli.setup("notes", mac)).find(([key]) => key.endsWith("config.toml"))![1];
      expect(config).toContain(JSON.stringify(`${mac.agentdDir}/mcp.mjs`));
      expect(config).not.toContain("/opt/veltic");
    }
    const command = CLIS.claude.command(
      {
        n: 1,
        session: undefined,
        resume: false,
        model: undefined,
        mode: "build",
        extraDirs: [`${mac.root}/other`],
        images: [],
      },
      { prompt: `${mac.root}/prompt.md`, out: `${mac.root}/out`, err: `${mac.root}/err` },
      mac,
    );
    expect(command).toContain(`--mcp-config '${mac.root}/.veltic/home/.claude/mcp.json'`);
    expect(command).toContain(`--add-dir '${mac.root}/other'`);
    expect(command.replaceAll(mac.root, "<host root>")).not.toContain("/workspace");
  });

  it("adds native verification notes only on a Mac with Xcode", () => {
    expect(hasXcode(mac)).toBe(true);
    expect(velticNotes(mac)).toContain("xcode_build_run");
    expect(velticNotes(mac)).toContain("screen points, not screenshot pixels");
    expect(velticNotes({ ...mac, apple: null })).not.toContain("xcode_build_run");
    expect(velticNotes({ ...mac, os: "linux" })).not.toContain("xcode_build_run");
    expect(velticNotes()).not.toContain("xcode_build_run");
  });
});
