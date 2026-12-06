/* Veltic Host: the desktop app that makes your own computer one of your Veltic hosts. host.html
   renders it as a concept window for macOS, Windows, Linux or a headless server. Each platform is
   its own enrolled device. The web app shows the same host in Compute, in its target details and
   on each workspace that runs there or moved away from it. Readings, moves, the tunnel and
   simulators are simulated in this browser; nothing is installed or measured. */
const HS_OS = {
  mac: { label: "macOS", device: "MacBook Pro", name: "MacBook Pro", os: "macOS 15.6", chip: "Apple M3 Pro", cores: 12, memory: 36, disk: 1000, gpu: "", arch: "arm64", key: "the Secure Enclave", vm: "A Linux VM on Apple’s hypervisor. Memory goes back to macOS when workspaces are idle.", sleep: "Closing the lid freezes this Mac within seconds, too fast to send anything. Because Veltic keeps a cloud copy a few seconds behind while it hosts, the cloud can continue from that copy; anything newer waits here.", awake: "Keep this Mac awake while plugged in", what: "this Mac" },
  windows: { label: "Windows", device: "Desktop PC", name: "Desktop", os: "Windows 11 Pro", chip: "AMD Ryzen 9 7950X", cores: 16, memory: 64, disk: 2000, gpu: "NVIDIA RTX 4080", arch: "x86_64", key: "the TPM", vm: "A dedicated WSL 2 distribution. Your other WSL distributions and their settings are untouched.", sleep: "Closing the lid gives apps about two seconds, too little to send anything. Because Veltic keeps a cloud copy a few seconds behind while it hosts, the cloud can continue from that copy; anything newer waits here.", awake: "Keep this PC awake while plugged in", what: "this PC" },
  linux: { label: "Linux", device: "ThinkPad X1 Carbon", name: "ThinkPad", os: "Ubuntu 24.04 LTS", chip: "Intel Core Ultra 7 155H", cores: 16, memory: 32, disk: 1000, gpu: "", arch: "x86_64", key: "the TPM", vm: "A KVM virtual machine. Each workspace is limited by cgroups.", sleep: "Suspend gives apps about five seconds, too little to send anything. Because Veltic keeps a cloud copy a few seconds behind while it hosts, the cloud can continue from that copy; anything newer waits here.", awake: "Keep this laptop awake while plugged in", what: "this laptop" },
  server: { label: "Server", device: "Hetzner CPX31", name: "build-server", os: "Ubuntu 24.04 LTS", chip: "AMD EPYC, 4 vCPU", cores: 4, memory: 8, disk: 160, gpu: "", arch: "x86_64", key: "a key file", vm: "Rootless containers under gVisor, because this server has no KVM.", sleep: "", awake: "", what: "this server", headless: true },
};
const HS_VIEWS = { overview: ["Overview", "activity"], workspaces: ["Workspaces", "layers"], rules: ["When to pause", "sliders"], network: ["Network", "globe"], devices: ["Devices", "phone"], activity: ["Activity", "clock"], settings: ["Settings", "settings"] };
const HS_RULES = {
  battery: { label: "On battery power", detail: "After two minutes unplugged.", on: true, action: "here" },
  game: { label: "A game or full-screen app is running", detail: "Also when an app from your list opens: Steam, Zoom, Final Cut Pro.", on: true, action: "throttle" },
  busy: { label: "Other apps are busy", detail: "Above 80% CPU for two minutes.", on: true, action: "throttle" },
  call: { label: "You’re on a call", detail: "Camera or microphone in use.", on: false, action: "throttle" },
  schedule: { label: "During working hours", detail: "Weekdays, 9:00 to 17:00.", on: false, action: "throttle" },
  thermal: { label: "Low Power Mode or running hot", detail: "When the system asks apps to slow down.", on: true, action: "here" },
};
const HS_ACTIONS = { throttle: "Limit Veltic to {n} cores", here: "Pause here", move: "Move to Veltic Cloud" };
const HS_SCENARIOS = {
  battery: ["Unplug power", "Plug in", "On battery", "plug"],
  game: ["Start a game", "Quit the game", "Hades II is running full screen", "play"],
  busy: ["Make other apps busy", "Let other apps settle", "Other apps are using 86% CPU", "cpu"],
  sleep: ["Close the lid", "Open the lid", "Asleep", "pause"],
  budget: ["Reach the monthly limit", "Reset the monthly limit", "Monthly move limit reached", "dollar"],
};
const HS_MOVE = { out: [["finish", "Letting the agent finish its step", 2400], ["save", "Sending the last changes", 1300], ["start", "Starting on Veltic Cloud · Frankfurt", 1500], ["apps", "Restarting app services", 1200]], back: [["save", "Sending the last changes", 1200], ["start", "Starting on {host}", 1400], ["apps", "Restarting app services", 1100]], restore: [["restore", "Restoring the last cloud copy", 1400], ["start", "Starting on Veltic Cloud · Frankfurt", 1500], ["apps", "Restarting app services", 1200]] };
const HS_RATE = 0.08;
let hsLiveTimer = null;

/* ---------- State ---------- */
function hsOs() {
  const os = params.get("os");
  return HS_OS[os] ? os : "mac";
}
function hsHosts(owner = state.viewer) {
  state.hosts ||= {};
  return (state.hosts[owner] ||= {});
}
function hsHost(os = hsOs(), owner = state.viewer) {
  return hsHosts(owner)[os] || null;
}
function hsHostById(id) {
  for (const hosts of Object.values(state.hosts || {})) for (const host of Object.values(hosts)) if (host.id === id) return host;
  return null;
}
function hsTarget(host) {
  return ifState().targets.find((t) => t.id === host?.id);
}
function hsSpec(host) {
  return HS_OS[host?.os] || HS_OS.mac;
}
/* Workspaces whose home is this host: running here, paused here, moving, or moved to the cloud. */
function hsHome(host) {
  return state.agents.filter((a) => a.owner === host.owner && (a.infrastructureTarget === host.id || a.hostMoved?.from === host.id));
}
function hsLocal(host) {
  return hsHome(host).filter((a) => a.infrastructureTarget === host.id && !hsMoving(host, a));
}
function hsAway(host) {
  return hsHome(host).filter((a) => a.hostMoved?.from === host.id && !hsMoving(host, a));
}
function hsMoving(host, agent) {
  return host.moves.find((m) => m.agent === agent.id);
}
function hsPaused(host) {
  return host?.status === "paused";
}
function hsLog(host, icon, text) {
  host.log.unshift({ at: Date.now(), icon, text });
  host.log.length = Math.min(host.log.length, 40);
}
function hsClock(at) {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
function hsCanMove(agent) {
  const source = typeof prAccess === "function" ? prAccess(agent).source : "veltic";
  return typeof prHosted !== "function" || prHosted(source);
}
function hsBudgetLeft(host) {
  return host.budget.cap - host.budget.used;
}
function hsEnroll(os, { name, cores, memory, active, move }) {
  const spec = HS_OS[os];
  const id = `host-${state.viewer}-${os}`;
  const targets = ifState().targets;
  if (!targets.some((t) => t.id === id))
    targets.push({ id, kind: "machine", provider: os === "server" ? "vps" : "laptop", host: true, owner: state.viewer, name, location: spec.headless ? "Hetzner, Falkenstein" : "This device", status: "online", labels: { os: spec.os, arch: spec.arch, gpu: spec.gpu }, rate: "No Veltic charge", capabilities: ["Isolated workspaces", "Web + API", "Local app data", spec.headless ? "Always on" : "Pauses and moves to the cloud", ...(spec.gpu ? [spec.gpu] : [])] });
  const host = (hsHosts()[os] = {
    id, os, owner: state.viewer, name, status: "hosting", enrolledAt: Date.now(),
    limits: { cores, memory, active, disk: 100 },
    rules: Object.fromEntries(Object.entries(HS_RULES).map(([k, r]) => [k, { on: r.on, action: r.action }])),
    budget: { cap: 10, used: 3.1, ask: true, autoBack: true },
    prefs: { login: true, menubar: true, awake: true, local: false },
    scenario: {}, moves: [], log: [], link: "direct", devices: { iphone: "off", ipad: "off", pixel: "off", phone: "connected" },
  });
  if (move) {
    const candidates = ownAgents().filter((a) => (a.infrastructureTarget || "managed") === "managed" && !a.hostMoved && a.status !== "stopped" && a.mobileTargets === undefined).slice(0, 3);
    for (const agent of candidates) {
      agent.infrastructureTarget = id;
      event(agent, `Now running on ${name}. Files, app data and the conversation moved with it; app links stay the same.`, "system");
    }
    hsLog(host, "check", `${name} connected to Veltic as ${user().name}`);
    if (candidates.length) hsLog(host, "monitor", `${candidates.length} ${candidates.length === 1 ? "workspace" : "workspaces"} moved here from Veltic Cloud`);
  } else hsLog(host, "check", `${name} connected to Veltic as ${user().name}`);
  return host;
}

/* ---------- Simulated readings ---------- */
function hsSeed(text) {
  let h = 7;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) % 9973;
  return h;
}
function hsWave(seed, t, period = 7000) {
  return (Math.sin(t / period + seed) + 0.5 * Math.sin(t / (period * 0.37) + seed * 1.7)) / 1.5;
}
function hsLoad(agent, t = Date.now()) {
  const seed = hsSeed(agent.id);
  const base = agent.status === "running" ? 1.1 : agent.status === "starting" ? 0.8 : agent.status === "waiting" ? 0.12 : 0.04;
  const apps = agent.terminals.filter((x) => x.port && x.status === "running").length;
  return { cores: Math.max(0.02, base + hsWave(seed, t) * base * 0.45 + apps * 0.06), mem: 0.9 + (seed % 13) / 10 + apps * 0.45 };
}
function hsCap(host) {
  return host.throttle ? Math.min(host.limits.active, host.limits.cores) : host.limits.cores;
}
function hsReadings(host, t = Date.now()) {
  const spec = hsSpec(host);
  const local = hsLocal(host).filter((a) => a.status !== "paused" && !host.scenario.sleep);
  const raw = local.reduce((sum, a) => sum + hsLoad(a, t).cores, 0);
  const cores = Math.min(raw, hsCap(host));
  const busy = host.scenario.busy ? 0.86 : host.scenario.game ? 0.64 : 0.24;
  const other = Math.min(0.97 - cores / spec.cores, Math.max(0.04, busy + hsWave(hsSeed(host.id), t, 11000) * 0.08));
  const vm = local.length ? 0.8 : 0;
  const mem = Math.min(host.limits.memory, local.reduce((s, a) => s + hsLoad(a, t).mem, 0) + vm);
  const otherMem = Math.max(2, spec.memory * (host.scenario.game ? 0.52 : 0.38) + hsWave(hsSeed(host.id) + 3, t, 15000) * 1.5);
  const net = local.length ? 180 + 140 * (1 + hsWave(hsSeed(host.id) + 9, t, 4000)) : 0;
  return { cpu: (cores / spec.cores) * 100, other: other * 100, cores, mem, otherMem, net, disk: 22 + local.length * 6.5, otherDisk: spec.disk * 0.46 };
}
function hsSpark(host, key) {
  const now = Date.now(), points = [];
  for (let i = 39; i >= 0; i--) {
    const r = hsReadings(host, now - i * 6000);
    points.push(key === "cpu" ? [r.cpu, r.other] : key === "mem" ? [(r.mem / hsSpec(host).memory) * 100, (r.otherMem / hsSpec(host).memory) * 100] : [Math.min(100, r.net / 8), 0]);
  }
  const path = (index) => points.map((p, i) => `${(i / 39) * 100},${(100 - Math.min(100, p[index])).toFixed(1)}`).join(" ");
  return `<svg class="hs-spark" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline class="hs-spark-other" points="${path(1)}"/><polygon class="hs-spark-veltic" points="0,100 ${path(0)} 100,100"/><polyline class="hs-spark-line" points="${path(0)}"/></svg>`;
}
function hsBarParts(veltic, other) {
  const v = Math.max(0, Math.min(100, veltic)), o = Math.max(0, Math.min(100 - v, other));
  return [`scaleX(${(v / 100).toFixed(3)})`, `translateX(${v.toFixed(1)}%) scaleX(${(o / 100).toFixed(3)})`];
}
function hsBar(veltic, other, label) {
  const [v, o] = hsBarParts(veltic, other);
  return `<div class="hs-bar" role="img" aria-label="${esc(label)}"><span class="hs-bar-veltic" style="transform:${v}"></span><span class="hs-bar-other" style="transform:${o}"></span></div>`;
}
function hsSetBar(bar, veltic, other, label) {
  if (!bar) return;
  const [v, o] = hsBarParts(veltic, other);
  bar.querySelector(".hs-bar-veltic").style.transform = v;
  bar.querySelector(".hs-bar-other").style.transform = o;
  bar.setAttribute("aria-label", label);
}
function hsRate(kb) {
  return kb >= 1000 ? `${(kb / 1000).toFixed(1)} MB/s` : `${Math.round(kb)} KB/s`;
}
function hsMeters(host) {
  const r = hsReadings(host), spec = hsSpec(host);
  const card = (key, title, value, detail, bar) => `<section class="hs-meter" aria-labelledby="hs-m-${key}"><header><h3 id="hs-m-${key}">${title}</h3><strong data-hs-live="${key}">${value}</strong></header>${bar}<p data-hs-live="${key}-detail">${detail}</p>${key === "disk" ? "" : hsSpark(host, key)}</section>`;
  return `<div class="hs-meters">${card("cpu", "CPU", `${Math.round(r.cpu)}%`, `Veltic ${r.cores.toFixed(1)} of ${hsCap(host)} cores${host.throttle ? " · limited" : ""} · other apps ${Math.round(r.other)}%`, hsBar(r.cpu, r.other, `Veltic ${Math.round(r.cpu)}%, other apps ${Math.round(r.other)}%`))}${card("mem", "Memory", `${r.mem.toFixed(1)} GB`, `of ${host.limits.memory} GB allowed · other apps ${r.otherMem.toFixed(1)} GB of ${spec.memory} GB`, hsBar((r.mem / spec.memory) * 100, (r.otherMem / spec.memory) * 100, `Veltic ${r.mem.toFixed(1)} GB, other apps ${r.otherMem.toFixed(1)} GB of ${spec.memory} GB`))}${card("disk", "Disk", `${r.disk.toFixed(0)} GB`, `of ${host.limits.disk} GB allowed · ${Math.round(spec.disk - r.otherDisk - r.disk)} GB free on the disk`, hsBar((r.disk / spec.disk) * 100, (r.otherDisk / spec.disk) * 100, `Veltic ${r.disk.toFixed(0)} GB of ${spec.disk} GB`))}${card("net", "Network", hsRate(r.net), r.net ? "Through the Veltic tunnel · previews, terminals and Git" : "Idle", hsBar(Math.min(100, r.net / 8), 0, `${hsRate(r.net)} through the Veltic tunnel`))}</div>`;
}
/* Readings refresh in place each second without re-rendering the window. */
function hsLive() {
  const host = route === "host" && hsHost();
  if (!host || document.hidden) return;
  const r = hsReadings(host), spec = hsSpec(host);
  const set = (key, text) => document.querySelectorAll(`[data-hs-live="${key}"]`).forEach((el) => (el.textContent = text));
  set("cpu", `${Math.round(r.cpu)}%`);
  set("cpu-detail", `Veltic ${r.cores.toFixed(1)} of ${hsCap(host)} cores${host.throttle ? " · limited" : ""} · other apps ${Math.round(r.other)}%`);
  set("mem", `${r.mem.toFixed(1)} GB`);
  set("net", hsRate(r.net));
  set("tray-cpu", `${Math.round(r.cpu)}%`);
  set("tray-mem", `${r.mem.toFixed(1)} GB`);
  for (const meter of document.querySelectorAll(".hs-meter")) {
    const key = meter.querySelector("[data-hs-live]")?.dataset.hsLive;
    const bar = meter.querySelector(".hs-bar");
    const spark = meter.querySelector(".hs-spark");
    if (key === "cpu") hsSetBar(bar, r.cpu, r.other, `Veltic ${Math.round(r.cpu)}%, other apps ${Math.round(r.other)}%`);
    if (key === "mem") hsSetBar(bar, (r.mem / spec.memory) * 100, (r.otherMem / spec.memory) * 100, `Veltic ${r.mem.toFixed(1)} GB of ${spec.memory} GB`);
    if (spark) spark.outerHTML = hsSpark(host, key);
  }
  for (const row of document.querySelectorAll("[data-hs-agent]")) {
    const agent = state.agents.find((a) => a.id === row.dataset.hsAgent);
    if (!agent || agent.status === "paused" || agent.hostMoved || agent.hostPaused || hsMoving(host, agent) || host.scenario.sleep) continue;
    const load = hsLoad(agent);
    const cpu = row.querySelector("[data-hs-cpu]"), mem = row.querySelector("[data-hs-mem]");
    if (cpu) cpu.textContent = `${Math.round((load.cores / spec.cores) * 100)}%`;
    if (mem) mem.textContent = `${load.mem.toFixed(1)} GB`;
  }
}

/* ---------- Pausing, moving and resuming ---------- */
function hsPauseHere(host, agent, why) {
  if (agent.hostPaused) return;
  agent.hostPaused = { status: agent.status, progress: agent.progress, host: host.id, reason: agent.pauseReason };
  if (agent.status !== "stopped") {
    agent.status = "paused";
    agent.pauseReason = "host";
    agent.progress = why;
  }
  for (const t of agent.terminals) if (!t.nativeTarget && t.status !== "stopped") t.status = t.id === "agent" ? "paused" : "stopped";
  event(agent, `${why}. Files and app data are saved on ${host.name}; nothing is billed while it waits.`, "system");
}
function hsUnpause(host, agent) {
  const was = agent.hostPaused;
  if (!was) return;
  delete agent.hostPaused;
  if (agent.pauseReason === "host") {
    agent.status = was.status;
    agent.progress = was.progress;
    if (was.reason) agent.pauseReason = was.reason;
    else delete agent.pauseReason;
  }
  for (const t of agent.terminals) if (!t.nativeTarget) t.status = t.id === "agent" ? (agent.status === "waiting" ? "waiting" : agent.status) : "running";
  if (agent.status === "starting" && !state.operations.some((op) => op.kind === "start" && op.id === agent.id)) state.operations.push({ kind: "start", id: agent.id, due: Date.now() + 1500 });
  event(agent, `${host.name} is hosting again. App services restarted; the agent continues where it stopped.`, "system");
}
function hsStartMove(host, agent, dir, delay = 0) {
  if (hsMoving(host, agent)) return;
  const steps = HS_MOVE[dir].filter(([id]) => id !== "finish" || agent.status === "running");
  host.moves.push({ agent: agent.id, dir, startedAt: Date.now() + delay, steps: steps.map(([id, label, ms]) => [id, label.replace("{host}", host.name), ms]) });
}
function hsMoveState(move, now = Date.now()) {
  let elapsed = now - move.startedAt;
  if (elapsed < 0) return { index: -1, label: "Waiting to move", done: false };
  for (const [index, [, label, ms]] of move.steps.entries()) {
    if (elapsed < ms) return { index, label, done: false };
    elapsed -= ms;
  }
  return { index: move.steps.length, label: "Done", done: true };
}
function hsFinishMove(host, move) {
  const agent = state.agents.find((a) => a.id === move.agent);
  if (!agent) return;
  const took = Math.round(move.steps.reduce((s, [, , ms]) => s + ms, 0) / 100) / 10;
  if (move.dir === "back") {
    agent.infrastructureTarget = host.id;
    delete agent.hostMoved;
    for (const t of agent.terminals) if (!t.nativeTarget && t.port) t.lines?.push(`↻ Restarted on ${host.name}`);
    event(agent, `Moved back to ${host.name}. App links reconnected; files and app data came along.`, "system");
    hsLog(host, "monitor", `${agent.name} moved back here`);
    return;
  }
  delete agent.hostPaused;
  agent.infrastructureTarget = "managed";
  agent.hostMoved = { from: host.id, at: Date.now(), reason: host.reason || "you", restored: move.dir === "restore" };
  if (agent.pauseReason === "host") {
    agent.status = "running";
    agent.progress = "Working on Veltic Cloud while your device is away";
    delete agent.pauseReason;
  }
  for (const t of agent.terminals) {
    if (t.nativeTarget) continue;
    if (t.status === "stopped" || t.status === "paused") t.status = t.id === "agent" ? agent.status : "running";
    if (t.port) t.lines?.push("↻ Restarted on Veltic Cloud · same app link");
  }
  event(agent, move.dir === "restore" ? `Started on Veltic Cloud from the last cloud copy of ${host.name}, made just before it slept. Anything newer stays on the device for you to review when it wakes. Commands that were running start again.` : `Moved to Veltic Cloud from ${host.name} because ${hsReasonText(host)}. Files, app data and the conversation came along; app links stayed the same.`, "system");
  hsLog(host, "rocket", `${agent.name} moved to Veltic Cloud${move.dir === "restore" ? " from the last cloud copy" : ""} (demo: ${took} s)`);
}
function hsReasonText(host) {
  return { you: "you paused hosting", battery: "it went on battery", game: "a game started", busy: "other apps got busy", thermal: "it was running hot", sleep: "it went to sleep" }[host.reason] || "hosting paused";
}
function hsPause(host, { mode, until = "resume", reason = "you" }) {
  host.status = "paused";
  host.pausedMode = mode;
  host.pausedUntil = until;
  host.pausedAt = Date.now();
  host.reason = reason;
  host.throttle = null;
  const why = reason === "you" ? `Paused while ${host.name} isn’t hosting` : `Paused because ${hsReasonText(host)}`;
  let moved = 0;
  for (const agent of hsLocal(host)) {
    if (mode === "move" && hsCanMove(agent) && hsBudgetLeft(host) > 0) hsStartMove(host, agent, "out", moved++ * 450);
    else hsPauseHere(host, agent, why);
  }
  const left = hsLocal(host).length;
  hsLog(host, "pause", mode === "move" ? `Hosting paused${reason === "you" ? " by you" : ` · ${hsReasonText(host)}`} · ${moved} moving to Veltic Cloud${left ? `, ${left} paused here` : ""}` : `Hosting paused${reason === "you" ? " by you" : ` · ${hsReasonText(host)}`} · workspaces paused here`);
}
function hsResume(host, { back = false } = {}) {
  host.status = "hosting";
  host.reason = null;
  host.pausedMode = null;
  for (const agent of hsHome(host).filter((a) => a.hostPaused)) hsUnpause(host, agent);
  if (back) hsAway(host).forEach((agent, i) => hsStartMove(host, agent, "back", i * 450));
  hsLog(host, "play", back ? "Hosting resumed · moving workspaces back" : "Hosting resumed");
}
function hsThrottle(host, reason, label) {
  host.throttle = reason ? { reason, label } : null;
  if (reason) hsLog(host, "throttle", `${label} · Veltic limited to ${host.limits.active} ${host.limits.active === 1 ? "core" : "cores"}`);
}
/* A rule's cause starts or ends. Throttling lifts by itself; a pause it caused resumes by itself. */
function hsScenario(host, key, on) {
  host.scenario[key] = on;
  if (key === "budget") {
    host.budget.used = on ? host.budget.cap : 3.1;
    hsLog(host, "dollar", on ? `Monthly move limit of ${money(host.budget.cap)} reached` : "Monthly move limit reset");
    return hsBudgetCheck(host);
  }
  if (key === "sleep") {
    if (on) {
      for (const agent of hsLocal(host)) hsPauseHere(host, agent, `Paused because ${host.name} went to sleep`);
      host.sleptAt = Date.now();
      hsLog(host, "pause", `${host.name} went to sleep · workspaces paused here · cloud copy from ${hsClock(host.sleptAt)}`);
    } else {
      for (const agent of hsLocal(host).filter((a) => a.hostPaused)) hsUnpause(host, agent);
      hsLog(host, "play", `${host.name} woke up · workspaces resumed`);
    }
    return;
  }
  const rule = host.rules[key === "battery" ? "battery" : key];
  if (!rule?.on) return hsLog(host, "info", `${HS_SCENARIOS[key][2]} · no rule is on for this`);
  if (on) {
    if (rule.action === "throttle") hsThrottle(host, key, HS_SCENARIOS[key][2]);
    else if (rule.action === "move" && host.budget.ask && !hsPaused(host)) {
      host.ask = { reason: key, at: Date.now() };
      hsLog(host, "bell", `${HS_SCENARIOS[key][2]} · asked before moving workspaces`);
    } else if (!hsPaused(host)) hsPause(host, { mode: rule.action === "move" ? "move" : "here", reason: key });
  } else {
    if (host.ask?.reason === key) host.ask = null;
    if (host.throttle?.reason === key) hsThrottle(host, null);
    /* Moving back waits until the device is plugged in and idle; the demo skips the wait. */
    if (hsPaused(host) && host.reason === key) hsResume(host, { back: host.budget.autoBack });
  }
}
function hsBudgetCheck(host) {
  const over = hsBudgetLeft(host) <= 0;
  for (const agent of hsAway(host)) {
    if (over && agent.status !== "paused") {
      agent.hostBudgetPaused = { status: agent.status, progress: agent.progress };
      agent.status = "paused";
      agent.pauseReason = "host-budget";
      agent.progress = "Monthly move limit reached · paused on Veltic Cloud";
      event(agent, `Your ${money(host.budget.cap)} monthly limit for moved workspaces is reached. Paused on Veltic Cloud with files and app data saved; nothing more is billed.`, "system");
    } else if (!over && agent.hostBudgetPaused) {
      agent.status = agent.hostBudgetPaused.status;
      agent.progress = agent.hostBudgetPaused.progress;
      delete agent.hostBudgetPaused;
      delete agent.pauseReason;
    }
  }
}
function hsTick() {
  const now = Date.now();
  let changed = false;
  for (const hosts of Object.values(state.hosts || {}))
    for (const host of Object.values(hosts)) {
      for (const move of [...host.moves])
        if (hsMoveState(move, now).done) {
          host.moves = host.moves.filter((m) => m !== move);
          hsFinishMove(host, move);
          changed = true;
        }
      const away = hsAway(host).filter((a) => a.status !== "paused").length;
      if (away && host.lastCharge) host.budget.used = Math.round((host.budget.used + (away * HS_RATE * (now - host.lastCharge)) / 3_600_000) * 10000) / 10000;
      host.lastCharge = now;
      if (away && hsBudgetLeft(host) <= 0) (hsBudgetCheck(host), (changed = true));
    }
  const signature = JSON.stringify(Object.values(state.hosts || {}).flatMap((h) => Object.values(h).map((x) => x.moves.map((m) => hsMoveState(m, now).index))));
  if (changed) (save(), rerender());
  else if (signature !== hsTick.last && (route === "host" || currentAgent()?.hostMoved || currentAgent()?.infrastructureTarget?.startsWith("host-"))) rerender();
  hsTick.last = signature;
}

/* ---------- The desktop app ---------- */
function hsView() {
  return HS_VIEWS[params.get("view")] ? params.get("view") : "overview";
}
function hsGo(values) {
  const url = new URL(location.href);
  for (const [k, v] of Object.entries(values)) v ? url.searchParams.set(k, v) : url.searchParams.delete(k);
  history.replaceState({}, "", url);
  for (const key of [...params.keys()]) params.delete(key);
  url.searchParams.forEach((v, k) => params.set(k, v));
  hsRender();
}
function hsStatusPill(host) {
  if (!host) return '<span class="hs-pill">Not connected</span>';
  if (host.moves.length) return `<span class="hs-pill moving"><span class="hs-dot"></span>Moving</span>`;
  if (host.scenario.sleep) return '<span class="hs-pill paused"><span class="hs-dot"></span>Asleep</span>';
  if (hsPaused(host)) return '<span class="hs-pill paused"><span class="hs-dot"></span>Paused</span>';
  if (host.throttle) return '<span class="hs-pill limited"><span class="hs-dot"></span>Limited</span>';
  return '<span class="hs-pill hosting"><span class="hs-dot"></span>Hosting</span>';
}
function hsHeadline(host) {
  const local = hsLocal(host), away = hsAway(host), r = hsReadings(host);
  const count = (n) => `${n} ${n === 1 ? "workspace" : "workspaces"}`;
  if (host.moves.length) {
    const out = host.moves.filter((m) => m.dir !== "back").length;
    return [`Moving ${count(host.moves.length)} ${out ? "to Veltic Cloud" : `back to ${host.name}`}`, "App links reconnect when each one is ready, usually within a minute.", "moving"];
  }
  if (host.ask) return [`${HS_SCENARIOS[host.ask.reason][2]} · move ${count(hsLocal(host).filter(hsCanMove).length)} to Veltic Cloud?`, `Your rule moves work when this happens, and you asked to confirm first. About ${money(HS_RATE)}/hour each, within your ${money(host.budget.cap)} monthly limit.`, "ask"];
  if (host.scenario.sleep) return [`Asleep since ${hsClock(host.sleptAt)} · workspaces paused here`, away.length ? `${count(away.length)} still on Veltic Cloud.` : "The cloud copy is from just before it slept. From Veltic you can continue there; anything newer waits on this device.", "paused"];
  if (hsBudgetLeft(host) <= 0 && away.length) return [`Monthly move limit reached · ${count(away.length)} paused on Veltic Cloud`, "Files and app data are saved. Raise the limit or resume hosting here.", "warn"];
  if (hsPaused(host)) {
    const why = host.reason === "you" ? "by you" : `· ${hsReasonText(host)}`;
    return away.length ? [`Hosting paused ${why} · ${count(away.length)} on Veltic Cloud · ${money(host.budget.used)} of ${money(host.budget.cap)} this month`, `Agents keep working there. ${local.length ? `${count(local.length)} paused here.` : ""}`, "paused"] : [`Hosting paused ${why} · agents paused, nothing billed`, "Files and app data stay on this device until you resume.", "paused"];
  }
  if (host.throttle) return [`${host.throttle.label} · Veltic limited to ${host.limits.active} ${host.limits.active === 1 ? "core" : "cores"}`, "Workspaces keep running, more slowly, until it ends.", "limited"];
  if (!local.length) return ["Hosting · no workspaces here yet", "Start an agent and choose this device under Where should this run?", "hosting"];
  return [`Hosting · ${count(local.length)} · Veltic using ${Math.round(r.cpu)}% CPU, ${r.mem.toFixed(1)} GB of ${hsSpec(host).memory} GB`, away.length ? `${count(away.length)} still on Veltic Cloud from the last pause.` : "Only your own workspaces run here.", "hosting"];
}
function hsPrimary(host) {
  if (host.scenario.sleep) return "";
  if (hsPaused(host)) return `<button type="button" class="button primary" data-action="hs-resume">${ico("play", 14)}Resume hosting</button>`;
  return `<button type="button" class="button primary" data-action="hs-pause">${ico("pause", 14)}Pause hosting</button>`;
}
function hsAppChips(agent) {
  return agent.terminals.filter((t) => t.port && !t.nativeTarget).map((t) => `<span class="hs-app ${t.status === "running" ? "ready" : ""}">${esc((t.name || t.service || "app").toLowerCase())} :${t.port}</span>`).join("");
}
function hsAgentState(host, agent) {
  const move = hsMoving(host, agent);
  if (move) {
    const s = hsMoveState(move);
    return `<span class="hs-state moving"><span class="ask-spinner" aria-hidden="true"></span>${esc(s.label)}</span>`;
  }
  if (agent.hostMoved) return `<span class="hs-state away">${ico("globe", 12)}${agent.status === "paused" ? "Paused on Veltic Cloud" : "On Veltic Cloud"}</span>`;
  if (agent.hostPaused || host.scenario.sleep) return `<span class="hs-state paused">${ico("pause", 12)}Paused here</span>`;
  return `<span class="hs-state ${agent.status === "running" ? "working" : ""}">${agent.status === "running" ? "Working" : agent.status === "waiting" ? "Waiting for you" : agent.status === "stopped" ? "Stopped" : esc(statusLabel[agent.status] || agent.status)}</span>`;
}
function hsProcesses(host, agent) {
  const seed = hsSeed(agent.id);
  const source = typeof prAccess === "function" ? prSpec(prAccess(agent).source) : { name: "Veltic AI", kind: "managed" };
  const tool = source.kind === "tool" ? source.tool : "veltic-agent";
  const rows = [["agent", `${tool.toLowerCase().replace(/\s+/g, "-")} · ${agent.model}`, agent.status === "running" ? 6 + (seed % 9) : 0.3, 0.4 + (seed % 5) / 10]];
  for (const t of agent.terminals.filter((x) => x.port && !x.nativeTarget)) rows.push([(t.name || t.service).toLowerCase(), `${t.command || "pnpm dev"} :${t.port}`, t.status === "running" ? 1 + (hsSeed(t.id) % 4) : 0, 0.2 + (hsSeed(t.id) % 6) / 10]);
  rows.push(["sync", "veltic-sync · private ref and app data", 0.4, 0.1]);
  const off = agent.hostPaused || agent.hostMoved || host.scenario.sleep;
  return `<table class="hs-proc"><caption class="sr-only">Processes in ${esc(agent.name)}</caption><thead><tr><th scope="col">Process</th><th scope="col">Command</th><th scope="col">CPU</th><th scope="col">Memory</th></tr></thead><tbody>${rows.map(([name, cmd, cpu, mem]) => `<tr><th scope="row">${esc(name)}</th><td><code>${esc(cmd)}</code></td><td>${off ? "–" : `${cpu.toFixed(1)}%`}</td><td>${off ? "–" : `${mem.toFixed(1)} GB`}</td></tr>`).join("")}</tbody></table>`;
}
function hsWorkspaceRow(host, agent, expanded) {
  const project = projectFor(agent.project), load = hsLoad(agent), away = agent.hostMoved;
  const running = !agent.hostPaused && !away && agent.status !== "paused" && !host.scenario.sleep;
  const action = hsMoving(host, agent) ? "" : away ? (hsPaused(host) ? "" : `<button type="button" class="button small" data-action="hs-move-back" data-agent="${agent.id}">Move back</button>`) : !hsPaused(host) && !host.scenario.sleep && hsCanMove(agent) ? `<button type="button" class="button small ghost" data-action="hs-move-one" data-agent="${agent.id}" aria-label="Move ${esc(agent.name)} to Veltic Cloud">Move to cloud</button>` : "";
  return `<li class="hs-ws" data-hs-agent="${agent.id}"><div class="hs-ws-main"><button type="button" class="hs-ws-toggle" data-action="hs-expand" data-agent="${agent.id}" aria-expanded="${expanded}" aria-label="${expanded ? "Hide" : "Show"} processes in ${esc(agent.name)}">${ico("chevronR", 13)}</button>${project ? glyph(project, "small") : ""}<div class="hs-ws-copy"><a href="${agentHref(agent)}">${esc(agent.name)}</a><small>${esc(project?.name || "")} · ${esc(agent.model)}</small></div><div class="hs-ws-apps">${hsAppChips(agent)}</div>${hsAgentState(host, agent)}<span class="hs-num" data-hs-cpu>${running ? `${Math.round((load.cores / hsSpec(host).cores) * 100)}%` : "–"}</span><span class="hs-num" data-hs-mem>${running ? `${load.mem.toFixed(1)} GB` : "–"}</span><span class="hs-ws-action">${action}</span></div>${expanded ? `<div class="hs-ws-more">${hsProcesses(host, agent)}${hsCanMove(agent) ? "" : `<p class="hs-note">${ico("alert", 12)}${esc(prSpec(prAccess(agent).source).name)} runs only on compute you control, so this workspace pauses here instead of moving.</p>`}</div>` : ""}</li>`;
}
function hsWorkspaceList(host, limit) {
  const agents = hsHome(host);
  if (!agents.length) return `<div class="hs-empty"><p>No workspaces run here yet.</p><p class="hs-note">In Veltic, choose <strong>Your machine → ${esc(host.name)}</strong> when you start an agent.</p><a class="button small" href="agents.html">Open Veltic</a></div>`;
  ui.hsExpanded ||= new Set();
  const shown = limit ? agents.slice(0, limit) : agents;
  return `<div class="hs-ws-head" aria-hidden="true"><span>Workspace</span><span>Apps</span><span>State</span><span>CPU</span><span>Memory</span><span></span></div><ul class="hs-ws-list" aria-label="Workspaces on ${esc(host.name)}">${shown.map((a) => hsWorkspaceRow(host, a, ui.hsExpanded.has(a.id))).join("")}</ul>${limit && agents.length > limit ? `<button type="button" class="link-button" data-action="hs-view" data-view="workspaces">All ${agents.length} workspaces</button>` : ""}`;
}
function hsOverview(host) {
  const spec = hsSpec(host), [title, detail, tone] = hsHeadline(host);
  const rules = Object.entries(host.rules).filter(([, r]) => r.on);
  return `<div class="hs-status ${tone}" role="status"><span class="hs-status-icon" aria-hidden="true">${ico(tone === "moving" ? "rocket" : tone === "paused" ? "pause" : tone === "warn" ? "alert" : tone === "ask" ? "bell" : tone === "limited" ? "throttle" : "checkCircle", 16)}</span><div><strong>${esc(title)}</strong><p>${esc(detail)}</p></div>${tone === "warn" ? `<button type="button" class="button small" data-action="hs-view" data-view="rules">Change limit</button>` : tone === "ask" ? `<span class="hs-status-actions"><button type="button" class="button small" data-action="hs-ask" data-mode="here">Pause here instead</button><button type="button" class="button small" data-action="hs-ask" data-mode="move">Move</button></span>` : ""}</div>${hsMeters(host)}<p class="hs-limits">${ico("sliders", 13)}<span>Veltic may use up to <strong>${host.limits.cores} of ${spec.cores} cores</strong> and <strong>${host.limits.memory} GB</strong>${spec.headless ? "" : ` · while you’re using ${spec.what}: ${host.limits.active} ${host.limits.active === 1 ? "core" : "cores"}`}</span><button type="button" class="link-button" data-action="hs-view" data-view="settings">Change</button></p><section class="hs-section" aria-labelledby="hs-ws-h"><header><h2 id="hs-ws-h">Workspaces</h2><span class="hs-note">Only your own workspaces run here</span></header>${hsWorkspaceList(host, 4)}</section>${spec.headless ? "" : `<section class="hs-section hs-when" aria-labelledby="hs-when-h"><header><h2 id="hs-when-h">When hosting pauses</h2><button type="button" class="link-button" data-action="hs-view" data-view="rules">Edit</button></header><dl class="hs-facts"><div><dt>Cloud copy</dt><dd>${!hsLocal(host).length ? "Nothing to copy right now" : host.scenario.sleep ? `Last copy at ${hsClock(host.sleptAt)}, just before it slept` : hsPaused(host) ? "Up to date · nothing changes while paused" : `Code, databases and agent conversations, a few seconds behind · last sent ${hsClock(Date.now() - 4000)}`}</dd></div><div><dt>By itself</dt><dd>${rules.length ? `<ul class="hs-rule-summary">${rules.map(([k, r]) => `<li>${esc(HS_RULES[k].label)}<span>${esc(HS_ACTIONS[r.action].replace("{n}", host.limits.active))}</span></li>`).join("")}</ul>` : "Never. Only when you pause it."}</dd></div><div><dt>Moving to the cloud</dt><dd>${host.budget.cap ? `Up to ${money(host.budget.cap)} a month · ${money(host.budget.used)} used · about ${money(HS_RATE)}/hour per workspace` : "Off · workspaces pause here instead"}</dd></div></dl></section>`}`;
}
function hsRules(host) {
  const action = (key, r) => `<select aria-label="When ${esc(HS_RULES[key].label.toLowerCase())}" data-hs-rule-action="${key}" ${r.on ? "" : "disabled"}>${Object.entries(HS_ACTIONS).map(([id, label]) => `<option value="${id}" ${r.action === id ? "selected" : ""} ${id === "move" && !host.budget.cap ? "disabled" : ""}>${esc(label.replace("{n}", host.limits.active))}</option>`).join("")}</select>`;
  return `<p class="hs-intro">Veltic waits two minutes before acting, so a short spike never moves your work. Throttling lifts by itself; a pause a rule started resumes when its cause ends.</p><ul class="hs-rules" aria-label="Rules">${Object.entries(host.rules).map(([key, r]) => `<li class="hs-rule ${r.on ? "" : "off"}"><label class="hs-switch"><input type="checkbox" role="switch" data-hs-rule="${key}" ${r.on ? "checked" : ""}><span class="hs-switch-track" aria-hidden="true"></span><span class="hs-rule-copy"><strong>${esc(HS_RULES[key].label)}</strong><small>${esc(HS_RULES[key].detail)}</small></span></label>${action(key, r)}</li>`).join("")}</ul><section class="hs-section" aria-labelledby="hs-move-h"><header><h2 id="hs-move-h">Moving to Veltic Cloud</h2></header><div class="hs-form-grid">${field("Monthly limit for moved workspaces", `<select data-hs-budget aria-label="Monthly limit for moved workspaces">${[0, 5, 10, 25, 50].map((v) => `<option value="${v}" ${host.budget.cap === v ? "selected" : ""}>${v ? `${money(v)} a month` : "Off · pause here instead"}</option>`).join("")}</select>`)}<p class="hs-note">${money(host.budget.used)} used this month · about ${money(HS_RATE)} per hour per workspace. At the limit, moved workspaces pause on Veltic Cloud with everything saved.</p></div><label class="hs-switch"><input type="checkbox" role="switch" data-hs-pref="ask" ${host.budget.ask ? "checked" : ""}><span class="hs-switch-track" aria-hidden="true"></span><span class="hs-rule-copy"><strong>Ask before a rule moves workspaces</strong><small>A notification with Move and Pause here instead.</small></span></label><label class="hs-switch"><input type="checkbox" role="switch" data-hs-pref="autoBack" ${host.budget.autoBack ? "checked" : ""}><span class="hs-switch-track" aria-hidden="true"></span><span class="hs-rule-copy"><strong>Move back when ${esc(hsSpec(host).what)} is plugged in and idle for 10 minutes</strong><small>Otherwise they stay on Veltic Cloud until you move them.</small></span></label></section>${hsSpec(host).sleep ? `<section class="hs-section" aria-labelledby="hs-sleep-h"><header><h2 id="hs-sleep-h">Sleep</h2></header><p class="hs-intro">${esc(hsSpec(host).sleep)}</p><label class="hs-switch"><input type="checkbox" role="switch" data-hs-pref="awake" ${host.prefs.awake ? "checked" : ""}><span class="hs-switch-track" aria-hidden="true"></span><span class="hs-rule-copy"><strong>${esc(hsSpec(host).awake)}</strong><small>Never overrides closing the lid. Veltic never shuts down or sleeps your device.</small></span></label></section>` : ""}`;
}
function hsNetwork(host) {
  const relay = host.link === "relay", spec = hsSpec(host);
  const links = hsHome(host).flatMap((a) => a.terminals.filter((t) => t.port && !t.nativeTarget).map((t) => [a, t]));
  return `<div class="hs-status ${relay ? "limited" : "hosting"}" role="status"><span class="hs-status-icon" aria-hidden="true">${ico("globe", 16)}</span><div><strong>${relay ? "Connected through a relay · Frankfurt · 46 ms" : "Connected directly · Veltic Edge, Frankfurt · 18 ms"}</strong><p>${relay ? "UDP is blocked on this network, so traffic goes through Veltic’s relay over HTTPS. Everything still works, a little slower." : "One outbound connection carries previews, terminals and Git. Nothing inbound is open on this device."}</p></div></div><dl class="hs-facts"><div><dt>Transport</dt><dd>QUIC over UDP 443, with a relay over HTTPS when UDP is blocked</dd></div><div><dt>Inbound ports</dt><dd>None</dd></div><div><dt>Device identity</dt><dd>Key held in ${esc(spec.key)} · certificate renews in 21 hours</dd></div><div><dt>Last heartbeat</dt><dd>Now</dd></div></dl><section class="hs-section" aria-labelledby="hs-links-h"><header><h2 id="hs-links-h">App links</h2><span class="hs-note">Links stay the same when a workspace moves</span></header>${links.length ? `<ul class="hs-links">${links.map(([a, t]) => `<li><code>${esc(a.id)}-${t.port}.preview.veltic.dev</code><span>${ico("arrowR", 12)}${esc((t.name || t.service).toLowerCase())} :${t.port} ${a.hostMoved ? "on Veltic Cloud" : `on ${esc(host.name)}`}</span></li>`).join("")}</ul>` : '<p class="hs-note">No app services running here yet.</p>'}</section><section class="hs-section" aria-labelledby="hs-egress-h"><header><h2 id="hs-egress-h">What workspaces can reach</h2></header><p class="hs-intro">Outbound traffic is denied unless allowed, and the filter sits outside the Veltic VM, so a workspace can’t switch it off.</p><dl class="hs-facts"><div><dt>Allowed</dt><dd>Package registries, Veltic Git and the model gateway, plus each project’s allowances</dd></div><div><dt>Your network</dt><dd>Blocked: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10 and 169.254.0.0/16</dd></div></dl><label class="hs-switch"><input type="checkbox" role="switch" data-hs-pref="local" ${host.prefs.local ? "checked" : ""}><span class="hs-switch-track" aria-hidden="true"></span><span class="hs-rule-copy"><strong>Allow workspaces to reach Ollama on this device</strong><small>localhost:11434 only. Useful for local models; off by default.</small></span></label></section>`;
}
function hsDevices(host) {
  if (host.os !== "mac") {
    const pixel = host.devices.pixel;
    return `<p class="hs-intro">${host.os === "server" ? "This server has no display, so phone simulators run on a Mac or desktop host instead." : "iOS Simulators need a Mac. Android emulators run here, beside the Veltic VM, and stream into your workspace preview and the companion."}</p>${host.os === "server" ? "" : `<ul class="hs-devices" aria-label="Devices">${hsDeviceRow(host, "pixel", "Pixel 10 · Android 16", "Android emulator · Android Studio found", pixel)}</ul>`}`;
  }
  return `<p class="hs-intro">Phone simulators run on macOS beside the Veltic VM, with your own Xcode. Their screens stream into your workspace preview and the companion, so you can try the app from anywhere. Veltic never rents out your Mac.</p><ul class="hs-devices" aria-label="Devices">${hsDeviceRow(host, "iphone", "iPhone 17 Pro · iOS 26.2", "iOS Simulator · Xcode 26.4", host.devices.iphone)}${hsDeviceRow(host, "ipad", "iPad Air · iPadOS 26.2", "iOS Simulator · Xcode 26.4", host.devices.ipad)}${hsDeviceRow(host, "pixel", "Pixel 10 · Android 16", "Android emulator · Android Studio", host.devices.pixel)}${hsDeviceRow(host, "phone", `${user().name}’s iPhone 16`, "Connected by USB · Developer Mode on", host.devices.phone)}</ul><p class="hs-note">${ico("info", 12)}A simulator is not a real device. Install on your iPhone to check camera, push and performance.</p>`;
}
function hsDeviceRow(host, id, name, detail, status) {
  const physical = id === "phone";
  const target = ownAgents().find((a) => a.mobileTargets?.length);
  const label = physical ? "Install latest build" : status === "streaming" ? "Stop streaming" : "Stream to workspace";
  return `<li class="hs-device"><span class="hs-device-mark" aria-hidden="true">${ico(physical || id !== "ipad" ? "phone" : "monitor", 16)}</span><div><strong>${esc(name)}</strong><small>${esc(detail)}${status === "streaming" && target ? ` · streaming to ${esc(target.name)}` : ""}</small></div><span class="hs-state ${status === "streaming" ? "working" : ""}">${physical ? "Ready" : status === "streaming" ? "Streaming" : "Off"}</span><button type="button" class="button small" data-action="hs-device" data-device="${id}">${label}</button></li>`;
}
function hsActivity(host) {
  return host.log.length ? `<ol class="hs-log" aria-label="Activity">${host.log.map((e) => `<li><time>${hsClock(e.at)}</time><span class="hs-log-icon" aria-hidden="true">${ico(e.icon || "info", 13)}</span><span>${esc(e.text)}</span></li>`).join("")}</ol>` : '<p class="hs-note">Nothing yet.</p>';
}
function hsSettings(host) {
  const spec = hsSpec(host);
  const range = (key, label, min, max, unit) => `<label class="hs-range"><span>${label}<output data-hs-out="${key}">${host.limits[key]} ${unit}</output></span><input type="range" min="${min}" max="${max}" value="${host.limits[key]}" data-hs-limit="${key}" aria-label="${label}"></label>`;
  return `<section class="hs-section" aria-labelledby="hs-set-name"><header><h2 id="hs-set-name">This ${spec.headless ? "server" : "device"}</h2></header><div class="hs-form-grid">${field("Name in Veltic", `<input value="${esc(host.name)}" maxlength="40" data-hs-name>`)}<p class="hs-note">${esc(spec.device)} · ${esc(spec.chip)} · ${spec.memory} GB · ${esc(spec.os)}</p></div></section><section class="hs-section" aria-labelledby="hs-set-vm"><header><h2 id="hs-set-vm">What Veltic may use</h2></header><p class="hs-intro">${esc(spec.vm)}</p>${range("cores", "Cores", 1, spec.cores, "cores")}${range("memory", "Memory", 2, spec.memory, "GB")}${spec.headless ? "" : range("active", `While you’re using ${spec.what}`, 1, Math.max(1, Math.min(4, host.limits.cores)), host.limits.active === 1 ? "core" : "cores")}<label class="field"><span>Disk for workspaces</span><select data-hs-disk aria-label="Disk for workspaces">${[50, 100, 200].map((v) => `<option value="${v}" ${host.limits.disk === v ? "selected" : ""}>${v} GB</option>`).join("")}</select></label></section>${spec.headless ? "" : `<section class="hs-section" aria-labelledby="hs-set-app"><header><h2 id="hs-set-app">App</h2></header><label class="hs-switch"><input type="checkbox" role="switch" data-hs-pref="login" ${host.prefs.login ? "checked" : ""}><span class="hs-switch-track" aria-hidden="true"></span><span class="hs-rule-copy"><strong>Open at login</strong><small>Hosting starts when you sign in to ${esc(spec.what)}.</small></span></label><label class="hs-switch"><input type="checkbox" role="switch" data-hs-pref="menubar" ${host.prefs.menubar ? "checked" : ""}><span class="hs-switch-track" aria-hidden="true"></span><span class="hs-rule-copy"><strong>Show in the ${host.os === "windows" ? "system tray" : "menu bar"}</strong><small>Status, readings and Pause at a glance.</small></span></label><p class="hs-note">Veltic Host 1.4.2 · up to date · signed${host.os === "mac" ? " and notarized" : ""}</p></section>`}<section class="hs-section hs-danger" aria-labelledby="hs-set-remove"><header><h2 id="hs-set-remove">Privacy</h2></header><p class="hs-intro">Only your own workspaces ever run here. Anyone with administrator access to ${esc(spec.what)} can read their files, so Veltic never schedules a teammate’s work on it. Removing it revokes its access immediately.</p><button type="button" class="button danger small" data-action="hs-remove">Remove ${esc(host.name)}…</button></section>`;
}
function hsOnboarding(os) {
  const spec = HS_OS[os];
  const cloud = ownAgents().filter((a) => (a.infrastructureTarget || "managed") === "managed" && !a.hostMoved && a.status !== "stopped" && a.mobileTargets === undefined).slice(0, 3);
  const memories = [2, 4, 8, 12, 16, 24, 32].filter((n) => n <= spec.memory);
  const defaults = { cores: Math.max(1, Math.floor(spec.cores / 2)), memory: memories.filter((n) => n <= Math.max(2, spec.memory / 2.25)).at(-1), active: Math.min(2, spec.cores) };
  return `<div class="hs-welcome"><img src="favicon.svg" alt="" class="hs-welcome-mark"><h1>Run your agents on ${esc(spec.what)}</h1><p>Veltic Host keeps your workspaces running here and connects out to Veltic. Nothing inbound is opened. Pause any time and your work moves to Veltic Cloud or waits here.</p><form id="hs-enroll-form" class="hs-enroll" data-os="${os}"><div class="hs-signed">${avatar(state.viewer)}<span><strong>Signed in as ${esc(user().name)}</strong><small>${esc(user().email)} · demo identity</small></span></div>${field(`Name ${esc(spec.what)}`, `<input name="name" value="${esc(`${user().name}’s ${spec.name}`)}" required maxlength="40">`)}<div class="hs-enroll-grid">${field("Cores Veltic may use", `<select name="cores">${Array.from({ length: spec.cores }, (_, i) => i + 1).map((n) => `<option ${n === defaults.cores ? "selected" : ""}>${n}</option>`).join("")}</select>`)}${field("Memory", `<select name="memory">${memories.map((n) => `<option value="${n}" ${n === defaults.memory ? "selected" : ""}>${n} GB</option>`).join("")}</select>`)}</div>${spec.headless ? "" : `<p class="hs-note">While you’re using ${esc(spec.what)}, Veltic drops to ${defaults.active} cores. Change it any time.</p>`}${cloud.length ? `<label class="check-option"><input type="checkbox" name="move" checked><span>Move ${cloud.length} of my running workspaces here<small>${esc(cloud.map((a) => a.name).join(", "))} · now on Veltic Cloud. Their app links stay the same.</small></span></label>` : ""}<input type="hidden" name="active" value="${defaults.active}"></form><button type="submit" class="button primary hs-enroll-go" form="hs-enroll-form">Connect ${esc(spec.what)}</button><p class="hs-note">Only your own workspaces will run here. Demo pairing; nothing is installed.</p></div>`;
}
function hsEnrolling(os) {
  const steps = [["Device key created", `Held in ${HS_OS[os].key}`], ["Paired with Veltic", `As ${user().name}, with a single-use code`], ["Veltic VM started", `${HS_OS[os].vm.split(".")[0]}`], ["Isolation, disk, egress and clock checked", "Workspaces can’t reach your network"], ["Tunnel up", "Direct to Veltic Edge, Frankfurt · 18 ms"]];
  const done = Math.min(steps.length, Math.floor((Date.now() - ui.hsEnrolling.at) / 550));
  return `<div class="hs-welcome"><h1>Connecting ${esc(HS_OS[os].what)}</h1><ol class="cm-checklist" aria-label="Connection checks">${steps.map(([label, detail], i) => `<li class="is-${i < done ? "done" : i === done ? "active" : "waiting"}"><span class="cm-check-icon" aria-hidden="true">${i < done ? ico("check", 12) : ""}</span><div><strong>${esc(label)}</strong>${i < done ? `<small>${esc(detail)}</small>` : ""}</div><span class="sr-only">${i < done ? "done" : i === done ? "in progress" : "waiting"}</span></li>`).join("")}</ol></div>`;
}
function hsTray(host) {
  const os = hsOs();
  if (!host) return `<div class="hs-tray-pop" id="hs-tray" popover="auto" role="dialog" aria-label="Veltic Host"><div class="hs-tray-head"><img src="favicon.svg" alt=""><strong>Veltic Host</strong></div><p class="hs-note">Not connected yet.</p><button type="button" class="hs-tray-item" data-action="hs-tray-close">Open Veltic Host</button></div>`;
  const r = hsReadings(host);
  return `<div class="hs-tray-pop" id="hs-tray" popover="auto" role="dialog" aria-label="Veltic Host"><div class="hs-tray-head"><img src="favicon.svg" alt=""><strong>Veltic Host</strong>${hsStatusPill(host)}</div><p class="hs-tray-line">${esc(hsHeadline(host)[0])}</p><div class="hs-tray-meters"><span>CPU<strong data-hs-live="tray-cpu">${Math.round(r.cpu)}%</strong></span><span>Memory<strong data-hs-live="tray-mem">${r.mem.toFixed(1)} GB</strong></span></div><ul class="hs-tray-list">${hsHome(host).slice(0, 4).map((a) => `<li><span>${esc(a.name)}</span>${hsAgentState(host, a)}</li>`).join("")}</ul><div class="hs-tray-actions">${host.scenario.sleep ? "" : hsPaused(host) ? `<button type="button" class="hs-tray-item" data-action="hs-resume">${ico("play", 13)}Resume hosting</button>` : `<button type="button" class="hs-tray-item" data-action="hs-pause">${ico("pause", 13)}Pause hosting…</button>`}<button type="button" class="hs-tray-item" data-action="hs-tray-close">${ico("monitor", 13)}Open Veltic Host</button><a class="hs-tray-item" href="index.html">${ico("external", 13)}Open Veltic</a></div></div>`;
}
function hsWindow(host, os) {
  const spec = HS_OS[os], view = hsView();
  const titlebar = `<div class="hs-titlebar">${os === "mac" ? '<span class="hs-lights" aria-hidden="true"><i></i><i></i><i></i></span>' : ""}<span class="hs-title">${os === "windows" ? '<img src="favicon.svg" alt="">' : ""}Veltic Host</span>${os === "mac" ? "" : `<span class="hs-win-controls" aria-hidden="true">${os === "windows" ? '<i class="min"></i><i class="max"></i><i class="close"></i>' : '<i class="close"></i>'}</span>`}</div>`;
  if (!host) return `<section class="hs-window" aria-label="Veltic Host window">${titlebar}<div class="hs-window-body single">${ui.hsEnrolling?.os === os ? hsEnrolling(os) : hsOnboarding(os)}</div></section>`;
  const nav = `<nav class="hs-nav" aria-label="Veltic Host"><div class="hs-device-card"><strong>${esc(host.name)}</strong><small>${esc(spec.chip)} · ${spec.memory} GB</small>${hsStatusPill(host)}</div>${Object.entries(HS_VIEWS).map(([id, [label, icon]]) => `<button type="button" class="hs-nav-item" data-action="hs-view" data-view="${id}" ${view === id ? 'aria-current="page"' : ""}>${ico(icon, 15)}<span>${label}</span>${id === "workspaces" ? `<span class="hs-count">${hsHome(host).length}</span>` : ""}</button>`).join("")}</nav>`;
  const content = { overview: hsOverview, workspaces: (h) => `<p class="hs-intro">Each workspace runs isolated inside the Veltic VM, with its own files, app data and network rules.</p>${hsWorkspaceList(h)}`, rules: hsRules, network: hsNetwork, devices: hsDevices, activity: hsActivity, settings: hsSettings }[view](host);
  return `<section class="hs-window" aria-label="Veltic Host window">${titlebar}<div class="hs-window-body">${nav}<main class="hs-main" id="main" tabindex="-1"><header class="hs-main-head"><div><h1>${view === "overview" ? esc(host.name) : HS_VIEWS[view][0]}</h1><p>${view === "overview" ? `${esc(spec.device)} · ${esc(spec.chip)}, ${spec.cores} cores · ${spec.memory} GB · ${esc(spec.os)}` : esc(host.name)}</p></div>${view === "overview" || view === "workspaces" ? hsPrimary(host) : ""}</header>${content}</main></div></section>`;
}
function hsServer(host) {
  const spec = HS_OS.server, lines = [];
  if (!host) {
    return `<section class="hs-terminal" aria-label="Server terminal"><div class="hs-titlebar"><span class="hs-title">ssh deploy@build-server</span></div><div class="hs-term-body"><p class="hs-term-intro">On a server, Veltic Host runs headless: a system service plus the <code>veltic-runner</code> command. It shows up in Veltic beside your other hosts.</p><pre><span class="prompt">$</span> curl -fsSL https://veltic.dev/runner/install.sh | sudo sh -s -- --code VLT-7KQ2-MX4P</pre><button type="button" class="button primary small" data-action="hs-server-install">Simulate running it</button></div></section>`;
  }
  const r = hsReadings(host);
  lines.push(`<span class="prompt">$</span> veltic-runner status`, `${esc(host.name)} · ${hsPaused(host) ? "paused" : "hosting"} · connected directly to Frankfurt (18 ms)`, `Veltic ${r.cores.toFixed(1)} of ${host.limits.cores} cores · ${r.mem.toFixed(1)} of ${host.limits.memory} GB · gVisor (no KVM on this server)`, "");
  for (const a of hsHome(host)) lines.push(`  ${esc(a.name.padEnd(22))} ${a.hostMoved ? "on Veltic Cloud" : a.hostPaused ? "paused here" : esc(a.status)}   ${a.terminals.filter((t) => t.port).map((t) => `${(t.name || t.service).toLowerCase()} :${t.port}`).join("  ")}`);
  if (!hsHome(host).length) lines.push("  No workspaces yet. Choose this server when you start an agent.");
  return `<section class="hs-terminal" aria-label="Server terminal"><div class="hs-titlebar"><span class="hs-title">ssh deploy@${esc(host.name)}</span></div><div class="hs-term-body"><pre>${lines.join("\n")}</pre><div class="hs-term-actions">${hsPaused(host) ? '<button type="button" class="button small" data-action="hs-resume">veltic-runner resume</button>' : '<button type="button" class="button small" data-action="hs-pause">veltic-runner pause</button>'}<a class="button small ghost" href="index.html">Open Veltic</a></div><p class="hs-term-intro">Servers are always on, so rules for battery, games and sleep don’t apply. Pausing still asks whether to move work to Veltic Cloud.</p></div></section>`;
}
function hsRender() {
  if (route !== "host") return;
  const os = hsOs(), host = hsHost(os);
  const focus = document.activeElement?.dataset?.action ? `[data-action="${document.activeElement.dataset.action}"]${document.activeElement.dataset.view ? `[data-view="${document.activeElement.dataset.view}"]` : ""}${document.activeElement.dataset.agent ? `[data-agent="${document.activeElement.dataset.agent}"]` : ""}` : null;
  const scroll = document.querySelector(".hs-main")?.scrollTop || 0;
  const desktopBar = os === "mac" ? `<div class="hs-menubar"><span class="hs-menubar-app"><b></b>Finder</span><span class="hs-menubar-right"><button type="button" class="hs-tray-icon" popovertarget="hs-tray" aria-label="Veltic Host menu">${host ? `<img src="favicon.svg" alt=""><span class="hs-tray-dot ${hsPaused(host) || host?.scenario.sleep ? "paused" : host?.moves.length ? "moving" : ""}"></span>` : '<img src="favicon.svg" alt="">'}</button><span>${ico("activity", 13)}</span><span>${new Date().toLocaleDateString([], { weekday: "short" })} ${hsClock(Date.now())}</span></span></div>` : os === "linux" ? `<div class="hs-menubar gnome"><span>Activities</span><span>${new Date().toLocaleDateString([], { weekday: "short" })} ${hsClock(Date.now())}</span><span class="hs-menubar-right"><button type="button" class="hs-tray-icon" popovertarget="hs-tray" aria-label="Veltic Host menu"><img src="favicon.svg" alt=""></button></span></div>` : "";
  const taskbar = os === "windows" ? `<div class="hs-taskbar"><span class="hs-task-start" aria-hidden="true">${ico("grid", 15)}</span><span class="hs-task-app" aria-hidden="true"><img src="favicon.svg" alt=""></span><span class="hs-menubar-right"><button type="button" class="hs-tray-icon" popovertarget="hs-tray" aria-label="Veltic Host in the system tray"><img src="favicon.svg" alt=""></button><span>${hsClock(Date.now())}</span></span></div>` : "";
  const demo = host && !HS_OS[os].headless ? `<details class="hs-simulate" data-disclosure="hs-simulate" ${ui.disclosures.has("hs-simulate") ? "open" : ""}><summary>Simulate</summary><div class="hs-simulate-menu">${Object.entries(HS_SCENARIOS).map(([key, [on, off]]) => `<button type="button" class="hs-sim" data-action="hs-scenario" data-scenario="${key}" aria-pressed="${!!host.scenario[key]}">${esc(host.scenario[key] ? off : on)}</button>`).join("")}<button type="button" class="hs-sim" data-action="hs-link">${host.link === "relay" ? "Unblock UDP" : "Block UDP"}</button></div></details>` : "";
  app.innerHTML = `<div class="hs-stage" data-os="${os}"><header class="hs-concept"><a class="hs-concept-brand" href="index.html"><img src="favicon.svg" alt="">Veltic</a><span class="hs-concept-label">Veltic Host · desktop app concept</span><div class="hs-platforms" role="group" aria-label="Platform">${Object.entries(HS_OS).map(([id, s]) => `<button type="button" data-action="hs-os" data-os="${id}" aria-pressed="${id === os}">${s.label}</button>`).join("")}</div>${demo}<a class="button small ghost hs-open-web" href="index.html">${ico("external", 13)}Open Veltic</a></header><div class="hs-desktop">${desktopBar}<div class="hs-desk">${HS_OS[os].headless ? hsServer(host) : hsWindow(host, os)}</div>${taskbar}${HS_OS[os].headless ? "" : hsTray(host)}</div></div>`;
  document.title = `${host?.name || "Veltic Host"} · Veltic Host`;
  const main = document.querySelector(".hs-main");
  if (main) main.scrollTop = scroll;
  if (focus) document.querySelector(focus)?.focus({ preventScroll: true });
  clearInterval(hsLiveTimer);
  hsLiveTimer = setInterval(hsLive, 1000);
  document.getElementById("hs-tray")?.addEventListener("beforetoggle", (e) => e.newState === "open" && hsPlaceTray(e.target));
}
/* The tray menu opens under the menu bar icon, or above it on the Windows taskbar. */
function hsPlaceTray(pop) {
  const icon = [...document.querySelectorAll(".hs-tray-icon")].find((el) => el.offsetParent);
  if (!icon) return;
  const box = icon.getBoundingClientRect(), width = Math.min(300, innerWidth - 16);
  pop.style.left = `${Math.max(8, Math.min(box.right - width, innerWidth - width - 8))}px`;
  if (hsOs() === "windows") (pop.style.top = "auto"), (pop.style.bottom = `${innerHeight - box.top + 8}px`);
  else (pop.style.bottom = "auto"), (pop.style.top = `${box.bottom + 6}px`);
}

/* ---------- Dialogs ---------- */
function hsPauseDialog(host) {
  const local = hsLocal(host), movable = local.filter(hsCanMove), stay = local.filter((a) => !hsCanMove(a));
  const budget = host.budget.cap > 0 && hsBudgetLeft(host) > 0;
  const hourly = movable.length * HS_RATE;
  openDialog(`Pause hosting on ${host.name}`, `<form id="hs-pause-form" class="hs-pause" data-os="${host.os}"><fieldset class="hs-choices"><legend class="sr-only">What happens to your workspaces</legend>${movable.length ? `<label class="hs-choice"><input type="radio" name="mode" value="move" ${budget && movable.length ? "checked" : "disabled"}><span><strong>Move ${movable.length} ${movable.length === 1 ? "workspace" : "workspaces"} to Veltic Cloud</strong><small>${budget ? `Agents keep working there; apps and any command that was running start again. About ${money(hourly)}/hour · ${money(host.budget.used)} of your ${money(host.budget.cap)} monthly limit used. App links reconnect in about a minute.` : host.budget.cap ? "Your monthly limit is used up. Raise it under When to pause." : "Moving is off. Set a monthly limit under When to pause."}</small></span></label>` : ""}<label class="hs-choice"><input type="radio" name="mode" value="here" ${budget && movable.length ? "" : "checked"}><span><strong>Pause them here</strong><small>Agents pause and apps stop. Files and app data stay on ${esc(hsSpec(host).what)}. Nothing is billed.</small></span></label></fieldset>${field("For", '<select name="until"><option value="hour">1 hour</option><option value="tomorrow">Until tomorrow at 9:00</option><option value="resume" selected>Until I resume</option></select>')}${stay.length ? `<p class="hs-note">${ico("alert", 12)}${esc(stay.map((a) => a.name).join(", "))} ${stay.length === 1 ? "uses" : "use"} a plan that runs only on compute you control, so ${stay.length === 1 ? "it pauses" : "they pause"} here.</p>` : ""}${local.some((a) => a.status === "running") ? '<p class="hs-note">Working agents finish their current step first, for up to a minute.</p>' : ""}</form>`, `<button type="button" class="button" data-action="close">Cancel</button><button type="submit" class="button primary" form="hs-pause-form">Pause hosting</button>`);
}
function hsResumeDialog(host) {
  const away = hsAway(host);
  if (!away.length) {
    hsResume(host);
    save();
    rerender();
    return notify(`${host.name} is hosting again.`);
  }
  openDialog(`Resume hosting on ${host.name}`, `<form id="hs-resume-form" class="hs-pause" data-os="${host.os}"><fieldset class="hs-choices"><legend class="sr-only">Workspaces on Veltic Cloud</legend><label class="hs-choice"><input type="radio" name="back" value="yes" checked><span><strong>Move ${away.length} ${away.length === 1 ? "workspace" : "workspaces"} back</strong><small>${esc(away.map((a) => a.name).join(", "))}. Apps restart here; the cloud stops billing for each once it’s back.</small></span></label><label class="hs-choice"><input type="radio" name="back" value="no"><span><strong>Leave them on Veltic Cloud for now</strong><small>Move them back any time from Workspaces.</small></span></label></fieldset></form>`, `<button type="button" class="button" data-action="close">Cancel</button><button type="submit" class="button primary" form="hs-resume-form">Resume hosting</button>`);
}
/* From the web app: the device is asleep or offline, so the cloud can only continue from its last copy. */
function hsRestoreDialog(host, agent) {
  openDialog(`Start ${agent.name} on Veltic Cloud?`, `<p>${esc(host.name)} is asleep. Veltic Cloud can continue this workspace from the copy it received at ${hsClock(host.sleptAt || Date.now())}, just before the device slept.</p><ul class="hs-bullets"><li>Anything newer stays on ${esc(host.name)}. You can review it when it wakes; nothing is overwritten.</li><li>Apps and any command that was running start again; files, the database and the conversation come along.</li><li>About ${money(HS_RATE)}/hour, counted toward your ${money(host.budget.cap)} monthly limit for moved workspaces (${money(host.budget.used)} used).</li></ul>`, `<button type="button" class="button" data-action="close">Not now</button><button type="button" class="button primary" data-action="hs-restore-go" data-agent="${agent.id}">Start on Veltic Cloud</button>`);
}

/* ---------- The web app ---------- */
function hsTargetHost(target) {
  return target?.host ? hsHostById(target.id) : null;
}
/* One line for a host wherever targets are listed. */
function hsTargetLine(target) {
  const host = hsTargetHost(target);
  if (!host) return "";
  const local = hsLocal(host).length, away = hsAway(host).length;
  if (host.moves.length) return `Moving ${host.moves.length} ${host.moves.length === 1 ? "workspace" : "workspaces"}`;
  if (host.scenario.sleep) return `Asleep · cloud copy from ${hsClock(host.sleptAt)}`;
  if (hsPaused(host)) return away ? `Hosting paused · ${away} on Veltic Cloud` : "Hosting paused · workspaces wait here";
  return `Hosting · ${local} ${local === 1 ? "workspace" : "workspaces"}${host.throttle ? " · limited" : ""}`;
}
function hsTargetSection(target) {
  const host = hsTargetHost(target);
  if (!host) return "";
  return `<section class="if-section hs-web"><div class="if-section-heading"><div><h3>Veltic Host</h3><p>${esc(hsTargetLine(target))}</p></div><a class="button small" href="host.html?os=${host.os}">${ico("monitor", 13)}Open Veltic Host</a></div>${hsPaused(host) ? `<button type="button" class="button small" data-action="hs-resume" data-host="${host.id}">${ico("play", 13)}Resume hosting</button>` : host.scenario.sleep ? "" : `<button type="button" class="button small" data-action="hs-pause" data-host="${host.id}">${ico("pause", 13)}Pause hosting…</button>`}${hsAway(host).length ? `<p class="meta">On Veltic Cloud since ${hsClock(Math.min(...hsAway(host).map((a) => a.hostMoved.at)))}: ${hsAway(host).map((a) => `<a href="${agentHref(a)}">${esc(a.name)}</a>`).join(", ")}. ${money(host.budget.used)} of ${money(host.budget.cap)} used this month.</p>` : ""}<p class="meta">Pausing from here works like the app: workspaces move to Veltic Cloud within your monthly limit, or wait on the device.</p></section>`;
}
function hsBanner(agent) {
  const fromId = agent.hostMoved?.from || (agent.infrastructureTarget?.startsWith("host-") ? agent.infrastructureTarget : null);
  const host = fromId && hsHostById(fromId);
  if (!host) return "";
  const move = hsMoving(host, agent);
  if (move) {
    const s = hsMoveState(move);
    return `<div class="hs-banner moving" role="status"><span class="ask-spinner" aria-hidden="true"></span><span><strong>${move.dir === "back" ? `Moving back to ${esc(host.name)}` : "Moving to Veltic Cloud"}</strong> · ${esc(s.label)}. App links reconnect when it’s ready.</span></div>`;
  }
  if (agent.hostMoved) {
    const since = hsClock(agent.hostMoved.at);
    const budget = agent.pauseReason === "host-budget";
    return `<div class="hs-banner ${budget ? "warn" : ""}"><span class="hs-banner-icon" aria-hidden="true">${ico(budget ? "alert" : "globe", 14)}</span><span>${budget ? `<strong>Paused on Veltic Cloud</strong> · your ${money(host.budget.cap)} monthly limit for moved workspaces is reached. Files and app data are saved.` : `<strong>Running on Veltic Cloud</strong> · moved from ${esc(host.name)} at ${since}${agent.hostMoved.restored ? " from its last save" : ""}. ${money(HS_RATE)}/hour within your ${money(host.budget.cap)} monthly limit.`}</span>${hsPaused(host) || host.scenario.sleep ? `<a class="button small" href="host.html?os=${host.os}">Open Veltic Host</a>` : `<button type="button" class="button small" data-action="hs-move-back" data-agent="${agent.id}">Move back to ${esc(host.name)}</button>`}</div>`;
  }
  if (host.scenario.sleep && agent.hostPaused) return `<div class="hs-banner"><span class="hs-banner-icon" aria-hidden="true">${ico("pause", 14)}</span><span><strong>${esc(host.name)} is asleep</strong> · paused there. Veltic Cloud has a copy from ${hsClock(host.sleptAt)}.</span>${hsCanMove(agent) && host.budget.cap ? `<button type="button" class="button small" data-action="hs-restore" data-agent="${agent.id}">Start on Veltic Cloud…</button>` : ""}</div>`;
  if (agent.hostPaused) return `<div class="hs-banner"><span class="hs-banner-icon" aria-hidden="true">${ico("pause", 14)}</span><span><strong>${esc(host.name)} paused hosting</strong> · files and app data are saved there and nothing is billed.</span><button type="button" class="button small" data-action="hs-resume" data-host="${host.id}">Resume hosting</button>${hsCanMove(agent) && host.budget.cap && hsBudgetLeft(host) > 0 ? `<button type="button" class="button small ghost" data-action="hs-move-one" data-agent="${agent.id}">Move to Veltic Cloud</button>` : ""}</div>`;
  if (host.throttle) return `<div class="hs-banner quiet"><span class="hs-banner-icon" aria-hidden="true">${ico("throttle", 14)}</span><span>On ${esc(host.name)} · ${esc(host.throttle.label.toLowerCase())}, so Veltic is limited to ${host.limits.active} ${host.limits.active === 1 ? "core" : "cores"} for now.</span></div>`;
  return "";
}
function hsRenderWeb() {
  const agent = currentAgent();
  if (!agent || route !== "agent") return;
  const banner = hsBanner(agent);
  if (banner) document.querySelector(".workspace-top")?.insertAdjacentHTML("afterend", banner);
}

/* ---------- Hooks ---------- */
function hsInit() {
  if (route !== "host") return;
  document.addEventListener("change", hsChange);
  document.addEventListener("input", (e) => {
    const key = e.target.dataset?.hsLimit;
    if (!key) return;
    const out = document.querySelector(`[data-hs-out="${key}"]`);
    if (out) out.textContent = `${e.target.value} ${key === "memory" ? "GB" : Number(e.target.value) === 1 ? "core" : "cores"}`;
  });
}
function hsChange(e) {
  const host = hsHost();
  if (!host) return;
  const el = e.target, d = el.dataset;
  if (d.hsRule) {
    host.rules[d.hsRule].on = el.checked;
    hsLog(host, "sliders", `${HS_RULES[d.hsRule].label}: ${el.checked ? "on" : "off"}`);
  } else if (d.hsRuleAction) host.rules[d.hsRuleAction].action = el.value;
  else if (d.hsBudget !== undefined) {
    host.budget.cap = Number(el.value);
    if (!host.budget.cap) for (const r of Object.values(host.rules)) if (r.action === "move") r.action = "here";
    hsBudgetCheck(host);
  } else if (d.hsPref) (["ask", "autoBack"].includes(d.hsPref) ? host.budget : host.prefs)[d.hsPref] = el.checked;
  else if (d.hsLimit) {
    host.limits[d.hsLimit] = Number(el.value);
    host.limits.active = Math.min(host.limits.active, host.limits.cores);
  } else if (d.hsDisk !== undefined) host.limits.disk = Number(el.value);
  else if (d.hsName !== undefined && el.value.trim()) {
    host.name = el.value.trim().slice(0, 40);
    const target = hsTarget(host);
    if (target) target.name = host.name;
  } else return;
  save();
  rerender();
  notify("Saved.");
}
function hsAction(el) {
  const action = el.dataset.action;
  if (!action?.startsWith("hs-")) {
    /* Resuming an agent whose device paused hosting means resuming the device or moving it. */
    const agent = currentAgent();
    if (["start-workspace", "pause"].includes(action) && agent?.pauseReason === "host" && agent.hostPaused) {
      const host = hsHostById(agent.hostPaused.host);
      if (host) {
        notify(`${host.name} paused hosting. Resume hosting, or move this workspace to Veltic Cloud.`);
        return true;
      }
    }
    return false;
  }
  const host = el.dataset.host ? hsHostById(el.dataset.host) : route === "host" ? hsHost() : hsHostById(state.agents.find((a) => a.id === el.dataset.agent)?.hostMoved?.from || state.agents.find((a) => a.id === el.dataset.agent)?.infrastructureTarget);
  if (action === "hs-os") return hsGo({ os: el.dataset.os === "mac" ? "" : el.dataset.os, view: "" }), true;
  if (action === "hs-view") return hsGo({ view: el.dataset.view === "overview" ? "" : el.dataset.view }), document.querySelector(".hs-main")?.focus({ preventScroll: true }), true;
  if (action === "hs-tray-close") {
    document.getElementById("hs-tray")?.hidePopover();
    document.querySelector(".hs-main, .hs-window")?.focus?.();
    return true;
  }
  if (action === "hs-server-install") {
    hsEnroll("server", { name: "build-server", cores: 4, memory: 8, active: 4, move: false });
    save();
    rerender();
    notify("build-server connected. Demo install; nothing ran on a server.");
    return true;
  }
  if (!host) return true;
  if (action === "hs-pause") {
    document.getElementById("hs-tray")?.hidePopover();
    hsPauseDialog(host);
  }
  if (action === "hs-resume") {
    document.getElementById("hs-tray")?.hidePopover();
    hsResumeDialog(host);
  }
  if (action === "hs-expand") {
    ui.hsExpanded ||= new Set();
    ui.hsExpanded.has(el.dataset.agent) ? ui.hsExpanded.delete(el.dataset.agent) : ui.hsExpanded.add(el.dataset.agent);
    hsRender();
  }
  const agent = state.agents.find((a) => a.id === el.dataset.agent && a.owner === state.viewer);
  if (action === "hs-move-one" && agent) {
    if (!hsCanMove(agent)) return notify(`${prSpec(prAccess(agent).source).name} can’t run on Veltic Cloud.`), true;
    if (hsBudgetLeft(host) <= 0 || !host.budget.cap) return notify("Moving is off or your monthly limit is used. Change it under When to pause."), true;
    host.reason ||= "you";
    delete agent.hostPaused;
    hsStartMove(host, agent, "out");
    hsLog(host, "rocket", `Moving ${agent.name} to Veltic Cloud`);
    save();
    rerender();
  }
  if (action === "hs-move-back" && agent?.hostMoved) {
    if (hsPaused(host)) return notify(`Resume hosting on ${host.name} first.`), true;
    hsStartMove(host, agent, "back");
    hsLog(host, "monitor", `Moving ${agent.name} back`);
    save();
    rerender();
  }
  if (action === "hs-restore" && agent) hsRestoreDialog(host, agent);
  if (action === "hs-restore-go" && agent) {
    closeDialog();
    delete agent.hostPaused;
    host.reason = "sleep";
    hsStartMove(host, agent, "restore");
    save();
    rerender();
  }
  if (action === "hs-scenario") {
    const key = el.dataset.scenario;
    hsScenario(host, key, !host.scenario[key]);
    save();
    rerender();
    const [on, , label] = HS_SCENARIOS[key];
    notify(host.scenario[key] ? `${label}. Demo: ${on.toLowerCase()}.` : "Back to normal.");
  }
  if (action === "hs-ask" && host.ask) {
    const reason = host.ask.reason;
    host.ask = null;
    hsPause(host, { mode: el.dataset.mode === "move" ? "move" : "here", reason });
    save();
    rerender();
  }
  if (action === "hs-link") {
    host.link = host.link === "relay" ? "direct" : "relay";
    hsLog(host, "globe", host.link === "relay" ? "UDP blocked · switched to the relay" : "Direct connection restored");
    save();
    rerender();
  }
  if (action === "hs-device") {
    const id = el.dataset.device;
    if (id === "phone") notify(`Demo: the latest build would install on ${user().name}’s iPhone 16 over USB.`);
    else {
      host.devices[id] = host.devices[id] === "streaming" ? "off" : "streaming";
      hsLog(host, "phone", `${id === "iphone" ? "iPhone 17 Pro" : id === "ipad" ? "iPad Air" : "Pixel 10"} ${host.devices[id] === "streaming" ? "streaming to your workspace" : "stopped streaming"}`);
      save();
      rerender();
    }
  }
  if (action === "hs-remove") openDialog(`Remove ${host.name}?`, `<p>Veltic revokes this device’s access now. ${hsHome(host).length ? `${hsHome(host).length} ${hsHome(host).length === 1 ? "workspace stays" : "workspaces stay"} saved on it, stopped, until you connect it again or move ${hsHome(host).length === 1 ? "it" : "them"} first.` : ""}</p><p class="meta">Removing never deletes files on the device.</p>`, `<button type="button" class="button" data-action="close">Cancel</button><button type="button" class="button danger" data-action="hs-remove-go">Remove</button>`);
  if (action === "hs-remove-go") {
    closeDialog();
    for (const a of hsHome(host).filter((x) => !x.hostMoved)) {
      a.status = "stopped";
      a.progress = `Saved on ${host.name}, which was removed`;
    }
    ifState().targets = ifState().targets.filter((t) => t.id !== host.id);
    delete hsHosts()[host.os];
    save();
    rerender();
    notify(`${host.name} removed. Its access is revoked.`);
  }
  return true;
}
function hsSubmit(form, data) {
  if (form.id === "hs-enroll-form") {
    const os = form.dataset.os;
    ui.hsEnrolling = { os, at: Date.now() };
    const values = { name: String(data.get("name") || "").trim() || `${user().name}’s ${HS_OS[os].name}`, cores: Number(data.get("cores")), memory: Number(data.get("memory")), active: Number(data.get("active")), move: data.has("move") };
    hsRender();
    const timer = setInterval(() => (ui.hsEnrolling ? hsRender() : clearInterval(timer)), 550);
    setTimeout(() => {
      clearInterval(timer);
      ui.hsEnrolling = null;
      hsEnroll(os, values);
      save();
      rerender();
      notify(`${values.name} is hosting. Demo pairing; nothing was installed.`);
    }, 550 * 5 + 300);
    return true;
  }
  if (form.id === "hs-pause-form") {
    const host = hsHosts()[form.dataset.os];
    if (!host) return true;
    hsPause(host, { mode: data.get("mode") === "move" ? "move" : "here", until: String(data.get("until") || "resume") });
    closeDialog();
    save();
    rerender();
    notify(data.get("mode") === "move" ? "Hosting paused. Your workspaces are moving to Veltic Cloud." : "Hosting paused. Your workspaces wait here; nothing is billed.");
    return true;
  }
  if (form.id === "hs-resume-form") {
    const host = hsHosts()[form.dataset.os];
    if (!host) return true;
    hsResume(host, { back: data.get("back") === "yes" });
    closeDialog();
    save();
    rerender();
    notify(data.get("back") === "yes" ? "Hosting resumed. Moving your workspaces back." : "Hosting resumed.");
    return true;
  }
  return false;
}
/* Starting an agent on a device that paused hosting: it waits there until hosting resumes. */
function hsCreated(agent) {
  const host = hsHostById(agent.infrastructureTarget);
  if (host && (hsPaused(host) || host.scenario.sleep)) hsPauseHere(host, agent, `Waiting for ${host.name} to resume hosting`);
}
function hsDialog() {
  dialog.classList.toggle("hs-dialog", !!dialog.querySelector(".hs-pause"));
}
(window.MVP_FEATURES ||= []).push({ init: hsInit, render: hsRenderWeb, action: hsAction, submit: hsSubmit, tick: hsTick, dialog: hsDialog, agentCreated: hsCreated });
