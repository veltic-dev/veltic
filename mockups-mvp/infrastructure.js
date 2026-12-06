/* Execution locations and installation choices. Browser-local demonstrations only. */
const IF_KINDS = { managed: "Veltic Cloud", cloud: "Your cloud", machine: "Your machine" };
function ifState() {
  return state.infrastructure ||= {
    deployment: { mode: "managed", location: "Veltic Cloud", prepared: false }, projectDefaults: {},
    targets: [{ id: "managed", kind: "managed", name: "Veltic Cloud", location: "EU sandbox pool", status: "online", capabilities: ["Isolated workspaces", "Web + API", "Durable app data", "Workspace start / stop"] }],
  };
}
function ifTargets() { return ifState().targets.filter((t) => !t.owner || t.owner === state.viewer); }
function ifTarget(id) { return ifTargets().find((t) => t.id === id); }
function ifAgentTarget(agent) { return agent && agent.owner === state.viewer && canAccessProject(agent.project) ? ifTarget(agent.infrastructureTarget || "managed") : null; }
function ifAgentReady(agent) {
  if (!agent || !state.projects.some((p) => p.id === agent.project && p.members.includes(agent.owner))) return false;
  const target = ifState().targets.find((t) => t.id === (agent.infrastructureTarget || "managed") && (!t.owner || t.owner === agent.owner));
  return target?.status === "online" && !agent.infrastructureBlocked;
}
function ifDefault(project) { return ifState().projectDefaults[`${state.viewer}:${project}`] || "managed"; }
function ifCapture(agent, form, data) {
  if (agent.owner !== state.viewer || !canAccessProject(agent.project)) return;
  agent.infrastructureTarget ||= data?.get("executionTarget") || ifDefault(agent.project);
  if (!ifAgentReady(agent)) ifBlockAgent(agent);
}
function ifButton(label, action, attrs = "", style = "") {
  return `<button type="button" class="button ${style}" data-action="if-${action}" ${attrs}>${label}</button>`;
}
function ifOptions(selected) {
  return ifTargets().map((t) => `<option value="${t.id}" ${selected === t.id ? "selected" : ""}>${esc(t.name)}${t.status === "online" ? "" : " · " + (t.status === "revoked" ? "Revoked" : "Offline")}</option>`).join("");
}
function ifDataLocations(target) {
  const deployment = ifState().deployment;
  const service = deployment.mode === "managed" ? "Hosted Veltic service" : deployment.location;
  const execution = target?.name || "Selected execution target";
  const rows = [
    ["Project records, published Git and saved conversations", service],
    ["Working files and application databases", execution + (target?.kind === "managed" ? " · durable managed storage" : " · storage on your target")],
    ["Backups", target?.kind === "managed" ? "Managed workspace backups; service backups follow the installation" : "Your runner backup destination must be configured and restore-tested; service backups are separate"],
    ["Preview access", "App services on " + execution + "; access authorized through " + service],
    ["Phone and notifications", "Phone connects to " + service + " over HTTPS. Optional notifications also use device push services."],
    ["Model requests", "Your selected AI provider receives the context you authorize, independently of workspace location"],
  ];
  return `<details class="if-details"><summary>Data locations for this selection</summary><dl class="if-facts">${rows.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl><p class="meta">Target and installation operators can access their host data. Self-hosting Veltic does not make remote model inference local. This is a topology illustration; all current demo data stays in this browser.</p></details>`;
}
function ifNotice() { return '<p class="if-demo">Interactive infrastructure demo. No machine, cloud account or installation is connected.</p>'; }
function ifOpen(projectId, agentId) {
  const agent = agentId ? ownAgents().find((a) => a.id === agentId) : null;
  const project = projects().find((p) => p.id === (agent?.project || projectId));
  if (agentId && !agent || projectId && !project) return;
  if (typeof stRemember === "function") stRemember();
  ui.ifContext = { project: project?.id, agent: agent?.id };
  const deployment = ifState().deployment;
  const current = agent ? ifAgentTarget(agent) : ifTarget(ifDefault(project?.id));
  const form = agent ? `<form id="if-agent-form" data-agent="${agent.id}">${field("Run this workspace on", `<select name="target">${ifOptions(agent.infrastructureTarget || "managed")}</select>`)}<p class="meta">Captured for this private workspace. Changing project defaults does not move it.</p>${agent.status !== "stopped" ? '<p class="if-warning">Stop this workspace before moving its retained files and app data. Your physical machine stays on.</p>' : '<label class="check-option"><input type="checkbox" name="confirmed" required><span>Move retained files and app data<small>Preview services will restart on the destination. The current checkpoint is retained.</small></span></label>'}<button class="button" type="submit" ${agent.status !== "stopped" ? "disabled" : ""}>Move workspace</button></form>` : project ? `<form id="if-project-form" data-project="${project.id}">${field("Your default for new agents", `<select name="target">${ifOptions(ifDefault(project.id))}</select>`)}<p class="meta">Applies to your next agents in ${esc(project.name)}. Teammates choose their own targets; existing workspaces keep theirs.</p><button class="button" type="submit">Save execution default</button></form>` : '<p class="meta">Choose an execution default from project settings, or override it when starting an agent.</p>';
  openDialog("Infrastructure", `<div class="if-overview"><span>${esc(agent?.name || project?.name || stOrganization().name)}</span><span>${agent || project ? "Your execution settings" : "Organization installation"}</span></div><section class="if-section"><div class="if-section-heading"><div><h3>Where Veltic lives</h3><p>${deployment.mode === "managed" ? "Hosted Veltic service" : "Self-hosted installation"} · ${esc(deployment.location)}</p></div>${ifButton("Installation", "installation", "", "small")}</div><p class="meta">${deployment.mode === "managed" ? "Project records, Git and saved history use the hosted service. Connecting your own machine changes where code runs." : "Project records, Git, saved history and backups belong to your installation. Mobile access needs a reachable service."}</p></section><section class="if-section"><h3>Where your code runs</h3>${form}${current ? `<p class="if-provenance">${esc(current.name)} · ${IF_KINDS[current.kind]} · ${esc(current.location)}</p>` : ""}</section><section class="if-section"><div class="if-section-heading"><div><h3>Execution targets</h3><p>Capabilities and current connection state</p></div>${typeof cmChooser === "function" ? '<button type="button" class="button small" data-action="cm-connect">Add target</button>' : ifButton("Add target", "add", "", "small")}</div><div class="if-targets" aria-label="Execution targets">${ifTargets().map((t) => `<div class="if-target-row"><div><strong>${esc(t.name)}</strong><p>${IF_KINDS[t.kind]} · ${esc(t.location)}</p><small>${t.kind === "machine" ? "Private to you · host stays under your control" : t.kind === "cloud" ? "Your account pays the cloud provider" : "Compute and storage billed by Veltic"}</small></div><span class="if-state ${t.status}">${t.status === "online" ? "Online" : t.status === "revoked" ? "Revoked" : "Offline"}</span>${ifButton("Details", "target", `data-target="${t.id}" aria-label="Details for ${esc(t.name)}"`, "small ghost")}</div>`).join("")}</div></section>${ifDataLocations(current)}<details class="if-details"><summary>AI accounts and subscriptions are separate</summary><p>The execution target hosts files, app services and the coding tool. Choose the AI account and billing source separately. A connected machine does not provide an AI subscription.</p></details>${ifNotice()}`, '<button class="button primary" data-action="close">Done</button>');
}
function ifBack() { ifOpen(ui.ifContext?.project, ui.ifContext?.agent); }
function ifInstallation() {
  const deployment = ifState().deployment, owner = stOrganization().owner === state.viewer;
  openDialog("Veltic installation", `<p class="if-intro">Choose who operates the Veltic service. Workspace execution targets are configured separately.</p><form id="if-installation-form"><fieldset ${owner ? "" : "disabled"}>${field("Service location", `<select name="mode"><option value="managed" ${deployment.mode === "managed" ? "selected" : ""}>Hosted by Veltic</option><option value="selfhost" ${deployment.mode === "selfhost" ? "selected" : ""}>Self-hosted Veltic</option></select>`)}${field("Installation label", `<input name="location" value="${esc(deployment.mode === "selfhost" ? deployment.location : "My Veltic server")}" required maxlength="70">`)}<div class="if-installation-notes"><h3>Self-hosted responsibilities</h3><ul><li>Web service, identity and encrypted secrets</li><li>Postgres, authoritative Git and private workspace storage</li><li>Separate backups for code and application data</li><li>Updates, HTTPS, previews and phone access</li></ul><p class="meta">Your host administrator controls the installation. Attaching a runner to Veltic Cloud alone does not move these services.</p></div><label class="check-option"><input type="checkbox" name="prepared" ${deployment.prepared ? "checked" : ""}><span>Use the prepared self-hosted demo<small>Simulates a verified installation and data restore. No real deployment or migration occurs.</small></span></label></fieldset></form>${owner ? "" : '<p class="if-warning">The organization owner manages the installation.</p>'}${ifNotice()}`, `${ifButton("Back", "back")} ${owner ? '<button class="button primary" form="if-installation-form" type="submit">Apply installation choice</button>' : ""}`);
}
function ifAdd() {
  ui.ifEnrollment = null;
  openDialog("Add execution target", `<p class="if-intro">Keep the hosted workspace experience while choosing where code runs.</p><form id="if-enroll-form">${field("Target type", '<select name="kind"><option value="machine">Connect your machine</option><option value="cloud">Use your cloud account</option></select>')}${field("Target name", '<input name="name" placeholder="e.g. Home development server" required maxlength="60">')}${field("Location", '<input name="location" placeholder="e.g. Home lab or AWS eu-central-1" required maxlength="80">')}<p class="meta">The target is private to you. Only isolated workspace containers are managed; Veltic never powers off the host.</p></form>${ifNotice()}`, `${ifButton("Back", "back")}<button class="button primary" form="if-enroll-form" type="submit">Prepare connection</button>`);
}
function ifEnrollment() {
  const pending = ui.ifEnrollment;
  if (!pending || pending.owner !== state.viewer) return ifAdd();
  const expired = pending.expiresAt <= Date.now();
  openDialog("Connect execution target", `<div class="if-overview"><strong>${esc(pending.name)}</strong><span>${IF_KINDS[pending.kind]}</span></div><ol class="if-connection-steps"><li><strong>Approve the target</strong><p>${pending.kind === "cloud" ? "The real flow would authorize a scoped cloud provisioner in your account. Cloud credentials stay with that provisioner." : "The real flow would pair the Veltic runner on your machine through an outbound connection."}</p></li><li><strong>Pair this one-time session</strong><p>Demo pairing ID <code>${esc(pending.code)}</code></p><p>${expired ? "Pairing expired. Prepare a new session." : "Expires in 5 minutes; works for this demo identity only. This is not an installation command or credential."}</p></li><li><strong>Check capabilities</strong><p>Container isolation, web/API ports, retained data and workspace lifecycle. Native builds are not connected.</p></li></ol>${pending.checked ? '<p class="if-success" role="status">Demo checks passed. Ready to add this target.</p>' : ""}${ifNotice()}`, `${ifButton("Cancel", "back")}${expired ? ifButton("Prepare new session", "renew", "", "primary") : pending.checked ? ifButton("Add connected target", "finish", "", "primary") : `${ifButton("Simulate expiry", "expire", "", "small ghost")}${ifButton("Simulate successful pairing", "pair", "", "primary")}`}`);
}
function ifTargetDialog(id) {
  const target = ifTarget(id);
  if (!target) return notify("This target is not available to you.");
  const agents = ownAgents().filter((a) => (a.infrastructureTarget || "managed") === id);
  openDialog("Execution target", `<div class="if-overview"><strong>${esc(target.name)}</strong><span class="if-state ${target.status}">${target.status === "online" ? "Online" : target.status === "revoked" ? "Revoked" : "Offline"}</span></div><p class="if-intro">${IF_KINDS[target.kind]} · ${esc(target.location)}</p><dl class="if-facts"><div><dt>Access</dt><dd>${target.owner ? "Only you" : "Organization members"}</dd></div><div><dt>Infrastructure billing</dt><dd>${target.kind === "managed" ? "Veltic compute and storage" : "Your cloud bill or existing machine"}</dd></div><div><dt>Connection</dt><dd>${target.status === "online" ? "Demo heartbeat received now" : target.status === "revoked" ? "Pairing revoked; enrollment required" : "Unreachable; execution state is unconfirmed"}</dd></div></dl>${typeof hsTargetSection === "function" ? hsTargetSection(target) : ""}<h3>Capabilities</h3><ul class="if-capabilities">${target.capabilities.map((c) => `<li>${ico("check", 13)}${esc(c)}</li>`).join("")}</ul><p class="meta">Native device builds are not connected. No host shutdown or deletion permission.</p><div class="if-section"><h3>Your workspaces here</h3>${agents.length ? agents.map((a) => `<a class="if-agent-link" href="${agentHref(a)}">${esc(a.name)}<span>${esc(a.infrastructureBlocked ? "Connection needed" : a.status)}</span></a>`).join("") : '<p class="meta">No workspaces assigned. Select this target when starting an agent.</p>'}</div>${target.kind !== "managed" ? `<details class="if-details" open><summary>Explore connection recovery</summary><p>Connection loss never confirms that the host has stopped. Reconnect and restart the workspace explicitly. Local files and app data remain in the demo.</p><div class="if-actions">${target.status === "online" ? ifButton("Simulate connection loss", "offline", `data-target="${id}"`) : target.status === "offline" ? ifButton("Reconnect target", "reconnect", `data-target="${id}"`, "primary") : ifButton("Pair target again", "repair", `data-target="${id}"`)}${target.status !== "revoked" ? ifButton("Revoke connection…", "revoke", `data-target="${id}"`, "danger") : ""}</div></details>` : '<p class="meta">Managed execution provides scoped workspace lifecycle. Provider selection remains an implementation evaluation.</p>'}${ifNotice()}`, ifButton("Back", "back"));
}
function ifBlockAgent(agent) {
  if (!agent.infrastructureBlocked) agent.infrastructureBlocked = { previousStatus: agent.status };
  agent.status = "failed";
  agent.progress = "Execution target unavailable. Reconnect to confirm workspace state.";
  for (const terminal of agent.terminals) if (!terminal.nativeTarget) terminal.status = "offline";
  state.operations = state.operations.filter((op) => op.id !== agent.id);
}
function ifChangeStatus(target, status) {
  target.status = status;
  for (const agent of ownAgents().filter((a) => a.infrastructureTarget === target.id)) {
    if (status !== "online") {
      ifBlockAgent(agent);
      event(agent, `${target.name} ${status === "revoked" ? "connection revoked" : "is unreachable"}. Live execution and app availability cannot be confirmed. No host shutdown was requested.`, "system");
    } else if (agent.infrastructureBlocked) {
      agent.status = "stopped"; agent.progress = "Target reconnected. Start workspace to restore services.";
      for (const terminal of agent.terminals) if (!terminal.nativeTarget) terminal.status = "stopped";
      delete agent.infrastructureBlocked;
      event(agent, "Demo target reconnected and workspace state reconciled. Retained files and app data are ready for an explicit workspace restart.", "system");
    }
  }
  save(); rerender(); ifTargetDialog(target.id);
}
function ifNewAgentForm(form) {
  form.querySelector(".if-new-target")?.remove();
  form.querySelector(".cm-run-picker")?.remove();
  const selected = ifDefault(form.elements.project.value), target = ifTarget(selected);
  const slot = form.querySelector(".na-where");
  if (typeof cmRunPicker === "function") return slot?.insertAdjacentHTML("beforeend", cmRunPicker(form, selected));
  slot?.insertAdjacentHTML("beforeend", `<div class="if-new-target">${field("Execution target", `<select name="executionTarget">${ifOptions(selected)}</select>`)}<p class="meta">Your project default · ${esc(target?.name || "Target unavailable")}. AI billing is selected separately.</p></div>`);
}
function ifDialog(title) {
  dialog.classList.toggle("if-dialog", ["Infrastructure", "Veltic installation", "Execution target", "Add execution target", "Connect execution target", "Revoke execution connection"].includes(title));
  const activeAgent = currentAgent(), target = ifAgentTarget(activeAgent);
  if (title === "Workspace" && target && target.kind !== "managed") {
    const action = dialog.querySelector('[data-action="stop-workspace"], [data-action="start-workspace"]');
    const description = action?.closest(".lifecycle-row")?.querySelector("p");
    if (description) description.textContent = activeAgent.status === "stopped" ? "Restores this workspace’s containers, agent and app services. Its files and app data are retained on your target; the host is already under your control." : "Stops this workspace’s agent and app containers. Files and app data stay on your target. The physical host stays on and external cloud or storage charges can continue.";
    dialog.querySelector(".dialog-body")?.insertAdjacentHTML("beforeend", '<p class="meta">Workspace lifecycle never powers off or deletes your host. Veltic cannot measure your external infrastructure bill.</p>');
  }
  const form = dialog.querySelector("#st-form");
  if (form && !form.querySelector(".if-settings-link")) {
    const { scope, id, section } = form.dataset;
    if (scope === "organization" && section === "general" || scope === "project" && ["general", "defaults"].includes(section) || scope === "agent" && ["general", "runtime"].includes(section)) {
      const agent = scope === "agent" ? ownAgents().find((a) => a.id === id) : null;
      const target = agent ? ifAgentTarget(agent) : scope === "project" ? ifTarget(ifDefault(id)) : null;
      form.insertAdjacentHTML("afterend", `<div class="if-settings-link">${stRow("Infrastructure", target ? `${esc(target.name)} · ${esc(target.kind === "managed" ? target.location : IF_KINDS[target.kind])}` : "Hosted service, self-hosted installation and execution targets.", ifButton("Manage infrastructure", "open", `${scope === "project" ? `data-project="${id}"` : agent ? `data-agent="${id}"` : ""}`, "small"))}</div>`);
    }
  }
  const newForm = dialog.querySelector("#new-agent-form");
  if (newForm) ifNewAgentForm(newForm);
}
function ifRender() {
  const agent = currentAgent();
  if (!agent) return;
  const target = ifAgentTarget(agent);
  // The companion shows its own "Execution target unavailable" section instead of a banner.
  if (route === "companion") return;
  if (!ifAgentReady(agent)) {
    const banner = `<div class="if-runner-warning" role="status"><span>${esc(target?.name || "Execution target")} is ${target?.status === "revoked" ? "revoked" : "unreachable"}. Live work and app availability are unconfirmed.</span>${ifButton("Manage target", "open", `data-agent="${agent.id}"`, "small")}</div>`;
    document.querySelector(".workspace-top")?.insertAdjacentHTML("afterend", banner);
    const preview = document.querySelector(".preview-empty");
    if (preview) preview.innerHTML = `${ico("alert", 26)}<h2>Execution target unavailable</h2><p>Reconnect the target to confirm whether the app is running.</p>${ifButton("Manage target", "open", `data-agent="${agent.id}"`)}`;
    const lifecycle = document.querySelector('.workspace-top [data-action="pause"]');
    if (lifecycle) lifecycle.outerHTML = ifButton("Reconnect target", "open", `data-agent="${agent.id}"`, "small");
  }
  document.querySelector(".workspace-footer")?.insertAdjacentHTML("beforeend", `<button class="if-location-button" data-action="if-open" data-agent="${agent.id}">${ico("layers", 12)} ${esc(target?.name || "Target unavailable")}${target?.status === "online" ? "" : " · Connection needed"}</button>`);
}
function ifInit() {
  ifState();
  for (const agent of state.agents) agent.infrastructureTarget ||= "managed";
  document.addEventListener("change", (e) => { if (e.target.id === "agent-project") ifNewAgentForm(e.target.form); });
  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-action]");
    if (!el || !ifBlockedAction(el.dataset.action)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    notify("Reconnect the execution target before continuing. No command was sent.");
  }, true);
  document.addEventListener("submit", (e) => {
    if (!["message-form", "cp-message-form", "cp-stop-form"].includes(e.target.id) || !currentAgent() || ifAgentReady(currentAgent())) return;
    e.preventDefault(); e.stopImmediatePropagation();
    notify(e.target.id === "cp-stop-form" ? "The target is unreachable. No stop command was confirmed." : "Your message is still a draft. Reconnect the execution target before sending.");
  }, true);
}
function ifBlockedAction(action) {
  return currentAgent() && !ifAgentReady(currentAgent()) && ["start-workspace", "stop-workspace", "pause", "answer", "wf-run-queued", "wf-build", "wf-retry", "wf-recover", "wf-crash", "terminal-start", "cp-start", "cp-answer", "cp-pause", "cp-stop", "cp-run-queued", "cp-recover", "start-process", "process", "start-web"].includes(action);
}
function ifAction(el) {
  const { action, target: targetId } = el.dataset;
  if (ifBlockedAction(action)) { notify("Reconnect the execution target before continuing. No command was sent."); return true; }
  if (!action.startsWith("if-")) return false;
  if (action === "if-open") ifOpen(el.dataset.project, el.dataset.agent);
  if (action === "if-back") ifBack();
  if (action === "if-installation") ifInstallation();
  if (action === "if-add") ifAdd();
  if (action === "if-target") ifTargetDialog(targetId);
  if (["if-pair", "if-finish", "if-expire", "if-renew"].includes(action)) {
    const pending = ui.ifEnrollment;
    if (!pending || pending.owner !== state.viewer) return true;
    if (action === "if-expire") pending.expiresAt = 0;
    if (action === "if-renew") { pending.expiresAt = Date.now() + 300000; pending.code = uid("demo"); pending.checked = false; }
    if (action === "if-pair" && pending.expiresAt > Date.now()) pending.checked = true;
    if (action === "if-finish" && pending.checked && pending.expiresAt > Date.now()) {
      const existing = ifTarget(pending.repair);
      if (existing) { ui.ifEnrollment = null; ifChangeStatus(existing, "online"); return true; }
      ifState().targets.push({ id: uid("runner"), name: pending.name, kind: pending.kind, owner: state.viewer, location: pending.location, status: "online", capabilities: ["Isolated containers", "Web + API", "Retained local data", "Workspace start / stop"] });
      ui.ifEnrollment = null; save(); ifBack(); notify("Demo execution target connected."); return true;
    }
    ifEnrollment();
  }
  const target = ifTarget(targetId);
  if (target && target.owner === state.viewer) {
    if (action === "if-offline") ifChangeStatus(target, "offline");
    if (action === "if-reconnect" && target.status === "offline") ifChangeStatus(target, "online");
    if (action === "if-repair" && target.status === "revoked") { ui.ifEnrollment = { ...target, repair: target.id, code: uid("demo"), expiresAt: Date.now() + 300000, checked: false }; ifEnrollment(); }
    if (action === "if-revoke") openDialog("Revoke execution connection", `<p>Disconnect <strong>${esc(target.name)}</strong> from Veltic. New commands and previews will be unavailable until you pair it again.</p><p class="if-warning">This does not stop or delete the machine, its files or app data. Work already running there may continue.</p>${ifNotice()}`, `${ifButton("Keep connection", "target", `data-target="${target.id}"`)}${ifButton("Revoke connection", "confirm-revoke", `data-target="${target.id}"`, "danger")}`);
    if (action === "if-confirm-revoke") ifChangeStatus(target, "revoked");
  }
  return true;
}
function ifSubmit(form, data) {
  if (form.id === "new-agent-form") {
    if (ifTarget(String(data.get("executionTarget") || ifDefault(String(data.get("project")))))?.status !== "online") { notify("Choose an online execution target before starting an agent."); return true; }
    return false;
  }
  if (["message-form", "cp-message-form"].includes(form.id) && currentAgent() && !ifAgentReady(currentAgent())) { notify("Your message is still a draft. Reconnect the execution target before sending."); return true; }
  if (form.id === "cp-stop-form" && currentAgent() && !ifAgentReady(currentAgent())) { notify("The target is unreachable. No stop command was confirmed."); return true; }
  if (!form.id.startsWith("if-")) return false;
  const value = (name) => String(data.get(name) || "").trim();
  if (form.id === "if-enroll-form") {
    if (!["machine", "cloud"].includes(value("kind")) || !value("name") || !value("location")) return true;
    ui.ifEnrollment = { kind: value("kind"), name: value("name"), location: value("location"), owner: state.viewer, code: uid("demo"), expiresAt: Date.now() + 300000, checked: false }; ifEnrollment();
  }
  if (form.id === "if-project-form" && canAccessProject(form.dataset.project) && ifTarget(value("target"))) {
    ifState().projectDefaults[`${state.viewer}:${form.dataset.project}`] = value("target"); save(); ifBack(); notify("Your execution default is saved. Existing workspaces stay where they are.");
  }
  if (form.id === "if-agent-form") {
    const agent = ownAgents().find((a) => a.id === form.dataset.agent), target = ifTarget(value("target"));
    if (!agent || agent.status !== "stopped" || !data.has("confirmed")) return true;
    if (target?.status !== "online") { notify("The destination must be online before moving the workspace."); return true; }
    if (target.id !== agent.infrastructureTarget) {
      wfCheckpoint(agent, "Before moving execution target"); agent.infrastructureTarget = target.id;
      delete agent.infrastructureBlocked;
      event(agent, `Retained workspace moved to ${target.name} in this demo. Working code and app data are preserved; start the workspace to restore services.`, "system");
    }
    save(); rerender(); ifBack(); notify("Workspace location saved. Start it when ready.");
  }
  if (form.id === "if-installation-form" && stOrganization().owner === state.viewer) {
    if (!["managed", "selfhost"].includes(value("mode"))) return true;
    if (value("mode") === "selfhost" && !data.has("prepared")) { notify("Select the prepared installation demo before switching to self-hosted."); return true; }
    ifState().deployment = { mode: value("mode"), location: value("mode") === "managed" ? "Veltic Cloud" : value("location"), prepared: data.has("prepared") };
    save(); ifBack(); notify("Installation choice updated in this browser demo.");
  }
  return true;
}
function ifTick() {
  let changed = false;
  for (const agent of ownAgents()) if (!ifAgentReady(agent) && (agent.status !== "failed" || !agent.infrastructureBlocked)) { ifBlockAgent(agent); changed = true; }
  if (changed) { save(); rerender(); }
}
(window.MVP_FEATURES ||= []).unshift({ init: ifInit, render: ifRender, dialog: ifDialog, action: ifAction, submit: ifSubmit, tick: ifTick, agentCreated: ifCapture });
