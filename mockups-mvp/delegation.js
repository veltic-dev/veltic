/* Owner-scoped handoff and cost exploration. No provider requests are made. */
const DG_PRICES = {
  "GPT-6 Astra": { input: 10, read: 1, write: 12.5, output: 50 },
  "GPT-6 Luna": { input: .1, read: .01, write: .125, output: .5 },
  "DeepSeek V4.1 Flash": { input: .3, read: .006, write: .3, output: 1.2 },
};
const DG_CASES = {
  fix: { name: "Focused repair", objective: "Repair validation while preserving the current API and existing behavior.", steps: ["Investigate the failing path", "Make one focused correction", "Check the correction against the original failure"], decision: "Keep the public API unchanged; review the smallest useful change.", uncertainty: "The scripted receipt does not establish behavior in a real runtime.", hint: "A coupled repair often works best in one session. Compare delegation before adding a handoff.", parallel: false },
  research: { name: "Independent investigation", objective: "Compare implementation approaches, dependencies and failure recovery before choosing a direction.", steps: ["Inspect the existing implementation", "Compare dependency and integration choices", "Investigate failure and recovery paths"], decision: "Investigations can run independently. One reviewer resolves conflicting findings.", uncertainty: "Sources and repository assumptions need verification before implementation.", hint: "Independent investigations can run in parallel, with one synthesis step and a bounded result from each specialist.", parallel: true },
  refactor: { name: "Multi-step refactor", objective: "Refactor the implementation in verified stages without changing the public contract.", steps: ["Identify the current contract and its callers", "Change one layer after the contract is understood", "Check dependents before moving to the next layer"], decision: "Each stage depends on the previous result. Keep one writer and verify each boundary.", uncertainty: "Hidden callers may require more source context. Do not infer compatibility from a summary.", hint: "These stages depend on each other. Additional specialists wait for verified results; they do not edit the same checkout in parallel.", parallel: false },
};
function dgAgent(id = ui.dg?.agent || currentAgent()?.id) { return ownAgents().find((a) => a.id === id); }
function dgDefault() { return { scenario: "fix", strategy: "solo", worker: "DeepSeek V4.1 Flash", warmth: "warm", format: "compact", parallel: 1, maxWorkers: 3, handoffCap: 8000, writePacket: false, session: "resume", tariff: "peak" }; }
function dgConfig(agent) { return { ...dgDefault(), ...(agent.delegation?.settings || {}) }; }
function dgMoney(n) { return "$" + n.toFixed(4); }
function dgTokens(n) { return Math.round(n).toLocaleString("en-US"); }
function dgHash(value) {
  const text = JSON.stringify(value); let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return "d" + (hash >>> 0).toString(16).padStart(8, "0");
}
function dgRevision(agent) { return dgHash([agent.files, agent.baseSha || {}]); }
function dgCost(prices, tokens, longContext = false) {
  return Object.entries(tokens).reduce((sum, [kind, count]) => sum + count * prices[kind] * (longContext ? kind === "output" ? 1.5 : 2 : 1) / 1e6, 0);
}
function dgEstimate(config, extra = 0) {
  const count = DG_CASES[config.scenario].parallel ? Math.min(config.parallel, config.maxWorkers) : 1;
  const packet = (config.format === "full" ? 120000 : 4000) * count + extra;
  const cold = config.warmth === "cold" || config.session === "new";
  const parent = DG_PRICES["GPT-6 Astra"];
  const prices = { ...DG_PRICES[config.worker] };
  if (config.worker === "DeepSeek V4.1 Flash" && config.tariff === "offpeak") for (const key of Object.keys(prices)) prices[key] /= 2;
  const workerTokens = { [config.worker === "DeepSeek V4.1 Flash" ? "input" : "write"]: 80000 * count, read: 400000 * count, output: 12000 * count };
  const worker = dgCost(prices, workerTokens);
  const planner = dgCost(parent, { input: 2000, output: 1000 });
  const long = 100000 + packet > 272000;
  const reviewTokens = { [cold ? "write" : "read"]: 100000, output: 2000 * count };
  const context = dgCost(parent, reviewTokens, long);
  const handoff = dgCost(parent, { [config.writePacket ? "write" : "input"]: packet }, long);
  const solo = dgCost(parent, { read: cold ? 0 : 100000, write: 20000 * count + (cold ? 100000 : 0), output: 10000 * count });
  const total = worker + planner + context + handoff;
  const breakEven = Math.max(0, (solo - worker - planner - dgCost(parent, reviewTokens)) * 1e6 / (config.writePacket ? parent.write : parent.input));
  return { count, packet, cold, worker, planner, context, handoff, solo, total, long, breakEven, workerTokens };
}
function dgSelect(name, values, selected) { return `<select name="${name}">${Object.entries(values).map(([value, label]) => `<option value="${esc(value)}" ${String(selected) === value ? "selected" : ""}>${esc(label)}</option>`).join("")}</select>`; }
function dgButton(label, action, extra = "", type = "button") { return `<button type="${type}" class="button small" data-action="dg-${action}" ${extra}>${label}</button>`; }
function dgRead() {
  const form = dialog.querySelector("#dg-form");
  if (!form || !ui.dg) return;
  const data = new FormData(form); const config = ui.dg.config;
  for (const key of ["scenario", "strategy", "worker", "warmth", "format", "session", "tariff"]) if (data.has(key)) config[key] = data.get(key);
  for (const key of ["parallel", "maxWorkers", "handoffCap"]) if (data.has(key)) config[key] = Number(data.get(key));
  if (form.elements.writePacket) config.writePacket = form.elements.writePacket.checked;
  config.parallel = Math.min(config.parallel, config.maxWorkers);
  if (config.session === "new") config.warmth = "cold";
  ui.dg.objective = String(data.get("objective") || ui.dg.objective || "");
}
function dgComparison(config, extra = 0) {
  const c = dgEstimate(config, extra);
  return `<section class="dg-comparison" aria-label="Illustrative cost comparison"><div><span>GPT-6 Astra alone · ${c.cold ? "cold" : "warm"}</span><strong data-testid="dg-solo-cost">${dgMoney(c.solo)}</strong></div><div><span>Specialist + Astra review</span><strong data-testid="dg-delegated-cost">${dgMoney(c.total)}</strong></div></section><p class="dg-verdict" role="status">${c.total < c.solo ? `${Math.round((1 - c.total / c.solo) * 100)}% lower in this example, if both approaches produce the same accepted result.` : `Delegation costs ${dgMoney(c.total - c.solo)} more in this example. Keeping one agent avoids the handoff overhead.`}</p>${c.cold ? '<p class="dg-caution">A cold reviewer reloads its own context. If Astra is already warm, continuing alone costs less than this cold comparison suggests.</p>' : ""}${c.long ? '<p class="dg-caution">This review exceeds 272K input tokens. Astra input/cache rates double and output rates increase 1.5× for that request.</p>' : ""}`;
}
function dgAssumptions(config, extra = 0) {
  const c = dgEstimate(config, extra);
  return `<details class="dg-details"><summary>Costs and assumptions</summary><dl class="dg-costs"><div><dt>Specialist execution · ${c.count} ${c.count === 1 ? "step" : "steps"}</dt><dd>${dgMoney(c.worker)}</dd></div><div><dt>Astra planning</dt><dd>${dgMoney(c.planner)}</dd></div><div><dt>Astra context + review output</dt><dd>${dgMoney(c.context)}</dd></div><div><dt>Transferred context · ${dgTokens(c.packet)} tokens</dt><dd>${dgMoney(c.handoff)}</dd></div></dl><p>Each specialist: 80K new input, 400K cached input across several calls, 12K output. Planner: 2K input, 1K output. Reviewer: 100K ${c.cold ? "written" : "cached"} prefix, ${dgTokens(c.packet)} transferred tokens, ${2 * c.count}K output. Astra alone: 100K prefix, ${20 * c.count}K written input, ${10 * c.count}K output.</p><p>All output includes billed reasoning. No retries are assumed. Tools, infrastructure, taxes and Veltic margin are excluded. Different tokenizers and outcome quality can change the result.</p><p data-testid="dg-breakeven">Handoff break-even: ${dgTokens(c.breakEven)} tokens at the standard context rate, holding other assumptions fixed.</p><p>An extra 10K Astra output tokens costs $0.50 at the standard rate. A cache hit does not make repeated review free.</p><p>Provider API rates checked September 20, 2026. These token counts are illustrative fixtures, not measured usage or subscription charges. Cache availability is a scenario, not a live observation.</p><p class="dg-source-links"><a href="https://developers.openai.com/api/docs/models/gpt-6-astra" target="_blank" rel="noreferrer">Astra rates ↗</a><a href="https://developers.openai.com/api/docs/models/gpt-5.6-luna" target="_blank" rel="noreferrer">Luna rates ↗</a><a href="https://api-docs.deepseek.com/quick_start/pricing/" target="_blank" rel="noreferrer">DeepSeek rates ↗</a></p></details>`;
}
function dgOpen(id, keep = false) {
  const agent = dgAgent(id); if (!agent) return notify("This private workspace is not available.");
  if (!keep || ui.dg?.agent !== agent.id) ui.dg = { agent: agent.id, owner: state.viewer, config: dgConfig(agent), objective: DG_CASES[dgConfig(agent).scenario].objective };
  const config = ui.dg.config; const scenario = DG_CASES[config.scenario]; const c = dgEstimate(config);
  const specialist = config.strategy === "specialist";
  const latest = agent.delegation?.packets?.at(-1);
  openDialog("Delegation & context", `<div class="dg-scope"><span>${esc(agent.name)}</span><span>${ico("lock", 12)} Only you</span></div><p class="dg-intro">Choose how to split the work and inspect what another model receives.</p><form id="dg-form"><div class="dg-fields">${field("Use case", dgSelect("scenario", Object.fromEntries(Object.entries(DG_CASES).map(([key, value]) => [key, value.name])), config.scenario))}${field("Approach", dgSelect("strategy", { solo: "Keep one agent", specialist: "Delegate a bounded step" }, config.strategy))}</div><p class="dg-guidance">${scenario.hint}</p><details class="dg-details dg-approach"><summary>Approach details</summary><ol class="dg-plan">${scenario.steps.map((step) => `<li>${esc(step)}</li>`).join("")}</ol></details>${specialist ? `<div class="dg-fields">${field("Specialist model", dgSelect("worker", Object.fromEntries(Object.keys(DG_PRICES).map((name) => [name, name])), config.worker))}${scenario.parallel ? field("Specialists in parallel", dgSelect("parallel", Object.fromEntries(Array.from({ length: config.maxWorkers }, (_, i) => [i + 1, i + 1])), config.parallel)) : '<div class="dg-field-note">One step at a time<span>Dependent stages stay sequential.</span></div>'}${field("Reviewer context", dgSelect("warmth", { warm: "Warm Astra prefix", cold: "Cold Astra prefix" }, config.warmth))}${field("Context to transfer", dgSelect("format", { compact: "Compact handoff", full: "Full transcript example" }, config.format))}</div><details class="dg-details"><summary>Edit handoff objective</summary>${field("Handoff objective", `<textarea name="objective" rows="2" required maxlength="800">${esc(ui.dg.objective)}</textarea>`)}</details><details class="dg-details"><summary>Handoff limits and session</summary><div class="dg-fields">${field("Maximum handoff tokens", `<input name="handoffCap" type="number" min="1000" max="500000" step="1000" required value="${config.handoffCap}">`)}${field("Maximum specialists", dgSelect("maxWorkers", { 1: "1 specialist", 2: "2 specialists", 3: "3 specialists" }, config.maxWorkers))}${field("Reviewer session", dgSelect("session", { resume: "Resume compatible Astra session", new: "Start a new compatible session" }, config.session))}${config.worker === "DeepSeek V4.1 Flash" ? field("DeepSeek API rate window", dgSelect("tariff", { peak: "Peak rates", offpeak: "Off-peak rates" }, config.tariff)) : ""}</div><label class="check-option"><input type="checkbox" name="writePacket" ${config.writePacket ? "checked" : ""}><span>Write transferred context to cache<small>For planned reuse. A one-use suffix can stay at the ordinary input rate.</small></span></label><p>Changing model or harness creates or resumes a compatible session. Files and task facts can carry across; provider KV caches cannot. A saved session does not guarantee a cache hit.</p></details>` : ""}</form>${dgComparison(config)}${dgAssumptions(config)}${specialist && c.packet > config.handoffCap ? `<div class="notice warn">The ${dgTokens(c.packet)}-token example exceeds your ${dgTokens(config.handoffCap)}-token handoff limit. Choose compact context or explicitly raise the limit.</div>` : ""}${latest ? `<div class="dg-receipt"><span>Last handoff · ${esc(DG_CASES[latest.config.scenario].name)}<small>Recorded locally · ${esc(latest.revision)}</small></span>${dgButton("View receipt", "receipt")}</div>` : ""}`, `<span class="dg-status" role="status">${ui.dg.saved ? "Settings saved" : "Illustrative API costs"}</span><button class="button" data-action="dg-save">Save preferences</button>${specialist ? `<button class="button primary" data-action="dg-prepare" ${c.packet > config.handoffCap ? "disabled" : ""}>Prepare handoff</button>` : '<button class="button primary" data-action="close">Keep one agent</button>'}`);
}
function dgArtifacts(agent) {
  return agent.repos.flatMap((repo) => Object.entries(agent.files[repo] || {}).map(([file, content]) => ({ repo, file, content, revision: dgHash(content), base: agent.baseSha?.[repo] || state.repositories.find((r) => r.id === repo)?.sha || "unpublished" }))).slice(0, 3);
}
function dgPrepare() {
  dgRead(); const agent = dgAgent(); if (!agent || ui.dg.owner !== state.viewer) return;
  const config = ui.dg.config; const form = dialog.querySelector("#dg-form");
  if (form && !form.reportValidity()) return;
  if (!ui.dg.objective.trim()) { notify("Add a specific objective before preparing the handoff."); return; }
  if (config.strategy !== "specialist" || dgEstimate(config).packet > config.handoffCap) return notify("Choose a handoff within the saved limits.");
  const revision = dgRevision(agent);
  ui.dg.packet = { id: uid("context"), owner: state.viewer, agent: agent.id, project: agent.project, revision, objective: ui.dg.objective.trim(), config: clone(config), artifacts: dgArtifacts(agent), transcript: config.format === "full" ? clone(agent.events) : null, retrieved: [], extraTokens: 0, facts: { decisions: DG_CASES[config.scenario].decision, uncertainties: DG_CASES[config.scenario].uncertainty }, receipt: { revision, checks: typeof rvWorkspaceChecks === "function" ? clone(rvWorkspaceChecks(agent)) : [] }, status: "prepared", createdAt: new Date().toISOString() };
  dgPacket();
}
function dgPacket(receipt = false) {
  const agent = dgAgent(); if (!agent || ui.dg.owner !== state.viewer) return;
  const packet = receipt ? agent.delegation?.packets?.at(-1) : ui.dg.packet; if (!packet) return;
  const stale = packet.revision !== dgRevision(agent); const oldChecks = packet.receipt.revision !== packet.revision;
  const c = dgEstimate(packet.config, packet.extraTokens); const over = c.packet > packet.config.handoffCap;
  openDialog(receipt ? "Handoff receipt" : "Review handoff", `<div class="dg-scope"><span>${esc(agent.name)} → ${esc(packet.config.worker)}</span><span>${receipt ? "Recorded locally" : "Prepared, not sent"}</span></div><p class="dg-intro">${esc(packet.objective)}</p><dl class="dg-packet-facts"><div><dt>Scope</dt><dd>${esc(agent.repos.join(", "))}; private to your workspace. ${c.count} ${c.count === 1 ? "bounded step" : "independent investigations"}.</dd></div><div><dt>Decisions</dt><dd>${esc(packet.facts.decisions)}</dd></div><div><dt>Uncertainties</dt><dd>${esc(packet.facts.uncertainties)}</dd></div><div><dt>Working snapshot</dt><dd><code>${esc(packet.revision)}</code> · browser content fingerprint, not a Git commit</dd></div></dl><details class="dg-details" open><summary>Referenced files and evidence</summary><p>Files stay available by revision. Expand or explicitly retrieve the source needed by the recipient.</p>${packet.artifacts.map((artifact, index) => `<details class="dg-artifact"><summary>${esc(artifact.repo + " / " + artifact.file)}</summary><p>File ${esc(artifact.revision)} · published base ${esc(artifact.base)}</p><pre>${esc(artifact.content)}</pre>${!receipt ? dgButton(packet.retrieved.includes(index) ? "Included in context" : "Include this source", "retrieve", `data-index="${index}" ${packet.retrieved.includes(index) ? "disabled" : ""}`) : ""}</details>`).join("") || '<p>No source files are attached.</p>'}<div class="dg-evidence" data-testid="dg-evidence"><strong>${oldChecks ? "Outdated check receipt" : stale ? "Workspace changed after preparation" : "Scripted checks for this snapshot"}</strong><p>Recorded for <code>${esc(packet.receipt.revision)}</code></p>${packet.receipt.checks.map((check) => `<p>${esc(check.name)} · ${esc(check.status)}${oldChecks || stale ? " · not current" : ""}</p>`).join("") || '<p>No check results. Verification remains required.</p>'}<p>These demo results do not establish real runtime correctness.</p></div></details>${packet.transcript ? `<details class="dg-details"><summary>Included workspace conversation · ${packet.transcript.length} entries</summary><p>Visible messages and events only. No provider hidden reasoning is transferred. The 120K-per-specialist cost example is independent of this shorter demo conversation.</p>${packet.transcript.map((entry) => `<p><strong>${esc(entry.kind)}</strong> · ${esc(entry.text)}</p>`).join("")}</details>` : ""}${dgComparison(packet.config, packet.extraTokens)}<p class="dg-caution">${dgTokens(c.packet)} estimated example tokens; ${packet.retrieved.length} source ${packet.retrieved.length === 1 ? "file" : "files"} explicitly retrieved. Token counts are illustrative and vary by tokenizer.</p>${stale || oldChecks ? '<div class="notice warn">Evidence is not current. Prepare a fresh handoff before sending; older results cannot be marked current.</div>' : ""}${over ? '<div class="notice warn">The additional source exceeds the handoff limit. Return to preferences and prepare a smaller packet or explicitly raise the limit.</div>' : ""}${receipt ? '<p class="dg-help">This is an immutable local receipt. No provider call or new agent execution was started.</p>' : `<details class="dg-details"><summary>Try an older check receipt</summary><p>Demonstrate a result from another revision without changing your working files.</p>${dgButton("Use older demo receipt", "stale", oldChecks ? "disabled" : "")}</details>`}`, `<button class="button" data-action="dg-back">${receipt ? "Back to preferences" : "Edit handoff"}</button>${!receipt ? `<button class="button primary" data-action="dg-send" ${stale || oldChecks || over ? "disabled" : ""}>Send handoff (demo)</button>` : '<button class="button primary" data-action="close">Done</button>'}`);
}
function dgDialog(title) {
  dialog.classList.toggle("dg-dialog", ["Delegation & context", "Review handoff", "Handoff receipt"].includes(title));
  const agent = currentAgent(); if (!agent) return;
  if (title === "Workspace") dialog.querySelector(".lifecycle-list")?.insertAdjacentHTML("beforeend", `<div class="lifecycle-row"><div><strong>Delegation & context</strong><p>Compare one agent with bounded specialists. Inspect the handoff.</p></div>${dgButton("Explore delegation", "open", `data-id="${agent.id}"`)}</div>`);
  if (title === "Agent settings" && ui.stSettings?.section === "context") dialog.querySelector("#st-form fieldset")?.insertAdjacentHTML("beforeend", `<div class="st-row"><div><strong>Delegation & context</strong><p>Model handoffs, context limits and cost examples.</p></div>${dgButton("Explore delegation", "open", `data-id="${agent.id}"`)}</div>`);
}
function dgAction(el) {
  if (!el.dataset.action.startsWith("dg-")) return false;
  const action = el.dataset.action;
  if (action === "dg-open") { dgOpen(el.dataset.id); return true; }
  const agent = dgAgent(); if (!agent || ui.dg?.owner !== state.viewer) { notify("This private workspace is not available."); return true; }
  if (action === "dg-save") {
    dgRead(); if (!dialog.querySelector("#dg-form")?.reportValidity()) return true;
    agent.delegation ||= { packets: [] }; agent.delegation.settings = clone(ui.dg.config); save(); ui.dg.saved = true; dgOpen(agent.id, true);
  }
  if (action === "dg-prepare") dgPrepare();
  if (action === "dg-back") dgOpen(agent.id, true);
  if (action === "dg-receipt") dgPacket(true);
  if (action === "dg-stale" && ui.dg.packet) { ui.dg.packet.receipt.revision = "demo-older-" + ui.dg.packet.revision; dgPacket(); }
  if (action === "dg-retrieve" && ui.dg.packet) {
    const packet = ui.dg.packet; const index = Number(el.dataset.index); const source = packet.artifacts[index];
    if (source && !packet.retrieved.includes(index)) { packet.retrieved.push(index); packet.extraTokens += Math.ceil(source.content.length / 4); }
    dgPacket();
  }
  if (action === "dg-send" && ui.dg.packet) {
    const packet = ui.dg.packet;
    if (packet.owner !== state.viewer || packet.agent !== agent.id || packet.revision !== dgRevision(agent) || packet.receipt.revision !== packet.revision || dgEstimate(packet.config, packet.extraTokens).packet > packet.config.handoffCap) { notify("Prepare a current handoff within your limit before sending."); dgPacket(); return true; }
    agent.delegation ||= { packets: [] };
    if (!agent.delegation.packets.some((p) => p.id === packet.id)) {
      agent.delegation.settings = clone(ui.dg.config);
      agent.delegation.packets.push({ ...clone(packet), status: "recorded-demo", sentAt: new Date().toISOString() });
      event(agent, `Demo handoff recorded for ${packet.config.worker}: ${packet.objective} Snapshot ${packet.revision}. No provider execution started.`, "system", { delegation: packet.id });
      save(); rerender();
    }
    dgPacket(true);
  }
  return true;
}
function dgInit() {
  document.addEventListener("input", (e) => {
    if (!e.target.closest("#dg-form") || !e.target.matches('textarea, input[type="number"]') || !dgAgent()) return;
    dgRead(); ui.dg.saved = false;
    const status = dialog.querySelector(".dg-status"); if (status) status.textContent = "Unsaved preferences";
    const prepare = dialog.querySelector('[data-action="dg-prepare"]');
    if (prepare) prepare.disabled = dgEstimate(ui.dg.config).packet > ui.dg.config.handoffCap || !dialog.querySelector("#dg-form").checkValidity();
    if (e.target.name === "handoffCap") {
      const config = ui.dg.config; const count = dgEstimate(config).packet;
      let warning = dialog.querySelector(".notice.warn");
      if (!warning && count > config.handoffCap) { warning = document.createElement("div"); warning.className = "notice warn"; dialog.querySelector(".dialog-body").append(warning); }
      if (warning) { warning.hidden = count <= config.handoffCap; warning.textContent = `The ${dgTokens(count)}-token example exceeds your ${dgTokens(config.handoffCap)}-token handoff limit. Choose compact context or explicitly raise the limit.`; }
    }
  });
  document.addEventListener("change", (e) => {
    if (!e.target.closest("#dg-form") || !dgAgent()) return;
    if (e.target.matches('textarea, input[type="number"]')) { dgRead(); return; }
    const previous = ui.dg.config.scenario; dgRead();
    if (previous !== ui.dg.config.scenario) ui.dg.objective = DG_CASES[ui.dg.config.scenario].objective;
    ui.dg.saved = false;
    const fieldName = e.target.name; const scroll = dialog.querySelector(".dialog-body").scrollTop;
    const expanded = [...dialog.querySelectorAll("details[open]")].map((d) => d.querySelector("summary")?.textContent);
    dgOpen(ui.dg.agent, true);
    for (const detail of dialog.querySelectorAll("details")) if (expanded.includes(detail.querySelector("summary")?.textContent)) detail.open = true;
    dialog.querySelector(".dialog-body").scrollTop = scroll;
    dialog.querySelector(`[name="${CSS.escape(fieldName)}"]`)?.focus({ preventScroll: true });
  });
}
(window.MVP_FEATURES ||= []).push({ init: dgInit, dialog: dgDialog, action: dgAction });
