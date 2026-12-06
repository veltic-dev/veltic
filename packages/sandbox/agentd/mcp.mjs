/* Veltic's tools for coding CLIs (Claude Code, Codex, Grok Build) running in the sandbox: a
   stdio MCP server that each CLI starts. It starts preview apps and reads their output,
   opens them in the sandbox's headless browser, and asks the owner a question, through
   agentd's local socket. What the owner should see (a screenshot, a question, an app) is
   appended to /workspace/.veltic/cli/events.jsonl, which the control plane follows.
   No dependencies; Node 22 or later. */
import { createHash } from "node:crypto";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { nativeBuildSchema, requestSecretSchema, requestSecretsSchema, simulatorSchema } from "./inputs.mjs";

import { detectConfiguration } from "./configuration.mjs";

const SOCKET = process.env.VELTIC_AGENTD_SOCKET ?? "/tmp/veltic-agentd.sock";
const ROOT = process.env.VELTIC_ROOT ?? "/workspace";
const EVENTS = path.join(ROOT, ".veltic/cli/events.jsonl");
const SHOTS = path.join(ROOT, ".veltic/shots");
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const agentd = (method, route, body) =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        socketPath: SOCKET,
        path: route,
        method,
        headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            const value = JSON.parse(text);
            if ((res.statusCode ?? 500) >= 400) reject(new Error(value.error ?? text));
            else resolve(value);
          } catch {
            reject(new Error(text || `agentd ${route} failed`));
          }
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(
      route === "/exec"
        ? Number(body?.timeoutMs ?? 600_000) + 10_000
        : route === "/apple/build" || route === "/android/build"
          ? 31 * 60_000
          : 330_000,
      () => req.destroy(new Error(`agentd ${route} timed out`)),
    );
    req.end(payload);
  });

const record = async (event) => {
  await mkdir(path.dirname(EVENTS), { recursive: true });
  await appendFile(EVENTS, `${JSON.stringify({ ...event, at: Date.now() })}\n`);
};
const validateSecretRequest = ({ name, why, hosts, optional, foundIn, mode, reason, delivery }) => {
  const properties = requestSecretSchema.properties;
  if (typeof name !== "string" || !new RegExp(properties.name.pattern).test(name))
    throw new Error("Use an uppercase environment variable name, up to 128 characters.");
  if (typeof why !== "string" || !why.trim() || why.trim().length > properties.why.maxLength)
    throw new Error("Explain why the secret is needed in 1 to 1000 characters.");
  if (
    hosts !== undefined &&
    (!Array.isArray(hosts) ||
      hosts.length > properties.hosts.maxItems ||
      hosts.some(
        (host) =>
          typeof host !== "string" ||
          host.length > properties.hosts.items.maxLength ||
          !new RegExp(properties.hosts.items.pattern).test(host),
      ))
  )
    throw new Error("Use up to 20 lowercase destination hostnames, optionally starting with *.");
  if (optional !== undefined && typeof optional !== "boolean") throw new Error("Optional must be true or false.");
  if (mode !== undefined && !["brokered", "app"].includes(mode)) throw new Error("Select brokered or app mode.");
  if (reason !== undefined && (typeof reason !== "string" || reason.trim().length > 1000))
    throw new Error("Use a short mode explanation.");
  if (
    foundIn !== undefined &&
    (!Array.isArray(foundIn) ||
      foundIn.length > 100 ||
      foundIn.some(
        (item) =>
          !item ||
          typeof item.path !== "string" ||
          !item.path.trim() ||
          item.path.length > 1000 ||
          (item.line !== undefined && (!Number.isInteger(item.line) || item.line < 1)) ||
          (item.kind !== undefined && (typeof item.kind !== "string" || item.kind.length > 80)),
      ))
  )
    throw new Error("Use source paths with optional positive line numbers.");
  if (
    delivery !== undefined &&
    (!delivery ||
      typeof delivery.path !== "string" ||
      !delivery.path.trim() ||
      delivery.path.length > 1000 ||
      delivery.path.startsWith("/") ||
      delivery.path.includes("\\") ||
      Array.from(delivery.path).some(
        (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 || "*?[]#!".includes(char),
      ) ||
      delivery.path.split("/").some((part) => !part || part === "." || part === ".." || part === ".git") ||
      /^[a-zA-Z]:/.test(delivery.path) ||
      (delivery.repo !== undefined &&
        (typeof delivery.repo !== "string" || !/^[a-zA-Z0-9_.-]{1,200}$/.test(delivery.repo))))
  )
    throw new Error("Use a repository-relative secret file path and repository name.");
  return {
    name,
    ...(delivery === undefined
      ? {}
      : { delivery: { path: delivery.path.trim(), ...(delivery.repo === undefined ? {} : { repo: delivery.repo }) } }),
    why: why.trim(),
    hosts: hosts ?? [],
    ...(optional === undefined ? {} : { optional }),
    ...(foundIn === undefined
      ? {}
      : {
          foundIn: foundIn.map((item) => ({
            path: item.path.trim(),
            ...(item.line === undefined ? {} : { line: item.line }),
            ...(item.kind === undefined ? {} : { kind: item.kind.trim() }),
          })),
        }),
    ...(mode === undefined ? {} : { mode }),
    ...(reason === undefined ? {} : { reason: reason.trim() }),
  };
};
const slug = (name) =>
  String(name ?? "")
    .replace(/[^a-z0-9-]/gi, "-")
    .toLowerCase() || "web";
const appName = (repo, name) => {
  const repository = slug(repo);
  const prefix = `${repository.length <= 32 ? repository : `${repository.slice(0, 23)}-${createHash("sha256").update(String(repo)).digest("hex").slice(0, 8)}`}-`;
  const service = slug(name);
  const full = service.startsWith(prefix) ? service : `${prefix}${service}`;
  return full.length <= 76
    ? full
    : `${full.slice(0, 63)}-${createHash("sha256").update(full).digest("hex").slice(0, 12)}`;
};
const chooseApp = (apps, name, repo) => {
  const exact = apps.find((app) => app.name === name && (!repo || app.repo === repo));
  if (exact) return exact;
  const matches = apps.filter((app) => app.displayName === name && (!repo || app.repo === repo));
  if (matches.length !== 1)
    throw new Error("Use the unique app name returned when it started, or specify its repository.");
  return matches[0];
};
const relative = (cwd) => {
  const value = String(cwd ?? ".");
  if (ROOT === "/workspace") return value.replace(/^\/?workspace\/?/, "") || ".";
  return value === ROOT ? "." : value.startsWith(`${ROOT}/`) ? value.slice(ROOT.length + 1) : value;
};
const text = (value) => ({ content: [{ type: "text", text: value }] });

/* The port of a named app, else the first app serving one, else 3000. */
async function portOf(app, port) {
  if (port) return Number(port);
  const apps = (await agentd("GET", "/proc/list")).filter((p) => p.port);
  const named = app ? chooseApp(apps, app) : undefined;
  if (app && !named) throw new Error(`No app named ${app} was started with start_app.`);
  return (named ?? apps.find((p) => p.status === "running") ?? apps[0])?.port ?? 3000;
}

const descriptionOf = (value) => {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 80 || /[\r\n]/.test(value))
    throw new Error("Include a plain description of 1 to 80 characters.");
  return value.trim();
};
const TOOLS = {
  run_command: {
    description:
      "Run a shell command with a short description. Background independent long installs and poll their logs and exit status together; use start_app for preview servers.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string" },
        cwd: { type: "string" },
        description: { type: "string", minLength: 1, maxLength: 80 },
        timeout_seconds: { type: "number" },
      },
      required: ["command", "description"],
    },
    run: async ({ command, cwd, description, timeout_seconds }) => {
      descriptionOf(description);
      const result = await agentd("POST", "/exec", {
        command,
        cwd: relative(cwd ?? process.cwd()),
        timeoutMs: Math.min(900, Math.max(1, Number(timeout_seconds ?? 600))) * 1000,
      });
      return {
        ...text(
          `Exit code ${result.code}${result.timedOut ? " (timed out)" : ""}\n${[result.stdout, result.stderr].filter(Boolean).join("\n")}`,
        ),
        isError: result.code !== 0 || result.timedOut === true,
      };
    },
  },
  plan: {
    description:
      "Update the checklist, using stable step ids. Exactly one step is in_progress. Say one plain sentence at each step's start and finish.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          minItems: 1,
          maxItems: 12,
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              text: { type: "string" },
              status: { type: "string", enum: ["pending", "in_progress", "done", "dropped"] },
              note: { type: "string" },
            },
            required: ["id", "text", "status"],
          },
        },
      },
      required: ["items"],
    },
    run: async ({ items }) => {
      if (
        !Array.isArray(items) ||
        !items.length ||
        items.length > 12 ||
        items.some(
          (item) =>
            !item ||
            typeof item.id !== "string" ||
            typeof item.text !== "string" ||
            !["pending", "in_progress", "done", "dropped"].includes(item.status),
        ) ||
        items.filter((item) => item.status === "in_progress").length > 1
      )
        throw new Error("Use a checklist with stable ids and one active step.");
      await record({ type: "plan", items });
      return text("Plan updated.");
    },
  },
  serve_static: {
    description: "Serve a repository's static HTML directory on a free preview port without installing a server.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string" },
        dir: { type: "string" },
        name: { type: "string" },
        description: { type: "string", minLength: 1, maxLength: 80 },
        recommended: { type: "boolean" },
      },
      required: ["repo", "dir", "name", "description"],
    },
    run: async (input) => {
      descriptionOf(input.description);
      const process = await agentd("POST", "/proc/static", {
        ...input,
        name: appName(input.repo, input.name),
        displayName: input.name,
      });
      await record({ type: "app", ...process, repo: input.repo, service: "web", description: input.description });
      return text(`${process.name}: ${process.status} on port ${process.port}.`);
    },
  },
  recommend_preview: {
    description: "Mark the running preview the owner should open first.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, repo: { type: "string" } },
      required: ["name"],
    },
    run: async ({ name, repo }) => {
      const apps = await agentd("GET", "/proc/list");
      const target = chooseApp(apps, name, repo);
      name = target.name;
      if (!target.port || target.status !== "running") throw new Error("Choose a running preview app.");
      await record({ type: "recommend_preview", name });
      return text(`Recommended ${name}.`);
    },
  },
  start_app: {
    description:
      "Start (or restart) a long-running app, such as a dev server or API, so the owner sees it in Veltic's preview. Use this instead of running servers in the background yourself. Keep the repository's command and declared port. Any app port and loopback binding are supported. On a host, only this workspace's own processes on that port are stopped.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short name, e.g. site, with-waitlist or mockups" },
        description: { type: "string", minLength: 1, maxLength: 80 },
        repo: { type: "string" },
        recommended: { type: "boolean" },
        command: { type: "string", description: "The repository's own start command, e.g. pnpm dev" },
        cwd: { type: "string", description: `Directory to run it in, e.g. ${ROOT}/my-repo` },
        port: { type: "number", description: "The port it serves" },
        restartPolicy: { type: "string", enum: ["never", "on-failure-once"] },
        service: {
          type: "string",
          enum: ["web", "api"],
          description: "web for what the owner looks at (the default), api for a backend",
        },
      },
      required: ["name", "command", "port", "description"],
    },
    run: async ({ name, command, cwd, port, service, restartPolicy, description, repo, recommended }) => {
      descriptionOf(description);
      const directory = relative(cwd ?? process.cwd());
      repo = repo ?? directory.split("/")[0];
      const app = appName(repo, name);
      const occupied = (await agentd("GET", "/proc/list")).find(
        (process) => process.port === port && process.status === "running" && process.repo && process.repo !== repo,
      );
      if (occupied) throw new Error(`Port ${port} is used by ${occupied.repo}. Choose a distinct runtime port.`);
      await agentd("POST", "/port/free", { port });
      await agentd("POST", "/proc/start", {
        name: app,
        displayName: name,
        command,
        cwd: directory,
        port,
        restartPolicy,
        repo,
        recommended,
      });
      await record({
        type: "app",
        repo,
        recommended: recommended === true,
        description,
        displayName: name,
        name: app,
        command,
        cwd: directory,
        port: Number(port),
        restartPolicy,
        service: service === "api" ? "api" : "web",
      });
      await new Promise((r) => setTimeout(r, 4000));
      const logs = await agentd("POST", "/proc/logs", { name: app });
      return text(
        `Started ${app} on port ${port} (${logs.status}); the owner's preview shows it. Recent output:\n${logs.lines
          .map((l) => l.text)
          .slice(-40)
          .join("\n")}`,
      );
    },
  },
  app_logs: {
    description: "Recent output of an app started with start_app.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    run: async ({ name }) => {
      const apps = await agentd("GET", "/proc/list");
      const logs = await agentd("POST", "/proc/logs", { name: chooseApp(apps, name).name });
      return text(
        `${logs.status}\n${logs.lines
          .map((l) => l.text)
          .slice(-120)
          .join("\n")}`,
      );
    },
  },
  browser: {
    description:
      "Open an app running in this sandbox in a headless browser and look at it: returns a screenshot, the page's text, and console errors and failed requests. Optional steps (click, fill, press, hover, select, scroll, wait, goto) run first, to check a flow. Look at visible work before saying it's done; one look per width is usually enough.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to open, default /" },
        app: { type: "string", description: "App name from start_app (default: the running one)" },
        port: { type: "number" },
        viewport: { type: "string", enum: ["desktop", "tablet", "mobile"] },
        colorScheme: { type: "string", enum: ["light", "dark"] },
        fullPage: { type: "boolean" },
        actions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              action: {
                type: "string",
                enum: ["click", "fill", "press", "hover", "select", "scroll", "wait", "goto"],
              },
              selector: { type: "string" },
              text: { type: "string", description: "Visible text to find, instead of a selector" },
              value: { type: "string" },
              key: { type: "string" },
              path: { type: "string" },
              ms: { type: "number" },
              y: { type: "number" },
            },
            required: ["action"],
          },
        },
      },
    },
    run: async ({ app, port, ...request }) => {
      const target = await portOf(app, port);
      const result = await agentd("POST", "/browser", { ...request, port: target });
      const viewport = request.viewport ?? "desktop";
      const ext = result.mimeType === "image/png" ? "png" : "jpg";
      await mkdir(SHOTS, { recursive: true });
      const file = path.join(SHOTS, `${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`);
      await writeFile(file, Buffer.from(result.image, "base64"));
      await record({
        type: "shot",
        path: path.relative(ROOT, file),
        url: result.url,
        viewport: `${viewport}${request.colorScheme === "dark" ? " · dark" : ""}`,
        mimeType: result.mimeType,
      });
      const shown = result.page.top + result.viewport.height;
      const summary = [
        `Opened ${result.url} on port ${target}${result.status ? ` (HTTP ${result.status})` : ""}${result.title ? ` · "${result.title}"` : ""} · ${viewport} ${result.viewport.width}×${result.viewport.height}`,
        result.page.height > shown + 40
          ? `The screenshot shows ${result.page.top}–${shown}px of a ${result.page.height}px page; scroll (an action) to see further down.`
          : "",
        result.steps.length ? `Steps:\n${result.steps.join("\n")}` : "",
        result.console.length
          ? `Console and network (${result.console.length}):\n${result.console.join("\n")}`
          : "No console errors or failed requests.",
        result.text ? `Page text (start):\n${result.text}` : "The page shows no text.",
      ]
        .filter(Boolean)
        .join("\n\n");
      return {
        content: [
          { type: "text", text: summary },
          { type: "image", data: result.image, mimeType: result.mimeType },
        ],
      };
    },
  },
  detect_configuration: {
    description:
      "After reading a repository, find required and optional environment variable names, where they are used, suggested modes and hosts, and local platform bindings. No values are returned.",
    inputSchema: {
      type: "object",
      properties: { repository: { type: "string" }, existingNames: { type: "array", items: { type: "string" } } },
      required: ["repository"],
    },
    run: async ({ repository, existingNames }) =>
      text(JSON.stringify(await detectConfiguration(ROOT, repository, existingNames ?? []))),
  },
  request_secrets: {
    description:
      "Ask for all missing keys at once in Veltic's secure Keys panel, with reasons and source locations. Never ask for values in chat. Continue installing, building and work that does not need them while waiting; repeating updates one open keys question.",
    inputSchema: requestSecretsSchema,
    run: async ({ secrets = [], network = [] }) => {
      if (
        !Array.isArray(secrets) ||
        secrets.length > 100 ||
        !Array.isArray(network) ||
        network.length > 100 ||
        (!secrets.length && !network.length)
      )
        throw new Error("Request up to 100 keys and 100 network hosts, with at least one request.");
      const requests = secrets.map(validateSecretRequest);
      const destinations = network.map(({ host, why, foundIn }) => {
        if (
          typeof host !== "string" ||
          host.length > 253 ||
          host.startsWith("*.") ||
          !new RegExp(requestSecretSchema.properties.hosts.items.pattern).test(host)
        )
          throw new Error("Use an exact lowercase destination hostname.");
        const metadata = validateSecretRequest({ name: "NETWORK_ACCESS", why, foundIn });
        return { host, why: metadata.why, ...(metadata.foundIn ? { foundIn: metadata.foundIn } : {}) };
      });
      await record({ type: "request_secrets", secrets: requests, network: destinations });
      return text(
        "Veltic showed the owner the secure Keys panel. Continue work that does not need the keys. A confirmation contains names, modes and hosts only, never values.",
      );
    },
  },
  request_secret: {
    description:
      "Request one key securely. Prefer request_secrets for all missing keys at once. Never ask for values in chat. Continue work that does not need the key while the owner responds.",
    inputSchema: requestSecretSchema,
    run: async (input) => {
      await record({ type: "request_secret", ...validateSecretRequest(input) });
      return text(
        "Veltic showed the owner a secure secret field. Continue work that does not need it; their confirmation contains metadata only. Never ask for the value in chat.",
      );
    },
  },
  /* Saved repository app setup: flow-owned registration. */
  save_app_setup: {
    description:
      "After successfully starting the app, save the working install command, processes, repository-relative directories, ports, readiness paths, env filename and check commands. Veltic validates readiness before saving privately. Never pass secret values.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        installCommand: { type: "string" },
        envFile: { type: "string" },
        processes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              command: { type: "string" },
              cwd: { type: "string" },
              port: { type: "number" },
              readinessPath: { type: "string" },
            },
            required: ["name", "command", "cwd", "port"],
          },
        },
        checks: { type: "array", items: { type: "string" } },
        installTimeoutSeconds: { type: "number" },
        checkTimeoutSeconds: { type: "number" },
      },
      required: ["repository", "installCommand", "processes", "checks"],
    },
    run: async (setup) => {
      await record({ type: "app_setup", setup });
      return text(
        "Setup submitted to Veltic for readiness validation and private saving. Check the conversation for confirmation or an error.",
      );
    },
  },
  /* End saved repository app setup. */
  ask_user: {
    description:
      "Ask the owner a question when you can't decide something yourself (a product choice, missing access). For API keys or other secrets, use request_secrets instead. Veltic shows it with your options as quick replies. Then end your turn: the answer arrives as the owner's next message.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string" },
        options: { type: "array", items: { type: "string" }, description: "Up to four short answers to offer" },
      },
      required: ["question"],
    },
    run: async ({ question, options }) => {
      await record({ type: "ask", question: String(question), options: (options ?? []).slice(0, 4).map(String) });
      return text(
        "Veltic showed your question to the owner. End your turn now; their answer arrives as the next message.",
      );
    },
  },
};
/* One health read per MCP process decides both native tool sets. */
let healthRead;
const health = () => (healthRead ??= agentd("GET", "/health").catch(() => null));
const hasNative = async () => {
  const h = await health();
  return h?.os === "darwin" && !!h.apple?.xcode;
};
/* android */
const hasAndroid = async () => {
  const h = await health();
  return !!(h?.android?.sdk && h.android.emulator && h.android.java && h.android.systemImages?.length);
};
async function nativeResult(result) {
  const shot =
    result.image && typeof result.image === "object" ? result.image : typeof result.image === "string" ? result : null;
  if (shot?.image) {
    await mkdir(SHOTS, { recursive: true });
    const file = path.join(
      SHOTS,
      `${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${shot.mimeType === "image/png" ? "png" : "jpg"}`,
    );
    await writeFile(file, Buffer.from(shot.image, "base64"));
    await record({
      type: "shot",
      path: path.relative(ROOT, file),
      url: shot.url,
      viewport: `Native ${shot.screen.width}×${shot.screen.height} pt`,
      mimeType: shot.mimeType,
    });
  }
  return {
    content: [
      {
        type: "text",
        text: [
          result.summary,
          result.tree,
          shot ? `Screen coordinates: ${shot.screen.width}×${shot.screen.height} points.` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
      ...(shot ? [{ type: "image", data: shot.image, mimeType: shot.mimeType }] : []),
    ],
    ...(result.status === "failed" ? { isError: true } : {}),
  };
}
const NATIVE_TOOLS = {
  xcode_build_run: {
    description:
      "Build and run an iOS or macOS app in this Mac workspace. Discover projects and schemes automatically or choose project and scheme. iOS apps use a simulator owned by this workspace. Returns a compact build result and screenshot. macOS window capture needs Screen Recording for Veltic Host; macOS synthetic input is unavailable.",
    inputSchema: nativeBuildSchema,
    run: async (input) => nativeResult(await agentd("POST", "/apple/build", input)),
  },
  simulator: {
    description:
      "Inspect and control this workspace's iOS Simulator: screenshot, accessibility tree, tap by id, label or point, swipe, type, Home/lock/side button, logs, launch, terminate or boot. Coordinates use screen points returned with screenshots. Logs run as ios-logs, read with app_logs. macOS supports screenshots only with platform macos.",
    inputSchema: simulatorSchema,
    run: async (input) => nativeResult(await agentd("POST", "/apple/simulator", input)),
  },
};
/* android */
const ANDROID_TOOLS = {
  android_build_run: {
    description:
      "Build and run an Android app in this workspace. Discover the Gradle project and app module automatically or choose project and scheme (the module name). Uses an emulator owned by this workspace. Returns a compact build result and screenshot.",
    inputSchema: nativeBuildSchema,
    run: async (input) => nativeResult(await agentd("POST", "/android/build", { ...input, platform: "android" })),
  },
  emulator: {
    description:
      "Inspect and control this workspace's Android emulator: screenshot, UI tree (uiautomator), tap by resource id, label or point, swipe, type, Home/Back buttons, logs, launch, terminate or boot. Coordinates use screen pixels returned with screenshots. Logs run as android-logs, read with app_logs.",
    inputSchema: simulatorSchema,
    run: async (input) => nativeResult(await agentd("POST", "/android/emulator", { ...input, platform: "android" })),
  },
};
const availableTools = async () => ({
  ...TOOLS,
  ...((await hasNative()) ? NATIVE_TOOLS : {}),
  ...((await hasAndroid()) ? ANDROID_TOOLS : {}),
});

const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
const fail = (id, code, message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);

async function onMessage(message) {
  const { id, method, params } = message;
  if (id === undefined) return;
  switch (method) {
    case "initialize":
      return reply(id, {
        protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "veltic", version: "1" },
        instructions:
          "Veltic's tools: start_app shows an app in the owner's preview, browser looks at it, ask_user asks the owner, detect_configuration checks repository requirements and request_secrets asks for all missing keys in a secure panel while you keep working.",
      });
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, {
        tools: Object.entries(await availableTools()).map(([name, t]) => ({
          name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
    case "tools/call": {
      const tool = TOOLS[params?.name] ?? (await availableTools())[params?.name];
      if (!tool) return fail(id, -32602, `Unknown tool ${params?.name}`);
      try {
        return reply(id, await tool.run(params.arguments ?? {}));
      } catch (error) {
        return reply(id, {
          ...text(`Failed: ${error instanceof Error ? error.message : String(error)}`),
          isError: true,
        });
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return fail(null, -32700, "Parse error");
  }
  void onMessage(message);
});
