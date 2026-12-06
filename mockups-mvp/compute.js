/* Compute: bring your own infrastructure. Organization → Compute holds policy and each
   person's targets; guided flows connect Fly.io, Hetzner, an existing server or a laptop.
   One outbound-only runner serves every case: it enrolls with a single-use, 15-minute,
   owner-scoped code and never opens an inbound port. Every connection here is simulated;
   tokens are sample values and nothing is installed. Start agent asks "Where should this
   run?" and never falls back to paid managed compute on its own. */
const CM_KINDS = {
  managed: { name: "Veltic Cloud", icon: "globe", copy: "Managed by Veltic · billed with your usage" },
  cloud: { name: "Your cloud", icon: "building", copy: "Fly.io or Hetzner · billed by your provider" },
  machine: { name: "Your machine", icon: "monitor", copy: "A server or laptop you control" },
};
const CM_PROVIDERS = {
  fly: { kind: "cloud", name: "Fly.io", title: "Connect Fly.io", icon: "rocket", blurb: "Workspaces run as Fly Machines in a dedicated organization. Billed by Fly.io." },
  hetzner: { kind: "cloud", name: "Hetzner", title: "Create a Hetzner server", icon: "cpu", blurb: "Veltic creates a server for you with a firewall that allows nothing inbound. Billed by Hetzner." },
  vps: { kind: "machine", name: "A server you have", title: "Connect a server", icon: "terminal", blurb: "One command on any Linux server. The runner connects out; nothing inbound." },
  laptop: { kind: "machine", name: "Your laptop", title: "Connect your laptop", icon: "monitor", blurb: "Install Veltic Host. Pause any time and work moves to the cloud or waits." },
};
const CM_FLY_REGIONS = { fra: "Frankfurt", ams: "Amsterdam", iad: "Ashburn, Virginia", sin: "Singapore" };
const CM_FLY_SIZES = {
  "shared-cpu-2x": { label: "shared-cpu-2x · 2 GB", rate: 0.02 },
  "performance-2x": { label: "performance-2x · 4 GB", rate: 0.09 },
  "a10": { label: "A10 GPU · 32 GB", rate: 1.5, gpu: "NVIDIA A10" },
};
const CM_HETZNER_LOCATIONS = { nbg1: "Nuremberg", fsn1: "Falkenstein", hel1: "Helsinki", ash: "Ashburn" };
const CM_HETZNER_TYPES = {
  cx22: { label: "CX22 · 2 vCPU · 4 GB", month: 4.35 },
  cpx31: { label: "CPX31 · 4 vCPU · 8 GB", month: 15.72 },
  ccx23: { label: "CCX23 · 4 dedicated vCPU · 16 GB", month: 31.49 },
};
const CM_SAMPLE = { fly: "FlyV1 sample_fm2_7Qx9ZkPl3vTn8wYc", hetzner: "hz_sample_4f7c1e0b9a2d6e53" };
let cmTimer = null;

/* ---------- Policy and targets ---------- */
function cmPolicy() {
  const org = stOrganization();
  org.compute ||= { allowed: ["managed", "cloud", "machine"] };
  return org.compute;
}
function cmAllowed(kind) {
  return cmPolicy().allowed.includes(kind);
}
function cmTargetLine(target) {
  const l = target.labels;
  if (target.kind === "managed") return `${target.location} · ${money(0.08)}/h per active workspace`;
  if (!l) return `${IF_KINDS[target.kind]} · ${target.location}`;
  if (target.host && typeof hsTargetLine === "function") return [hsTargetLine(target), l.os, l.gpu].filter(Boolean).join(" · ");
  return [l.os, l.arch, l.gpu ? l.gpu : "no GPU", target.rate].filter(Boolean).join(" · ");
}
function cmCardLine(target) {
  if (target.kind === "managed") return `${target.location} · ${money(0.08)}/h while active`;
  return [target.name, target.labels?.gpu || target.labels?.os, target.rate].filter(Boolean).join(" · ");
}
function cmStateLabel(target) {
  const host = typeof hsTargetHost === "function" && hsTargetHost(target);
  if (host && target.status === "online" && (hsPaused(host) || host.scenario.sleep)) return host.scenario.sleep ? "Asleep" : "Hosting paused";
  return target.status === "online" ? "Online" : target.status === "revoked" ? "Revoked" : "Offline · state unconfirmed";
}
function cmProviderIcon(target) {
  return target.kind === "managed" ? "globe" : CM_PROVIDERS[target.provider]?.icon || (target.kind === "cloud" ? "building" : "monitor");
}
function cmCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const part = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  return `VLT-${part()}-${part()}`;
}

/* ---------- Organization → Compute ---------- */
function cmSettings() {
  const owner = stOrganization().owner === state.viewer;
  const policy = cmPolicy();
  const mine = ifTargets().filter((t) => t.owner === state.viewer);
  return `<p class="st-intro">Where your agents can run. Workspaces keep the same experience on every target; only where code executes changes.</p><fieldset class="cm-policy" ${owner ? "" : "disabled"}><legend>Allowed in ${esc(stOrganization().name)}</legend>${Object.entries(CM_KINDS)
    .map(([kind, k]) => `<label class="cm-policy-option"><input type="checkbox" name="allow-${kind}" ${policy.allowed.includes(kind) ? "checked" : ""}><span class="cm-kind-mark" aria-hidden="true">${ico(k.icon, 14)}</span><span><strong>${k.name}</strong><small>${k.copy}</small></span></label>`)
    .join("")}<p class="st-help">${owner ? "Turning a kind off hides it when starting agents. Existing workspaces keep their target." : "The organization owner sets which kinds are allowed."}</p></fieldset><section class="cm-mine" aria-labelledby="cm-mine-h"><header><div><h3 id="cm-mine-h">Your compute</h3><p class="st-help">${ico("lock", 11)} Private to you. Never a teammate’s default.</p></div><button type="button" class="button small" data-action="cm-connect">${ico("plus", 13)}Connect compute</button></header>${mine.length ? `<ul class="cm-targets">${mine.map((t) => `<li><span class="cm-kind-mark" aria-hidden="true">${ico(cmProviderIcon(t), 14)}</span><div><strong>${esc(t.name)}</strong><small>${esc(cmTargetLine(t))}</small></div><span class="if-state ${t.status} ${cmStateLabel(t) === "Online" || t.status !== "online" ? "" : "paused"}">${cmStateLabel(t)}</span>${t.host && typeof hsTargetHost === "function" && hsTargetHost(t) ? `<a class="button small ghost" href="host.html?os=${hsTargetHost(t).os}" aria-label="Open Veltic Host for ${esc(t.name)}">${ico("monitor", 13)}Open</a>` : ""}<button type="button" class="button small ghost" data-action="if-target" data-target="${esc(t.id)}" aria-label="Details for ${esc(t.name)}">Details</button></li>`).join("")}</ul>` : `<div class="cm-empty"><p>Connect a Fly.io account, a server you already have or your laptop. Agents you start there keep the same workspace, previews and privacy.</p><div class="cm-empty-options">${Object.entries(CM_PROVIDERS).map(([id, p]) => `<button type="button" class="cm-empty-option" data-action="cm-flow" data-provider="${id}" ${cmAllowed(p.kind) ? "" : "disabled"}>${ico(p.icon, 14)}<span>${esc(p.name)}</span></button>`).join("")}</div></div>`}</section><div class="st-related">${stRow("Veltic Cloud", `Always available${cmAllowed("managed") ? "" : " to the owner, but turned off for new agents"}. Compute and storage are billed with your usage.`, "")}</div><p class="st-help">Veltic never powers off or deletes a host. Offline targets show their state as unconfirmed, never as stopped.</p>`;
}
function cmSaveSettings(data) {
  if (stOrganization().owner !== state.viewer) return false;
  const allowed = Object.keys(CM_KINDS).filter((kind) => data.has(`allow-${kind}`));
  if (!allowed.length) {
    notify("Allow at least one place for agents to run.");
    return false;
  }
  cmPolicy().allowed = allowed;
  return true;
}

/* ---------- Connect flows ---------- */
function cmChooser() {
  openDialog(
    "Connect compute",
    `<p class="if-intro">Pick where your agents should be able to run. Everything connects through one outbound-only runner, so no inbound ports are opened.</p>${["cloud", "machine"]
      .map(
        (kind) =>
          `<section class="cm-choose"><h3>${CM_KINDS[kind].name}</h3>${Object.entries(CM_PROVIDERS)
            .filter(([, p]) => p.kind === kind)
            .map(([id, p]) => `<button type="button" class="cm-choice" data-action="cm-flow" data-provider="${id}" ${cmAllowed(kind) ? "" : "disabled"}><span class="cm-kind-mark" aria-hidden="true">${ico(p.icon, 16)}</span><span><strong>${esc(p.name)}</strong><small>${cmAllowed(kind) ? esc(p.blurb) : `Not allowed in ${esc(stOrganization().name)}`}</small></span>${ico("chevronR", 14)}</button>`)
            .join("")}</section>`,
      )
      .join("")}<button type="button" class="cm-choice cm-choice-other" data-action="if-add"><span class="cm-kind-mark" aria-hidden="true">${ico("puzzle", 16)}</span><span><strong>Another machine or cloud</strong><small>Pair any runner manually</small></span>${ico("chevronR", 14)}</button>${ifNotice()}`,
    `<button class="button" data-action="${ui.cmReturn ? "cm-return" : "close"}">${ui.cmReturn ? "Back to Start agent" : "Cancel"}</button>`,
  );
}
function cmStart(provider) {
  clearTimeout(cmTimer);
  const p = CM_PROVIDERS[provider];
  if (!p || !cmAllowed(p.kind)) return notify(`${p?.name || "This target"} isn’t allowed in ${stOrganization().name}.`);
  ui.cm = { provider, step: "prepare", owner: state.viewer, code: cmCode(), expiresAt: Date.now() + 15 * 60_000, checks: [], values: provider === "fly" ? { region: "fra", size: "shared-cpu-2x" } : provider === "hetzner" ? { location: "fsn1", type: "cx22", forget: true } : {} };
  cmRender();
}
function cmCommand(text, label) {
  return `<div class="cm-command"><code>${esc(text)}</code><button type="button" class="icon-button" data-action="cm-copy" data-copy="${esc(text)}" aria-label="Copy ${esc(label)}" title="Copy">${ico("copy", 14)}</button></div>`;
}
function cmChecklist(checks) {
  return `<ol class="cm-checklist" id="cm-checklist" aria-label="Connection checks">${checks
    .map((c) => `<li class="is-${c.state}"><span class="cm-check-icon" aria-hidden="true">${c.state === "done" ? ico("check", 12) : c.state === "warn" ? ico("alert", 12) : ""}</span><div><strong>${esc(c.label)}</strong>${c.detail && c.state !== "waiting" ? `<small>${esc(c.detail)}</small>` : ""}</div><span class="sr-only">${c.state === "done" ? "done" : c.state === "active" ? "in progress" : c.state === "warn" ? "needs attention" : "waiting"}</span></li>`)
    .join("")}</ol>`;
}
function cmTokenField(provider) {
  const value = ui.cm.values.token || "";
  return `<label class="field cm-token"><span>${provider === "fly" ? "Fly.io organization token" : "Hetzner project API token"}</span><div class="cm-token-row"><input id="cm-token" type="password" autocomplete="off" spellcheck="false" value="${esc(value)}" placeholder="${provider === "fly" ? "FlyV1 …" : "Paste a token"}" aria-describedby="cm-token-help"><button type="button" class="button small" data-action="cm-sample">Use sample token</button></div><small id="cm-token-help" class="meta">This prototype accepts only the sample token. Never paste a real token here. In Veltic, the token stays with the provisioner and never reaches a workspace.</small></label>`;
}
function cmFlowBody() {
  const cm = ui.cm;
  const p = CM_PROVIDERS[cm.provider];
  const expired = cm.expiresAt <= Date.now();
  const header = `<div class="cm-flow-head"><span class="cm-kind-mark large" aria-hidden="true">${ico(p.icon, 18)}</span><div><strong>${esc(p.name)}</strong><small>${esc(CM_KINDS[p.kind].name)} · ${esc(p.blurb)}</small></div></div>`;
  const checks = cm.checks.length ? cmChecklist(cm.checks) : "";
  const done = cm.step === "ready";
  const naming = done ? `<div class="cm-name">${field("Name", `<input id="cm-name" value="${esc(cm.values.name || "")}" maxlength="60" required>`)}${cm.labels ? `<p class="cm-labels">${Object.values(cm.labels).filter(Boolean).map((l) => `<span>${esc(l)}</span>`).join("")}</p>` : ""}</div>` : "";
  if (cm.provider === "fly") {
    const size = CM_FLY_SIZES[cm.values.size];
    return `${header}<ol class="cm-steps"><li><strong>Create a dedicated Fly organization and token</strong><p>A separate organization keeps Veltic’s apps away from your others. The token lasts 90 days.</p>${cmCommand("fly orgs create veltic-work", "organization command")}${cmCommand("fly tokens create org -o veltic-work -x 2160h", "token command")}</li><li><strong>Paste the token</strong>${cmTokenField("fly")}</li><li><strong>Choose region and size</strong><div class="cm-grid">${field("Region", `<select id="cm-region">${Object.entries(CM_FLY_REGIONS).map(([id, n]) => `<option value="${id}" ${id === cm.values.region ? "selected" : ""}>${esc(n)} · ${id}</option>`).join("")}</select>`)}${field("Machine size", `<select id="cm-size">${Object.entries(CM_FLY_SIZES).map(([id, s]) => `<option value="${id}" ${id === cm.values.size ? "selected" : ""}>${esc(s.label)} · ${money(s.rate)}/h</option>`).join("")}</select>`)}</div><p class="cm-cost">${ico("dollar", 12)}<span>About <strong>${money(size.rate)}/hour</strong> per running workspace, billed by Fly.io. Fly has no spending cap, so Veltic stops idle workspaces using your idle policy.</span></p></li></ol>${checks}${naming}`;
  }
  if (cm.provider === "hetzner") {
    const type = CM_HETZNER_TYPES[cm.values.type];
    return `${header}<ol class="cm-steps"><li><strong>Create a project API token in Hetzner Cloud</strong><p>Console → your project → Security → API tokens, with read and write access.</p>${cmTokenField("hetzner")}</li><li><strong>Choose where and how big</strong><div class="cm-grid">${field("Location", `<select id="cm-location">${Object.entries(CM_HETZNER_LOCATIONS).map(([id, n]) => `<option value="${id}" ${id === cm.values.location ? "selected" : ""}>${esc(n)} · ${id}</option>`).join("")}</select>`)}${field("Server type", `<select id="cm-type">${Object.entries(CM_HETZNER_TYPES).map(([id, t]) => `<option value="${id}" ${id === cm.values.type ? "selected" : ""}>${esc(t.label)} · €${t.month.toFixed(2)}/mo</option>`).join("")}</select>`)}</div><p class="cm-cost">${ico("shield", 12)}<span>Firewall: <strong>nothing inbound</strong>. The runner connects out over WSS. About €${type.month.toFixed(2)}/month, billed by Hetzner whether or not agents run.</span></p><label class="check-option"><input type="checkbox" id="cm-forget" ${cm.values.forget ? "checked" : ""}><span>Forget the token once the server exists<small>Veltic keeps only the runner’s own credential. You can delete the server from Hetzner at any time.</small></span></label></li></ol>${checks}${naming}`;
  }
  if (cm.provider === "vps") {
    return `${header}<ol class="cm-steps"><li><strong>Run this on your server</strong><p>Linux with Docker or Podman. It installs <code>veltic-runner</code> as an unprivileged <code>veltic</code> user with rootless containers.</p>${cmCommand(`curl -fsSL https://veltic.dev/runner/install.sh | sudo sh -s -- --code ${cm.code}`, "install command")}<p class="cm-code-meta">${expired ? `${ico("alert", 12)}This code expired. <button type="button" class="link-button" data-action="cm-renew">Get a new code</button>` : `${ico("clock", 12)}Works once, for you, for 15 minutes.`}</p></li><li><strong>Veltic checks the runner</strong><p>It connects out, then checks isolation, disk, egress and clock before anything runs.</p></li></ol>${checks || `<p class="cm-waiting" role="status"><span class="ask-spinner" aria-hidden="true"></span>Waiting for your server to connect…</p>`}${naming}`;
  }
  const downloads = [["mac", "macOS · Apple silicon"], ["windows", "Windows 11"], ["linux", "Linux · .deb, .rpm"]];
  return `${header}<ol class="cm-steps"><li><strong>Install Veltic Host</strong><p>A small menu bar and tray app. It runs as you, needs no administrator rights, and keeps a Linux VM for your workspaces.</p><div class="cm-downloads">${downloads.map(([os, label]) => `<a class="button small" href="host.html?os=${os}" target="_blank" rel="noopener">${ico("download", 13)}${label}</a>`).join("")}</div><p class="cm-code-meta">${ico("info", 12)}Opens the desktop app concept in a new tab. Nothing is downloaded.</p></li><li><strong>Sign in and connect</strong><p>Open Veltic Host and sign in as ${esc(user().name)}. It pairs with this code:</p><p class="cm-code"><code>${esc(cm.code)}</code></p><p class="cm-code-meta">${expired ? `${ico("alert", 12)}This code expired. <button type="button" class="link-button" data-action="cm-renew">Get a new code</button>` : `${ico("clock", 12)}Works once, for you, for 15 minutes.`}</p></li><li><strong>When you need your laptop back</strong><p>Pause hosting from the menu bar. Workspaces move to Veltic Cloud within a monthly limit you set, or wait on the laptop. Rules can do it for you on battery or while you play.</p></li></ol><details class="cm-cli"><summary>Prefer the command line?</summary>${cmCommand("curl -fsSL https://veltic.dev/cli/install.sh | sh", "CLI install command")}${cmCommand("veltic login", "login command")}${cmCommand("veltic runner start", "runner command")}<p>Use <code>veltic runner install</code> to start it at login. Needs Docker Desktop, OrbStack or Podman. While the laptop sleeps, work there pauses and shows as <em>state unconfirmed</em>, never as stopped.</p></details>${checks || `<p class="cm-waiting" role="status"><span class="ask-spinner" aria-hidden="true"></span>Waiting for Veltic Host to connect…</p>`}${naming}`;
}
function cmFlowFooter() {
  const cm = ui.cm;
  const back = `<button class="button" data-action="cm-back">Back</button>`;
  if (cm.step === "ready") return `${back}<button class="button primary" data-action="cm-finish">Add ${esc(CM_PROVIDERS[cm.provider].name === "Your laptop" ? "laptop" : "target")}</button>`;
  if (cm.step === "checking") return `${back}<button class="button primary" disabled>Checking…</button>`;
  if (cm.provider === "fly") return `${back}<button class="button primary" data-action="cm-verify">Check token</button>`;
  if (cm.provider === "hetzner") return `${back}<button class="button primary" data-action="cm-verify">Create server</button>`;
  if (cm.provider === "vps") return `${back}${cm.expiresAt <= Date.now() ? "" : `<button class="button ghost small" data-action="cm-expire">Simulate expiry</button>`}<button class="button primary" data-action="cm-verify" ${cm.expiresAt <= Date.now() ? "disabled" : ""}>Simulate running it</button>`;
  return `${back}<button class="button primary" data-action="cm-verify">Simulate the app connecting</button>`;
}
function cmRender() {
  const cm = ui.cm;
  if (!cm || cm.owner !== state.viewer) return cmChooser();
  openDialog(CM_PROVIDERS[cm.provider].title, `<div class="cm-flow" id="cm-flow">${cmFlowBody()}${ifNotice()}</div>`, cmFlowFooter());
  if (cm.step === "ready") document.getElementById("cm-name")?.focus();
}
function cmPlan(provider) {
  const v = ui.cm.values;
  if (provider === "fly")
    return [
      ["Token accepted", "Organization veltic-work · expires in 90 days"],
      ["Organization is dedicated", "No apps in it that Veltic didn’t create"],
      ["Machines API reachable", `${CM_FLY_REGIONS[v.region]} (${v.region}) has capacity for ${CM_FLY_SIZES[v.size].label}`],
      ["Private network per workspace", "Each workspace gets its own Fly network"],
    ];
  if (provider === "hetzner")
    return [
      ["Token accepted", "Project veltic · read and write"],
      ["Server created", `${CM_HETZNER_TYPES[v.type].label} in ${CM_HETZNER_LOCATIONS[v.location]}`],
      ["Firewall applied", "Nothing inbound; outbound only"],
      ["Booted with cloud-init", "Ubuntu 24.04 · veltic-runner installed"],
      ["Heartbeat received", "Connected out over WSS"],
      ["Isolation, disk, egress and clock", "Rootless containers · 38 GB free · default-deny egress · clock in sync"],
      ...(v.forget ? [["Token forgotten", "Veltic keeps only the runner’s credential"]] : []),
    ];
  if (provider === "vps")
    return [
      ["Heartbeat received", "home-server connected out over WSS"],
      ["Connected", "Ubuntu 24.04 · x86_64 · 8 vCPU · 16 GB"],
      ["Isolation", "Rootless containers as veltic; no Docker socket in workspaces"],
      ["Disk", "142 GB free for workspaces and app data"],
      ["Egress", "Default-deny proxy with the allowances you approve"],
      ["Clock", "In sync"],
    ];
  return [
    ["Signed in", `${user().email} in Veltic Host`],
    ["Device key", "Held in the Secure Enclave"],
    ["Veltic VM started", "macOS 15.6 · Apple M3 Pro · 6 cores, 16 GB for Veltic"],
    ["Tunnel up", "Direct to Veltic Edge, Frankfurt · nothing inbound"],
    ["Private to you", "Never offered as a teammate’s default"],
  ];
}
function cmRunChecks() {
  const cm = ui.cm;
  const plan = cmPlan(cm.provider);
  cm.step = "checking";
  cm.checks = plan.map(([label, detail], i) => ({ label, detail, state: i === 0 ? "active" : "waiting" }));
  cmRender();
  let index = 0;
  const advance = () => {
    if (ui.cm !== cm || !document.getElementById("cm-checklist")) return;
    cm.checks[index].state = "done";
    index += 1;
    if (index < cm.checks.length) {
      cm.checks[index].state = "active";
      document.getElementById("cm-checklist").outerHTML = cmChecklist(cm.checks);
      cmTimer = setTimeout(advance, 420 + Math.random() * 260);
      return;
    }
    cm.step = "ready";
    const v = cm.values;
    cm.labels =
      cm.provider === "fly"
        ? { os: "Fly Machines", arch: "x86_64", gpu: CM_FLY_SIZES[v.size].gpu || "", region: CM_FLY_REGIONS[v.region] }
        : cm.provider === "hetzner"
          ? { os: "Ubuntu 24.04", arch: "x86_64", gpu: "", region: CM_HETZNER_LOCATIONS[v.location] }
          : cm.provider === "vps"
            ? { os: "Ubuntu 24.04", arch: "x86_64", gpu: "", region: "Home lab" }
            : { os: "macOS 15", arch: "arm64", gpu: "", region: "This laptop" };
    v.name ||= cm.provider === "fly" ? "Fly.io · veltic-work" : cm.provider === "hetzner" ? `Hetzner ${v.type.toUpperCase()} · ${v.location}` : cm.provider === "vps" ? "home-server" : `${user().name}’s laptop`;
    cmRender();
    document.getElementById("dialog")?.querySelector(".dialog-body")?.scrollTo({ top: 1e6 });
    document.getElementById("announcer").textContent = `${CM_PROVIDERS[cm.provider].name} is ready. Name it and add it.`;
  };
  cmTimer = setTimeout(advance, 520);
}
function cmReadInputs() {
  const cm = ui.cm;
  if (!cm) return;
  const get = (id) => document.getElementById(id);
  if (get("cm-token")) cm.values.token = get("cm-token").value.trim();
  if (get("cm-region")) cm.values.region = get("cm-region").value;
  if (get("cm-size")) cm.values.size = get("cm-size").value;
  if (get("cm-location")) cm.values.location = get("cm-location").value;
  if (get("cm-type")) cm.values.type = get("cm-type").value;
  if (get("cm-forget")) cm.values.forget = get("cm-forget").checked;
  if (get("cm-name")) cm.values.name = get("cm-name").value.trim();
}
function cmFinish() {
  const cm = ui.cm;
  cmReadInputs();
  if (!cm || cm.step !== "ready" || cm.owner !== state.viewer) return;
  if (!cm.values.name) return document.getElementById("cm-name")?.focus();
  const v = cm.values;
  const rate = cm.provider === "fly" ? `${money(CM_FLY_SIZES[v.size].rate)}/h` : cm.provider === "hetzner" ? `€${CM_HETZNER_TYPES[v.type].month.toFixed(2)}/mo` : "";
  const target = {
    id: uid("runner"),
    name: v.name,
    kind: CM_PROVIDERS[cm.provider].kind,
    provider: cm.provider,
    owner: state.viewer,
    location: cm.labels.region,
    status: "online",
    labels: { os: cm.labels.os, arch: cm.labels.arch, gpu: cm.labels.gpu },
    rate,
    capabilities: cm.provider === "laptop" ? ["Isolated containers", "Web + API", "Local app data", "Runs while awake"] : ["Isolated containers", "Web + API", "Retained app data", "Workspace start / stop", ...(cm.labels.gpu ? [cm.labels.gpu] : [])],
    connectedAt: Date.now(),
  };
  /* A laptop connects through Veltic Host, so it becomes a host with pause, move and rules. */
  const host = cm.provider === "laptop" && typeof hsEnroll === "function" ? hsHost("mac") || hsEnroll("mac", { name: v.name, cores: 6, memory: 16, active: 2, move: false }) : null;
  if (host) Object.assign(target, hsTarget(host));
  else ifState().targets.push(target);
  ui.cm = null;
  save();
  notify(`${target.name} is connected. Agents you start can run there.`);
  if (ui.cmReturn) return cmReturn(target.id);
  stOpen("organization", stOrganization().id, "compute");
}

/* ---------- Where should this run? ---------- */
function cmRunPicker(form, selectedId) {
  const targets = ifTargets();
  const chosen = targets.find((t) => t.id === selectedId) || targets[0];
  const suggestion = ui.cmSuggest?.form === form.dataset.task + (form.elements.project?.value || "") ? ui.cmSuggest : null;
  const cards = Object.entries(CM_KINDS)
    .map(([kind, k]) => {
      const ofKind = targets.filter((t) => t.kind === kind);
      const pick = chosen?.kind === kind ? chosen : ofKind.find((t) => t.status === "online") || ofKind[0];
      const selected = chosen?.kind === kind;
      const allowed = cmAllowed(kind);
      const suggested = suggestion?.kind === kind;
      const source = form.elements.aiSource?.value;
      const ownOnly = kind === "managed" && source && typeof prHosted === "function" && !prHosted(source);
      const side = !allowed
        ? '<span class="cm-run-state">Not allowed</span>'
        : ownOnly && pick
          ? `<span class="cm-run-state warn">Not with ${esc(prSpec(source).name)}</span>`
          : !pick
          ? `<button type="button" class="button small" data-action="cm-inline" data-kind="${kind}" aria-label="Connect ${k.name}">Connect</button>`
          : ofKind.length > 1
            ? `<select class="cm-run-select" aria-label="${k.name} target" data-kind="${kind}">${ofKind.map((t) => `<option value="${esc(t.id)}" ${t.id === pick.id ? "selected" : ""}>${esc(t.name)}${t.status === "online" ? "" : " · " + cmStateLabel(t).split(" ·")[0]}</option>`).join("")}</select>`
            : `<span class="cm-run-state ${pick.status} ${cmStateLabel(pick) === "Online" || pick.status !== "online" ? "" : "warn"}">${cmStateLabel(pick) === "Online" ? `${ico("check", 12)}Online` : cmStateLabel(pick).split(" ·")[0]}</span>`;
      const copy = pick ? cmCardLine(pick) : k.copy;
      return `<div class="cm-run-option ${selected ? "is-selected" : ""} ${allowed && pick ? "" : "is-unavailable"}" data-kind="${kind}"><label class="cm-run-main"><input type="radio" name="executionTarget" value="${esc(pick?.id || "")}" ${selected ? "checked" : ""} ${allowed && pick ? "" : "disabled"}><span class="cm-kind-mark" aria-hidden="true">${ico(k.icon, 15)}</span><span class="cm-run-copy"><strong>${k.name}${suggested ? `<span class="np-tag suggested">${ico("sparkles", 11)}Suggested</span>` : ""}</strong><small>${esc(copy)}</small></span></label><span class="cm-run-side">${side}</span></div>`;
    })
    .join("");
  return `<fieldset class="cm-run-picker"><legend>Where should this run?</legend>${cards}<p class="cm-run-note meta" ${suggestion ? "" : "hidden"}>${suggestion ? `${ico("sparkles", 11)}${esc(suggestion.reason)}` : ""}</p><p class="meta cm-run-foot">Your project default is preselected. Nothing moves to paid compute on its own.</p></fieldset>`;
}
function cmRefreshPicker(form, selectedId) {
  const picker = form?.querySelector(".cm-run-picker");
  if (!picker) return;
  const current = selectedId ?? new FormData(form).get("executionTarget");
  const focused = picker.contains(document.activeElement) ? document.activeElement : null;
  const kind = focused?.closest(".cm-run-option")?.dataset.kind;
  const tag = focused?.tagName;
  picker.outerHTML = cmRunPicker(form, current);
  if (kind) form.querySelector(`.cm-run-option[data-kind="${kind}"] ${tag === "SELECT" ? "select" : tag === "BUTTON" ? "button" : "input"}`)?.focus();
}
/* A cheap, reversible hint: which kind suits the work described. Never switches on its own. */
async function cmSuggest(form) {
  const prompt = String(form.elements.prompt?.value || "").trim();
  const key = form.dataset.task + (form.elements.project?.value || "");
  if (prompt.length < 12) {
    if (ui.cmSuggest?.form === key) (ui.cmSuggest = null), cmRefreshPicker(form);
    return;
  }
  const targets = ifTargets().filter((t) => t.status === "online" && cmAllowed(t.kind));
  const gpuTarget = targets.find((t) => t.labels?.gpu);
  let needsGpu = /\b(gpu|cuda|train(ing)?|fine-?tun|embedding model|stable diffusion|llm inference)\b/i.test(prompt);
  let longRunning = /\b(overnight|hours|long[- ]running|batch|migrat|crawl|backfill|all day)\b/i.test(prompt);
  if ((await aiStatus()).decide) {
    const answers = await aiDecide(`A developer is starting a coding agent with this request: "${prompt}"`, {
      gpu: { type: "noul", instructions: "Does this work need a GPU to run well, for example model training or local model inference?" },
      long: { type: "noul", instructions: "Will this work probably run for hours unattended, so a laptop that might sleep is a poor place to run it?" },
    });
    if (typeof answers?.gpu?.noul === "number") needsGpu = answers.gpu.noul >= 0.6;
    if (typeof answers?.long?.noul === "number") longRunning = answers.long.noul >= 0.6;
  }
  if (!document.body.contains(form)) return;
  let next = null;
  if (needsGpu) next = gpuTarget ? { kind: gpuTarget.kind, reason: `This looks like GPU work. ${gpuTarget.name} has one (${gpuTarget.labels.gpu}).` } : { kind: null, reason: "This looks like GPU work, and no GPU target is online. Connect one, or run it without a GPU." };
  else if (longRunning) {
    const steady = targets.find((t) => t.kind === "cloud") || targets.find((t) => t.kind === "managed");
    if (steady) next = { kind: steady.kind, reason: "This may run for hours, and a laptop can sleep before it finishes." };
  }
  ui.cmSuggest = next ? { ...next, form: key } : null;
  cmRefreshPicker(form);
}
function cmReturn(targetId) {
  const back = ui.cmReturn;
  ui.cmReturn = null;
  if (!back) return;
  newAgent(back.project, undefined, back.task || undefined);
  const form = dialog.querySelector("#new-agent-form");
  if (!form) return;
  for (const [name, value] of Object.entries(back.values)) {
    const input = form.elements.namedItem(name);
    if (input && !(input instanceof RadioNodeList) && input.type !== "checkbox") input.value = value;
  }
  form.querySelectorAll('input[name="repos"]').forEach((box) => (box.checked = back.repos.includes(box.value)));
  cmRefreshPicker(form, targetId || back.target);
  if (form.elements.aiSource) {
    form.dataset.mpPicked = "true";
    queueMicrotask(() => form.dispatchEvent(new CustomEvent("mp-change", { bubbles: true })));
  }
}

/* ---------- Hooks ---------- */
function cmAction(el) {
  const { action } = el.dataset;
  if (action === "cm-connect") return cmChooser(), true;
  if (action === "cm-flow") return cmStart(el.dataset.provider), true;
  if (action === "cm-return") return cmReturn(), true;
  if (action === "cm-inline") {
    const form = el.closest("form");
    if (!form) return true;
    const data = new FormData(form);
    ui.cmReturn = { project: String(data.get("project") || ""), task: form.dataset.task, values: Object.fromEntries([...data.entries()].filter(([k, v]) => typeof v === "string" && !["repos", "executionTarget"].includes(k))), repos: data.getAll("repos").map(String), target: String(data.get("executionTarget") || "") };
    return cmChooser(), true;
  }
  if (action === "cm-back") {
    clearTimeout(cmTimer);
    ui.cm = null;
    return cmChooser(), true;
  }
  if (action === "cm-copy") {
    const text = el.dataset.copy;
    navigator.clipboard?.writeText(text).then(
      () => notify("Copied."),
      () => notify("Couldn’t copy. Select the command and copy it."),
    ) ?? notify("Couldn’t copy. Select the command and copy it.");
    return true;
  }
  if (action === "cm-sample") {
    const input = document.getElementById("cm-token");
    if (input) {
      input.value = CM_SAMPLE[ui.cm.provider];
      input.type = "text";
      input.focus();
    }
    return true;
  }
  if (action === "cm-renew") {
    Object.assign(ui.cm, { code: cmCode(), expiresAt: Date.now() + 15 * 60_000 });
    cmRender();
    return true;
  }
  if (action === "cm-expire") {
    ui.cm.expiresAt = 0;
    cmRender();
    return true;
  }
  if (action === "cm-verify") {
    const cm = ui.cm;
    if (!cm) return true;
    cmReadInputs();
    if (["fly", "hetzner"].includes(cm.provider)) {
      const token = cm.values.token || "";
      if (!token) {
        notify("Paste the token, or use the sample token.");
        document.getElementById("cm-token")?.focus();
        return true;
      }
      if (token !== CM_SAMPLE[cm.provider]) {
        cm.values.token = "";
        const input = document.getElementById("cm-token");
        if (input) input.value = "";
        input?.focus();
        notify("This prototype accepts only the sample token. Nothing was sent anywhere.");
        return true;
      }
    }
    if (cm.provider === "vps" && cm.expiresAt <= Date.now()) return cmRender(), true;
    cmRunChecks();
    return true;
  }
  if (action === "cm-finish") return cmFinish(), true;
  return false;
}
function cmDialog(title) {
  const form = dialog.querySelector("#new-agent-form");
  if (form && title === "Start an agent") {
    form.addEventListener("input", (e) => {
      if (e.target.name !== "prompt") return;
      clearTimeout(form.cmSuggestTimer);
      form.cmSuggestTimer = setTimeout(() => cmSuggest(form), 700);
    });
    form.addEventListener("change", (e) => {
      if (e.target.matches(".cm-run-select")) cmRefreshPicker(form, e.target.value);
      else if (e.target.name === "executionTarget") cmRefreshPicker(form, e.target.value);
    });
  }
  if (title !== "Connect compute" && !Object.values(CM_PROVIDERS).some((p) => p.title === title)) return;
  dialog.classList.add("if-dialog");
}
function cmSubmit(form, data) {
  if (form.id === "st-form" && form.dataset.scope === "organization" && form.dataset.section === "compute") {
    if (!cmSaveSettings(data)) return true;
    return false;
  }
  if (form.id !== "new-agent-form") return false;
  const target = ifTarget(String(data.get("executionTarget") || ifDefault(String(data.get("project")))));
  if (target && !cmAllowed(target.kind)) {
    notify(`${CM_KINDS[target.kind].name} isn’t allowed in ${stOrganization().name}. Choose another place to run.`);
    return true;
  }
  return false;
}

(window.MVP_FEATURES ||= []).unshift({ action: cmAction, dialog: cmDialog, submit: cmSubmit });
