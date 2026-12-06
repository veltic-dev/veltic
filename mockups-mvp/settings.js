/* Scope-aware settings for the browser prototype. */
const ST_MODELS = typeof MD_VELTIC !== "undefined" ? MD_VELTIC : ["GPT-6 Astra", "GPT-6 Luna", "DeepSeek V4.1 Flash", "Claude Sonnet 5.5"];
const ST_MODES = { build: "Build", plan: "Plan", discuss: "Discuss" };
const ST_IDLE = { keep: "Keep app services running", 30: "Stop after 30 idle minutes", 120: "Stop after 2 idle hours" };
const ST_TITLES = { organization: "Organization settings", project: "Project settings", repository: "Repository settings", agent: "Agent settings", personal: "Personal preferences" };
const ST_SECTIONS = {
  organization: { general: "General", instructions: "Instructions", compute: "Compute", models: "Models", defaults: "Agent defaults", people: "People", billing: "Billing" },
  project: { general: "General", instructions: "Instructions", roles: "Agent roles", defaults: "Agent defaults", sharing: "Sharing", people: "People" },
  repository: { general: "General", instructions: "AGENTS.md", runtime: "App setup", sync: "GitHub" },
  agent: { general: "General", context: "Context", runtime: "Runtime" },
  personal: { general: "Profile", yours: "Make it yours", appearance: "Appearance", layout: "Layout", shortcuts: "Shortcuts", notifications: "Notifications", subscriptions: "Subscriptions", keys: "API keys", instructions: "Instructions", roles: "Agent roles" },
};
function stOrganization() {
  return state.organization ||= {
    id: "larkspur", name: "Larkspur", owner: "pawel", members: ["pawel", "sarah"], invitations: [],
    billingEmail: "pawel@example.com", usageAlert: 100,
    defaults: { model: "GPT-6 Astra", limit: 10, mode: "build", idle: "keep" },
  };
}
function stDefaults(projectId) {
  const inherited = stOrganization().defaults;
  const overrides = projects().find((p) => p.id === projectId)?.agentDefaults || {};
  return Object.fromEntries(Object.entries(inherited).map(([key, value]) => [key, overrides[key] || value]));
}
function stPerson() {
  state.preferences ||= {};
  return state.preferences[state.viewer] ||= { name: MVP_USERS[state.viewer].name, codeSize: "12", reduceMotion: false };
}
function stProfile() {
  for (const [id, profile] of Object.entries(state.preferences || {})) if (MVP_USERS[id] && profile.name) MVP_USERS[id].name = profile.name;
  document.documentElement.style.setProperty("--code-size", stPerson().codeSize + "px");
  document.documentElement.classList.toggle("st-reduce-motion", stPerson().reduceMotion);
  if (typeof apApply === "function") apApply();
}
function stEntity(scope, id) {
  if (!stOrganization().members.includes(state.viewer)) return null;
  if (scope === "organization") return stOrganization();
  if (scope === "personal") return { id: state.viewer, name: user().name };
  if (scope === "project") return projects().find((p) => p.id === (id || currentProject()?.id));
  if (scope === "repository") return state.repositories.find((r) => r.id === (id || currentRepo()?.id) && canAccessProject(r.project));
  if (scope === "agent") return ownAgents().find((a) => a.id === (id || currentAgent()?.id));
  return null;
}
function stButton(label, scope, id = "", section = "general") {
  return `<button type="button" class="st-scope-link" data-action="st-open" data-scope="${scope}" data-id="${esc(id)}" data-section="${section}">${label}</button>`;
}
/* Veltic AI models grouped by lab. */
function stModelSelect(name, value, inherit, extra = []) {
  const models = [...new Set([...ST_MODELS, ...extra])];
  const lab = (m) => (typeof mdModel === "function" ? mdCompany(mdModel(m).lab).name : "") || "Models";
  const groups = [...new Set(models.map(lab))];
  return `<select name="${name}">${inherit ? '<option value="">Inherit from organization</option>' : ""}${groups.map((g) => `<optgroup label="${esc(g)}">${models.filter((m) => lab(m) === g).map((m) => `<option value="${esc(m)}" ${String(value) === m ? "selected" : ""}>${esc(m)}</option>`).join("")}</optgroup>`).join("")}</select>`;
}
function stSelect(name, options, value, inherit) {
  return `<select name="${name}">${inherit ? `<option value="">Inherit from organization</option>` : ""}${Object.entries(options).map(([id, label]) => `<option value="${esc(id)}" ${String(value) === id ? "selected" : ""}>${esc(label)}</option>`).join("")}</select>`;
}
function stRow(title, description, action) {
  return `<div class="st-row"><div><strong>${title}</strong><p>${description}</p></div>${action}</div>`;
}
function stActionButton(label, action, attrs = "") {
  return `<button type="button" class="button small" data-action="${action}" ${attrs}>${label}</button>`;
}
function stNav(scope, entity) {
  const project = scope === "project" ? entity : projects().find((p) => p.id === entity.project) || currentProject();
  const repo = scope === "repository" ? entity : currentRepo();
  const agent = scope === "agent" ? entity : currentAgent();
  const items = [
    { scope: "organization", id: stOrganization().id, label: stOrganization().name, kind: "Organization", icon: "layers" },
    ...(project ? [{ scope: "project", id: project.id, label: project.name, kind: "Project", icon: "folder" }] : []),
    ...(repo ? [{ scope: "repository", id: repo.id, label: repo.name, kind: "Repository", icon: "git" }] : []),
    ...(agent ? [{ scope: "agent", id: agent.id, label: agent.name, kind: "Private agent", icon: "terminal" }] : []),
    { scope: "personal", id: state.viewer, label: user().name, kind: "Personal", icon: "user" },
  ];
  const markFor = (item) => item.scope === "organization" && typeof orgMark === "function" ? orgMark("small") : item.scope === "project" && project ? glyph(project, "small") : ico(item.icon, 15);
  return `<nav class="st-scope-nav" aria-label="Settings scope">${items.map((item) => stButton(`${markFor(item)}<span><small>${item.kind}</small><strong>${esc(item.label)}</strong></span>`, item.scope, item.id).replace('class="st-scope-link"', `class="st-scope-link ${scope === item.scope ? "active" : ""}" ${scope === item.scope ? 'aria-current="page"' : ""}`)).join("")}</nav><label class="st-scope-mobile">Settings for<select id="st-scope" aria-label="Settings for">${items.map((item) => `<option value="${item.scope}:${item.id}" ${item.scope === scope ? "selected" : ""}>${item.kind} · ${esc(item.label)}</option>`).join("")}</select></label>`;
}
function stDefaultsFields(scope, project) {
  const org = stOrganization().defaults;
  const values = scope === "project" ? project.agentDefaults || {} : org;
  const modelOptions = Object.fromEntries(ST_MODELS.map((m) => [m, m]));
  const limits = Object.fromEntries(LIMIT_OPTIONS.map((n) => [n, money(n)]));
  const input = (label, key, options, inherited) => {
    const control = key === "model" ? stModelSelect(key, values[key], scope === "project" && inherited) : stSelect(key, options, values[key], scope === "project" && inherited);
    const markup = field(label, control);
    return scope === "project" ? markup.replace("</label>", `<small class="st-inherited-value">Organization: ${esc(inherited)}</small></label>`) : markup;
  };
  return `<p class="st-intro">${scope === "project" ? `New agents in ${esc(project.name)} inherit organization defaults unless you override them here.` : "Starting values for new agents across your projects. Each project can override them."} Existing agents keep their current settings.</p><div class="st-form-grid">${input("Default model", "model", modelOptions, org.model)}${input("Default spending limit", "limit", limits, money(org.limit))}${input("Default work mode", "mode", ST_MODES, ST_MODES[org.mode])}${input("Default idle policy", "idle", ST_IDLE, ST_IDLE[org.idle])}</div><p class="st-help">A spending limit pauses model work. Idle policies control workspace compute; app data and kept tester versions have separate costs.</p>${scope === "project" ? '<button type="button" class="st-reset" data-action="st-inherit">Use organization defaults for all</button>' : ""}`;
}
function stOrganizationContent(section) {
  const org = stOrganization();
  if (section === "instructions" && typeof memSettings === "function") return memSettings("organization", org);
  if (section === "compute" && typeof cmSettings === "function") return cmSettings();
  if (section === "models" && typeof prPolicySettings === "function") return prPolicySettings();
  const owner = org.owner === state.viewer;
  if (section === "defaults") return stDefaultsFields("organization");
  if (section === "people") return `<p class="st-intro">Organization membership and project access are separate. Private agents remain visible only to their owners.</p><div class="st-members">${org.members.map((id) => `<div class="st-member">${avatar(id)}<div><strong>${esc(MVP_USERS[id]?.name || id)}</strong><small>${esc(MVP_USERS[id]?.email || "")}</small></div><span class="meta">${id === org.owner ? "Owner" : "Member"}</span></div>`).join("")}${org.invitations.map((invite) => `<div class="st-member"><span class="avatar">${ico("mail", 13)}</span><div><strong>${esc(invite.email)}</strong><small>Invitation pending · demo</small></div>${owner ? stActionButton("Cancel", "st-cancel-invite", `data-invite="${invite.id}" aria-label="Cancel invitation for ${esc(invite.email)}"`) : ""}</div>`).join("")}</div>${owner ? `<div class="st-invite">${field("Invite by email", '<input name="invite" type="email" placeholder="teammate@example.com" maxlength="160">')}<button class="button small" type="button" data-action="st-invite">Invite member</button></div><p class="st-help">This creates a local pending invitation. No email is sent. Project access is granted separately from each project’s Members controls.</p>` : '<p class="st-help">The organization owner manages invitations.</p>'}`;
  if (section === "billing") {
    if (!owner) return '<p class="st-intro">Billing is managed by the organization owner.</p>' + stRow("Your usage", "Your own workspaces, model usage and ongoing hosting estimates.", stActionButton("View your usage", "env-account"));
    const total = state.agents.filter((a) => org.members.includes(a.owner)).reduce((sum, a) => sum + usageOf(a).total, 0);
    return `<p class="st-intro">Organization billing information. Private agent names, conversations and individual usage stay with their owners.</p><div class="st-billing-summary"><span>Recorded organization usage<strong>${money(total)}</strong></span><span>Usage alert<strong>${money(org.usageAlert)}</strong></span></div>${total >= org.usageAlert ? '<div class="notice warn">Usage is above the saved alert threshold. This alert does not stop agents or app hosting.</div>' : ""}${field("Billing email", `<input name="billingEmail" type="email" value="${esc(org.billingEmail)}" required maxlength="160">`)}${field("Usage alert threshold ($)", `<input name="usageAlert" type="number" min="1" max="10000" step="1" value="${org.usageAlert}" required>`)}<p class="st-help">Demo usage totals, not an invoice. The alert appears here; email delivery and paid billing are not connected.</p>`;
  }
  return `<p class="st-intro">The home for shared projects, membership and billing.</p>${typeof idField === "function" ? idField(orgIdentity(), { kind: "org", label: "Logo and colour" }) : ""}<div class="st-form-grid">${field("Organization name", `<input name="name" value="${esc(org.name)}" required maxlength="60">`)}${field("Organization URL", `<input name="slug" value="${esc(org.slug || org.id)}" required pattern="[a-z0-9][a-z0-9\\-]{1,38}" maxlength="39">`).replace("</label>", '<small class="st-inherited-value">veltic.dev/ followed by this name</small></label>')}</div><div class="st-related">${stRow("Agent defaults", "Choose the starting model, spending limit, work mode and idle policy.", stActionButton("Edit defaults", "st-section", 'data-section="defaults"'))}${stRow("Membership", `${org.members.length} members. Each project has its own access list.`, stActionButton("Manage members", "st-section", 'data-section="people"'))}</div><p class="st-help">Organization administration never opens someone else’s private agent workspace.</p>`;
}
function stProjectContent(project, section) {
  if (section === "instructions" && typeof memSettings === "function") return memSettings("project", project);
  if (section === "roles" && typeof roSettings === "function") return roSettings("project", project);
  if (section === "defaults") return stDefaultsFields("project", project);
  if (section === "sharing") {
    const defaults = project.previewDefaults || { audience: "project", expiry: "168" };
    return `<p class="st-intro">Starting values for new app links in ${esc(project.name)}. Owners still choose the audience when sharing. Existing links keep their audience and expiry.</p>${field("Default preview audience", stSelect("audience", { project: "Project members", public: "Anyone with the link" }, defaults.audience))}${field("Default link expiry", stSelect("expiry", { 24: "After 24 hours", 168: "After 7 days", 720: "After 30 days" }, defaults.expiry))}<p class="st-help">Sharing an app grants access only to its declared app services. Repositories, private agents and terminals stay separate.</p>`;
  }
  if (section === "people") return `<p class="st-intro">Members share this project’s tasks, published repositories and reviews.</p><div class="st-members">${project.members.map((id) => `<div class="st-member">${avatar(id)}<div><strong>${esc(MVP_USERS[id]?.name || id)}</strong><small>${esc(MVP_USERS[id]?.email || "")}</small></div><span class="meta">Member</span></div>`).join("")}</div>${stRow("Project access", "Invite members or remove access. Private workspaces remain owner-only.", stActionButton("Manage project members", "members", `data-project="${project.id}"`))}`;
  return `<p class="st-intro">Shared settings for ${esc(project.name)}. Your teammates see changes saved here.</p>${typeof idField === "function" ? idField(project) : ""}${field("Project name", `<input name="name" value="${esc(project.name)}" required maxlength="60">`)}<div class="st-form-grid">${field("Description", `<input name="description" value="${esc(project.description)}" maxlength="200">`)}${field("Task prefix", `<input name="key" value="${esc(taskKey(project))}" required pattern="[A-Za-z]{2,5}" maxlength="5" autocapitalize="characters" aria-describedby="st-key-help">`).replace("</label>", `<small class="st-inherited-value" id="st-key-help">New tasks are numbered ${esc(taskKey(project))}-1, ${esc(taskKey(project))}-2…</small></label>`)}</div><div class="st-related">${stRow("Instructions", typeof memRules === "function" ? `${memRules(`project:${project.id}`).length} shared rules that every agent in ${esc(project.name)} receives.` : "Conventions every agent in this project receives.", stActionButton("Edit instructions", "st-section", 'data-section="instructions"'))}${stRow("Your app setup", "Private services, startup commands and sample configuration.", stActionButton("Configure app", "env-pick-repo", `data-project="${project.id}"`))}${stRow("Your connected account", "Repository-scoped access to sample issues and documentation.", stActionButton("Manage connections", "env-integrations", `data-project="${project.id}"`))}${stRow("Published code", "Download a published repository revision.", stActionButton("Export code", "env-export", `data-project="${project.id}"`))}</div>`;
}
function stRepositoryContent(repo, section) {
  if (section === "instructions" && typeof memSettings === "function") return memSettings("repository", repo);
  if (section === "runtime") return `<p class="st-intro">App setup is private to you. It applies to your services for ${esc(repo.name)}.</p>${stRow("Services and configuration", "Inspect frontend/API startup commands, sample secrets and database setup.", stActionButton("Configure app", "env-setup", `data-repo="${repo.id}"`))}<p class="st-help">Shared repository files are published explicitly through review. Changing your app setup does not change a teammate’s running services.</p>`;
  if (section === "sync") return `<p class="st-intro">Veltic hosts the authoritative repository. GitHub import and sync are optional for this repository.</p>${stRow("GitHub connection", repo.github ? esc(repo.github) : "No GitHub account connected for this repository.", stActionButton(repo.github ? "Manage GitHub sync" : "Connect GitHub", "sync-settings", `data-repo="${repo.id}"`))}<p class="st-help">Only explicitly published branches are synchronized. Private working branches stay in Veltic.</p>`;
  return `<p class="st-intro">Shared repository metadata. Published branch: <code>${esc(repo.branch)}</code>.</p>${field("Repository name", `<input name="name" value="${esc(repo.name)}" required pattern="[a-zA-Z0-9_.-]+" maxlength="60">`)}${field("Description", `<input name="description" value="${esc(repo.description || "")}" maxlength="200">`)}${stRow("Source archive", `Published revision ${esc(repo.sha)}.`, stActionButton("Export code", "env-export", `data-repo="${repo.id}"`))}`;
}
function stAgentContent(agent, section) {
  if (section === "context") return `<p class="st-intro">Private instructions for ${esc(agent.name)}. They are captured with your next instruction.</p>${field("Personal instructions", `<textarea name="instructions" rows="5" maxlength="3000">${esc(agent.context?.instructions || "")}</textarea>`)}${stRow("References and attachments", "Choose files, screenshots and notes to include as context.", stActionButton("Manage context", "wf-context"))}${typeof memEffectiveDialog === "function" ? stRow("Effective instructions", "Everything this agent receives, from your organization down to these lines, and what wins.", stActionButton("View instructions", "mem-effective", `data-agent="${agent.id}"`)) : ""}<p class="st-help">Project instructions are shared. These instructions, attachments and the agent conversation are visible only to you.</p>`;
  if (section === "runtime") return `<p class="st-intro">Control what keeps running when agent work pauses.</p>${field("When this workspace is idle", stSelect("idle", ST_IDLE, state.environmentPolicies?.[agent.id] || "keep"))}<p class="st-help">Working or starting agents prevent idle shutdown. Stopped compute retains files and app data. Live links go offline; kept tester versions have separate hosting.</p><div class="st-related">${stRow("Compute and storage", "Inspect estimates and try the idle timeout.", stActionButton("Idle policy", "env-policy", `data-id="${agent.id}"`))}${stRow("App services", "Your repository setup, commands and sample configuration.", stActionButton("Configure app", "env-pick-repo", `data-project="${agent.project}"`))}</div>`;
  const defaults = stDefaults(agent.project);
  return `<p class="st-intro">Private to you. Model and work-mode changes apply to future instructions; the current operation and running app stay in place.</p>${field("Agent name", `<input name="name" value="${esc(agent.name)}" required maxlength="70">`)}<div class="st-form-grid">${field("Model", stSelect("model", Object.fromEntries([...new Set([...ST_MODELS, agent.model])].map((m) => [m, m])), agent.model))}${field("Spending limit", stSelect("limit", Object.fromEntries([...new Set([...LIMIT_OPTIONS, usageOf(agent).limit])].sort((a,b) => a-b).map((n) => [n, money(n)])), usageOf(agent).limit))}${field("Work mode", stSelect("mode", ST_MODES, agent.workMode || "build"))}</div><p class="st-help">Project defaults: ${esc(defaults.model)}, ${money(defaults.limit)}, ${ST_MODES[defaults.mode]}. This workspace has its own saved values.</p><button type="button" class="st-reset" data-action="st-agent-defaults">Use current project model, limit and mode</button><div class="st-related">${stRow("Runtime", "App services, retained data and idle behavior.", stActionButton("Idle policy", "env-policy", `data-id="${agent.id}"`))}</div>`;
}
function stPersonalContent(section) {
  const profile = stPerson();
  if (section === "instructions" && typeof memSettings === "function") return memSettings("personal", { id: state.viewer });
  if (section === "subscriptions" && typeof prPlansSettings === "function") return prPlansSettings();
  if (section === "keys" && typeof prKeysSettings === "function") return prKeysSettings();
  if (section === "appearance" && typeof apSettings === "function") return apSettings();
  if (["yours", "layout", "shortcuts", "notifications"].includes(section) && typeof cuSettings === "function") return cuSettings(section);
  if (section === "roles" && typeof roSettings === "function") return roSettings("personal");
  return `<p class="st-intro">Your identity is separate from the organization and its settings.</p>${field("Display name", `<input name="name" value="${esc(profile.name)}" required maxlength="60">`)}${field("Email", `<input type="email" value="${esc(user().email)}" readonly>`)}<p class="st-help">This is a demo identity. Email and sign-in security are not connected.</p>${stRow("Your usage", "Only your model usage, workspaces and hosting estimates.", stActionButton("View your usage", "env-account"))}`;
}
function stCanSave(scope, section) {
  if (scope === "organization") return stOrganization().owner === state.viewer && section !== "people";
  return !(scope === "project" && section === "people" || scope === "repository" && section !== "general" || scope === "personal" && ["keys", "yours"].includes(section) || section === "roles");
}
function stFormValues(form) {
  return Object.fromEntries([...form.elements].filter((e) => e.name && (e.type !== "radio" || e.checked)).map((e) => [e.name, e.type === "checkbox" ? e.checked : e.value]));
}
function stRemember() {
  const form = dialog.querySelector("#st-form");
  if (!form || ui.stSkipDraft) { ui.stSkipDraft = false; return; }
  ui.stDrafts ||= {};
  const values = stFormValues(form);
  if (JSON.stringify(values) === JSON.stringify(ui.stBaselines?.[form.dataset.key])) delete ui.stDrafts[form.dataset.key];
  else ui.stDrafts[form.dataset.key] = values;
}
function stOpen(scope = "organization", id, section = "general") {
  const entity = stEntity(scope, id);
  if (!entity) { notify("These settings are not available to this account."); return; }
  stRemember();
  if (!ST_SECTIONS[scope][section]) section = "general";
  ui.stSettings = { scope, id: entity.id, section };
  const content = scope === "organization" ? stOrganizationContent(section) : scope === "project" ? stProjectContent(entity, section) : scope === "repository" ? stRepositoryContent(entity, section) : scope === "agent" ? stAgentContent(entity, section) : stPersonalContent(section);
  const key = `${state.viewer}:${scope}:${entity.id}:${section}`;
  const readonly = scope === "organization" && stOrganization().owner !== state.viewer && ["general", "defaults", "instructions"].includes(section);
  openDialog(ST_TITLES[scope], `<div class="st-layout">${stNav(scope, entity)}<div class="st-main"><div class="st-context"><span>${esc(entity.name)}</span><span>${scope === "agent" || scope === "personal" ? ico("lock", 12) + " Only you" : scope === "organization" ? "Organization" : "Shared project"}</span></div><nav class="st-section-nav" aria-label="Settings sections">${Object.entries(ST_SECTIONS[scope]).map(([value, label]) => `<button type="button" data-action="st-section" data-section="${value}" ${section === value ? 'aria-current="page"' : ""}>${label}${scope === "personal" && value === "instructions" && typeof memSettingsBadge === "function" ? memSettingsBadge() : ""}</button>`).join("")}</nav><div class="st-content"><form id="st-form" data-key="${key}" data-scope="${scope}" data-id="${entity.id}" data-section="${section}"><fieldset ${readonly ? "disabled" : ""}>${content}</fieldset></form>${readonly ? `<p class="st-help">${section === "instructions" ? "The organization owner can change these. Your project and personal instructions add to them." : "The organization owner can change these settings. You can override agent defaults in your projects."}</p>` : ""}</div></div></div>`, `<span class="st-save-status" role="status"></span><button class="button" data-action="close">Done</button>${stCanSave(scope, section) ? '<button class="button primary" form="st-form" type="submit">Save changes</button>' : ""}`);
  const form = dialog.querySelector("#st-form");
  ui.stBaselines ||= {};
  ui.stBaselines[key] = stFormValues(form);
  const draft = ui.stDrafts?.[key];
  if (draft) dialog.querySelector(".st-save-status").textContent = "Unsaved changes";
  if (draft) for (const [name, value] of Object.entries(draft)) {
    const input = form.elements.namedItem(name);
    if (input?.type === "checkbox") input.checked = value;
    else if (input) input.value = value;
  }
  if (form.elements.aiSource && typeof mpSync === "function") mpSync(form);
  dialog.querySelector(".st-section-nav [aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
function stNewAgentDefaults(form) {
  const defaults = stDefaults(form.elements.project.value);
  /* The model picker owns its value; it starts from these defaults itself. */
  if (!form.querySelector(".mp-field")) form.elements.model.value = defaults.model;
  form.elements.limit.value = String(defaults.limit);
  form.querySelector(".st-default-source")?.remove();
  (form.querySelector(".na-run") || form).insertAdjacentHTML("beforeend", `<p class="st-default-source meta">${esc(projects().find((p) => p.id === form.elements.project.value)?.name)} defaults · ${ST_MODES[defaults.mode]} mode · ${ST_IDLE[defaults.idle]}</p>`);
}
function stCreated(agent) {
  const defaults = stDefaults(agent.project);
  agent.workMode ||= defaults.mode;
  state.environmentPolicies ||= {};
  state.environmentPolicies[agent.id] ||= defaults.idle;
}
function stInitialize() {
  stOrganization(); stProfile();
  document.addEventListener("input", (e) => {
    const form = e.target.closest("#st-form");
    if (form) dialog.querySelector(".st-save-status").textContent = JSON.stringify(stFormValues(form)) === JSON.stringify(ui.stBaselines?.[form.dataset.key]) ? "" : "Unsaved changes";
  });
  document.addEventListener("change", (e) => {
    if (e.target.id === "st-scope") { const [scope, id] = e.target.value.split(":"); stOpen(scope, id); }
    if (e.target.id === "agent-project") stNewAgentDefaults(e.target.form);
  });
}
function stDialogHook(title) {
  dialog.classList.toggle("st-dialog", !!dialog.querySelector(".st-layout"));
  if (title === "Start an agent" && dialog.querySelector("#new-agent-form")) stNewAgentDefaults(dialog.querySelector("#new-agent-form"));
  const shareForm = dialog.querySelector("#app-share-form");
  if (title === "Share app" && shareForm) {
    const defaults = projects().find((p) => p.id === currentAgent()?.project)?.previewDefaults;
    if (defaults) { shareForm.elements.audience.value = defaults.audience; shareForm.elements.expiry.value = defaults.expiry; }
  }
}
function stRender() {
  stProfile();
  const repo = currentRepo();
  if (repo && route === "repository") document.querySelector(".repository-header .actions")?.insertAdjacentHTML("afterbegin", `<button class="button ghost" data-action="st-open" data-scope="repository" data-id="${repo.id}" aria-label="Repository settings" title="Repository settings">${ico("settings", 14)}</button>`);
}
function stAction(el) {
  const { action, scope, id, section } = el.dataset;
  if (!action.startsWith("st-") && dialog.open && dialog.querySelector("#st-form")) stRemember();
  if (action === "env-settings") { stOpen("project", el.dataset.project); return true; }
  if (action === "env-workspace") { stOpen("agent", id); return true; }
  if (!action.startsWith("st-")) return false;
  if (action === "st-open") stOpen(scope, id, section);
  if (action === "st-section") stOpen(ui.stSettings.scope, ui.stSettings.id, section);
  if (action === "st-inherit") {
    for (const name of ["model", "limit", "mode", "idle"]) dialog.querySelector("#st-form").elements[name].value = "";
    dialog.querySelector(".st-save-status").textContent = "Save to inherit organization defaults";
  }
  if (action === "st-agent-defaults") {
    const agent = stEntity("agent", ui.stSettings.id);
    if (agent) {
      const defaults = stDefaults(agent.project);
      for (const name of ["model", "limit", "mode"]) dialog.querySelector("#st-form").elements[name].value = String(defaults[name]);
      dialog.querySelector(".st-save-status").textContent = "Save to apply current defaults";
    }
  }
  if (action === "st-invite" && stOrganization().owner === state.viewer) {
    const input = dialog.querySelector('[name="invite"]');
    if (!input.value.trim() || !input.reportValidity()) return true;
    const email = input.value.trim().toLowerCase();
    const org = stOrganization();
    if (org.members.some((id) => MVP_USERS[id]?.email.toLowerCase() === email) || org.invitations.some((i) => i.email === email)) { notify("That person is already a member or has a pending invitation."); return true; }
    org.invitations.push({ id: uid("org-invite"), email });
    save(); stOpen("organization", org.id, "people"); notify("Demo invitation created. No email was sent.");
  }
  if (action === "st-cancel-invite" && stOrganization().owner === state.viewer) {
    stOrganization().invitations = stOrganization().invitations.filter((i) => i.id !== el.dataset.invite);
    save(); stOpen("organization", stOrganization().id, "people"); notify("Invitation cancelled.");
  }
  return true;
}
function stIdentity(entity, data) {
  if (!data.has("color")) return;
  const icon = String(data.get("icon") || "");
  const image = String(data.get("image") || "");
  entity.icon = typeof ID_ICONS !== "undefined" && ID_ICONS.includes(icon) ? icon : "";
  entity.color = typeof ID_COLORS !== "undefined" && ID_COLORS[data.get("color")] ? String(data.get("color")) : entity.color;
  entity.image = image.startsWith("data:image/") && image.length < 200_000 ? image : "";
}
function stSubmit(form, data) {
  if (form.id !== "st-form") return false;
  const { scope, id, section } = form.dataset;
  const entity = stEntity(scope, id);
  if (!entity || !stCanSave(scope, section)) return true;
  const value = (name) => String(data.get(name) || "").trim();
  if (section === "instructions") {
    if (typeof memSubmit !== "function" || !memSubmit(form)) return true;
  } else if (["organization", "project"].includes(scope) && section === "defaults") {
    const allowed = { model: ST_MODELS, limit: LIMIT_OPTIONS.map(String), mode: Object.keys(ST_MODES), idle: Object.keys(ST_IDLE) };
    const defaults = {};
    for (const [key, options] of Object.entries(allowed)) {
      const selected = value(key);
      if (scope === "project" && !selected) continue;
      if (!options.includes(selected)) return true;
      defaults[key] = key === "limit" ? Number(selected) : selected;
    }
    if (scope === "organization") entity.defaults = defaults; else entity.agentDefaults = defaults;
  } else if (scope === "organization") {
    if (section === "general" && value("name")) {
      entity.name = value("name");
      if (/^[a-z0-9][a-z0-9-]{1,38}$/.test(value("slug"))) entity.slug = value("slug");
      stIdentity(entity, data);
    }
    if (section === "billing") { entity.billingEmail = value("billingEmail"); entity.usageAlert = Number(value("usageAlert")); }
  } else if (scope === "project") {
    if (section === "general" && value("name")) {
      entity.name = value("name"); entity.description = value("description"); entity.mark = entity.name.slice(0,1).toUpperCase();
      if (/^[A-Za-z]{2,5}$/.test(value("key"))) entity.key = value("key").toUpperCase();
      stIdentity(entity, data);
    }
    if (section === "sharing" && ["project","public"].includes(value("audience")) && ["24","168","720"].includes(value("expiry"))) entity.previewDefaults = { audience: value("audience"), expiry: value("expiry") };
  } else if (scope === "repository" && value("name")) {
    if (projectRepos(entity.project).some((r) => r.id !== entity.id && r.name === value("name"))) { notify("A repository with that name already exists in this project."); return true; }
    entity.name = value("name"); entity.description = value("description");
  } else if (scope === "agent") {
    if (section === "general") {
      const models = [...ST_MODELS, entity.model, ...(typeof prAccess === "function" ? prSpec(prAccess(entity).source).models : [])];
      if (!value("name") || !models.includes(value("model")) || !Object.keys(ST_MODES).includes(value("mode"))) return true;
      const limit = Number(value("limit"));
      if (!(limit > 0 && limit <= 10000)) return true;
      const previousModel = entity.model;
      entity.name = value("name"); if (typeof prSet === "function") prSet(entity, prAccess(entity).source, value("model")); else entity.model = value("model"); entity.workMode = value("mode"); applyLimit(entity, limit);
      if (previousModel !== entity.model) event(entity, `Model changed to ${entity.model} for future instructions. Working files and app processes are retained.`, "system");
    }
    if (section === "context") { entity.context ||= { references: [], attachments: [] }; entity.context.instructions = value("instructions"); }
    if (section === "runtime" && Object.keys(ST_IDLE).includes(value("idle"))) state.environmentPolicies[id] = value("idle");
  } else if (scope === "personal") {
    if (section === "general" && value("name")) stPerson().name = value("name");
    const titles = { appearance: "Changed Appearance", layout: "Changed Layout", shortcuts: "Changed Shortcuts", notifications: "Changed Notifications" };
    const change = () => {
      if (section === "appearance" && typeof apSave === "function") apSave(data);
      if (["layout", "shortcuts", "notifications"].includes(section) && typeof cuSave === "function") cuSave(section, data);
    };
    if (titles[section] && typeof cuTrack === "function") cuTrack(titles[section], "you", change);
    else change();
    stProfile();
  }
  if (ui.stDrafts) delete ui.stDrafts[form.dataset.key];
  ui.stSkipDraft = true;
  save(); rerender(); stOpen(scope, id, section);
  dialog.querySelector(".st-save-status").textContent = "Changes saved";
  notify("Settings saved.");
  return true;
}
(window.MVP_FEATURES ||= []).unshift({ init: stInitialize, render: stRender, dialog: stDialogHook, action: stAction, submit: stSubmit, agentCreated: stCreated });
