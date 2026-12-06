/* Repository setup, ongoing hosting costs and scoped connections. Local fixtures only. */
const ENV_PROFILES = {
  imported: { name: "Existing full-stack app", stack: "React · Fastify · Postgres", web: "pnpm dev", api: "pnpm api", needsSecret: true, needsDatabase: true, brokenBuild: true },
  starter: { name: "React + API starter", stack: "React · Fastify · Postgres", web: "pnpm dev", api: "pnpm api", needsSecret: false, needsDatabase: true, brokenBuild: false },
  static: { name: "Frontend only", stack: "React · TypeScript", web: "pnpm dev", api: "", needsSecret: false, needsDatabase: false, brokenBuild: false },
};
function envInitialize() {
  state.environments ||= {};
  state.environmentPolicies ||= {};
  state.integrationConnections ||= {};
  for (const agent of state.agents)
    for (const terminal of agent.terminals)
      if (!terminal.service && [3000, 4000].includes(terminal.port)) terminal.service = terminal.port === 3000 ? "web" : "api";
}
function envRepo(id) {
  return state.repositories.find((r) => r.id === id && canAccessProject(r.project));
}
function envConfiguration(repoId) {
  envInitialize();
  const key = `${state.viewer}:${repoId}`;
  return state.environments[key] ||= { profile: "imported", stage: "detected", secret: false, database: false, buildFixed: false, web: "pnpm dev", api: "pnpm api", enabled: false };
}
function envButton(label, action, attrs = "", style = "") {
  return `<button type="button" class="button ${style}" data-action="env-${action}" ${attrs}>${label}</button>`;
}
function envRender() {
  envInitialize();
  const project = currentProject();
  const settingsTarget = document.querySelector(".project-title > .actions");
  if (project && settingsTarget && !settingsTarget.querySelector('[data-action="env-settings"]'))
    settingsTarget.insertAdjacentHTML("afterbegin", envButton(ico("settings", 14), "settings", `data-project="${project.id}" aria-label="Project settings" title="Project settings"`, "ghost"));
  if (route === "index") {
    const summary = envTotals();
    document.querySelector(".page-heading")?.insertAdjacentHTML("afterend", `<div class="env-account-line"><span>Your usage <strong>${money(summary.total)}</strong><span class="env-account-detail muted">Veltic compute ${money(summary.hourly)}/hr · retained storage ${money(summary.storage)}/month${summary.external ? " · external infrastructure billed separately" : ""}</span></span>${envButton("Account usage", "account", "", "ghost small")}</div>`);
  }
  const repo = currentRepo();
  if (route === "repository" && repo) {
    document.querySelector(".repository-header .actions")?.insertAdjacentHTML("afterbegin", envButton("Configure app", "setup", `data-repo="${repo.id}"`, "ghost"));
    document.querySelector(".repository-toolbar")?.insertAdjacentHTML("beforeend", envButton("Export code", "export", `data-repo="${repo.id}"`, "small ghost"));
    const config = state.environments[`${state.viewer}:${repo.id}`];
    if (config?.enabled && config.stage !== "ready")
      document.querySelector(".repository-toolbar")?.insertAdjacentHTML("afterend", `<div class="env-setup-banner"><span>${ico("alert", 14)} App setup needs attention</span>${envButton("Continue setup", "setup", `data-repo="${repo.id}"`, "small")}</div>`);
    if (params.get("setup") === "1" && !ui.envSetupOpened) {
      ui.envSetupOpened = true;
      queueMicrotask(() => envSetupDialog(repo.id));
    }
  }
}
function envProjectSettings(projectId = currentProject()?.id) {
  const project = projects().find((p) => p.id === projectId);
  if (!project) return;
  openDialog("Project settings", `<p>${esc(project.name)} · configuration and connections</p><div class="lifecycle-list">
    <div class="lifecycle-row"><div><strong>App setup</strong><p>Services, startup commands and sample configuration.</p></div>${envButton("Configure app", "pick-repo", `data-project="${project.id}"`)}</div>
    <div class="lifecycle-row"><div><strong>Project instructions</strong><p>Shared conventions and the context agents receive.</p></div><button class="button" data-action="wf-project-context" data-project="${project.id}">Edit instructions</button></div>
    <div class="lifecycle-row"><div><strong>Connections</strong><p>Bring in an issue or reference project documentation.</p></div>${envButton("Manage connections", "integrations", `data-project="${project.id}"`)}</div>
    <div class="lifecycle-row"><div><strong>Published code</strong><p>Download a repository at its current published revision.</p></div>${envButton("Export code", "export", `data-project="${project.id}"`)}</div>
  </div>`, '<button class="button primary" data-action="close">Done</button>');
}
function envChooseRepo(projectId) {
  const repos = projectRepos(projectId).filter((r) => canAccessProject(r.project));
  openDialog("Choose an app repository", `<div class="env-choice-list">${repos.map((r) => envButton(`<span>${esc(r.name)}<small>${esc(r.stack)}</small></span>${ico("arrowR", 14)}`, "setup", `data-repo="${r.id}"`)).join("") || '<p>No repositories yet. Create a starter to try the setup flow.</p>'}</div>`, envButton("Create starter", "starter", `data-project="${projectId}"`));
}
function envCreateStarter(projectId = currentProject()?.id || projects()[0]?.id) {
  if (!canAccessProject(projectId)) return;
  openDialog("Create a starter app", `<p>A small supported project with sample source and a guided app setup.</p><form id="env-starter-form" data-project="${projectId}">${field("Repository name", '<input name="name" value="my-starter" required pattern="[a-zA-Z0-9_.-]+" maxlength="60">')}${field("Starter", `<select name="profile"><option value="starter">React + API + Postgres</option><option value="static">React frontend only</option></select>`)}<p class="meta">Local demo files. No package install or cloud service is created.</p></form>`, '<button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="env-starter-form">Create starter</button>');
}
function envSetupDialog(repoId) {
  const repo = envRepo(repoId);
  if (!repo) return;
  const config = envConfiguration(repo.id);
  const profile = ENV_PROFILES[config.profile];
  const ready = config.stage === "ready";
  const preparing = config.stage === "checking";
  const existing = ownAgents(repo.project).find((a) => a.repos.includes(repo.id));
  const services = `<div class="env-service-list"><div><span>${ico("globe", 14)}Frontend</span><code>${esc(config.web)} · :3000</code></div>${config.api ? `<div><span>${ico("terminal", 14)}API</span><code>${esc(config.api)} · :4000</code></div><div><span>${ico("database", 14)}Postgres</span><span>Private app data</span></div>` : ""}</div>`;
  const secretReady = !profile.needsSecret || config.secret;
  const dbReady = !profile.needsDatabase || config.database;
  const checks = config.enabled ? `<ol class="env-steps" aria-label="Setup checks">
    <li><span>${ico("checkCircle", 15)}Dependencies detected</span><small>${esc(profile.stack)}</small></li>
    <li class="${secretReady ? "" : "env-attention"}"><span>${ico(secretReady ? "checkCircle" : "alert", 15)}${secretReady ? "Configuration ready" : "Missing MAIL_API_KEY"}</span>${secretReady ? '<small>Sample configuration only</small>' : `<small>Mail delivery uses a demo value. No real credentials are needed.</small>${envButton("Use sample value", "sample-secret", `data-repo="${repo.id}"`, "small")}`}</li>
    ${profile.needsDatabase ? `<li class="${dbReady ? "" : "env-attention"}"><span>${ico(dbReady ? "checkCircle" : "database", 15)}${dbReady ? "Database prepared" : "Database needs setup"}</span><small>${dbReady ? "3 sample records · durable app data" : "Create tables and seed sample records in this private demo."}</small>${dbReady ? "" : envButton("Prepare demo database", "database", `data-repo="${repo.id}"`, "small")}</li>` : ""}
    <li class="${config.stage === "failed" ? "env-attention" : ""}"><span>${ico(ready ? "checkCircle" : config.stage === "failed" ? "alert" : "clock", 15)}${ready ? "Build passed · app services ready" : preparing ? "Checking build and services…" : config.stage === "failed" ? "Build failed" : "Build and start services"}</span>${config.stage === "failed" ? `<pre class="env-log">${esc(config.error || 'ERR_PNPM_NO_SCRIPT: Missing script "build"\nExpected: pnpm build')}</pre>${envButton("Add demo build script", "repair", `data-repo="${repo.id}"`, "small")}` : `<small>${ready ? "Open the app in your private workspace." : config.buildFixed ? "Build script repaired. Retry to verify." : "Runs after configuration and database are ready."}</small>`}</li>
  </ol>` : '<p class="meta">Inspect a setup example to explore configuration and recovery. Existing workspaces stay as they are until you run setup.</p>';
  openDialog("Configure app", `<div class="env-dialog-context"><strong>${esc(repo.name)}</strong>${statePill(ready ? "running" : config.enabled ? "waiting" : "detected", ready ? "Ready" : config.enabled ? "Setup in progress" : "Detected")}</div>
    ${config.enabled ? '<details class="env-details"><summary>Try another setup example</summary>' : ""}<form id="env-profile-form" data-repo="${repo.id}">${field("Setup example", `<select name="profile">${Object.entries(ENV_PROFILES).map(([id, p]) => `<option value="${id}" ${id === config.profile ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>`)}<button class="button small" type="submit">Inspect setup</button></form>${config.enabled ? "</details>" : ""}${services}
    <details class="env-details"><summary>Startup commands</summary><form id="env-command-form" data-repo="${repo.id}">${field("Frontend command", `<input name="web" value="${esc(config.web)}" required maxlength="140">`)}${field("API command", `<input name="api" value="${esc(config.api)}" maxlength="140" placeholder="Leave empty for a frontend-only app">`)}<p class="meta">Commands are saved as demo configuration; nothing executes on your machine.</p><button class="button small" type="submit">Save commands</button></form></details>
    ${checks}<p class="meta env-demo-note">Local setup simulation. Secrets, database and build checks are sample values.</p>`,
    `<button class="button" data-action="close">Close</button>${ready ? existing ? `<a class="button primary" href="${agentHref(existing)}">Open app workspace</a>` : envButton("Start app workspace", "start", `data-repo="${repo.id}"`, "primary") : envButton(preparing ? "Checking…" : config.enabled ? "Retry setup" : "Run setup checks", "check", `data-repo="${repo.id}" ${preparing ? "disabled" : ""}`, "primary")}`);
}
function envSetProfile(repoId, profileId) {
  if (!ENV_PROFILES[profileId]) return;
  const profile = ENV_PROFILES[profileId];
  Object.assign(envConfiguration(repoId), { profile: profileId, stage: "configured", enabled: true, secret: !profile.needsSecret, database: !profile.needsDatabase, buildFixed: !profile.brokenBuild, web: profile.web, api: profile.api, error: null, due: null });
}
function envAppTerminals(agent, repoId, config) {
  const services = [{ service: "web", name: "Web", port: 3000, command: config.web }, ...(config.api ? [{ service: "api", name: "API", port: 4000, command: config.api }] : [])];
  for (const service of services) {
    let terminal = agent.terminals.find((t) => t.repo === repoId && t.service === service.service)
      || (service.service === "api" ? agent.terminals.find((t) => t.service === "api") : null);
    if (!terminal) {
      terminal = { id: `env-${service.service}-${repoId}`, repo: repoId, status: "stopped", lines: ["Waiting for app setup."], ...service };
      while (agent.terminals.some((t) => t.port === terminal.port)) terminal.port++;
      agent.terminals.push(terminal);
    }
    terminal.command = service.command;
  }
}
function envRepairBuild(agent, repoId) {
  const files = agent.files[repoId];
  if (!files) return;
  try {
    const manifest = JSON.parse(files["package.json"] || "{}");
    manifest.scripts = { ...manifest.scripts, build: "vite build" };
    files["package.json"] = JSON.stringify(manifest, null, 2) + "\n";
  } catch {
    event(agent, "The sample package manifest could not be parsed. Inspect package.json before sharing changes.", "system");
  }
}
function envRunSetup(repoId) {
  const repo = envRepo(repoId);
  if (!repo) return;
  const config = envConfiguration(repoId);
  config.enabled = true;
  config.enforce = true;
  const profile = ENV_PROFILES[config.profile];
  if ((profile.needsSecret && !config.secret) || (profile.needsDatabase && !config.database)) {
    config.stage = "configured";
    save();
    envSetupDialog(repoId);
    notify("Complete the missing setup steps, then retry.");
    return;
  }
  config.stage = "checking";
  config.due = Date.now() + 900;
  save();
  envSetupDialog(repoId);
}
function envTick() {
  envInitialize();
  let changed = false;
  for (const agent of ownAgents()) {
    if (["stopped", "starting"].includes(agent.status) || typeof ifAgentReady === "function" && !ifAgentReady(agent)) continue;
    for (const terminal of agent.terminals.filter((t) => t.service)) {
      const config = state.environments[`${state.viewer}:${terminal.repo}`];
      if (config?.enforce && config.stage !== "ready" && terminal.status === "running") {
        terminal.status = "failed";
        terminal.lines.push("App setup needs attention. Open Workspace → Environment → Configure app.");
        changed = true;
      }
    }
  }
  for (const [key, config] of Object.entries(state.environments)) {
    if (!key.startsWith(`${state.viewer}:`) || config.stage !== "checking" || config.due > Date.now()) continue;
    const repoId = key.slice(state.viewer.length + 1);
    if (!envRepo(repoId)) continue;
    config.stage = config.buildFixed ? "ready" : "failed";
    config.due = null;
    if (!config.web.trim().startsWith("pnpm ") || (config.api && !config.api.startsWith("pnpm "))) {
      config.stage = "failed";
      config.error = "Command not recognized by this demo. Try pnpm dev for the frontend and pnpm api for the API.";
    } else config.error = null;
    if (config.stage === "ready") {
      for (const agent of ownAgents().filter((a) => a.repos.includes(repoId) && a.status !== "stopped" && (typeof ifAgentReady !== "function" || ifAgentReady(a)))) {
        envAppTerminals(agent, repoId, config);
        for (const terminal of agent.terminals.filter((t) => t.repo === repoId && t.service)) {
          terminal.status = "running";
          terminal.lines.push(`✓ App setup passed. ${terminal.name} ready on port ${terminal.port}.`);
        }
        if (config.database) agent.appData ||= { records: [{ id: "sample-1", name: "Demo customer" }, { id: "sample-2", name: "Sample event" }, { id: "sample-3", name: "Demo report" }], filters: {} };
        event(agent, "App setup passed. Configured services are running with sample app data.", "system");
      }
    }
    changed = true;
    if (dialog.open && dialog.querySelector(`#env-profile-form[data-repo="${CSS.escape(repoId)}"]`)) envSetupDialog(repoId);
  }
  if (changed) { save(); rerender(); }
}
function envCost(agent) {
  const storageGB = agent.envStorageGB || 1.2;
  const target = typeof ifAgentTarget === "function" ? ifAgentTarget(agent) : null;
  const external = target ? target.kind !== "managed" : !!agent.infrastructureTarget && agent.infrastructureTarget !== "managed";
  const hourly = external || agent.status === "stopped" ? 0 : 0.04 + agent.terminals.filter((t) => t.service && t.status === "running").length * 0.02;
  return { hourly, storageGB, storage: external ? 0 : storageGB * 0.15, daily: hourly * 24, external, source: target?.name || (external ? "External target unavailable" : "Veltic managed"), externalCompute: external ? null : 0, externalStorage: external ? null : 0 };
}
function envTotals() {
  const pinned = (state.previewShares || []).filter((share) => share.owner === state.viewer && share.mode === "pinned" && share.active && share.expiresAt > Date.now()).length;
  return ownAgents().reduce((totals, agent) => {
    const cost = envCost(agent);
    totals.total += usageOf(agent).total;
    totals.hourly += cost.hourly;
    totals.storage += cost.storage;
    totals.external += Number(cost.external);
    return totals;
  }, { total: 0, hourly: pinned * 0.02, storage: 0, pinned, external: 0 });
}
function envAccountDialog() {
  const totals = envTotals();
  const selfHosted = state.infrastructure?.deployment.mode === "selfhost";
  openDialog("Account usage", `<p>Your usage across ${projects().length} projects. Private workspace details are visible only to you.</p><div class="usage-rows"><div class="usage-row"><span>Recorded model + compute usage</span><strong>${money(totals.total)}</strong></div><div class="usage-row"><span>Current Veltic compute estimate</span><strong>${money(totals.hourly)}/hour</strong></div><div class="usage-row"><span>Veltic compute over 24 hours</span><strong>${money(totals.hourly * 24)}</strong></div><div class="usage-row"><span>Retained storage estimate · Veltic</span><strong>${money(totals.storage)}/month</strong></div>${totals.external ? `<div class="usage-row"><span>External infrastructure · ${totals.external} ${totals.external === 1 ? "workspace" : "workspaces"}</span><span>Not measured here</span></div>` : ""}</div><p class="meta">${selfHosted ? "Self-hosted service, Git/history storage and backups are paid through your own infrastructure. Their costs are not measured here. Any Veltic-managed execution or tester hosting remains separately billable." : "Hosted project records, Git/history storage and backups are separate from workspace storage; these service costs are not itemized in this demo."}</p><div class="env-cost-list" role="list" aria-label="Your infrastructure estimates">${ownAgents().map((a) => { const c = envCost(a); return `<div class="env-cost-row" role="listitem"><div><a href="${agentHref(a)}">${esc(a.name)}</a><small>${esc(state.projects.find((p) => p.id === a.project)?.name)} · ${esc(c.source)}</small><small>${c.storageGB} GB ${c.external ? "retained on your target; external compute/storage costs unknown" : "in Veltic workspace storage"}</small></div><span>${money(c.hourly)}/hr<small>Veltic</small></span>${envButton("Idle policy", "policy", `data-id="${a.id}"`, "small ghost")}</div>`; }).join("") || '<p>No private workspaces yet.</p>'}</div><p class="meta">Illustrative demo rates, not a pricing offer or bill. Moving a workspace does not rewrite recorded historical charges. No Veltic runner charge does not mean your machine or cloud account is free; provider bills and hardware costs remain separate.</p>`, '<button class="button primary" data-action="close">Done</button>');
}
function envPolicyDialog(agentId) {
  const agent = ownAgents().find((a) => a.id === agentId);
  if (!agent) return;
  const policy = state.environmentPolicies[agent.id] || "keep";
  const cost = envCost(agent);
  const activeLinks = (state.previewShares || []).filter((s) => s.agent === agent.id && s.mode !== "pinned" && s.active && s.expiresAt > Date.now()).length;
  openDialog("Environment and idle policy", `<div class="env-dialog-context"><strong>${esc(agent.name)}</strong>${statePill(agent.status)}</div><p class="meta">Execution target: ${esc(cost.source)}</p><div class="usage-rows"><div class="usage-row"><span>Veltic workspace compute</span><span>${money(cost.hourly)}/hour · ${money(cost.daily)}/24 hours</span></div><div class="usage-row"><span>Files and app data retained</span><span>${cost.storageGB} GB · ${cost.external ? "on your target" : money(cost.storage) + "/month"}</span></div>${cost.external ? '<div class="usage-row"><span>External compute and storage</span><span>Cost not measured here</span></div>' : ""}</div>${cost.external ? '<p class="meta">No Veltic compute or workspace-storage charge for this target. Your cloud bill, hardware and local storage costs remain your responsibility. Hosted Veltic services and kept tester versions are separate.</p>' : '<p class="meta">Managed execution and workspace-storage rates apply independently of where the Veltic service is installed.</p>'}<form id="env-policy-form" data-id="${agent.id}">${field("When this workspace is idle", `<select name="policy"><option value="keep" ${policy === "keep" ? "selected" : ""}>Keep app services running</option><option value="30" ${policy === "30" ? "selected" : ""}>Stop workspace after 30 minutes</option><option value="120" ${policy === "120" ? "selected" : ""}>Stop workspace after 2 hours</option></select>`)}<p class="meta">An agent that is working or starting prevents idle shutdown. Stopped workspace containers keep files and app data; live preview links become unavailable until restart.${cost.external ? " The host stays on; cloud resources can keep costing even after its workspace containers stop." : ""}</p><button class="button" type="submit">Save idle policy</button></form>${activeLinks ? `<div class="notice warn">${activeLinks} active app ${activeLinks === 1 ? "link follows" : "links follow"} this workspace. Stopping it takes those live apps offline.</div>` : ""}<div class="env-simulation"><p class="meta">Try the policy without waiting. The simulation uses the saved setting.</p>${envButton("Simulate idle timeout", "idle", `data-id="${agent.id}"`, "small")}${agent.status === "stopped" ? `<button class="button small" data-action="start-workspace" data-id="${agent.id}">Restart workspace</button>` : ""}<p role="status" id="env-idle-result">${esc(agent.envIdleResult || "")}</p></div>`, '<button class="button primary" data-action="close">Done</button>');
}
function envConnection(projectId) {
  envInitialize();
  return state.integrationConnections[`${state.viewer}:${projectId}`] ||= { status: "disconnected", repo: projectRepos(projectId)[0]?.id || "", scope: "issues" };
}
function envIntegrationsDialog(projectId) {
  if (!canAccessProject(projectId)) return;
  const connection = envConnection(projectId);
  const connected = connection.status === "connected";
  openDialog("Project connections", `<div class="env-dialog-context"><strong>Issue tracker + docs</strong>${statePill(connected ? "running" : "waiting", connected ? "Connected" : connection.status === "expired" ? "Access expired" : "Not connected")}</div><p>Connect your sample account to one repository. Access is scoped to reading issues and optional documentation.</p><form id="env-connect-form" data-project="${projectId}">${field("Repository scope", `<select name="repo" required>${projectRepos(projectId).map((r) => `<option value="${r.id}" ${r.id === connection.repo ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</select>`)}${field("Read access", `<select name="scope"><option value="issues" ${connection.scope === "issues" ? "selected" : ""}>Issues only</option><option value="issues-docs" ${connection.scope === "issues-docs" ? "selected" : ""}>Issues and documentation</option></select>`)}<button class="button ${connected ? "" : "primary"}" type="submit" ${projectRepos(projectId).length ? "" : "disabled"}>${connected ? "Update scope" : connection.status === "expired" ? "Reconnect demo account" : "Connect demo account"}</button></form>${connected ? `<div class="lifecycle-list"><div class="lifecycle-row"><div><strong>WEB-42 · Preserve the selected date range</strong><p>Import an issue as a shared project task.</p></div>${envButton("Import issue", "import-issue", `data-project="${projectId}"`)}</div><div class="lifecycle-row"><div><strong>Analytics integration guide</strong><p>${connection.scope === "issues-docs" ? "Read sample documentation and pass it to your agent." : "Add documentation to the scope to read this guide."}</p></div>${envButton("Read guide", "read-docs", `data-project="${projectId}" ${connection.scope === "issues-docs" ? "" : "disabled"}`)}</div></div><details class="env-details"><summary>Connection controls</summary><div class="actions">${envButton("Simulate expired access", "expire", `data-project="${projectId}"`, "small")}${envButton("Disconnect", "disconnect", `data-project="${projectId}"`, "small")}</div></details>` : connection.status === "expired" ? '<div class="notice warn">The connection needs your attention. Imported tasks and saved context remain available; new reads wait for reconnection.</div>' : ""}<p class="meta env-demo-note">Local integration demo. No login, token or external account is used. Connecting grants no access to another developer’s private workspace.</p>`, '<button class="button" data-action="close">Done</button>');
}
function envDocsDialog(projectId) {
  const connection = envConnection(projectId);
  if (!canAccessProject(projectId) || connection.status !== "connected" || connection.scope !== "issues-docs") return;
  const agents = ownAgents(projectId).filter((a) => a.repos.includes(connection.repo));
  openDialog("Analytics integration guide", `<p class="meta">Sample documentation · ${esc(connection.repo)} · revision docs-18</p><div class="env-guide"><h3>Keep filters in the URL</h3><p>Read the date range from the URL on initial load. Preserve the selected range when users navigate between the overview and export screens.</p><h3>Validate exports</h3><p>Request CSV data from the API using ISO dates. Show an empty state when the selected range contains no events.</p></div><form id="env-docs-form" data-project="${projectId}">${field("Send context to", `<select name="agent" required>${agents.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join("")}</select>`)}<p class="meta">A copy of this guide is added to the selected agent’s private conversation.</p></form>`, `<button class="button" data-action="env-integrations" data-project="${projectId}">Back</button><button class="button primary" type="submit" form="env-docs-form" ${agents.length ? "" : "disabled"}>Send guide to agent</button>`);
}
function envExportDialog(projectId, repoId) {
  if (!canAccessProject(projectId)) return;
  const repos = projectRepos(projectId);
  openDialog("Export published code", `<p>Download the published files as a .tar archive, with the repository revision and startup instructions.</p><form id="env-export-form" data-project="${projectId}">${field("Repository", `<select name="repo" required>${repos.map((r) => `<option value="${r.id}" ${r.id === repoId ? "selected" : ""}>${esc(r.name)} · ${esc(r.branch)} @ ${esc(r.sha)}</option>`).join("")}</select>`)}<p class="meta">The export contains published source only. Private working changes, conversations, secrets and app data stay in Veltic.</p></form><details class="env-details"><summary>Run or deploy elsewhere</summary><ol class="env-deploy-steps"><li>Extract the archive and install the project’s dependencies.</li><li>Set environment variables in your chosen hosting service.</li><li>Run the build and configure frontend/API startup commands.</li><li>Create or restore your app database separately.</li></ol><p class="meta">This demo downloads source files. It does not deploy an app or provide a production-ready template.</p></details>`, `<button class="button" data-action="close">Close</button><button class="button primary" type="submit" form="env-export-form" ${repos.length ? "" : "disabled"}>Download source archive</button>`);
}
function envTar(files) {
  const encoder = new TextEncoder();
  const chunks = [];
  for (const [name, content] of Object.entries(files)) {
    const bytes = encoder.encode(content);
    const header = new Uint8Array(512);
    const write = (offset, text, max) => header.set(encoder.encode(text).slice(0, max), offset);
    const slash = name.lastIndexOf("/");
    if (encoder.encode(name).length > 100 && slash > 0) { write(0, name.slice(slash + 1), 100); write(345, name.slice(0, slash), 155); }
    else write(0, name, 100);
    write(100, "0000644\0", 8); write(108, "0000000\0", 8); write(116, "0000000\0", 8);
    write(124, bytes.length.toString(8).padStart(11, "0") + "\0", 12);
    write(136, "00000000000\0", 12); write(148, "        ", 8); write(156, "0", 1);
    write(257, "ustar\0", 6); write(263, "00", 2);
    write(148, header.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, "0") + "\0 ", 8);
    chunks.push(header, bytes, new Uint8Array((512 - bytes.length % 512) % 512));
  }
  chunks.push(new Uint8Array(1024));
  return new Blob(chunks, { type: "application/x-tar" });
}
function envStarterFiles(name, profile) {
  return {
    "README.md": `# ${name}\n\nLocal Veltic starter fixture.\nStart frontend: pnpm dev\n${profile === "starter" ? "Start API: pnpm api\nPrepare database: pnpm db:seed\n" : ""}This is illustrative source, not an installed production application.\n`,
    "package.json": JSON.stringify({ name, private: true, scripts: { dev: "vite --host 0.0.0.0", build: "vite build", ...(profile === "starter" ? { api: "tsx watch src/server.ts", "db:seed": "tsx src/seed.ts" } : {}) } }, null, 2),
    "src/app.tsx": "export default function App() {\n  return <main><h1>Your app is running.</h1><p>Ready for your first feature.</p></main>;\n}\n",
    ...(profile === "starter" ? { "src/server.ts": "import Fastify from 'fastify';\nconst app = Fastify();\napp.get('/health', async () => ({ status: 'ok' }));\nawait app.listen({ port: 4000 });\n", "src/seed.ts": "// Sample seed fixture\nexport const customers = [{ name: 'Demo customer' }];\n" } : {}),
  };
}
function envDialogHook() {
  const title = dialog.querySelector("#dialog-title")?.textContent;
  const body = dialog.querySelector(".dialog-body");
  dialog.classList.toggle("env-dialog", ["Project settings", "Configure app", "Choose an app repository", "Create a starter app", "Account usage", "Environment and idle policy", "Workspace environment", "Project connections", "Analytics integration guide", "Export published code"].includes(title));
  if (title === "Account usage") {
    const pinned = envTotals().pinned;
    if (pinned) body.querySelector(".usage-rows")?.insertAdjacentHTML("beforeend", `<div class="usage-row"><span>${pinned} kept tester ${pinned === 1 ? "version" : "versions"} · separate Veltic hosting, included above</span><span>${money(pinned * 0.02)}/hour</span></div>`);
  }
  if (title === "Environment and idle policy") {
    const agent = ownAgents().find((a) => a.id === dialog.querySelector("#env-policy-form")?.dataset.id);
    const pinned = (state.previewShares || []).filter((s) => s.agent === agent?.id && s.mode === "pinned" && s.active && s.expiresAt > Date.now()).length;
    if (pinned) body.insertAdjacentHTML("beforeend", `<p class="meta">${pinned} kept tester ${pinned === 1 ? "version continues" : "versions continue"} on separate Veltic hosting when this workspace stops: ${money(pinned * 0.02)}/hour until revoked or expired. Moving the workspace does not move these kept versions.</p>`);
  }
  if (title === "Workspace" && currentAgent()) {
    const agent = currentAgent();
    body.querySelector(".lifecycle-list")?.insertAdjacentHTML("beforeend", `<div class="lifecycle-row"><div><strong>Environment</strong><p>App setup, ongoing compute and idle policy.</p></div>${envButton("Settings", "workspace", `data-id="${agent.id}"`)}</div>`);
  }
  if (title === "Usage and spending limit" && currentAgent()) {
    const cost = envCost(currentAgent());
    const storageRow = body.querySelector(".usage-rows .usage-row:last-child span:last-child");
    if (storageRow) storageRow.textContent = cost.external ? "On your target · external cost unknown" : `${money(cost.storage)}/month estimate`;
    const computeLabel = body.querySelector(".usage-rows .usage-row:nth-child(2) span:first-child");
    const label = computeLabel && [...computeLabel.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
    if (label) label.textContent = "Recorded compute · historical charges";
    body.insertAdjacentHTML("beforeend", `<p class="env-usage-note"><span>Current Veltic workspace compute: ${money(cost.hourly)}/hour.${cost.external ? " Your host/cloud costs are not measured here." : ""}</span> ${envButton("Idle policy", "policy", `data-id="${currentAgent().id}"`, "small ghost")}</p>`);
  }
  if (title === "Add repository") {
    dialog.querySelector("#repo-form")?.insertAdjacentHTML("beforeend", `<details class="env-details"><summary>App setup (optional)</summary>${field("Sample source", '<select name="envTemplate"><option value="">Repository only</option><option value="starter">React + API starter</option><option value="static">React frontend starter</option><option value="imported">Existing app with setup issues</option></select>')}<p class="meta">Adds sample files and opens guided setup after creation.</p></details>`);
  }
}
function envAction(el) {
  const { action, repo, project, id } = el.dataset;
  if (!action.startsWith("env-")) return false;
  if (action === "env-settings") envProjectSettings(project);
  if (action === "env-pick-repo") envChooseRepo(project);
  if (action === "env-starter") envCreateStarter(project);
  if (action === "env-setup") envSetupDialog(repo);
  if (action === "env-check") envRunSetup(repo);
  if (["env-sample-secret", "env-database", "env-repair"].includes(action) && envRepo(repo)) {
    const config = envConfiguration(repo);
    if (action === "env-sample-secret") config.secret = true;
    if (action === "env-database") config.database = true;
    if (action === "env-repair") {
      config.buildFixed = true; config.buildPatch = true; config.stage = "configured";
      if (config.error) { config.web = ENV_PROFILES[config.profile].web; config.api = ENV_PROFILES[config.profile].api; }
      config.error = null;
      for (const agent of ownAgents().filter((a) => a.repos.includes(repo))) envRepairBuild(agent, repo);
    }
    save(); envSetupDialog(repo);
  }
  if (action === "env-start" && envRepo(repo)) {
    newAgent(envRepo(repo).project, repo);
    const form = dialog.querySelector("#new-agent-form");
    if (form) { form.elements.name.value = `${envRepo(repo).name} app`; form.elements.prompt.value = "Start the configured app and help me build the next feature."; }
  }
  if (action === "env-account") envAccountDialog();
  if (action === "env-policy") envPolicyDialog(id);
  if (action === "env-workspace") {
    const agent = ownAgents().find((a) => a.id === id);
    if (agent) openDialog("Workspace environment", `<div class="lifecycle-list"><div class="lifecycle-row"><div><strong>App setup</strong><p>Configure services for this workspace.</p></div>${envButton("Configure app", "pick-repo", `data-project="${agent.project}"`)}</div><div class="lifecycle-row"><div><strong>Compute and storage</strong><p>Ongoing rates and what happens when you leave.</p></div>${envButton("Idle policy", "policy", `data-id="${id}"`)}</div></div>`, '<button class="button" data-action="close">Done</button>');
  }
  if (action === "env-idle") {
    const agent = ownAgents().find((a) => a.id === id);
    if (agent) {
      const policy = state.environmentPolicies[id] || "keep";
      const external = envCost(agent).external;
      if (typeof ifAgentReady === "function" && !ifAgentReady(agent)) agent.envIdleResult = "Execution target is unreachable. No stop command was confirmed; reconnect to inspect the workspace.";
      else if (["running", "starting"].includes(agent.status)) agent.envIdleResult = "Agent is active. Idle shutdown skipped; app services keep running.";
      else if (agent.status === "stopped") agent.envIdleResult = "Compute is already stopped. Files and app data remain retained.";
      else if (policy === "keep") agent.envIdleResult = "Keep-running policy applied. App services and live previews remain available.";
      else { stopWorkspace(agent); agent.envIdleResult = `Simulated ${policy} idle minutes. Compute stopped; files and app data retained. Live app previews are offline until restart.${external ? " Only workspace containers stopped; the host remains on and externally billed resources may keep costing." : ""}`; }
      save(); rerender(); envPolicyDialog(id);
    }
  }
  if (action === "env-integrations") envIntegrationsDialog(project);
  if (["env-expire", "env-disconnect"].includes(action) && canAccessProject(project)) { envConnection(project).status = action === "env-expire" ? "expired" : "disconnected"; save(); envIntegrationsDialog(project); }
  if (action === "env-import-issue" && canAccessProject(project)) {
    const connection = envConnection(project);
    if (connection.status !== "connected") { envIntegrationsDialog(project); return true; }
    const existing = state.tasks.find((t) => t.project === project && t.externalId === "WEB-42" && t.repos.includes(connection.repo));
    if (existing) { taskDialog(existing.id); return true; }
    const p = projects().find((p) => p.id === project);
    const task = { id: nextTaskId(p), project, title: "Preserve the selected date range", description: "Imported sample issue WEB-42. Keep date filters when navigating between overview and exports. Source: connected demo issue tracker.", repos: [connection.repo], status: "todo", assignee: state.viewer, priority: "normal", externalId: "WEB-42" };
    state.tasks.push(task); save(); rerender(); taskDialog(task.id); notify("Sample issue imported into the shared board.");
  }
  if (action === "env-read-docs") envDocsDialog(project);
  if (action === "env-export") envExportDialog(project || envRepo(repo)?.project, repo);
  return true;
}
function envSubmit(form, data) {
  if (!form.id.startsWith("env-")) return false;
  const value = (name) => String(data.get(name) || "").trim();
  const repo = envRepo(form.dataset.repo);
  if (form.id === "env-profile-form" && repo) { envSetProfile(repo.id, value("profile")); save(); envSetupDialog(repo.id); }
  if (form.id === "env-command-form" && repo) {
    const config = envConfiguration(repo.id);
    config.web = value("web"); config.api = value("api"); config.stage = "configured";
    save(); envSetupDialog(repo.id); notify("Startup commands saved. Retry setup to verify them.");
  }
  if (form.id === "env-policy-form" && ownAgents().some((a) => a.id === form.dataset.id)) {
    state.environmentPolicies[form.dataset.id] = ["keep", "30", "120"].includes(value("policy")) ? value("policy") : "keep";
    save(); envPolicyDialog(form.dataset.id); notify("Idle policy saved.");
  }
  if (form.id === "env-connect-form" && canAccessProject(form.dataset.project)) {
    const selected = projectRepos(form.dataset.project).find((r) => r.id === value("repo"));
    if (!selected) return true;
    Object.assign(envConnection(form.dataset.project), { status: "connected", repo: selected.id, scope: value("scope") === "issues-docs" ? "issues-docs" : "issues" });
    save(); envIntegrationsDialog(form.dataset.project); notify("Demo connection updated for the selected repository.");
  }
  if (form.id === "env-docs-form") {
    const connection = envConnection(form.dataset.project);
    const agent = ownAgents(form.dataset.project).find((a) => a.id === value("agent") && a.repos.includes(connection.repo));
    if (!agent || connection.status !== "connected" || connection.scope !== "issues-docs") return true;
    event(agent, "Reference: Analytics integration guide (docs-18). Read date filters from the URL, preserve them between overview and export, send ISO dates to the API, and handle empty exports.", "user", { source: "demo-docs", repository: connection.repo });
    save(); closeDialog(); location.href = agentHref(agent);
  }
  if (form.id === "env-export-form") {
    const selected = envRepo(value("repo"));
    if (!selected || selected.project !== form.dataset.project) return true;
    const files = Object.fromEntries(Object.entries(selected.files).filter(([path]) => !path.split("/").includes("..") && !path.startsWith("/")).map(([path, content]) => [`${selected.name}/${path}`, content]));
    files[`${selected.name}/VELTIC_EXPORT.md`] = `# Published source export\n\nRepository: ${selected.name}\nBranch: ${selected.branch}\nRevision: ${selected.sha}\n\nContains published source only. This is a local mockup artifact.\n\nInstall project dependencies, configure environment values on your host, and run the project's build/start commands. Provision app data separately.\n`;
    const url = URL.createObjectURL(envTar(files));
    const link = document.createElement("a"); link.href = url; link.download = `${selected.name}-${selected.sha}.tar`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify(`Downloaded published ${selected.name} at ${selected.sha}.`);
  }
  if (form.id === "env-starter-form" && canAccessProject(form.dataset.project)) {
    const name = value("name");
    if (!/^[a-zA-Z0-9_.-]+$/.test(name)) return true;
    if (projectRepos(form.dataset.project).some((r) => r.name === name)) { notify("A repository with that name already exists."); return true; }
    const profile = value("profile") === "static" ? "static" : "starter";
    const created = { id: uid(name), name, project: form.dataset.project, stack: ENV_PROFILES[profile].stack, description: "Sample starter app", envTemplate: profile, branch: "main", sha: "e71a300", github: null, sync: "none", ahead: 0, files: envStarterFiles(name, profile) };
    state.repositories.push(created); envSetProfile(created.id, profile); save(); location.href = href("repository", { repo: created.id, setup: "1" });
  }
  return true;
}
function envRepoCreated(repo, form, data) {
  const profile = String(data.get("envTemplate") || "");
  if (!ENV_PROFILES[profile]) return;
  Object.assign(repo.files, envStarterFiles(repo.name, profile));
  repo.envTemplate = profile;
  repo.stack = ENV_PROFILES[profile].stack;
  envSetProfile(repo.id, profile);
}
function envAgentCreated(agent) {
  for (const repoId of agent.repos) {
    const config = state.environments?.[`${state.viewer}:${repoId}`];
    if (config?.enabled) {
      envAppTerminals(agent, repoId, config);
      if (config.buildPatch) envRepairBuild(agent, repoId);
    }
  }
}
(window.MVP_FEATURES ||= []).push({ init: envInitialize, render: envRender, dialog: envDialogHook, action: envAction, submit: envSubmit, repoCreated: envRepoCreated, agentCreated: envAgentCreated, tick: envTick });
