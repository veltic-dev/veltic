/* The sandbox's browser, for Veltic's browser tool: a headless Chromium driven over the
   DevTools protocol with Node's own WebSocket, so agentd stays free of dependencies. Each
   visit starts a fresh browser, opens an app running in the sandbox, runs a few steps (click,
   fill, press, scroll) and returns a screenshot with what the page reported on the way. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { executable } from "./host.mjs";

const VIEWPORTS = {
  desktop: { width: 1280, height: 800, mobile: false },
  tablet: { width: 820, height: 1180, mobile: true },
  mobile: { width: 390, height: 844, mobile: true },
};
const KEYS = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
};
/* Taller images get scaled down before a model sees them, which makes a phone-width page
   unreadably narrow; past this height the agent scrolls instead. */
const FULL_PAGE_LIMIT = 2000;
const STARTING_APP_MS = 12_000;
const STEP_LIMIT = 20;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const browsers = new Set();
/* DevTools ports of the browsers agentd runs: never an app port the preview proxy may reach. */
const devtoolsPorts = new Set();
export const isBrowserPort = (port) => devtoolsPorts.has(port);
export const closeBrowsers = () => Promise.all([...browsers].map((close) => close()));

/* Veltic's image sets VELTIC_BROWSER; otherwise any Chromium the sandbox has, including one an
   agent installed with Playwright. */
export async function findBrowser() {
  const fixed = [
    process.env.VELTIC_BROWSER,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    path.join(process.env.HOME ?? "", "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    "/usr/local/bin/chrome-headless-shell",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ];
  for (const candidate of fixed) if (candidate && existsSync(candidate)) return candidate;
  for (const name of [
    "chromium",
    "chromium-browser",
    "google-chrome",
    "google-chrome-stable",
    "chrome-headless-shell",
  ]) {
    const candidate = await executable(name);
    if (candidate) return candidate;
  }
  const caches = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    "/ms-playwright",
    path.join(process.env.HOME ?? "/root", ".cache/ms-playwright"),
    path.join(process.env.HOME ?? "", "Library/Caches/ms-playwright"),
  ];
  for (const dir of caches.filter(Boolean)) {
    for (const entry of (await readdir(dir).catch(() => [])).sort().reverse())
      for (const bin of [
        "chrome-headless-shell-linux64/chrome-headless-shell",
        "chrome-linux64/chrome",
        "chrome-linux/chrome",
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
        "chrome-headless-shell-mac-arm64/chrome-headless-shell",
        "chrome-headless-shell-mac-x64/chrome-headless-shell",
      ])
        if (existsSync(path.join(dir, entry, bin))) return path.join(dir, entry, bin);
  }
  return null;
}

export function browserProxyArgs(env = process.env) {
  const proxy = env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy;
  if (!proxy) return [];
  const { hostname } = new URL(proxy);
  return [
    `--proxy-server=${proxy}`,
    `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE ${hostname}`,
    "--disable-quic",
  ];
}

async function launch(bin) {
  const profile = await mkdtemp(path.join(tmpdir(), "veltic-browser-"));
  await mkdir(path.join(profile, "Default"));
  await writeFile(
    path.join(profile, "Default", "Preferences"),
    JSON.stringify({
      safebrowsing: { enabled: false, enhanced: false },
      alternate_error_pages: { enabled: false },
      search: { suggest_enabled: false },
      network_prediction_options: 2,
    }),
  );
  const child = spawn(
    bin,
    [
      "--headless",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--mute-audio",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-domain-reliability",
      "--disable-client-side-phishing-detection",
      "--safebrowsing-disable-auto-update",
      "--safebrowsing-disable-download-protection",
      "--disable-features=AutofillServerCommunication,MediaRouter,OptimizationHints,SafeBrowsingEnhancedProtection",
      "--disable-sync",
      "--metrics-recording-only",
      "--force-color-profile=srgb",
      "--remote-debugging-port=0",
      ...browserProxyArgs(),
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { detached: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, VELTIC_AGENTD_TOKEN: "" } },
  );
  let closed = false;
  let devtoolsPort = 0;
  const close = async () => {
    if (closed) return;
    closed = true;
    browsers.delete(close);
    if (devtoolsPort) devtoolsPorts.delete(devtoolsPort);
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  };
  browsers.add(close);
  try {
    const endpoint = await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error(`The browser didn't start: ${output.slice(-300)}`)), 15_000);
      child.stderr.on("data", (chunk) => {
        output = (output + chunk).slice(-4000);
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
        if (match) {
          clearTimeout(timer);
          devtoolsPort = Number(new URL(match[1]).port);
          if (!closed) devtoolsPorts.add(devtoolsPort);
          resolve(match[1]);
        }
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`The browser exited (${code}): ${output.slice(-300)}`));
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    return { endpoint, close };
  } catch (error) {
    await close();
    throw error;
  }
}

function connect(endpoint) {
  const ws = new WebSocket(endpoint);
  let next = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (message) => {
    const msg = JSON.parse(String(message.data));
    const waiting = msg.id ? pending.get(msg.id) : undefined;
    if (!waiting) return listeners.forEach((listener) => listener(msg));
    pending.delete(msg.id);
    if (msg.error) waiting.reject(new Error(msg.error.message));
    else waiting.resolve(msg.result ?? {});
  };
  const ready = new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("Couldn't connect to the browser"));
  });
  ws.onclose = () => {
    for (const waiting of pending.values()) waiting.reject(new Error("The browser closed"));
    pending.clear();
  };
  const send = (method, params = {}, sessionId, timeoutMs = 20_000) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  return { ready, send, listen: (listener) => listeners.add(listener), close: () => ws.close() };
}

/* What the page reports while it loads and while steps run: failed requests, HTTP errors,
   console errors and warnings, uncaught exceptions. */
const short = (url = "") => url.replace(/^http:\/\/localhost:\d+/, "");
export function browserBaseUrl(port) {
  const value = Number(port);
  if (!Number.isInteger(value) || value <= 0 || value > 65535)
    throw Object.assign(new Error("A valid port is required"), { status: 400 });
  return `http://localhost:${value}`;
}
const argText = (a) =>
  a.value !== undefined ? (typeof a.value === "string" ? a.value : JSON.stringify(a.value)) : (a.description ?? a.type);
function observe(m, state) {
  const p = m.params ?? {};
  const note = (line) => {
    if (state.console.length < 60) state.console.push(line.replace(/\s+/g, " ").slice(0, 400));
  };
  switch (m.method) {
    case "Page.loadEventFired":
      state.loaded = true;
      return;
    case "Network.requestWillBeSent":
      state.inflight.add(p.requestId);
      state.urls.set(p.requestId, p.request.url);
      state.lastNetwork = Date.now();
      return;
    case "Network.loadingFinished":
      state.inflight.delete(p.requestId);
      state.lastNetwork = Date.now();
      return;
    case "Network.loadingFailed":
      state.inflight.delete(p.requestId);
      state.lastNetwork = Date.now();
      if (!p.canceled) note(`[request failed] ${p.errorText} ${short(state.urls.get(p.requestId))}`);
      return;
    case "Network.responseReceived":
      if (p.type === "Document" && p.frameId === state.mainFrame) state.status = p.response.status;
      if (p.response.status >= 400) note(`[http ${p.response.status}] ${short(p.response.url)}`);
      return;
    case "Runtime.consoleAPICalled":
      if (["error", "warning", "assert"].includes(p.type))
        note(`[console.${p.type === "warning" ? "warn" : p.type}] ${p.args.map(argText).join(" ")}`);
      return;
    case "Runtime.exceptionThrown":
      note(`[uncaught] ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`);
      return;
    case "Log.entryAdded":
      if (p.entry.source !== "network" && ["error", "warning"].includes(p.entry.level))
        note(`[${p.entry.source} ${p.entry.level}] ${p.entry.text}`);
      return;
    default:
      return;
  }
}
async function settle(state, quietMs, maxMs) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (!state.inflight.size && Date.now() - state.lastNetwork >= quietMs) return;
    await sleep(100);
  }
}

/* Runs in the page: finds an element by CSS selector, or by the text, label or placeholder a
   person would see, and scrolls it into view. */
const LOCATE = `(selector, text) => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  let el = null;
  if (selector) el = document.querySelector(selector);
  else {
    const want = String(text).trim().toLowerCase();
    const label = (e) => (e.innerText || e.value || e.getAttribute("aria-label") || e.getAttribute("placeholder") || e.getAttribute("title") || "").trim().toLowerCase();
    const controls = [...document.querySelectorAll("button, a, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], input, textarea, select, summary, label, [onclick], [tabindex]")].filter(visible);
    el = controls.find((e) => label(e) === want) || controls.find((e) => label(e).includes(want));
    if (!el) {
      const matches = [...document.body.querySelectorAll("*")].filter((e) => visible(e) && (e.innerText || "").trim().toLowerCase().includes(want));
      el = matches.sort((a, b) => a.innerText.length - b.innerText.length)[0] || null;
    }
    if (el && el.tagName === "LABEL" && el.control) el = el.control;
  }
  if (!el) return null;
  el.scrollIntoView({ block: "center", inline: "center" });
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}`;
const PAGE_INFO = `({ url: location.href, title: document.title, text: (document.body ? document.body.innerText : "").replace(/\\n{3,}/g, "\\n\\n").trim().slice(0, 1500) })`;

const stepLabel = (step) => {
  const target = step.selector ? `selector ${step.selector}` : step.text ? `"${step.text}"` : "";
  switch (step.action) {
    case "fill":
      return `fill ${target} with "${String(step.value ?? "").slice(0, 60)}"`;
    case "press":
      return `press ${step.key}`;
    case "wait":
      return `wait ${step.ms ?? 500}ms`;
    case "goto":
      return `go to ${step.path}`;
    case "scroll":
      return target ? `scroll to ${target}` : `scroll by ${step.y ?? 600}px`;
    default:
      return `${step.action} ${target}`;
  }
};

async function visit(input) {
  const bin = await findBrowser();
  if (!bin)
    throw Object.assign(
      new Error(
        "No Chrome or Chromium was found. Install Google Chrome, Chromium or Playwright's Chromium, or set VELTIC_BROWSER to its executable.",
      ),
      {
        status: 400,
      },
    );
  const base = browserBaseUrl(input.port);
  const pathOf = (value) => `/${String(value ?? "/").replace(/^\/+/, "")}`;
  const size = VIEWPORTS[input.viewport] ?? VIEWPORTS.desktop;
  const { endpoint, close } = await launch(bin);
  const cdp = connect(endpoint);
  const deadline = setTimeout(() => cdp.close(), Math.min(Number(input.timeoutMs) || 60_000, 120_000));
  try {
    await cdp.ready;
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const page = (method, params, timeoutMs) => cdp.send(method, params, sessionId, timeoutMs);
    const state = {
      inflight: new Set(),
      urls: new Map(),
      lastNetwork: Date.now(),
      loaded: false,
      status: null,
      mainFrame: null,
      console: [],
    };
    cdp.listen((m) => m.sessionId === sessionId && observe(m, state));
    await Promise.all(["Page.enable", "Runtime.enable", "Network.enable", "Log.enable"].map((m) => page(m)));
    state.mainFrame = (await page("Page.getFrameTree")).frameTree.frame.id;
    await page("Emulation.setDeviceMetricsOverride", {
      width: size.width,
      height: size.height,
      deviceScaleFactor: 1,
      mobile: size.mobile,
    });
    if (size.mobile) await page("Emulation.setTouchEmulationEnabled", { enabled: true });
    if (input.colorScheme === "dark" || input.colorScheme === "light")
      await page("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: input.colorScheme }],
      });

    const evaluate = async (expression) => {
      const out = await page("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? "script failed");
      return out.result?.value;
    };
    /* An app that was just started may not listen yet, so a refused connection is retried briefly. */
    const open = async (url) => {
      state.loaded = false;
      const start = Date.now();
      let nav = await page("Page.navigate", { url });
      while (nav.errorText === "net::ERR_CONNECTION_REFUSED" && Date.now() - start < STARTING_APP_MS) {
        await sleep(1000);
        nav = await page("Page.navigate", { url });
      }
      if (nav.errorText) throw new Error(`${nav.errorText} opening ${short(url) || "/"}`);
      const loading = Date.now();
      while (!state.loaded && Date.now() - loading < 15_000) await sleep(100);
      await settle(state, 500, 6000);
    };
    const mouse = async (type, at, extra = {}) =>
      page("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1, ...extra });
    const locate = async (step) => {
      const at = await evaluate(
        `(${LOCATE})(${JSON.stringify(step.selector ?? "")}, ${JSON.stringify(step.text ?? "")})`,
      );
      if (!at) throw new Error("nothing on the page matches");
      return at;
    };
    const press = async (name) => {
      const key =
        KEYS[name] ??
        (String(name).length === 1 ? { code: "", keyCode: name.toUpperCase().charCodeAt(0), text: name } : null);
      if (!key) throw new Error(`unknown key ${name}`);
      const common = { key: key.key ?? name, code: key.code, windowsVirtualKeyCode: key.keyCode };
      await page("Input.dispatchKeyEvent", {
        type: key.text ? "keyDown" : "rawKeyDown",
        ...common,
        ...(key.text ? { text: key.text } : {}),
      });
      await page("Input.dispatchKeyEvent", { type: "keyUp", ...common });
    };
    const act = async (step) => {
      switch (step.action) {
        case "wait":
          return sleep(Math.min(Number(step.ms) || 500, 5000));
        case "goto":
          return open(base + pathOf(step.path));
        case "press":
          return press(step.key);
        case "scroll":
          if (step.selector || step.text) return void (await locate(step));
          return void (await evaluate(`window.scrollBy(0, ${Number(step.y) || 600})`));
        case "hover":
          return void (await mouse("mouseMoved", await locate(step), { button: "none", clickCount: 0 }));
        case "click": {
          const at = await locate(step);
          await mouse("mouseMoved", at, { button: "none", clickCount: 0 });
          await mouse("mousePressed", at);
          return void (await mouse("mouseReleased", at));
        }
        case "fill": {
          const at = await locate(step);
          await mouse("mousePressed", at);
          await mouse("mouseReleased", at);
          await evaluate(
            `(() => { const el = document.activeElement; if (el && typeof el.select === "function") el.select(); else document.execCommand("selectAll"); })()`,
          );
          const value = String(step.value ?? "");
          if (value) await page("Input.insertText", { text: value });
          else await press("Backspace");
          return;
        }
        case "select": {
          const at = await locate(step);
          await evaluate(`(() => {
            const el = document.elementFromPoint(${at.x}, ${at.y});
            const select = el && (el.tagName === "SELECT" ? el : el.closest("select"));
            if (!select) throw new Error("not a select");
            const want = ${JSON.stringify(String(step.value ?? ""))}.toLowerCase();
            const option = [...select.options].find((o) => o.value.toLowerCase() === want || o.text.trim().toLowerCase() === want);
            if (!option) throw new Error("no such option");
            select.value = option.value;
            select.dispatchEvent(new Event("input", { bubbles: true }));
            select.dispatchEvent(new Event("change", { bubbles: true }));
          })()`);
          return;
        }
        default:
          throw new Error(`unknown action ${step.action}`);
      }
    };

    await open(base + pathOf(input.path));
    const steps = [];
    for (const [i, step] of (input.actions ?? []).slice(0, STEP_LIMIT).entries()) {
      try {
        await act(step);
        await settle(state, 300, 3000);
        steps.push(`${i + 1}. ${stepLabel(step)}: done`);
      } catch (error) {
        steps.push(`${i + 1}. ${stepLabel(step)}: failed (${error.message})`);
        break;
      }
    }
    await evaluate("document.fonts ? document.fonts.ready.then(() => true) : true").catch(() => undefined);
    await sleep(150);
    const info = (await evaluate(PAGE_INFO).catch(() => null)) ?? {};
    const metrics = await page("Page.getLayoutMetrics");
    const pageHeight = Math.ceil(metrics.cssContentSize?.height ?? size.height);
    const scrollY = Math.round(metrics.cssVisualViewport?.pageY ?? 0);
    let clip;
    if (input.fullPage) {
      await evaluate("window.scrollTo(0, 0)").catch(() => undefined);
      clip = {
        x: 0,
        y: 0,
        width: size.width,
        height: Math.max(Math.min(pageHeight, FULL_PAGE_LIMIT), size.height),
        scale: 1,
      };
    }
    const shot = await page(
      "Page.captureScreenshot",
      { format: "jpeg", quality: 80, ...(clip ? { clip, captureBeyondViewport: true } : {}) },
      30_000,
    );
    return {
      url: short(info.url ?? "") || "/",
      title: info.title ?? "",
      status: state.status,
      text: info.text ?? "",
      viewport: { width: size.width, height: clip?.height ?? size.height },
      page: { height: pageHeight, top: clip ? 0 : scrollY },
      steps,
      console: state.console,
      image: shot.data,
      mimeType: "image/jpeg",
    };
  } finally {
    clearTimeout(deadline);
    cdp.close();
    await close();
  }
}

/* One browser at a time: sandboxes are small. */
let queue = Promise.resolve();
export function browse(input) {
  const result = queue.then(() => visit(input));
  queue = result.catch(() => undefined);
  return result;
}
