/* The Veltic Host window. It renders hostd's status (through this app's
   Tauri commands, which speak to the daemon's control socket) and nothing
   it cannot back up: what the mockup promised for later (moves to Veltic
   Cloud, rules, budgets) is shown as coming later, never as working. */

const invoke = window.__TAURI__.core.invoke;

const state = {
  view: "overview",
  status: null,
  doctor: null,
  startAtLogin: false,
  logWorkspace: "",
};

const $ = (id) => document.getElementById(id);
const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function toast(message, isError) {
  const el = $("toast");
  el.textContent = message;
  el.classList.toggle("error", Boolean(isError));
  el.hidden = false;
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => (el.hidden = true), 6000);
}

async function call(command, args) {
  try {
    return await invoke(command, args);
  } catch (error) {
    toast(String(error), true);
    throw error;
  }
}

/* ---------- status plumbing ---------- */

function connectionWords(status) {
  if (status.daemonDown) return { pill: "Daemon not running", tone: "bad" };
  if (!status.paired) return { pill: "Not paired", tone: "" };
  if (status.paused) return { pill: "Hosting paused", tone: "paused" };
  switch (status.connection) {
    case "online":
      return { pill: "Hosting", tone: "hosting" };
    case "connecting":
      return { pill: "Connecting", tone: "warn" };
    case "removed":
      return { pill: "Removed by the server", tone: "bad" };
    case "replaced":
      return { pill: "Another hostd is connected", tone: "warn" };
    case "tooOld":
      return { pill: "Update Veltic Host", tone: "bad" };
    default:
      return { pill: "Offline, reconnecting", tone: "warn" };
  }
}

function renderChrome() {
  const status = state.status;
  if (!status) return;
  $("device-name").textContent = status.name || "This device";
  const owner = status.ownerName ? `For ${status.ownerName}` : "Not paired yet";
  $("device-detail").textContent = status.accountName ? `${owner} · ${status.accountName}` : owner;
  const words = connectionWords(status);
  const pill = $("status-pill");
  pill.className = `hs-pill ${words.tone}`;
  pill.innerHTML = `<span class="hs-dot"></span>${esc(words.pill)}`;
  const running = (status.workspaces || []).filter((w) => w.state === "running").length;
  $("ws-count").textContent = running ? String(running) : "";
  const toggle = $("pause-toggle");
  const showToggle = status.paired && !status.daemonDown && (state.view === "overview" || state.view === "workspaces");
  toggle.hidden = !showToggle;
  toggle.textContent = status.paused ? "Resume hosting" : "Pause hosting";
  const titles = { overview: "Overview", workspaces: "Workspaces", devices: "Devices", activity: "Activity", settings: "Settings" };
  $("view-title").textContent = state.view === "overview" ? status.name || "Overview" : titles[state.view];
  $("view-subtitle").textContent = status.serverUrl ? `Server ${status.serverUrl}` : "";
  document.querySelectorAll(".hs-nav-item").forEach((item) => {
    if (item.dataset.view === state.view) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
}

async function refresh() {
  try {
    state.status = await invoke("status");
  } catch (error) {
    toast(String(error), true);
    return;
  }
  renderChrome();
  renderView();
}

/* ---------- shared pieces ---------- */

function meterCard(title, value, detail, velticFrac, otherFrac) {
  const bar = (frac) => `transform:scaleX(${Math.max(0, Math.min(1, frac || 0)).toFixed(3)})`;
  return `<section class="hs-meter"><header><h3>${esc(title)}</h3><strong>${esc(value)}</strong></header>
    <div class="hs-bar"><span class="hs-bar-other" style="${bar(otherFrac)}"></span><span class="hs-bar-veltic" style="${bar(velticFrac)}"></span></div>
    <p>${esc(detail)}</p></section>`;
}

function meters(status) {
  const r = status.readings;
  if (!r) return `<p class="hs-note">Readings appear once the daemon has sampled this device.</p>`;
  const cpu = meterCard(
    "CPU",
    `${Math.round(r.cpu.usedPercent)}%`,
    `Veltic ${Math.round(r.cpu.velticPercent)}% of ${r.cpu.cores} cores · other apps ${Math.max(0, Math.round(r.cpu.usedPercent - r.cpu.velticPercent))}%`,
    r.cpu.velticPercent / 100,
    r.cpu.usedPercent / 100,
  );
  const mem = meterCard(
    "Memory",
    `${(r.memory.usedMb / 1000).toFixed(1)} GB`,
    `Veltic ${(r.memory.velticMb / 1000).toFixed(1)} GB of ${(r.memory.totalMb / 1000).toFixed(0)} GB`,
    r.memory.velticMb / r.memory.totalMb,
    r.memory.usedMb / r.memory.totalMb,
  );
  const disk = meterCard(
    "Disk",
    `${r.disk.freeGb.toFixed(0)} GB free`,
    `Veltic ${r.disk.velticGb.toFixed(1)} GB of ${r.disk.totalGb.toFixed(0)} GB`,
    r.disk.velticGb / r.disk.totalGb,
    (r.disk.totalGb - r.disk.freeGb) / r.disk.totalGb,
  );
  let extra = "";
  if (r.battery || r.thermal) {
    const parts = [];
    if (r.battery) parts.push(`Battery ${Math.round(r.battery.percent)}%${r.battery.charging ? ", charging" : ""}`);
    if (r.thermal) parts.push(`Thermal ${r.thermal}`);
    extra = `<p class="hs-note">${esc(parts.join(" · "))}</p>`;
  }
  return `<div class="hs-meters">${cpu}${mem}${disk}</div>${extra}`;
}

function workspaceRow(workspace) {
  const stateLabel = { starting: "Starting", running: "Running", stopped: "Stopped", failed: "Failed" }[workspace.state] || workspace.state;
  const error = workspace.error ? `<small>${esc(workspace.error)}</small>` : "";
  const xcode = workspace.xcodeTarget
    ? `<button type="button" class="button small" data-action="open-xcode" data-path="${esc(workspace.path)}">Open in Xcode</button>`
    : "";
  return `<li class="hs-ws"><div class="hs-ws-main">
    <div class="hs-ws-copy">${workspace.label ? `<strong>${esc(workspace.label.name)}</strong><small>${esc(workspace.label.project)}</small>` : `<code>${esc(workspace.workspaceId)}</code>`}<small title="${esc(workspace.path)}">${esc(workspace.path)}</small>${error}</div>
    <span class="hs-state ${esc(workspace.state)}"><span class="hs-dot"></span>${esc(stateLabel)}</span>
    <div class="hs-ws-actions">
      <button type="button" class="button small" data-action="open-folder" data-path="${esc(workspace.path)}">Open folder</button>
      ${xcode}
      <button type="button" class="button small" data-action="open-terminal" data-path="${esc(workspace.path)}">Open in Terminal</button>
    </div>
  </div></li>`;
}

function workspaceList(status) {
  const workspaces = status.workspaces || [];
  if (!workspaces.length) {
    return `<div class="hs-empty"><p>No workspaces run here yet.</p>
      <p class="hs-note">In Veltic, pick this device under <strong>Start agent, Where should this run?</strong> and its workspace will appear here.</p></div>`;
  }
  return `<ul class="hs-ws-list">${workspaces.map(workspaceRow).join("")}</ul>`;
}

const privacyBlock = `<div class="hs-privacy"><strong>Only your own workspaces ever run here, and they run as you.</strong>
  An agent's commands, builds and apps on this device have full access to whatever you can access here, the same as running them yourself.
  Anyone who can read this device's files can read theirs, so Veltic never schedules anyone else's work on it.</div>`;

const laterBlock = `<section class="hs-section"><header><h2>Coming later</h2></header>
  <p class="hs-later">Moving workspaces to Veltic Cloud when you pause<span class="tag">later</span></p>
  <p class="hs-later">Rules that pause on battery, games or calls<span class="tag">later</span></p>
  <p class="hs-later">Monthly move budgets and presence throttling<span class="tag">later</span></p></section>`;

function statusStrip(status) {
  if (status.daemonDown) {
    return `<div class="hs-status bad"><div><strong>The daemon is not running</strong>
      <p>${esc(status.daemonError || "veltic-hostd could not be reached.")} This window tried to start it. Install the start-at-login service in Settings, or run <code>veltic-host run</code>.</p></div></div>`;
  }
  if (status.connection === "removed") {
    return `<div class="hs-status bad"><div><strong>This device was removed in Veltic</strong>
      <p>Its workspaces are stopped and their folders are kept. Pair again below to host from this device.</p></div></div>`;
  }
  if (status.connection === "replaced") {
    return `<div class="hs-status warn"><div><strong>Another veltic-hostd is connected as this device</strong>
      <p>This one is standing down. Two copies of the daemon are running: check for a second install or service.</p></div></div>`;
  }
  if (status.connection === "tooOld") {
    return `<div class="hs-status bad"><div><strong>This Veltic Host is too old for the server</strong>
      <p>Update Veltic Host on this device, then it will reconnect by itself.</p></div></div>`;
  }
  if (status.paused) {
    return `<div class="hs-status warn"><div><strong>Hosting paused</strong>
      <p>Workspaces here are stopped and new ones are refused until you resume. Nothing moved anywhere.</p></div></div>`;
  }
  if (status.connection === "online") {
    const running = (status.workspaces || []).filter((w) => w.state === "running").length;
    return `<div class="hs-status"><div><strong>Hosting · ${running} workspace${running === 1 ? "" : "s"} running</strong>
      <p>One outbound connection to ${esc(status.serverUrl || "")} carries everything. No inbound port is open on this device.</p></div></div>`;
  }
  return `<div class="hs-status warn"><div><strong>Not connected right now</strong>
    <p>The daemon keeps retrying ${esc(status.serverUrl || "the server")} with backoff. Doctor in Settings can check the basics.</p></div></div>`;
}

function pairForm(status, heading) {
  return `<div class="hs-welcome">
    ${heading ? `<h1>${esc(heading)}</h1>` : ""}
    <p class="hs-intro">Create a pairing code in Veltic (Connect compute, Your laptop), then enter the server and the code here. The code works once, for ten minutes.</p>
    <form id="pair-form" class="hs-form">
      <label class="field"><span>Veltic server address</span><input name="server" required placeholder="https://app.veltic.dev" value="${esc(status.serverUrl || "")}" /></label>
      <label class="field"><span>Pairing code</span><input name="code" required placeholder="XXXX-XXXX" autocomplete="off" /></label>
      <label class="field"><span>Name in Veltic (optional)</span><input name="name" placeholder="MacBook Pro" value="${esc(status.name || "")}" /></label>
      <div><button type="submit" class="button primary">Pair this device</button></div>
    </form>
  </div>`;
}

/* ---------- views ---------- */

function overviewView(status) {
  if (!status.paired) {
    return `${status.daemonDown ? statusStrip(status) : ""}${pairForm(status, "Run your agents on this device")}
      <section class="hs-section">${privacyBlock}</section>`;
  }
  return `${statusStrip(status)}${meters(status)}
    <section class="hs-section"><header><h2>Workspaces</h2><span class="hs-note">Only your own workspaces run here</span></header>${workspaceList(status)}</section>
    <section class="hs-section">${privacyBlock}</section>${laterBlock}`;
}

function workspacesView(status) {
  if (!status.paired) return pairForm(status, "Pair this device first");
  return `<p class="hs-intro">Each workspace is a folder on this device with its own agentd, started by the daemon when Veltic places the workspace here.</p>${workspaceList(status)}`;
}

function devicesView(status) {
  const caps = status.capabilities;
  if (!caps) return `<p class="hs-note">Device detection has not run yet. It runs when the daemon connects.</p>`;
  const sims = (caps.simulators || [])
    .map(
      (sim) => `<li class="hs-device"><div><strong>${esc(sim.name)}</strong><small>iOS Simulator · ${esc(sim.runtime)} · ${esc(sim.udid)}</small></div>
        <span class="hs-state ${sim.state === "booted" ? "running" : ""}"><span class="hs-dot"></span>${sim.state === "booted" ? "Booted" : sim.state === "shutdown" ? "Off" : "Other"}</span></li>`,
    )
    .join("");
  const emulators = (caps.android?.emulators || [])
    .map(
      (name) => `<li class="hs-device"><div><strong>${esc(name)}</strong><small>Android emulator · SDK at ${esc(caps.android?.sdkPath || "")}</small></div>
        <span class="hs-state"><span class="hs-dot"></span>Off</span></li>`,
    )
    .join("");
  const tools = caps.tools || {};
  const toolLines = ["axe", "serve-sim"]
    .map((name) => `<div><dt>${esc(name)}</dt><dd>${tools[name] ? `pinned ${esc(tools[name])}, installed` : "not installed (Settings has the installer, a Mac downloads the pinned release)"}</dd></div>`)
    .join("");
  return `<p class="hs-intro">Simulators and emulators the daemon found on this device. Agent tools drive them through the pinned helpers below; the live preview itself lands with the agent's simulator tools.</p>
    <section class="hs-section"><header><h2>Simulators and emulators</h2></header>
    ${sims || emulators ? `<ul class="hs-devices">${sims}${emulators}</ul>` : `<div class="hs-empty">None found. ${caps.xcode ? `Xcode ${esc(caps.xcode.version)} is here; install a runtime with <code>xcodebuild -downloadPlatform iOS</code>.` : "Xcode is not installed or not selected on this device."}</div>`}
    </section>
    <section class="hs-section"><header><h2>Pinned helper tools</h2></header><dl class="hs-facts">${toolLines}</dl></section>
    <section class="hs-section"><header><h2>Toolchains</h2></header><dl class="hs-facts">
      <div><dt>Node</dt><dd>${caps.node ? `${esc(caps.node.version)} at ${esc(caps.node.path)}` : "not found"}</dd></div>
      <div><dt>git</dt><dd>${caps.git ? esc(caps.git) : "not found"}</dd></div>
      <div><dt>Xcode</dt><dd>${caps.xcode ? `${esc(caps.xcode.version)} (${esc(caps.xcode.build)}) at ${esc(caps.xcode.path)} · licence ${caps.xcode.licenseAccepted ? "accepted" : "not accepted"}` : "not found"}</dd></div>
      <div><dt>Coding CLIs</dt><dd>claude ${esc(caps.clis.claude || "absent")} · codex ${esc(caps.clis.codex || "absent")} · grok ${esc(caps.clis.grok || "absent")} · Muse Code ${esc(caps.clis.muse || "absent")}</dd></div>
    </dl></section>`;
}

function activityView(status) {
  const options = (status.workspaces || [])
    .map((w) => `<option value="${esc(w.workspaceId)}" ${state.logWorkspace === w.workspaceId ? "selected" : ""}>${esc(w.label ? `${w.label.name} · ${w.label.project}` : `agentd ${w.workspaceId}`)}</option>`)
    .join("");
  return `<div class="hs-log-tools">
      <label>Log <select id="log-select"><option value="" ${state.logWorkspace ? "" : "selected"}>Daemon (hostd.log)</option>${options}</select></label>
      <button type="button" class="button small" id="log-refresh">Refresh</button>
    </div><pre class="hs-log" id="log-text">Loading…</pre>`;
}

async function loadLogs() {
  const el = $("log-text");
  if (!el) return;
  try {
    const result = await invoke("logs", { workspaceId: state.logWorkspace || null });
    el.textContent = result.text || "(empty)";
    el.scrollTop = el.scrollHeight;
  } catch (error) {
    el.textContent = String(error);
  }
}

function settingsView(status) {
  const checks = state.doctor
    ? `<ul class="hs-checks">${state.doctor
        .map((c) => `<li><span class="mark ${esc(c.status)}">${esc({ ok: "ok", warn: "warn", fail: "FAIL", info: "" }[c.status] || "")}</span><span><strong>${esc(c.name)}:</strong> ${esc(c.detail)}</span></li>`)
        .join("")}</ul>`
    : `<p class="hs-note">Not run yet this session.</p>`;
  return `<section class="hs-section"><header><h2>Pairing</h2></header>
    ${status.paired ? `<dl class="hs-facts">
      <div><dt>Server</dt><dd>${esc(status.serverUrl || "")}</dd></div>
      <div><dt>Host id</dt><dd><code>${esc(status.hostId || "")}</code></dd></div>
      <div><dt>Device token</dt><dd>${status.tokenStorage === "keychain" ? "in the OS keychain" : status.tokenStorage === "file" ? "in a mode 0600 file (no keychain was available)" : "missing"}</dd></div>
    </dl>
    <p class="hs-note">Changing the server means pairing again: the token belongs to one server.</p>
    ${pairForm(status, "")}
    <p><button type="button" class="button danger small" data-action="unpair">Unpair this device</button></p>` : pairForm(status, "")}
    </section>
    <section class="hs-section"><header><h2>App</h2></header>
      <label class="hs-switch"><input type="checkbox" id="login-toggle" ${state.startAtLogin ? "checked" : ""} />
        <span class="copy"><strong>Start hosting at login</strong><small>Installs the daemon as a user service (LaunchAgent, systemd user unit, or startup entry). Quitting this app never stops hosting either way.</small></span></label>
      <p class="hs-note">Veltic Host ${esc(status.version || "")} · data in <code>${esc(status.dataDir || "")}</code></p>
      <p><button type="button" class="button small" data-action="open-data">Open data folder</button>
      <button type="button" class="button small" data-action="install-tools">Install pinned tools (Mac)</button></p>
    </section>
    <section class="hs-section"><header><h2>Doctor</h2><button type="button" class="link-button" data-action="run-doctor">Run checks</button></header>
      ${checks}
    </section>
    <section class="hs-section">${privacyBlock}</section>`;
}

function renderView() {
  const status = state.status;
  if (!status) return;
  const views = { overview: overviewView, workspaces: workspacesView, devices: devicesView, activity: activityView, settings: settingsView };
  $("content").innerHTML = views[state.view](status);
  bindView();
  if (state.view === "activity") loadLogs();
}

function bindView() {
  const form = $("pair-form");
  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const button = form.querySelector("button[type=submit]");
      button.disabled = true;
      try {
        const result = await call("pair", {
          server: String(data.get("server") || "").trim(),
          code: String(data.get("code") || "").trim(),
          name: String(data.get("name") || "").trim() || null,
        });
        toast(`Paired for ${result.ownerName} (${result.accountName}).`);
      } catch {
        button.disabled = false;
      }
      refresh();
    });
  }
  const logSelect = $("log-select");
  if (logSelect) {
    logSelect.addEventListener("change", () => {
      state.logWorkspace = logSelect.value;
      loadLogs();
    });
    $("log-refresh").addEventListener("click", loadLogs);
  }
  const login = $("login-toggle");
  if (login) {
    login.addEventListener("change", async () => {
      try {
        const message = await call("set_start_at_login", { enabled: login.checked });
        state.startAtLogin = login.checked;
        toast(String(message));
      } catch {
        login.checked = !login.checked;
      }
    });
  }
  document.querySelectorAll("[data-action]").forEach((el) => {
    el.addEventListener("click", async () => {
      const action = el.dataset.action;
      const path = el.dataset.path;
      try {
        if (action === "open-folder") await call("open_folder", { path });
        if (action === "open-xcode") await call("open_in_xcode", { path });
        if (action === "open-terminal") await call("open_terminal", { path });
        if (action === "open-data") await call("open_data_folder");
        if (action === "unpair") {
          await call("unpair");
          toast("Unpaired. Workspace folders were kept.");
          refresh();
        }
        if (action === "run-doctor") {
          state.doctor = await call("doctor");
          renderView();
        }
        if (action === "install-tools") {
          const result = await call("install_tools");
          toast((result.lines || []).join(" "));
          refresh();
        }
      } catch {
        /* the toast already says what happened */
      }
    });
  });
}

/* ---------- wiring ---------- */

document.querySelectorAll(".hs-nav-item").forEach((item) => {
  item.addEventListener("click", () => {
    state.view = item.dataset.view;
    renderChrome();
    renderView();
  });
});

$("pause-toggle").addEventListener("click", async () => {
  const paused = state.status?.paused;
  try {
    await call(paused ? "resume" : "pause");
    toast(paused ? "Hosting resumed." : "Hosting paused. Workspaces here are stopped.");
  } catch {
    /* toast already shown */
  }
  refresh();
});

const themeSelect = $("theme-select");
themeSelect.value = document.documentElement.dataset.themePref || "system";
themeSelect.addEventListener("change", () => {
  const pref = themeSelect.value;
  try {
    localStorage.setItem("veltic-host-theme", pref);
  } catch {
    /* private mode: theme resets next launch, fine */
  }
  const light = pref === "light" || (pref === "system" && matchMedia("(prefers-color-scheme: light)").matches);
  document.documentElement.dataset.theme = light ? "light" : "dark";
  document.documentElement.dataset.themePref = pref;
});

(async () => {
  try {
    state.startAtLogin = await invoke("start_at_login");
  } catch {
    state.startAtLogin = false;
  }
  await refresh();
  window.setInterval(refresh, 2500);
})();
