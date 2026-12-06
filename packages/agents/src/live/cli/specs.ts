import type { CodingCli, WorkMode } from "@veltic/shared";
import { CONTAINER_WORKSPACE, hasAndroid, hasXcode, type WorkspaceEnvironment } from "../common.ts";
import {
  SETUP_KEYS_INSTRUCTIONS,
  PREVIEW_INSTRUCTIONS,
  ENVIRONMENT_INSTRUCTIONS,
  REQUEST_HANDLING_INSTRUCTIONS,
  SETUP_PLAN_INSTRUCTIONS,
  STEP_COMMUNICATION_INSTRUCTIONS,
  FINAL_REPORT_INSTRUCTIONS,
} from "../prompt.ts";
import type { LiveIntegrationServer } from "../integrations.ts";

/* The official coding CLIs Veltic runs in a workspace's sandbox, unmodified (they're in the
   sandbox image, pinned). Each runs headless, one run per message, writing its JSON event
   stream to a file that the control plane follows (run.ts), so a restarted control plane
   doesn't interrupt the agent. Sign-in goes through the CLI's own flow inside the sandbox,
   and its credentials stay there, on the workspace's volume: Veltic never reads them.
   Veltic's tools reach every CLI through one stdio MCP server (agentd/mcp.mjs). */

/* HOME for every CLI run: sign-ins, sessions and settings live on the workspace's volume, so
   they survive a stopped or restarted sandbox. */
export const CLI_HOME = `${CONTAINER_WORKSPACE.root}/.veltic/home`;
export const cliHome = (workspace = CONTAINER_WORKSPACE) => `${workspace.root}/.veltic/home`;
/* Run files (prompts, event streams), relative to the workspace root. */
export const CLI_DIR = ".veltic/cli";
export const EVENTS_FILE = `${CLI_DIR}/events.jsonl`;
export const RUN_PROCESS = "agent-cli";
export const SIGNIN_PROCESS = "cli-signin";
const mcp = (workspace = CONTAINER_WORKSPACE) => ({ command: "node", args: [`${workspace.agentdDir}/mcp.mjs`] });

export interface RunSpec {
  n: number;
  /* The CLI's session to resume; on a first run, the id to give it where the CLI takes one. */
  session: string | undefined;
  resume: boolean;
  model: string | undefined;
  mode: WorkMode;
  /* Other repositories than the one it starts in, as absolute paths. */
  extraDirs: string[];
  images: string[];
}

export interface CliSpec {
  id: CodingCli;
  name: string;
  company: string;
  /* Exits 0 when the CLI is signed in. */
  status: string;
  /* Starts the CLI's own sign-in; it prints a page to open (and a code), then waits. */
  login: string;
  /* The sign-in page gives a code to paste back into the CLI (Claude Code), which needs a
     terminal; otherwise the owner enters the CLI's code on the page and it finishes alone. */
  paste: boolean;
  signinWaitMs?: number;
  /* Which printed link is the sign-in page. */
  signinUrl: RegExp;
  /* Veltic's model names to the CLI's; unlisted models use the CLI's default. */
  models: Record<string, string>;
  /* Files under CLI_HOME written before each run: settings, Veltic's MCP server, and
     Veltic's notes where the CLI reads a user's own instructions. */
  setup: (
    notes: string,
    workspace?: WorkspaceEnvironment,
    integrations?: LiveIntegrationServer[],
  ) => Record<string, string>;
  /* The shell command for one run: the prompt is read from `prompt`, events go to `out`. */
  command: (
    run: RunSpec,
    files: { prompt: string; out: string; err: string },
    workspace?: WorkspaceEnvironment,
  ) => string;
  /* A session id Veltic chooses for a first run, where the CLI accepts one. */
  presetSession: boolean;
}

export const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
const flag = (name: string, value: string | undefined) => (value ? ` ${name} ${quote(value)}` : "");

const tomlString = (text: string) => JSON.stringify(text);
const serverKey = (server: LiveIntegrationServer) => `${server.provider}_via_veltic`;
const integrationToml = (servers: LiveIntegrationServer[], headers: "http_headers" | "headers") =>
  servers.flatMap((server) => [
    `[mcp_servers.${tomlString(serverKey(server))}]`,
    `url = ${tomlString(server.url)}`,
    `[mcp_servers.${tomlString(serverKey(server))}.${headers}]`,
    `Authorization = ${tomlString(`Bearer ${server.token}`)}`,
    "",
  ]);

export const CLIS: Record<CodingCli, CliSpec> = {
  claude: {
    id: "claude",
    name: "Claude Code",
    company: "Anthropic",
    status: "claude auth status --json >/dev/null",
    login: "claude auth login --claudeai",
    paste: true,
    signinUrl: /^https:\/\/claude\.(com|ai)\/.*oauth\/authorize/,
    models: {
      "Claude Opus 5.5": "claude-opus-5-5",
      "Claude Sonnet 5.5": "claude-sonnet-5-5",
      "Claude Haiku 5.5": "claude-haiku-5-5",
      "Claude Fable 5.1": "claude-fable-5-1",
    },
    setup: (notes, workspace, integrations = []) => ({
      ".claude/CLAUDE.md": notes,
      ".claude/mcp.json": JSON.stringify({
        mcpServers: {
          veltic: mcp(workspace),
          ...Object.fromEntries(
            integrations.map((server) => [
              serverKey(server),
              {
                type: "http",
                url: server.url,
                headers: { Authorization: `Bearer ${server.token}` },
              },
            ]),
          ),
        },
      }),
    }),
    presetSession: true,
    command: (run, files, workspace) =>
      [
        "claude -p --output-format stream-json --verbose --include-partial-messages",
        `--permission-mode ${run.mode === "build" ? "bypassPermissions" : "plan"}`,
        `--mcp-config ${quote(`${cliHome(workspace)}/.claude/mcp.json`)} --strict-mcp-config`,
        flag("--model", run.model).trim(),
        run.resume ? `--resume ${quote(run.session!)}` : flag("--session-id", run.session).trim(),
        ...run.extraDirs.map((dir) => `--add-dir ${quote(dir)}`),
        `< ${quote(files.prompt)} > ${quote(files.out)} 2> ${quote(files.err)}`,
      ]
        .filter(Boolean)
        .join(" "),
  },
  codex: {
    id: "codex",
    name: "Codex",
    company: "OpenAI",
    status: "codex login status >/dev/null 2>&1",
    login: "codex login --device-auth",
    paste: false,
    signinUrl: /^https:\/\/auth\.openai\.com\//,
    models: { "GPT-6.1 Sol": "gpt-6.1-sol", "GPT-6 Astra": "gpt-6-astra", "GPT-6 Luna": "gpt-6-luna" },
    setup: (notes, workspace, integrations = []) => ({
      ".codex/AGENTS.md": notes,
      ".codex/config.toml": [
        "check_for_update_on_startup = false",
        "",
        "[mcp_servers.veltic]",
        `command = ${tomlString(mcp(workspace).command)}`,
        `args = [${mcp(workspace).args.map(tomlString).join(", ")}]`,
        "",
        ...integrationToml(integrations, "http_headers"),
      ].join("\n"),
    }),
    presetSession: false,
    command: (run, files) =>
      [
        run.resume ? `codex exec resume ${quote(run.session!)}` : "codex exec",
        "--json --skip-git-repo-check",
        /* resume has no -s, so read-only modes go through config. */
        run.mode === "build"
          ? "--dangerously-bypass-approvals-and-sandbox"
          : `-c ${quote('sandbox_mode="read-only"')} -c ${quote('approval_policy="never"')}`,
        flag("-m", run.model).trim(),
        ...run.images.map((image) => `-i ${quote(image)}`),
        `- < ${quote(files.prompt)} > ${quote(files.out)} 2> ${quote(files.err)}`,
      ]
        .filter(Boolean)
        .join(" "),
  },
  grok: {
    id: "grok",
    name: "Grok Build",
    company: "xAI",
    status: "! grok models 2>&1 | grep -qi 'not authenticated'",
    login: "grok login --device-auth",
    paste: false,
    signinUrl: /^https:\/\/accounts\.x\.ai\//,
    models: { "Grok 4.7": "grok-4.7", "Grok 4.7 Fast": "grok-4.7-build-fast" },
    setup: (notes, workspace, integrations = []) => ({
      ".grok/AGENTS.md": notes,
      ".grok/config.toml": [
        "[cli]",
        "auto_update = false",
        "",
        "[mcp_servers.veltic]",
        `command = ${tomlString(mcp(workspace).command)}`,
        `args = [${mcp(workspace).args.map(tomlString).join(", ")}]`,
        "",
        ...integrationToml(integrations, "headers"),
      ].join("\n"),
    }),
    presetSession: true,
    command: (run, files) =>
      [
        `grok --prompt-file ${quote(files.prompt)} --output-format streaming-json`,
        `--permission-mode ${run.mode === "build" ? "bypassPermissions" : "plan"}`,
        flag("-m", run.model).trim(),
        run.resume ? `--resume ${quote(run.session!)}` : flag("--session-id", run.session).trim(),
        `> ${quote(files.out)} 2> ${quote(files.err)}`,
      ]
        .filter(Boolean)
        .join(" "),
  },
  muse: {
    id: "muse",
    name: "Muse Code",
    company: "Meta",
    /* Muse has no auth-status subcommand. Check presence only; the CLI validates and
       refreshes its own credentials, and META_API_KEY takes priority inside Muse. */
    status: 'test -n "${META_API_KEY:-}" || test -s "$MUSE_AUTH_PATH"',
    login: "MUSE_LOGIN=1 muse login",
    paste: false,
    signinWaitMs: 120_000,
    signinUrl: /^https:\/\/auth\.meta\.com(?:\/|$)/,
    models: { "muse-wonder-full-1.0": "muse-wonder-full-1.0" },
    setup: (_notes, workspace, integrations = []) => ({
      ".config/muse/settings.json": JSON.stringify({
        schema_version: 1,
        mcpServers: {
          veltic: { type: "stdio", ...mcp(workspace), mode: "required" },
          ...Object.fromEntries(
            integrations.map((server) => [
              serverKey(server),
              { type: "streamable-http", url: server.url, headers: { Authorization: `Bearer ${server.token}` } },
            ]),
          ),
        },
      }),
    }),
    presetSession: true,
    command: (run, files, workspace) =>
      [
        "muse exec --json --approval-mode never --disable-sandbox --trust-workspace --user-input-auto-resolve",
        flag("--model", run.model ?? "muse-wonder-full-1.0").trim(),
        `--reasoning-effort ${run.mode === "discuss" ? "medium" : "high"}`,
        flag("--session-id", run.session).trim(),
        /* Muse has one workspace root, covering every repository in this private workspace. */
        `--workspace ${quote((workspace ?? CONTAINER_WORKSPACE).root)}`,
        ...(run.mode === "build" ? [] : ["--disable-write --disable-shell"]),
        ...run.images.map((path) => `--image ${quote(path)}`),
        `--prompt-file ${quote(files.prompt)} > ${quote(files.out)} 2> ${quote(files.err)}`,
      ].join(" "),
  },
};

export function cliEnv(spec: Pick<CliSpec, "id">, workspace = CONTAINER_WORKSPACE) {
  const home = cliHome(workspace);
  return {
    HOME: home,
    ...(spec.id === "muse"
      ? {
          XDG_CONFIG_HOME: `${home}/.config`,
          XDG_DATA_HOME: `${home}/.local/share`,
          XDG_CACHE_HOME: `${home}/.cache`,
          MUSE_AUTH_PATH: `${home}/.config/muse/auth.json`,
          MUSE_LOGIN: "0",
        }
      : {}),
  };
}

/* What Veltic tells every CLI about working here, where it reads its user's instructions. */
export const velticNotes = (workspace = CONTAINER_WORKSPACE) =>
  [
    "# Working inside Veltic",
    REQUEST_HANDLING_INSTRUCTIONS,
    PREVIEW_INSTRUCTIONS,
    ENVIRONMENT_INSTRUCTIONS,
    SETUP_PLAN_INSTRUCTIONS,
    STEP_COMMUNICATION_INSTRUCTIONS,
    FINAL_REPORT_INSTRUCTIONS,
    "Use Veltic MCP run_command for shell commands so each carries your short description. Use Veltic MCP plan with stable step ids to keep your checklist current.",
    "",
    "The owner follows your work in Veltic: your replies appear in a chat, and apps you start appear in a live preview beside it.",
    "",
    `- The repositories are checked out under ${workspace.root}, one folder each. Work in them directly. Veltic tracks your changes against the version it checked out. You may commit locally; don't push or add remotes.`,
    "- To show a web app or an API in the owner's preview, start it with the `start_app` tool from the `veltic` MCP server, using the repository's own command and declared port. Any app port is supported, including loopback binding (localhost or 127.0.0.1). Don't leave servers running in the background yourself: the preview only shows apps started with start_app. Read their output with `app_logs`.",
    "- Sandbox outbound traffic is blocked by default except allowed hosts, including package registries. When an app host is blocked, identify the service in one sentence and call request_secrets with secrets: [] and network: [{ host, why }]. Never ask for access in a free-text question.",
    "- Look at visible work with the `browser` tool before saying it's done (desktop, and mobile when the layout matters). One look per width is usually enough.",
    ...(hasXcode(workspace)
      ? [
          `- This workspace runs on a Mac with ${workspace.apple!.xcode}. Build iOS and macOS apps with the Veltic MCP tool xcode_build_run. It discovers the project and scheme when omitted, builds with workspace-specific DerivedData, and returns actual errors, warnings and a screenshot when capture is available.`,
          "- Verify iOS changes with simulator: screenshot, describe (the accessibility tree), tap by id, label or point, swipe, type, button and logs. Coordinates are screen points, not screenshot pixels; each screenshot reports both sizes. Test a flow before finishing. The owner's live simulator is in Preview. Only Veltic-created workspace simulators are used.",
          "- A successful native build is required before calling it built or running. If capture of a macOS app needs Screen Recording permission, report the permission request. macOS app input is not available.",
        ]
      : []),
    /* android */
    ...(hasAndroid(workspace)
      ? [
          "- This workspace runs on a host with the Android SDK. Build Android apps with the Veltic MCP tool android_build_run. It discovers the Gradle project and app module when omitted, boots this workspace's own emulator, installs and launches the app, and returns actual errors and a screenshot.",
          "- Verify Android changes with emulator: screenshot, describe (the uiautomator UI tree), tap by resource id, label or point, swipe, type, button (home, back) and logs. Coordinates are screen pixels. Test a flow before finishing. The owner's live emulator is in Preview. Only the workspace-owned AVD is used.",
          "- A successful Android build is required before calling it built or running.",
        ]
      : []),
    `- ${SETUP_KEYS_INSTRUCTIONS}`,
    "- When only the owner can decide something, call `ask_user` with a short question and up to four options, then end your turn.",
    "- Owner messages may start with a `[Veltic: ...]` note: that's Veltic telling you about the workspace, not the owner speaking.",
    "- Writing style: never use em dashes (—), in replies or in anything you write into the project. Use commas, colons, parentheses or separate sentences.",
    "- End with a short reply: what you changed, how you checked it, and anything left.",
    "",
  ].join("\n");
