import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { Agentd, BrowseInput } from "@veltic/sandbox";
import {
  toolDescription,
  nativeBuildInput,
  nativeBuildInputJsonSchema,
  proposedTasks,
  proposedTasksJsonSchema,
  requestSecretInput,
  requestSecretInputJsonSchema,
  requestSecretsInput,
  requestSecretsInputJsonSchema,
  simulatorInput,
  simulatorInputJsonSchema,
  type NativeBuildInput,
  type NativeBuildResult,
  type NativeImage,
  type PlanItem,
  type ProposedTask,
  type SecretRequest,
  type SecretRequestsInput,
  type SimulatorInput,
  type SimulatorResult,
} from "@veltic/shared";
import { Type, type TSchema } from "typebox";
import { CONTAINER_WORKSPACE, hasAndroid, hasXcode, relativePath, type WorkspaceEnvironment } from "./common.ts";

/* pi's own tools, pointed at the workspace: every file and shell operation goes through
   agentd. pi keeps its tool prompts, edit matching and output limits. */
export const ROOT = CONTAINER_WORKSPACE.root;
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
const missing = (path: string) =>
  Object.assign(new Error(`ENOENT: no such file or directory, '${path}'`), { code: "ENOENT" });
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
const imageType = (path: string) => IMAGE_TYPES[path.split(".").pop()?.toLowerCase() ?? ""] ?? null;
const SEARCH_OUTPUT_LIMIT = 30_000;

export function sandboxTools(
  agentd: Agentd,
  root = ROOT,
  sanitize: (text: string) => Promise<string> = async (text) => text,
  sanitizePartial?: (text: string) => Promise<string>,
): ToolDefinition[] {
  const rel = (absolute: string) => relativePath(absolute, root);
  const exists = async (path: string) =>
    (await agentd.exec(`test -e ${quote(path)}`, { timeoutMs: 15_000 })).code === 0;
  /* Images come back as bytes, which pi's read tool shows to the model. */
  const readFile = async (path: string) => {
    const file = await agentd.readFile(rel(path), { binary: imageType(path) !== null });
    if (file.content !== null) return Buffer.from(file.content);
    if (file.base64) return Buffer.from(file.base64, "base64");
    throw file.missing ? missing(path) : new Error(`${path} isn't a text file.`);
  };
  const access = async (path: string) => {
    if (!(await exists(path))) throw missing(path);
  };
  const writeFile = async (path: string, content: string) => {
    await agentd.writeFiles({ [rel(path)]: content });
  };
  const isDirectory = async (path: string) => {
    const out = await agentd.exec(
      `if [ -d ${quote(path)} ]; then echo dir; elif [ -e ${quote(path)} ]; then echo file; fi`,
      {
        timeoutMs: 15_000,
      },
    );
    if (!out.stdout.trim()) throw missing(path);
    return out.stdout.trim() === "dir";
  };
  return [
    createReadToolDefinition(root, {
      operations: {
        readFile: async (path) => {
          const content = await readFile(path);
          return imageType(path) ? content : Buffer.from(await sanitize(content.toString("utf8")));
        },
        access,
        detectImageMimeType: async (path) => imageType(path),
      },
    }),
    createWriteToolDefinition(root, {
      operations: {
        writeFile,
        mkdir: async (dir) => {
          await agentd.exec(`mkdir -p ${quote(dir)}`, { timeoutMs: 15_000 });
        },
      },
    }),
    createEditToolDefinition(root, { operations: { readFile, writeFile, access } }),
    {
      ...createBashToolDefinition(root),
      parameters: Type.Object({
        command: Type.String(),
        description: Type.String({ minLength: 1, maxLength: 80, description: "Short plain description for the owner" }),
        timeout: Type.Optional(Type.Number()),
      }),
      execute: async (id, params, signal, onUpdate, context) => {
        toolDescription.parse((params as { description?: unknown }).description);
        const definition = createBashToolDefinition(root, {
          operations: {
            exec: async (command, cwd, { onData, timeout }) => {
              const options = { cwd: rel(cwd), timeoutMs: Math.min(timeout ?? 600, 900) * 1000 };
              let output: string | undefined;
              let truncated = false;
              const out =
                sanitizePartial && typeof agentd.execStream === "function"
                  ? await agentd.execStream(command, options, async (snapshot) => {
                      output = snapshot.output;
                      truncated = snapshot.truncated === true;
                      const safe = await sanitizePartial(output);
                      onUpdate?.({ content: [{ type: "text", text: safe }], details: undefined });
                    })
                  : await agentd.exec(command, options);
              const finalSanitize = truncated && sanitizePartial ? sanitizePartial : sanitize;
              const text = await finalSanitize(output ?? [out.stdout, out.stderr].filter(Boolean).join("\n"));
              if (text) onData(Buffer.from(text));
              if (truncated) onData(Buffer.from("\n[command output truncated]"));
              if (out.timedOut) onData(Buffer.from("\n[command timed out]"));
              return { exitCode: out.code };
            },
          },
        });
        return definition.execute(id, params as Parameters<typeof definition.execute>[1], signal, undefined, context);
      },
    },
    createLsToolDefinition(root, {
      operations: {
        exists,
        stat: async (path) => {
          const directory = await isDirectory(path);
          return { isDirectory: () => directory };
        },
        readdir: async (path) => {
          const out = await agentd.exec(`ls -A1 ${quote(path)}`, { timeoutMs: 15_000 });
          if (out.code) throw missing(path);
          return (await sanitize(out.stdout)).split("\n").filter(Boolean);
        },
      },
    }),
    createFindToolDefinition(root, {
      operations: {
        exists,
        glob: async (pattern, cwd, { ignore, limit }) => {
          const script = `const fs=require("fs");const [p,c,l,...ex]=process.argv.slice(1);let out=[];try{out=fs.globSync(p,{cwd:c,exclude:["**/node_modules/**","**/.git/**",...ex]})}catch(e){}console.log(out.slice(0,Number(l)).join("\\n"))`;
          const out = await agentd.exec(
            `node -e ${quote(script)} ${quote(pattern)} ${quote(cwd)} ${limit} ${ignore.map(quote).join(" ")}`,
            { timeoutMs: 30_000 },
          );
          return (await sanitize(out.stdout)).split("\n").filter(Boolean);
        },
      },
    }),
    grepTool(agentd, root, sanitize),
  ] as ToolDefinition[];
}

/* pi's grep runs ripgrep where pi runs, so Veltic's runs it in the sandbox (grep if the image
   has no ripgrep). */
function grepTool(agentd: Agentd, root: string, sanitize: (text: string) => Promise<string>) {
  return tool({
    name: "grep",
    label: "Search",
    description: `Search file contents with ripgrep. Respects .gitignore and skips node_modules and .git. Returns matching lines as path:line:text, relative to ${root}.`,
    parameters: Type.Object({
      pattern: Type.String({ description: "A regular expression, or plain text with literal: true" }),
      path: Type.Optional(Type.String({ description: `File or directory to search, default all of ${root}` })),
      glob: Type.Optional(Type.String({ description: "Only files matching this glob, e.g. *.tsx" })),
      ignoreCase: Type.Optional(Type.Boolean()),
      literal: Type.Optional(Type.Boolean()),
      context: Type.Optional(Type.Number({ description: "Lines of context around each match" })),
      limit: Type.Optional(Type.Number({ description: "Most lines to return, default 100" })),
    }),
    execute: async (_id, p) => {
      const target = quote(relativePath(p.path ? (p.path.startsWith("/") ? p.path : `${root}/${p.path}`) : root, root));
      const context = p.context ? Math.min(Math.max(0, Math.floor(p.context)), 10) : 0;
      const limit = Math.min(Math.max(1, Math.floor(p.limit ?? 100)), 500);
      const rg = [
        "rg --line-number --no-heading --color never --max-columns 300 --max-columns-preview",
        "--glob '!node_modules' --glob '!.git'",
        p.ignoreCase ? "-i" : "",
        p.literal ? "-F" : "",
        context ? `-C ${context}` : "",
        p.glob ? `--glob ${quote(p.glob)}` : "",
        `-e ${quote(p.pattern)} ${target}`,
      ];
      const grep = [
        "grep -rnI --exclude-dir=node_modules --exclude-dir=.git",
        p.ignoreCase ? "-i" : "",
        p.literal ? "-F" : "-E",
        context ? `-C ${context}` : "",
        p.glob ? `--include=${quote(p.glob)}` : "",
        `-e ${quote(p.pattern)} ${target}`,
      ];
      const join = (parts: string[]) => parts.filter(Boolean).join(" ");
      const out = await agentd.exec(
        `if command -v rg >/dev/null; then ${join(rg)}; else ${join(grep)}; fi | head -n ${limit}`,
        { timeoutMs: 60_000 },
      );
      const lines = (await sanitize(out.stdout)).trimEnd();
      const errorText = (await sanitize(out.stderr)).trim();
      if (!lines) return text(errorText ? `Search failed: ${errorText.slice(0, 500)}` : "No matches.");
      const capped = lines.length > SEARCH_OUTPUT_LIMIT ? `${lines.slice(0, SEARCH_OUTPUT_LIMIT)}\n…` : lines;
      const count = lines.split("\n").length;
      return text(
        count >= limit ? `${capped}\n[Showing the first ${limit} lines; narrow the search to see more.]` : capped,
      );
    },
  });
}

/* Veltic's own tools: things only Veltic knows or controls. */
export interface VelticToolHost {
  /* Opens an app in the sandbox's browser: what the model reads, and the screenshot it sees. */
  browse(input: BrowseRequest): Promise<{ text: string; image: string; mimeType: string }>;
  appleBuild?(input: NativeBuildInput): Promise<NativeBuildResult>;
  simulator?(input: SimulatorInput): Promise<SimulatorResult>;
  /* android */
  androidBuild?(input: NativeBuildInput): Promise<NativeBuildResult>;
  emulator?(input: SimulatorInput): Promise<SimulatorResult>;
  startApp(app: {
    name: string;
    description: string;
    repo?: string;
    recommended?: boolean;
    command: string;
    cwd: string;
    port: number;
    service: "web" | "api";
    restartPolicy?: "never" | "on-failure-once";
  }): Promise<string>;
  serveStatic?(input: {
    repo: string;
    dir: string;
    name: string;
    description: string;
    recommended?: boolean;
  }): Promise<string>;
  recommendPreview?(name: string, repo?: string): Promise<string>;
  appLogs(name: string): Promise<string>;
  ask(question: string, options: string[]): Promise<void>;
  requestSecret?(request: SecretRequest): Promise<void>;
  requestSecrets?(requests: SecretRequest[], network?: import("@veltic/shared").NetworkRequest[]): Promise<void>;
  detectConfiguration?(repository: string): Promise<unknown>;
  /* Saves the plan and returns what the agent reads back (the next step, or a correction). */
  plan(items: PlanItem[]): Promise<string>;
  taskContext(): Promise<string>;
  recordDecision(title: string, decision: string): Promise<void>;
  /* Proposes board tasks to the owner, who decides which to add; returns what the agent reads. */
  suggestTasks?(tasks: ProposedTask[]): Promise<string>;
}
export type BrowseRequest = Omit<BrowseInput, "port"> & { app?: string; port?: number };

/* Keeps each tool's parameter type, which an array of plain definitions would erase. */
const tool = <T extends TSchema>(definition: ToolDefinition<T>) => definition as unknown as ToolDefinition;
const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: undefined });

const STEP_ACTIONS = ["click", "fill", "press", "hover", "select", "scroll", "wait", "goto"] as const;

export function velticTools(host: VelticToolHost, workspace = CONTAINER_WORKSPACE): ToolDefinition[] {
  return [
    tool({
      name: "browser",
      label: "Browser",
      description:
        "Open an app running in your sandbox in a headless browser and look at it. Returns a screenshot, the page's text, and any console errors, failed requests and HTTP errors. Optionally run steps first (click, fill, press, select, hover, scroll, wait, goto) to check a flow; find elements by their visible text or a CSS selector. Each call opens a fresh page, so put a whole flow's steps in one call. Use it after visible changes, at desktop and mobile widths, and fix what looks wrong. This is your browser: don't install one or write screenshot scripts.",
      parameters: Type.Object({
        path: Type.Optional(Type.String({ description: "Path to open, e.g. /feed.html; default /" })),
        app: Type.Optional(Type.String({ description: "An app started with start_app; default the web app" })),
        port: Type.Optional(Type.Number({ description: "A port to open instead of a named app" })),
        viewport: Type.Optional(
          Type.Union([Type.Literal("desktop"), Type.Literal("tablet"), Type.Literal("mobile")], {
            description: "desktop 1280×800 (default), tablet 820×1180, mobile 390×844",
          }),
        ),
        colorScheme: Type.Optional(Type.Union([Type.Literal("light"), Type.Literal("dark")])),
        fullPage: Type.Optional(Type.Boolean({ description: "Capture the whole page, not just the first screen" })),
        actions: Type.Optional(
          Type.Array(
            Type.Object({
              action: Type.Union(STEP_ACTIONS.map((a) => Type.Literal(a))),
              text: Type.Optional(Type.String({ description: "Visible text, label or placeholder of the element" })),
              selector: Type.Optional(Type.String({ description: "CSS selector, instead of text" })),
              value: Type.Optional(Type.String({ description: "Text to fill, or the option to select" })),
              key: Type.Optional(Type.String({ description: "Key to press: Enter, Tab, Escape, ArrowDown…" })),
              path: Type.Optional(Type.String({ description: "Path for goto" })),
              ms: Type.Optional(Type.Number({ description: "Milliseconds for wait, at most 5000" })),
              y: Type.Optional(Type.Number({ description: "Pixels to scroll down" })),
            }),
            { maxItems: 20 },
          ),
        ),
      }),
      execute: async (_id, p) => {
        const result = await host.browse(p);
        return {
          content: [
            { type: "text" as const, text: result.text },
            { type: "image" as const, data: result.image, mimeType: result.mimeType },
          ],
          details: undefined,
        };
      },
    }),
    tool({
      name: "start_app",
      label: "Start app",
      description:
        "Start or restart a long-running app process (a dev server) so the owner sees it in Veltic's preview. Keep the repository's declared port and command. Any app port and loopback binding are supported. Returns the first lines of its output.",
      parameters: Type.Object({
        name: Type.String({ description: "Short process name, e.g. site, with-waitlist or mockups" }),
        description: Type.String({ minLength: 1, maxLength: 80 }),
        repo: Type.Optional(Type.String()),
        recommended: Type.Optional(Type.Boolean()),
        command: Type.String({ description: "The repository's own start command, e.g. pnpm dev" }),
        cwd: Type.String({ description: `Repository directory under ${workspace.root}, e.g. my-app` }),
        port: Type.Number({ description: "The port it listens on" }),
        service: Type.Union([Type.Literal("web"), Type.Literal("api")]),
        restartPolicy: Type.Optional(Type.Union([Type.Literal("never"), Type.Literal("on-failure-once")])),
      }),
      execute: async (_id, p) => {
        toolDescription.parse(p.description);
        return text(await host.startApp(p));
      },
    }),
    tool({
      name: "serve_static",
      label: "Start static preview",
      description: "Serve static HTML on a free port as a named preview, without installing a server.",
      parameters: Type.Object({
        repo: Type.String(),
        dir: Type.String(),
        name: Type.String(),
        description: Type.String({ minLength: 1, maxLength: 80 }),
        recommended: Type.Optional(Type.Boolean()),
      }),
      execute: async (_id, p) => {
        toolDescription.parse(p.description);
        if (!host.serveStatic) throw new Error("Static previews are unavailable.");
        return text(await host.serveStatic(p));
      },
    }),
    tool({
      name: "recommend_preview",
      label: "Recommend preview",
      description: "Choose the app the owner should open first.",
      parameters: Type.Object({ name: Type.String(), repo: Type.Optional(Type.String()) }),
      execute: async (_id, p) => {
        if (!host.recommendPreview) throw new Error("Preview recommendation is unavailable.");
        return text(await host.recommendPreview(p.name, p.repo));
      },
    }),
    tool({
      name: "app_logs",
      label: "App logs",
      description: "Read the latest output of an app process started with start_app.",
      parameters: Type.Object({ name: Type.String() }),
      execute: async (_id, p) => text(await host.appLogs(p.name)),
    }),
    ...nativeTools(host, workspace),
    tool({
      name: "ask_user",
      label: "Ask the owner",
      description:
        "Ask the owner a question when a decision really needs them. For API keys or other secrets, use request_secrets instead. The question is shown to them and your turn ends; their answer arrives as their next message. Offer two to four short options when the choice is clear. Don't call other tools after this.",
      parameters: Type.Object({
        question: Type.String(),
        options: Type.Optional(Type.Array(Type.String(), { maxItems: 4 })),
      }),
      execute: async (_id, p) => {
        await host.ask(p.question, p.options ?? []);
        return text("The owner sees your question. End your turn now; their answer will arrive as their next message.");
      },
    }),
    tool({
      name: "detect_configuration",
      label: "Check configuration",
      description:
        "After reading a repository, detect required and optional environment variables, source locations, suggested modes and hosts, and platform bindings. Returns metadata only; already configured names are excluded.",
      parameters: Type.Object({
        repository: Type.String({ description: "Repository directory relative to the workspace" }),
      }),
      execute: async (_id, input) => {
        if (!host.detectConfiguration) throw new Error("Configuration detection is unavailable in this workspace.");
        return text(JSON.stringify(await host.detectConfiguration(input.repository)));
      },
    }),
    tool({
      name: "request_secrets",
      label: "Request keys",
      description:
        "Request all missing keys at once in Veltic's secure Keys panel, with a reason and source locations for each. Never ask for values in chat. Keep installing, building and doing work that does not need these keys while the owner responds. Repeating updates the workspace's one open keys question; only a names-only confirmation follows.",
      parameters: Type.Unsafe<SecretRequestsInput>(requestSecretsInputJsonSchema),
      execute: async (_id, input) => {
        if (!host.requestSecrets) throw new Error("Secure secret requests are unavailable in this workspace.");
        const request = requestSecretsInput.parse(input);
        await host.requestSecrets(request.secrets, request.network);
        return text(
          "The owner sees all requested keys in the secure Keys panel. Continue work that does not need them; their confirmation contains names, modes and hosts only.",
        );
      },
    }),
    tool({
      name: "request_secret",
      label: "Request a secret",
      description:
        "Request an API key or other secret by its environment variable name. Explain why it is needed and suggest destination hosts when known. Veltic shows a secure secret field to the owner. Never ask them to paste a secret in chat. Prefer request_secrets to collect all missing keys at once. Continue work that does not need this key; confirmations contain names, modes and hosts only.",
      parameters: Type.Unsafe<SecretRequest>(requestSecretInputJsonSchema),
      execute: async (_id, input) => {
        if (!host.requestSecret) throw new Error("Secure secret requests are unavailable in this workspace.");
        await host.requestSecret(requestSecretInput.parse(input));
        return text(
          "The owner sees a secure secret request. Continue work that does not need it; their confirmation contains metadata only.",
        );
      },
    }),
    tool({
      name: "plan",
      label: "Plan",
      description:
        "Your checklist for the owner's current request, shown to them as you work. Use it for any request with three or more steps. Send the whole list every time. Mark exactly one item in_progress while you work on it, and mark it done as soon as it's finished, before starting the next. If a step turns out to be unnecessary, mark it dropped with a short note saying why. Finish a request only when every item is done or dropped.",
      parameters: Type.Object({
        items: Type.Array(
          Type.Object({
            id: Type.Optional(Type.String({ description: "Stable step identifier" })),
            text: Type.String({ description: "One concrete step, in a few words" }),
            status: Type.Union([
              Type.Literal("pending"),
              Type.Literal("in_progress"),
              Type.Literal("done"),
              Type.Literal("dropped"),
            ]),
            note: Type.Optional(Type.String({ description: "Why it was dropped, or what came of it" })),
          }),
          { minItems: 1, maxItems: 12 },
        ),
      }),
      execute: async (_id, p) => text(await host.plan(p.items)),
    }),
    tool({
      name: "get_task_context",
      label: "Task context",
      description:
        "Read the shared task this workspace is for, the project's brief, and the decisions recorded for this project. Use it when you start, and when you're unsure what's in scope.",
      parameters: Type.Object({}),
      execute: async () => text(await host.taskContext()),
    }),
    tool({
      name: "record_decision",
      label: "Record decision",
      description:
        "Record a decision or an assumption so it lasts beyond this conversation: the owner sees it in their project notes, and future agents read it through get_task_context.",
      parameters: Type.Object({ title: Type.String(), decision: Type.String() }),
      execute: async (_id, p) => {
        await host.recordDecision(p.title, p.decision);
        return text("Recorded.");
      },
    }),
    tool({
      name: "suggest_tasks",
      label: "Suggest tasks",
      description:
        "Propose one to five tasks for the project's shared board, each a short title and a sentence of detail. The owner sees them as suggestions and picks which to add; nothing reaches the board until they accept, so don't wait for an answer. Use it when a first version runs, or when you notice worthwhile work outside the current request. Don't use it for the steps of the current request; that's what plan is for.",
      parameters: Type.Unsafe<{ tasks: Array<{ title: string; detail?: string }> }>(proposedTasksJsonSchema),
      execute: async (_id, input) => {
        if (!host.suggestTasks) throw new Error("Suggesting tasks is unavailable in this workspace.");
        return text(await host.suggestTasks(proposedTasks.parse(input).tasks));
      },
    }),
  ];
}

const nativeContent = (summary: string, image?: Partial<NativeImage>) => ({
  content: [
    {
      type: "text" as const,
      text: [
        summary,
        image?.screen && image.viewport
          ? `Screen: ${image.screen.width}×${image.screen.height} points. Screenshot: ${image.viewport.width}×${image.viewport.height} pixels. Aim in screen points.`
          : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
    ...(image?.image && image.mimeType
      ? [{ type: "image" as const, data: image.image, mimeType: image.mimeType }]
      : []),
  ],
  details: undefined,
});

function nativeTools(host: VelticToolHost, workspace: WorkspaceEnvironment): ToolDefinition[] {
  /* android: the emulator tools join the Xcode tools when the host has the SDK. */
  return [...appleTools(host, workspace), ...androidTools(host, workspace)];
}
function appleTools(host: VelticToolHost, workspace: WorkspaceEnvironment): ToolDefinition[] {
  if (!hasXcode(workspace) || !host.appleBuild || !host.simulator) return [];
  const build = host.appleBuild;
  const simulator = host.simulator;
  return [
    tool({
      name: "xcode_build_run",
      label: "Build and run",
      description:
        "Build and run an iOS simulator app or a macOS app with Xcode. Uses workspace-specific DerivedData, SourcePackages and result bundles. Omit project and scheme to discover them. Returns the actual build status, compact errors and warnings, and a screenshot when capture is available. Use simulator to verify the iOS flow afterward. macOS app capture needs Screen Recording permission; macOS app input is not available.",
      parameters: Type.Unsafe<NativeBuildInput>(nativeBuildInputJsonSchema),
      execute: async (_id, input) => {
        const result = await build(nativeBuildInput.parse(input));
        return nativeContent(`Build ${result.status}.\n${result.summary}`, result.image);
      },
    }),
    tool({
      name: "simulator",
      label: "Simulator",
      description:
        "Inspect and interact with the workspace's iOS Simulator: screenshot, describe (accessibility tree), tap by id, label or point, swipe from x/y to toX/toY, type text, button (home, lock or side-button), or logs. Also boot, launch, terminate or start the live stream. Only workspace-owned simulators are used. Coordinates are screen points; screenshots report both point and pixel sizes.",
      parameters: Type.Unsafe<SimulatorInput>(simulatorInputJsonSchema),
      execute: async (_id, input) => {
        const result = await simulator(simulatorInput.parse(input));
        return nativeContent([result.summary, result.tree].filter(Boolean).join("\n\n"), result);
      },
    }),
  ];
}
/* android */
function androidTools(host: VelticToolHost, workspace: WorkspaceEnvironment): ToolDefinition[] {
  if (!hasAndroid(workspace) || !host.androidBuild || !host.emulator) return [];
  const build = host.androidBuild;
  const emulator = host.emulator;
  return [
    tool({
      name: "android_build_run",
      label: "Build and run (Android)",
      description:
        "Build and run an Android app with Gradle in this workspace's own emulator. Omit project and scheme to discover them (scheme is the app module, usually app). Boots the workspace AVD headless, installs with adb and launches the main activity. Returns the actual build status, compact errors and a screenshot. Use emulator to verify the flow afterward.",
      parameters: Type.Unsafe<NativeBuildInput>(nativeBuildInputJsonSchema),
      execute: async (_id, input) => {
        const result = await build({ ...nativeBuildInput.parse(input), platform: "android" });
        return nativeContent(`Build ${result.status}.\n${result.summary}`, result.image);
      },
    }),
    tool({
      name: "emulator",
      label: "Emulator",
      description:
        "Inspect and interact with the workspace's Android emulator: screenshot, describe (the uiautomator UI tree), tap by resource id, label or point, swipe from x/y to toX/toY, type text, button (home or back), or logs (logcat, read with app_logs as android-logs). Also boot, launch or terminate. Only the workspace-owned AVD is used. Coordinates are screen pixels; screenshots report the pixel size.",
      parameters: Type.Unsafe<SimulatorInput>(simulatorInputJsonSchema),
      execute: async (_id, input) => {
        const result = await emulator({ ...simulatorInput.parse(input), platform: "android" });
        return nativeContent([result.summary, result.tree].filter(Boolean).join("\n\n"), result);
      },
    }),
  ];
}

/* What Veltic watches and adds around every tool call: modes enforced before a call, each
   call recorded for the loop and progress guards, and pending reminders appended to the
   result the model reads (the way coding harnesses keep a model on track mid-turn). */
export interface ToolGuard {
  /* A reason to refuse the call, or null to let it run. */
  before(name: string, params: unknown): string | null;
  after(name: string, params: unknown, failed: boolean): void;
  /* Reminders to show the model now, consumed once. */
  reminders(): string[];
}
const withReminders = (reminders: string[]) =>
  reminders.length ? `\n\n${reminders.map((r) => `<veltic-reminder>${r}</veltic-reminder>`).join("\n")}` : "";

export function guarded(tools: ToolDefinition[], guard: ToolGuard): ToolDefinition[] {
  return tools.map((definition) => ({
    ...definition,
    execute: async (id, params, signal, onUpdate, ctx) => {
      const refused = guard.before(definition.name, params);
      if (refused) {
        guard.after(definition.name, params, true);
        throw new Error(refused + withReminders(guard.reminders()));
      }
      try {
        const result = await definition.execute(id, params, signal, onUpdate, ctx);
        guard.after(definition.name, params, false);
        const extra = withReminders(guard.reminders());
        return extra
          ? { ...result, content: [...result.content, { type: "text" as const, text: extra.trimStart() }] }
          : result;
      } catch (error) {
        guard.after(definition.name, params, true);
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(message + withReminders(guard.reminders()), { cause: error });
      }
    },
  })) as ToolDefinition[];
}
