/* Agent roles: reusable setups for new agents. A role carries a model choice, one-line rules,
   tools, skills, a work mode, a spending limit and where it prefers to run. Personal roles
   are only yours; project roles are shared with the project's members, and every agent
   started from one stays private to whoever starts it. Roles are data: a starter is a role
   nobody edits, and agents keep a snapshot of the role they started from. Import and export
   use each harness's own agent file. Tools and skills are samples; nothing is connected. */
const RO_TOOLS = {
  github: { name: "GitHub issues", short: "GitHub", note: "Issues and pull requests", claude: "mcp__github", copilot: "githubRepo" },
  linear: { name: "Linear", short: "Linear", note: "Read and update tickets", claude: "mcp__linear", copilot: "linear" },
  sentry: { name: "Sentry", short: "Sentry", note: "Errors and stack traces", claude: "mcp__sentry", copilot: "sentry" },
  figma: { name: "Figma", short: "Figma", note: "Designs and tokens", claude: "mcp__figma", copilot: "figma" },
  postgres: { name: "Postgres (read-only)", short: "Postgres", note: "Query the app’s database", claude: "mcp__postgres", copilot: "postgres" },
  browser: { name: "Browser", short: "Browser", note: "Open and click through the preview", claude: "WebFetch", copilot: "fetch" },
};
const RO_SKILLS = {
  tests: { name: "Write tests", note: "Adds focused tests next to each change" },
  release: { name: "Release notes", note: "Summarises merged work for users" },
  a11y: { name: "Accessibility check", note: "Labels, contrast and keyboard paths" },
  security: { name: "Security review", note: "Secrets, injection and unsafe input" },
};
const RO_MODEL_MODES = { default: "Your default for new agents", deep: "Strongest available", fast: "Fastest available", context: "Best for long reading", fixed: "A specific model" };
const RO_TARGETS = { "": "Project default", managed: "Veltic Cloud", cloud: "Your cloud", machine: "Your machine" };
const RO_WORK_MODES = { "": "Project default", build: "Build", plan: "Plan", discuss: "Discuss" };
const RO_ICONS = ["🛠️", "🔍", "🐞", "🧪", "📝", "🎨", "🛡️", "🚀", "📦", "⚡", "🧭", "💬"];
const RO_FORMATS = { claude: "Claude Code", codex: "Codex", copilot: "Copilot", opencode: "OpenCode" };
const RO_LAB_WORDS = { anthropic: /claude|opus|sonnet|haiku|anthropic/, openai: /gpt|openai|codex|\bo[134]\b/, google: /gemini|google/, deepseek: /deepseek/, moonshot: /kimi|moonshot/, alibaba: /qwen|alibaba/, zai: /glm|z-?ai|zhipu/, mistral: /mistral|devstral|codestral/, xai: /grok|x-?ai/, cursor: /composer|cursor/ };
const RO_STARTERS = [
  { id: "starter-builder", name: "Builder", icon: "🛠️", color: "violet", purpose: "Builds features end to end from your description.", model: { mode: "default" }, rules: [], tools: [], skills: [], mode: "", limit: null, target: "" },
  { id: "starter-reviewer", name: "Reviewer", icon: "🔍", color: "sky", purpose: "Reviews changes for correctness, clarity and risk before they’re shared.", model: { mode: "deep" }, rules: ["Read the whole change and its task before commenting.", "Lead with problems that would break users; style comes last.", "Name the exact file and line for every finding.", "Suggest a concrete fix for each problem you raise.", "Don’t change files; propose edits for the owner to apply.", "Say plainly when the change looks ready."], tools: ["github", "sentry"], skills: ["security"], mode: "plan", limit: 5, target: "" },
  { id: "starter-fixer", name: "Bug fixer", icon: "🐞", color: "rose", purpose: "Reproduces a bug, fixes the cause and proves it with a test.", model: { mode: "deep" }, rules: ["Reproduce the bug before changing code, and note how.", "Fix the cause, not the symptom.", "Add a test that fails before the fix and passes after it.", "Keep the change as small as the fix allows."], tools: ["sentry", "github", "browser"], skills: ["tests"], mode: "build", limit: 10, target: "" },
  { id: "starter-tests", name: "Test writer", icon: "🧪", color: "sage", purpose: "Adds missing tests around existing behaviour without changing it.", model: { mode: "default" }, rules: ["Don’t change application code to make a test pass; ask first.", "Cover the edge cases named in the task.", "Use the test tools already in the repository."], tools: [], skills: ["tests"], mode: "build", limit: 5, target: "" },
  { id: "starter-docs", name: "Docs writer", icon: "📝", color: "amber", purpose: "Writes and updates docs, READMEs and release notes from the code.", model: { mode: "context" }, rules: ["Write for someone new to the project.", "Check every command and path against the code.", "Keep sentences short and use the product’s own names."], tools: ["github"], skills: ["release"], mode: "build", limit: 5, target: "" },
  { id: "starter-ui", name: "UI polisher", icon: "🎨", color: "teal", purpose: "Tightens spacing, states and accessibility in the interface.", model: { mode: "default" }, rules: ["Keep changes visual; ask before changing behaviour.", "Check keyboard focus and contrast for anything you touch.", "Reuse existing components and tokens before adding new ones."], tools: ["figma", "browser"], skills: ["a11y"], mode: "build", limit: 10, target: "" },
].map((r) => ({ ...r, starter: true, scope: "starter", v: 1, rules: r.rules.map((text, i) => ({ id: `${r.id}-${i}`, text })) }));
const RO_SAMPLES = {
  claude: `---
name: security-reviewer
description: Reviews code changes for security issues. Use after any change that touches sign-in, input handling or secrets.
tools: Read, Grep, Glob, mcp__github, mcp__sentry
model: opus
---

You are a security reviewer for a web application. This is a sample file.

- Check every new endpoint for authentication and authorization.
- Flag unvalidated input that reaches SQL, the shell or HTML.
- Never print secrets; refer to them by name.
- Rank findings by how likely and how harmful they are.
`,
  copilot: `---
name: Docs helper
description: Keeps the README and API docs in step with the code.
tools: ['codebase', 'search', 'editFiles', 'githubRepo', 'fetch']
model: GPT-5
---

Update documentation to match the current code. This is a sample file.

- Prefer short sentences and real examples.
- Run every command you document before writing it down.
- Link to the source file for each API you describe.
`,
};

/* ---------- Data ---------- */
function roState() {
  return (state.roles ||= { items: [] });
}
function roCanUse(role) {
  if (!role) return false;
  if (role.starter) return true;
  return role.scope === "personal" ? role.owner === state.viewer : canAccessProject(role.project);
}
function roFind(id) {
  return RO_STARTERS.find((r) => r.id === id) || roState().items.find((r) => r.id === id && roCanUse(r));
}
function roPersonal() {
  return roState().items.filter((r) => r.scope === "personal" && r.owner === state.viewer);
}
function roProject(projectId) {
  return projectId && canAccessProject(projectId) ? roState().items.filter((r) => r.scope === "project" && r.project === projectId) : [];
}
/* Your customized Builder becomes your default; a starter you customized steps aside. */
function roDefault() {
  return roPersonal().find((r) => r.from === "starter-builder") || RO_STARTERS[0];
}
function roOptions(projectId) {
  const mine = roPersonal();
  const copied = new Set(mine.map((r) => r.from).filter(Boolean));
  const fallback = roDefault();
  return [fallback, ...mine.filter((r) => r !== fallback), ...roProject(projectId), ...RO_STARTERS.slice(1).filter((s) => !copied.has(s.id))];
}
function roGlyph(role, size = "") {
  const mark = typeof idMonogram === "function" ? idMonogram(role.name) : String(role.name || "?")[0].toUpperCase();
  return glyph({ color: role.color || "violet", icon: role.icon || "", mark, image: "" }, size);
}
function roProjectName(id) {
  return projects().find((p) => p.id === id)?.name || "the project";
}
function roAudience(role) {
  return role.starter ? "Starter" : role.scope === "project" ? `Shared with ${roProjectName(role.project)} members` : "Only you";
}
function roRuleCount(role) {
  const n = role.rules.length;
  return n ? `${n} ${n === 1 ? "rule" : "rules"}` : "No extra rules";
}
function roToolNames(role, key = "short") {
  return role.tools.map((t) => RO_TOOLS[t]?.[key]).filter(Boolean).join(", ");
}
function roModelLabel(role) {
  const spec = role.model || { mode: "default" };
  if (spec.mode !== "fixed") return RO_MODEL_MODES[spec.mode] || RO_MODEL_MODES.default;
  return spec.source && spec.model ? `${spec.model} · ${prSpec(spec.source).name}` : "Choose a model";
}
function roBlocked(role) {
  const spec = role.model || {};
  return spec.mode === "fixed" && spec.source && prKnown(spec.source) && !mdAllowed(spec.source, spec.model);
}

/* The model a role starts with. Tiers pick the best model you can actually use, preferring
   your default's source and lab; a turned-off model selects nothing, so the choice waits. */
function roResolve(role, projectId, targetKind = "managed") {
  const spec = role.model || { mode: "default" };
  if (spec.mode === "fixed") {
    if (!spec.source || !prKnown(spec.source) || !PR_SOURCES[spec.source].models.includes(spec.model)) return { source: "", model: "", none: true };
    if (!mdAllowed(spec.source, spec.model)) return { source: "", model: "", blocked: { source: spec.source, model: spec.model } };
    return { source: spec.source, model: spec.model };
  }
  const fallback = prDefaultChoice(projectId);
  if (!RO_MODEL_MODES[spec.mode] || spec.mode === "default") return fallback;
  const fits = (m) => (spec.mode === "context" ? !!mdModel(m).long : mdModel(m).tier === spec.mode);
  const usable = (id) => prKnown(id) && (id === "veltic" || prConnection(id).status === "connected") && (prHosted(id) || targetKind !== "managed");
  const price = (m) => (mdModel(m).price || [0, 0])[1];
  const lab = mdModel(fallback.model).lab;
  const sources = [...new Set([fallback.source, ...prSourceIds("tool"), ...prSourceIds("api"), "veltic"])].filter((id) => id && usable(id));
  for (const source of sources) {
    const models = PR_SOURCES[source].models.filter((m) => mdAllowed(source, m) && fits(m));
    models.sort((a, b) => (mdModel(b).lab === lab) - (mdModel(a).lab === lab) || (spec.mode === "fast" ? price(a) - price(b) : price(b) - price(a)));
    if (models.length) return { source, model: models[0] };
  }
  return { source: "", model: "", none: true };
}
function roNow(role, projectId) {
  const r = roResolve(role, projectId);
  if (r.blocked) return `${r.blocked.model} is off in ${stOrganization().name}`;
  if (!r.source) return "Nothing you can use fits yet";
  return `${r.model} · ${prSpec(r.source).name}`;
}

/* ---------- Start agent ---------- */
function roStartMarkup(form) {
  const projectId = form.elements.project?.value;
  const options = roOptions(projectId);
  const selected = options.some((r) => r.id === form.dataset.roRole) ? form.dataset.roRole : roDefault().id;
  form.dataset.roRole = selected;
  const chip = (role) => {
    const shared = role.scope === "project";
    return `<label class="ro-chip" title="${esc(role.purpose)}"><input type="radio" name="role" value="${esc(role.id)}" ${role.id === selected ? "checked" : ""} ${shared ? `aria-label="${esc(role.name)}, shared with ${esc(roProjectName(role.project))} members"` : ""}>${roGlyph(role, "small")}<span>${esc(role.name)}</span>${shared ? `<span class="ro-chip-shared" aria-hidden="true">${ico("users", 11)}</span>` : ""}</label>`;
  };
  return `<fieldset class="ro-start" id="ro-start"><legend>Start from</legend><div class="ro-chips">${options.map(chip).join("")}<button type="button" class="ro-chip-new" data-action="ro-new" data-from="start">${ico("plus", 12)}New role…</button></div><div class="ro-summary-slot" aria-live="polite">${roSummaryMarkup(form)}</div></fieldset>`;
}
function roSummaryMarkup(form) {
  const role = roFind(form.dataset.roRole);
  if (!role) return "";
  const res = form.roResolved;
  const warn = res?.blocked
    ? prWarn(`This role’s model, ${res.blocked.model} through ${prSpec(res.blocked.source).name}, isn’t allowed in ${stOrganization().name}. Choose a model to continue.`)
    : res?.none
      ? prWarn("No model you can use fits this role. Choose one to continue.")
      : "";
  if (role.id === roDefault().id && role.starter) return warn;
  const bits = [roRuleCount(role), roToolNames(role), role.mode && role.mode !== "build" ? `${RO_WORK_MODES[role.mode]} mode` : ""].filter(Boolean);
  const open = form.dataset.roDetails === "open";
  return `<div class="ro-summary"><p>${roGlyph(role, "small")}<span><strong>${esc(role.name)}</strong> role · ${esc(bits.join(" · "))}</span></p><div class="ro-summary-actions"><button type="button" class="link-button" data-action="ro-details" aria-expanded="${open}" aria-controls="ro-details">Details</button>${role.id === roDefault().id ? "" : `<button type="button" class="link-button" data-action="ro-clear" aria-label="Clear role and use ${esc(roDefault().name)}">Clear</button>`}</div></div>${warn}<div class="ro-details" id="ro-details" ${open ? "" : "hidden"}>${roDetailsMarkup(role, form.elements.project?.value)}</div>`;
}
function roDetailsMarkup(role, projectId, { snapshot = false } = {}) {
  const facts = [
    ["Model", `${roModelLabel(role)}${role.model?.mode && role.model.mode !== "fixed" && !snapshot ? ` · now ${roNow(role, projectId)}` : ""}`],
    ["Work mode", RO_WORK_MODES[role.mode || ""]],
    ["Spending limit", role.limit ? money(role.limit) : "Project default"],
    ["Runs on", RO_TARGETS[role.target || ""]],
    ["Tools", roToolNames(role, "name") || "None"],
    ["Skills", role.skills.map((s) => RO_SKILLS[s]?.name).filter(Boolean).join(", ") || "None"],
  ];
  return `${role.purpose ? `<p class="ro-purpose">${esc(role.purpose)}</p>` : ""}<dl class="ro-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${role.rules.length ? `<ol class="ro-rules-list">${role.rules.map((r) => `<li>${esc(r.text)}</li>`).join("")}</ol>` : ""}`;
}
/* The summary settles in when the role changes, not when Details opens or a model changes. */
function roRenderSummary(form) {
  const slot = form?.querySelector(".ro-summary-slot");
  if (!slot) return;
  slot.innerHTML = roSummaryMarkup(form);
  const summary = slot.querySelector(".ro-summary");
  if (summary && form.dataset.roShown === form.dataset.roRole) summary.style.animation = "none";
  form.dataset.roShown = form.dataset.roRole;
}
function roRenderStart(form) {
  const start = form?.querySelector("#ro-start");
  if (start) start.outerHTML = roStartMarkup(form);
}
function roApply(form, id) {
  const role = roFind(id);
  if (!role) return;
  form.dataset.roRole = role.id;
  if (role.target) {
    const radio = form.querySelector(`.cm-run-option[data-kind="${role.target}"] input[name="executionTarget"]`);
    if (radio && !radio.disabled && !radio.checked) {
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
  const limit = form.elements.limit;
  const wanted = role.limit || (typeof stDefaults === "function" ? stDefaults(form.elements.project?.value).limit : 10);
  if (limit && LIMIT_OPTIONS.includes(Number(wanted)) && limit.value !== String(wanted)) {
    limit.value = String(wanted);
    limit.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const res = roResolve(role, form.elements.project?.value, typeof prTargetKind === "function" ? prTargetKind(form) : "managed");
  form.roResolved = res;
  form.roApplying = true;
  if (typeof mpSet === "function") mpSet(form, res.source, res.model);
  form.roApplying = false;
  roRenderSummary(form);
}

/* ---------- Settings: lists ---------- */
function roRow(role) {
  const label = esc(role.name);
  const actions = role.starter
    ? `<button type="button" class="button small ghost" data-action="ro-export" data-role="${esc(role.id)}" aria-label="Export ${label}">Export</button><button type="button" class="button small" data-action="ro-customize" data-role="${esc(role.id)}" aria-label="Customize ${label}">Customize</button>`
    : `<button type="button" class="button small ghost" data-action="ro-export" data-role="${esc(role.id)}" aria-label="Export ${label}">Export</button><button type="button" class="button small" data-action="ro-edit" data-role="${esc(role.id)}" aria-label="Edit ${label}">Edit</button>`;
  const meta = [roModelLabel(role), roRuleCount(role), roToolNames(role)].filter(Boolean).join(" · ");
  return `<li class="ro-row" data-role="${esc(role.id)}">${roGlyph(role)}<div class="ro-row-copy"><strong>${label}${roBlocked(role) ? `<span class="md-tag ro-tag-warn">Model off in ${esc(stOrganization().name)}</span>` : ""}</strong><small>${esc(role.purpose || "No purpose yet")}</small><small class="ro-row-meta">${esc(meta)}</small></div><div class="ro-row-actions">${actions}</div></li>`;
}
function roSettings(scope, project) {
  const shared = scope === "project";
  const list = shared ? roProject(project.id) : roPersonal();
  const data = shared ? `data-scope="project" data-project="${esc(project.id)}"` : 'data-scope="personal"';
  const intro = shared
    ? `Shared with everyone in ${esc(project.name)}. Anyone can start from these; each agent stays private to whoever starts it.`
    : "Reusable setups for new agents: a model, rules, tools and skills. Pick one when you start an agent, or export it to Claude Code, Codex, Copilot or OpenCode.";
  const empty = `<div class="ro-empty"><p>${shared ? `No shared roles in ${esc(project.name)} yet. A shared role gives everyone the same review or release routine.` : "No roles of your own yet. Customize a starter below, write one, or import one you already use."}</p></div>`;
  const starters = shared ? "" : `<section class="ro-starters" aria-labelledby="ro-starters-h"><h3 id="ro-starters-h">Starters</h3><p class="st-help">Use them as they are when you start an agent, or customize a copy.</p><ul class="ro-list" aria-label="Starter roles">${RO_STARTERS.filter((s) => !roPersonal().some((r) => r.from === s.id)).map(roRow).join("")}</ul></section>`;
  return `<p class="st-intro">${intro}</p><header class="ro-list-head"><h3>${shared ? `${esc(project.name)} roles` : "Your roles"}</h3><div class="ro-list-actions"><button type="button" class="button small ghost" data-action="ro-import" ${data}>${ico("upload", 13)}Import</button><button type="button" class="button small" data-action="ro-new" ${data}>${ico("plus", 13)}New role</button></div></header>${list.length ? `<ul class="ro-list" aria-label="${shared ? `${esc(project.name)} roles` : "Your roles"}">${list.map(roRow).join("")}</ul>` : empty}${starters}`;
}

/* ---------- Editor ---------- */
function roScopeOptions(selected) {
  const options = [["personal", "Only you"], ...projects().map((p) => [`project:${p.id}`, `Everyone in ${p.name}`])];
  return options.map(([value, label]) => `<option value="${esc(value)}" ${value === selected ? "selected" : ""}>${esc(label)}</option>`).join("");
}
function roLayerId(scope) {
  return scope.startsWith("project:") ? `roledef:project:${scope.slice(8)}` : "roledef:personal";
}
function roEditorBody(role, scope) {
  const spec = role.model || { mode: "default" };
  const fixed = spec.mode === "fixed";
  const select = (name, options, value) => `<select name="${name}">${Object.entries(options).map(([id, label]) => `<option value="${esc(id)}" ${String(value ?? "") === id ? "selected" : ""}>${esc(label)}</option>`).join("")}</select>`;
  const limits = { "": "Project default", ...Object.fromEntries(LIMIT_OPTIONS.map((v) => [String(v), money(v)])) };
  const layer = roLayerId(scope);
  const rules = role.rules.length ? role.rules : [{ id: "", text: "" }];
  const checks = (name, items, chosen) => Object.entries(items).map(([id, item]) => `<label class="ro-check"><input type="checkbox" name="${name}" value="${id}" ${chosen.includes(id) ? "checked" : ""}><span><strong>${esc(item.name)}</strong><small>${esc(item.note)}</small></span></label>`).join("");
  return `<form id="ro-form" class="ro-form" novalidate>
    <div class="ro-identity"><span class="ro-identity-glyph" aria-hidden="true">${roGlyph(role, "large")}</span><div class="ro-identity-fields">${field("Name", `<input name="name" value="${esc(role.name)}" required maxlength="40" autocomplete="off" placeholder="e.g. Release captain">`)}${field("Purpose", `<input name="purpose" value="${esc(role.purpose || "")}" maxlength="120" autocomplete="off" placeholder="One line on what this role is for">`)}</div></div>
    <div class="ro-look"><fieldset class="ro-swatches"><legend>Colour</legend><div>${Object.entries(ID_COLORS).map(([id, c]) => `<label class="ro-swatch" title="${esc(c.name)}"><input type="radio" name="color" value="${id}" ${id === (role.color || "violet") ? "checked" : ""} aria-label="${esc(c.name)}"><span class="id-swatch ${id}" aria-hidden="true"></span></label>`).join("")}</div></fieldset><fieldset class="ro-icons"><legend>Icon</legend><div><label class="ro-icon" title="Letter"><input type="radio" name="icon" value="" ${role.icon ? "" : "checked"} aria-label="Letter"><span aria-hidden="true">${esc(String(role.name || "A")[0].toUpperCase())}</span></label>${RO_ICONS.map((icon) => `<label class="ro-icon"><input type="radio" name="icon" value="${icon}" ${role.icon === icon ? "checked" : ""} aria-label="${icon}"><span aria-hidden="true">${icon}</span></label>`).join("")}</div></fieldset></div>
    ${field("Who can use it", `<select name="scope">${roScopeOptions(scope)}</select>`).replace("</label>", `<small class="st-inherited-value ro-scope-note">${scope === "personal" ? "Only you see it." : "Members can start from it. Each agent stays private to whoever starts it."}</small></label>`)}
    <section class="ro-section">${field("Model", select("modelMode", RO_MODEL_MODES, spec.mode || "default"))}<div class="ro-fixed" ${fixed ? "" : "hidden"}>${mpField({ source: fixed ? spec.source || "" : "", model: fixed ? spec.model || "" : "", label: "Specific model" })}</div><p class="ro-model-now meta" aria-live="polite"></p></section>
    <div class="ro-grid">${field("Work mode", select("mode", RO_WORK_MODES, role.mode || ""))}${field("Spending limit", select("limit", limits, role.limit ? String(role.limit) : ""))}${field("Runs on", select("target", RO_TARGETS, role.target || ""))}</div>
    <section class="mem-editor ro-rules" data-layer="${esc(layer)}" data-required="false" aria-labelledby="ro-rules-h"><header><h3 id="ro-rules-h">Instructions</h3><span class="meta">Added after your personal rules, before the agent’s own</span></header><ol class="mem-rules">${rules.map((r, i) => memRuleRow(r, i, { editable: true, allowRequired: false, layerId: layer })).join("")}</ol><button type="button" class="button small ghost mem-add" data-action="mem-add">${ico("plus", 13)}Add a rule</button></section>
    <fieldset class="ro-checks"><legend>Tools</legend><div class="ro-check-grid">${checks("tool", RO_TOOLS, role.tools)}</div><p class="st-help">Samples. In Veltic each tool connects once in your settings and reaches only the agent’s workspace.</p></fieldset>
    <fieldset class="ro-checks"><legend>Skills</legend><div class="ro-check-grid">${checks("skill", RO_SKILLS, role.skills)}</div></fieldset>
  </form>`;
}
function roEdit(id, { from = ui.roFrom, scope, project, starter } = {}) {
  ui.roFrom = from || { kind: "settings", scope: "personal" };
  const existing = id ? roState().items.find((r) => r.id === id && roCanUse(r)) : null;
  const base = existing || (starter ? RO_STARTERS.find((s) => s.id === starter) : null) || { name: "", purpose: "", color: "violet", icon: "", model: { mode: "default" }, rules: [], tools: [], skills: [], mode: "", limit: null, target: "" };
  const role = { ...base, rules: base.rules.map((r) => ({ ...r, id: "" })) };
  const roleScope = existing ? (existing.scope === "project" ? `project:${existing.project}` : "personal") : scope === "project" && project ? `project:${project}` : "personal";
  ui.roEdit = { id: existing?.id || null, from: starter || existing?.from || null, owner: state.viewer };
  const title = existing ? `Edit ${existing.name}` : starter ? `Customize ${base.name}` : "New role";
  const back = ui.roFrom.kind === "start" ? "Back to Start agent" : "Cancel";
  openDialog(title, `<div class="ro-content">${roEditorBody(role, roleScope)}</div>`, `${existing ? `<button type="button" class="button ghost danger ro-delete" data-action="ro-delete" data-role="${esc(existing.id)}">${ico("trash", 13)}Delete</button>` : ""}<button type="button" class="button" data-action="ro-cancel">${back}</button><button type="submit" class="button primary" form="ro-form">${existing ? "Save role" : "Create role"}</button>`);
  roEditorSync(dialog.querySelector("#ro-form"));
  dialog.querySelector('#ro-form input[name="name"]')?.focus();
}
function roEditorDraft(form) {
  const data = new FormData(form);
  return {
    name: String(data.get("name") || "").trim(),
    color: ID_COLORS[data.get("color")] ? String(data.get("color")) : "violet",
    icon: RO_ICONS.includes(String(data.get("icon"))) ? String(data.get("icon")) : "",
    mode: String(data.get("modelMode") || "default"),
    source: String(data.get("aiSource") || ""),
    model: String(data.get("model") || ""),
    scope: String(data.get("scope") || "personal"),
  };
}
function roEditorSync(form) {
  if (!form) return;
  const d = roEditorDraft(form);
  form.querySelector(".ro-identity-glyph").innerHTML = roGlyph({ name: d.name || "Role", color: d.color, icon: d.icon }, "large");
  const letter = form.querySelector('.ro-icon input[value=""] + span');
  if (letter) letter.textContent = (d.name || "A")[0].toUpperCase();
  const fixed = form.querySelector(".ro-fixed");
  fixed.hidden = d.mode !== "fixed";
  const probe = { model: d.mode === "fixed" ? { mode: "fixed", source: d.source, model: d.model } : { mode: d.mode } };
  const project = d.scope.startsWith("project:") ? d.scope.slice(8) : currentProject()?.id;
  const now = form.querySelector(".ro-model-now");
  const blocked = d.mode === "fixed" && d.source && !mdAllowed(d.source, d.model);
  now.classList.toggle("warn", blocked);
  now.textContent = d.mode === "fixed" && !d.source ? "Choose the model this role should use." : blocked ? `${d.model} is off in ${stOrganization().name}. Agents from this role will wait for a model choice.` : d.mode === "default" ? `Agents use your default for new agents · now ${roNow(probe, project)}.` : `Picked when an agent starts, from what you can use · now ${roNow(probe, project)}.`;
  const editor = form.querySelector(".ro-rules");
  const layer = roLayerId(d.scope);
  if (editor.dataset.layer !== layer) {
    editor.dataset.layer = layer;
    for (const field of editor.querySelectorAll(".mem-rule textarea")) memLintRow(field);
  }
  form.querySelector(".ro-scope-note").textContent = d.scope === "personal" ? "Only you see it." : "Members can start from it. Each agent stays private to whoever starts it.";
}
function roSubmit(form, data) {
  const value = (name) => String(data.get(name) || "").trim();
  const name = form.elements.name;
  name.setCustomValidity(value("name") ? "" : "Give the role a name.");
  if (!name.checkValidity()) return name.reportValidity(), name.focus(), true;
  const rules = [...form.querySelectorAll(".mem-rule textarea")].map((t) => t.value.replace(/\s+/g, " ").trim()).filter(Boolean);
  for (const text of rules) {
    const error = memLint(text).find((i) => i.level === "error");
    if (!error) continue;
    [...form.querySelectorAll(".mem-rule textarea")].find((t) => t.value.replace(/\s+/g, " ").trim() === text)?.focus();
    notify(error.kind === "secret" ? "Remove the credential before saving. Keep secrets in app setup." : "Remove the hidden characters before saving.");
    return true;
  }
  const mode = RO_MODEL_MODES[value("modelMode")] ? value("modelMode") : "default";
  let model = { mode };
  if (mode === "fixed") {
    const source = value("aiSource"), id = value("model");
    if (!prKnown(source) || !PR_SOURCES[source].models.includes(id)) return notify("Choose the model this role should use, or use your default."), form.querySelector(".mp-trigger")?.focus(), true;
    if (!mdAllowed(source, id)) return notify(`${stOrganization().name} doesn’t allow ${id}. Choose another model.`), true;
    model = { mode, source, model: id };
  }
  const scope = value("scope");
  const project = scope.startsWith("project:") ? scope.slice(8) : null;
  if (project && !canAccessProject(project)) return true;
  const limit = Number(value("limit"));
  const fields = {
    name: value("name").slice(0, 40),
    purpose: value("purpose").slice(0, 120),
    color: ID_COLORS[value("color")] ? value("color") : "violet",
    icon: RO_ICONS.includes(value("icon")) ? value("icon") : "",
    scope: project ? "project" : "personal",
    project,
    model,
    rules: rules.map((text) => ({ id: uid("rule"), text })),
    tools: data.getAll("tool").filter((t) => RO_TOOLS[t]),
    skills: data.getAll("skill").filter((s) => RO_SKILLS[s]),
    mode: RO_WORK_MODES[value("mode")] && value("mode") ? value("mode") : "",
    limit: LIMIT_OPTIONS.includes(limit) ? limit : null,
    target: RO_TARGETS[value("target")] ? value("target") : "",
  };
  const existing = ui.roEdit?.id && roState().items.find((r) => r.id === ui.roEdit.id && roCanUse(r));
  let role;
  if (existing) {
    role = Object.assign(existing, fields, { v: (existing.v || 1) + 1, updatedAt: Date.now(), by: state.viewer });
  } else {
    role = { id: uid("role"), owner: state.viewer, from: ui.roEdit?.from || null, v: 1, createdAt: Date.now(), updatedAt: Date.now(), by: state.viewer, ...fields };
    roState().items.push(role);
  }
  save();
  notify(existing ? `${role.name} saved. Agents already running keep the version they started with.` : `${role.name} created.`);
  roBack(role.id);
  return true;
}
function roBack(roleId) {
  const from = ui.roFrom || { kind: "settings", scope: "personal" };
  ui.roEdit = null;
  if (from.kind === "start") return roReturnToStart(roleId);
  ui.stSkipDraft = true;
  if (from.scope === "project" && from.project) stOpen("project", from.project, "roles");
  else stOpen("personal", state.viewer, "roles");
  const row = roleId && dialog.querySelector(`.ro-row[data-role="${roleId}"]`);
  if (row) row.classList.add("is-new"), row.querySelector("button:last-child")?.focus();
}

/* Leaving Start agent for the role editor keeps the draft; returning restores it. */
function roLeaveStart(form) {
  const values = Object.fromEntries(["name", "prompt", "collaborator"].map((n) => [n, form.elements.namedItem(n)?.value || ""]));
  ui.roFrom = { kind: "start", project: form.elements.project?.value, task: form.dataset.task || "", values, repos: [...form.querySelectorAll('input[name="repos"]:checked')].map((b) => b.value), role: form.dataset.roRole };
}
function roReturnToStart(roleId) {
  const back = ui.roFrom;
  ui.roFrom = null;
  newAgent(back.project, undefined, back.task || undefined);
  const form = dialog.querySelector("#new-agent-form");
  if (!form) return;
  for (const [name, value] of Object.entries(back.values)) {
    const input = form.elements.namedItem(name);
    if (input && !(input instanceof RadioNodeList)) input.value = value;
  }
  form.querySelectorAll('input[name="repos"]').forEach((box) => (box.checked = back.repos.includes(box.value)));
  const id = roleId && roFind(roleId) ? roleId : back.role;
  form.dataset.roRole = id;
  roRenderStart(form);
  if (id !== roDefault().id) roApply(form, id);
  form.querySelector(`input[name="role"][value="${CSS.escape(id)}"]`)?.focus();
}

/* ---------- Import ---------- */
function roYaml(value) {
  const v = String(value).trim();
  if (!v) return "";
  if (/^\[.*\]$/.test(v)) return v.slice(1, -1).split(",").map((s) => s.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean);
  if (v === "true" || v === "false") return v === "true";
  return v.replace(/^['"]|['"]$/g, "");
}
function roFrontmatter(text) {
  const match = String(text).replace(/\r/g, "").match(/^\s*---\n([\s\S]*?)\n---[ \t]*\n?([\s\S]*)$/);
  if (!match) return null;
  const meta = {};
  let key = null;
  for (const line of match[1].split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const top = line.match(/^([\w.-]+):\s*(.*)$/);
    const item = line.match(/^\s+-\s+(.*)$/);
    const nested = line.match(/^\s+([\w.-]+):\s*(.*)$/);
    if (top) (key = top[1]), (meta[key] = roYaml(top[2]));
    else if (item && key) (Array.isArray(meta[key]) ? meta[key] : (meta[key] = [])).push(roYaml(item[1]));
    else if (nested && key) {
      if (!meta[key] || typeof meta[key] !== "object" || Array.isArray(meta[key])) meta[key] = {};
      meta[key][nested[1]] = roYaml(nested[2]);
    }
  }
  return { meta, body: match[2] };
}
function roHuman(text) {
  const words = String(text).replace(/[-_]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "";
}
function roMapModel(raw) {
  const text = String(raw || "").trim();
  if (!text || /^(inherit|default)$/i.test(text)) return { model: { mode: "default" }, note: text ? `“${text}” → your default model` : "No model in the file → your default model" };
  const lower = text.toLowerCase();
  const labs = new Set(MD_MODELS.map((m) => m.lab));
  const exact = MD_MODELS.find((m) => m.id.toLowerCase() === lower);
  const lab = exact?.lab || Object.entries(RO_LAB_WORDS).find(([id, re]) => labs.has(id) && re.test(lower))?.[0];
  if (!lab) return { model: { mode: "fixed", source: "", model: "" }, note: `“${text}” isn’t in the catalog → choose a model` };
  const words = lower.split(/[^a-z0-9.]+/).filter((w) => w.length > 1);
  const score = (m) => words.filter((w) => m.id.toLowerCase().includes(w)).length;
  const match = exact || MD_MODELS.filter((m) => m.lab === lab).sort((a, b) => score(b) - score(a) || (b.tier === "deep") - (a.tier === "deep"))[0];
  const offering = Object.keys(PR_SOURCES).filter((id) => PR_SOURCES[id].models.includes(match.id));
  const source = offering.find((id) => PR_SOURCES[id].kind === "tool" && prConnection(id).status === "connected") || (offering.includes("veltic") ? "veltic" : offering[0]);
  return { model: { mode: "fixed", source, model: match.id }, note: `“${text}” → ${match.id}${exact ? "" : " (closest in the catalog)"}` };
}
function roParse(text) {
  const front = roFrontmatter(text);
  if (!front) return { error: String(text).trim() ? "This doesn’t start with a --- frontmatter block. Paste the whole agent file." : "" };
  const { meta, body } = front;
  const toolsMap = meta.tools && typeof meta.tools === "object" && !Array.isArray(meta.tools);
  const format = toolsMap || /^(subagent|primary|all)$/.test(meta.mode || "") || String(meta.model || "").includes("/") ? "opencode" : Array.isArray(meta.tools) ? "copilot" : "claude";
  const listed = toolsMap ? Object.keys(meta.tools).filter((k) => meta.tools[k] !== false) : Array.isArray(meta.tools) ? meta.tools : String(meta.tools || "").split(",").map((t) => t.trim()).filter(Boolean);
  const words = [[/github/i, "github"], [/linear/i, "linear"], [/sentry/i, "sentry"], [/figma/i, "figma"], [/postgres|database|\bdb\b|sql/i, "postgres"], [/web ?fetch|web ?search|browser|playwright|^fetch$/i, "browser"]];
  const builtin = /^(read|grep|glob|bash|edit|multiedit|write|ls|list|todowrite|notebookedit|codebase|search|editfiles|runcommands|runtasks|problems|changes|usages|terminal|patch)$/i;
  const tools = [], builtins = [], unknown = [];
  for (const t of listed) {
    const hit = words.find(([re]) => re.test(t))?.[1];
    if (hit) !tools.includes(hit) && tools.push(hit);
    else if (builtin.test(t)) builtins.push(t);
    else unknown.push(t);
  }
  const edits = toolsMap ? meta.tools.write !== false || meta.tools.edit !== false : !listed.length || listed.some((t) => /^(edit|multiedit|write|editfiles|patch|notebookedit)$/i.test(t));
  const clean = (s) => s.replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim();
  const lines = body.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const bullets = lines.filter((l) => /^([-*•]|\d+[.)])\s+/.test(l)).map((l) => clean(l.replace(/^([-*•]|\d+[.)])\s+/, "")));
  const prose = lines.filter((l) => !/^([-*•]|\d+[.)])\s+/.test(l)).join(" ");
  const rules = (bullets.length ? bullets : prose.split(/(?<=[.!?])\s+/).map(clean)).filter((r) => r.length > 3).slice(0, 12).map((r) => r.slice(0, 280));
  const description = clean(String(meta.description || ""));
  const name = roHuman(meta.name || "") || roHuman(description.split(/\s+/).slice(0, 3).join(" ")) || "Imported role";
  const mapped = roMapModel(meta.model);
  return { format, name: name.slice(0, 40), purpose: (description.split(/(?<=[.!?])\s/)[0] || prose.split(/(?<=[.!?])\s/)[0] || "").slice(0, 120), model: mapped.model, modelNote: mapped.note, tools, builtins, unknown, mode: edits ? "" : "plan", rules };
}
function roImportPreview(parsed) {
  if (!parsed) return `<p class="ro-preview-empty">Paste an agent file, or use a sample, to see what Veltic understood.</p>`;
  if (parsed.error) return `<p class="pr-status warn">${ico("alert", 13)}<span>${esc(parsed.error)}</span></p>`;
  const role = { name: parsed.name, color: "violet", icon: "", purpose: parsed.purpose, model: parsed.model, rules: parsed.rules.map((text) => ({ text })), tools: parsed.tools, skills: [], mode: parsed.mode, limit: null, target: "" };
  const rows = [
    ["Detected", `${RO_FORMATS[parsed.format]} agent file`],
    ["Model", parsed.modelNote],
    ["Tools", [roToolNames(role, "name"), parsed.builtins.length ? `${parsed.builtins.join(", ")} are built into every workspace` : "", parsed.unknown.length ? `Not available in Veltic yet: ${parsed.unknown.join(", ")}` : ""].filter(Boolean).join(". ") || "None"],
    ["Work mode", parsed.mode === "plan" ? "Plan · the file allows no edits" : "Project default"],
    ["Rules", roRuleCount(role)],
  ];
  return `<div class="ro-preview-card"><p class="ro-preview-name">${roGlyph(role)}<span><strong>${esc(parsed.name)}</strong><small>${esc(parsed.purpose || "No description in the file")}</small></span></p><dl class="ro-facts">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${parsed.rules.length ? `<ol class="ro-rules-list">${parsed.rules.map((r) => `<li>${esc(r)}</li>`).join("")}</ol>` : ""}</div>`;
}
function roImport({ scope = "personal", project } = {}) {
  ui.roFrom = { kind: "settings", scope, project };
  const selected = scope === "project" && project ? `project:${project}` : "personal";
  openDialog(
    "Import a role",
    `<div class="ro-content ro-import"><form id="ro-import-form" novalidate><p class="st-intro">Paste a Claude Code subagent, a GitHub Copilot <code>.agent.md</code> or an OpenCode agent file. Veltic reads its name, description, model, tools and rules; nothing runs.</p><div class="ro-import-grid"><div>${field("Agent file", '<textarea name="source" id="ro-import-source" rows="12" spellcheck="false" placeholder="---&#10;name: reviewer&#10;description: …&#10;---"></textarea>')}<div class="ro-samples"><span class="meta">Use a sample:</span><button type="button" class="button small ghost" data-action="ro-sample" data-sample="claude">Claude Code subagent</button><button type="button" class="button small ghost" data-action="ro-sample" data-sample="copilot">Copilot agent</button></div></div><section class="ro-import-preview" aria-label="What Veltic understood" aria-live="polite">${roImportPreview(null)}</section></div>${field("Save to", `<select name="scope">${roScopeOptions(selected)}</select>`)}</form></div>`,
    `<button type="button" class="button" data-action="ro-cancel">Cancel</button><button type="submit" class="button primary" form="ro-import-form" disabled>Import role</button>`,
  );
}
function roImportSync(form) {
  const text = form.elements.source.value;
  const parsed = text.trim() ? roParse(text) : null;
  form.querySelector(".ro-import-preview").innerHTML = roImportPreview(parsed);
  dialog.querySelector('button[form="ro-import-form"]').disabled = !parsed || !!parsed.error;
}
function roImportSubmit(form, data) {
  const parsed = roParse(String(data.get("source") || ""));
  if (parsed.error) return notify(parsed.error || "Paste an agent file first."), true;
  const scope = String(data.get("scope") || "personal");
  const project = scope.startsWith("project:") ? scope.slice(8) : null;
  if (project && !canAccessProject(project)) return true;
  const role = { id: uid("role"), owner: state.viewer, from: null, v: 1, createdAt: Date.now(), updatedAt: Date.now(), by: state.viewer, name: parsed.name, purpose: parsed.purpose, color: "violet", icon: "", scope: project ? "project" : "personal", project, model: parsed.model, rules: parsed.rules.map((text) => ({ id: uid("rule"), text })), tools: parsed.tools, skills: [], mode: parsed.mode, limit: null, target: "", imported: parsed.format };
  roState().items.push(role);
  save();
  notify(`Imported ${role.name} from a ${RO_FORMATS[parsed.format]} file.${role.model.mode === "fixed" && !role.model.source ? " Choose its model before using it." : ""}`);
  ui.roFrom = { kind: "settings", scope: project ? "project" : "personal", project };
  roBack(role.id);
  return true;
}

/* ---------- Export ---------- */
function roSlug(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "role";
}
function roBody(role) {
  const out = [`You are ${role.name}. ${role.purpose || ""}`.trim(), ""];
  if (role.rules.length) out.push(...role.rules.map((r) => `- ${r.text}`), "");
  const skills = role.skills.map((s) => RO_SKILLS[s]).filter(Boolean);
  if (skills.length) out.push("## Skills", "", ...skills.map((s) => `- ${s.name}: ${s.note}.`), "");
  return out.join("\n");
}
function roExport(role, format) {
  const res = roResolve(role, currentProject()?.id);
  const model = res.model || "";
  const lab = mdModel(model).lab;
  const slug = roSlug(role.name);
  const edits = role.mode !== "plan" && role.mode !== "discuss";
  const description = role.purpose || `${role.name} role from Veltic.`;
  if (format === "claude") {
    const alias = lab === "anthropic" ? ["opus", "sonnet", "haiku"].find((w) => model.toLowerCase().includes(w)) || "inherit" : "inherit";
    const tools = ["Read", "Grep", "Glob", "Bash", ...(edits ? ["Edit", "Write"] : []), ...role.tools.map((t) => RO_TOOLS[t].claude)];
    return { path: `.claude/agents/${slug}.md`, text: `---\nname: ${slug}\ndescription: ${description}\ntools: ${tools.join(", ")}\nmodel: ${alias}\n---\n\n${roBody(role)}` };
  }
  if (format === "copilot") {
    const tools = ["codebase", "search", ...(edits ? ["editFiles", "runCommands"] : []), ...role.tools.map((t) => RO_TOOLS[t].copilot)];
    return { path: `.github/agents/${slug}.agent.md`, text: `---\nname: ${role.name}\ndescription: ${description}\ntools: [${tools.map((t) => `'${t}'`).join(", ")}]\n${model ? `model: ${model}\n` : ""}---\n\n${roBody(role)}` };
  }
  if (format === "opencode") {
    return { path: `.opencode/agent/${slug}.md`, text: `---\ndescription: ${description}\nmode: subagent\n${model ? `model: ${lab || "veltic"}/${roSlug(model)}\n` : ""}tools:\n  write: ${edits}\n  edit: ${edits}\n  bash: true\n---\n\n${roBody(role)}` };
  }
  const skills = role.skills.map((s) => [s, RO_SKILLS[s]]).filter(([, s]) => s);
  const parts = [`<!-- AGENTS.md: add this section -->\n## Role: ${role.name}\n\n${description}\n${role.rules.length ? `\n${role.rules.map((r) => `- ${r.text}`).join("\n")}\n` : ""}`];
  if (lab === "openai") parts.push(`<!-- ~/.codex/config.toml: optional profile -->\n[profiles.${slug}]\nmodel = "${roSlug(model)}"\n`);
  for (const [id, s] of skills) parts.push(`<!-- .agents/skills/${roSlug(s.name)}/SKILL.md -->\n---\nname: ${roSlug(s.name)}\ndescription: ${s.note}.\n---\n\nUse this skill when ${role.name.toLowerCase()} work needs it: ${s.note.toLowerCase()}.\n`);
  return { path: `AGENTS.md${skills.length ? " · .agents/skills/" : ""}`, text: parts.join("\n"), file: `${slug}-codex.md` };
}
function roExportDialog(id, format = ui.roFormat || "claude") {
  const role = roFind(id);
  if (!role) return;
  ui.roFormat = format;
  const file = roExport(role, format);
  openDialog(
    `Export ${role.name}`,
    `<div class="ro-content ro-export" data-role="${esc(role.id)}"><p class="st-intro">A copy of ${esc(role.name)} in the agent file each tool reads. Veltic keeps the role; editing the copy doesn’t change it.</p><div class="mem-harness ro-formats" role="radiogroup" aria-label="Export for">${Object.entries(RO_FORMATS).map(([fid, name]) => `<button type="button" role="radio" aria-checked="${fid === format}" data-action="ro-format" data-format="${fid}" data-role="${esc(role.id)}">${esc(name)}</button>`).join("")}</div><div class="ro-file"><header><code class="ro-path">${esc(file.path)}</code><div><button type="button" class="button small ghost" data-action="ro-copy">${ico("copy", 13)}Copy</button><button type="button" class="button small ghost" data-action="ro-download" data-role="${esc(role.id)}">${ico("download", 13)}Download</button></div></header><pre class="ro-code" tabindex="0" aria-label="Exported ${esc(RO_FORMATS[format])} file"><code>${esc(file.text)}</code></pre></div></div>`,
    `<button type="button" class="button primary" data-action="ro-cancel">Done</button>`,
  );
}

/* ---------- The agent's role ---------- */
function roAgentDialog(agentId) {
  const agent = ownAgents().find((a) => a.id === agentId);
  if (!agent?.role) return;
  const r = agent.role;
  const live = roFind(r.id);
  const snapshot = { ...r.snapshot, name: r.name, color: r.color, icon: r.icon };
  const changed = live && !live.starter && (live.v || 1) !== r.v;
  openDialog(
    `${r.name} role`,
    `<div class="ro-content"><p class="ro-preview-name">${roGlyph(snapshot)}<span><strong>${esc(r.name)}</strong><small>${esc(r.scope === "project" ? `Shared with ${roProjectName(r.project)} members` : r.scope === "starter" ? "Starter role" : "Your role")} · as ${esc(agent.name)} started</small></span></p>${roDetailsMarkup(snapshot, agent.project, { snapshot: true })}<p class="meta">${changed ? `${esc(r.name)} has changed since this agent started. New agents get the new version; this one keeps its copy.` : "This agent keeps the role as it was when it started. Its own instructions and settings can still change."}</p></div>`,
    `<button type="button" class="button" data-action="mem-effective" data-agent="${esc(agent.id)}">View instructions</button><button type="button" class="button primary" data-action="close">Done</button>`,
  );
}

/* ---------- Hooks ---------- */
/* Where Cancel and Save lead back to: the settings section that was open, else the role's own. */
function roSettingsFrom(roleId) {
  const st = dialog.open && dialog.querySelector("#st-form") ? ui.stSettings : null;
  if (st) return { kind: "settings", scope: st.scope === "project" ? "project" : "personal", project: st.scope === "project" ? st.id : undefined };
  const role = roleId && roFind(roleId);
  return role?.scope === "project" ? { kind: "settings", scope: "project", project: role.project } : { kind: "settings", scope: "personal" };
}
function roDialog(title) {
  dialog.classList.toggle("ro-dialog", !!dialog.querySelector(".ro-content"));
  const form = dialog.querySelector("#new-agent-form");
  if (title !== "Start an agent" || !form || form.querySelector("#ro-start")) return;
  const anchor = form.querySelector(".na-work .agent-project-context") || form.querySelector("#agent-project")?.closest(".field");
  if (anchor) anchor.insertAdjacentHTML("afterend", roStartMarkup(form));
  else form.querySelector(".na-work")?.insertAdjacentHTML("afterbegin", roStartMarkup(form));
}
function roRender() {
  const agent = currentAgent();
  if (route !== "agent" || !agent?.role || agent.role.id === "starter-builder") return;
  const model = document.querySelector(".workspace-title > p > span.workspace-model:not(.sep)");
  if (!model || model.parentElement.querySelector(".ro-agent-chip")) return;
  model.insertAdjacentHTML("afterend", `<span class="sep ro-sep" aria-hidden="true">·</span><button type="button" class="ro-agent-chip" data-action="ro-agent" data-id="${esc(agent.id)}" aria-label="${esc(agent.role.name)} role">${roGlyph({ ...agent.role }, "small")}<span>${esc(agent.role.name)}</span></button>`);
}
function roAction(el) {
  const { action } = el.dataset;
  if (!action?.startsWith("ro-")) return false;
  const role = el.dataset.role;
  if (action === "ro-new" || action === "ro-import") {
    const start = el.closest("#new-agent-form");
    if (start) roLeaveStart(start);
    const scope = start ? "personal" : el.dataset.scope || "personal";
    const from = start ? ui.roFrom : { kind: "settings", scope, project: el.dataset.project };
    if (action === "ro-import") roImport({ scope, project: el.dataset.project });
    else roEdit(null, { from, scope, project: el.dataset.project });
  }
  if (action === "ro-edit") roEdit(role, { from: roSettingsFrom(role) });
  if (action === "ro-customize") roEdit(null, { from: roSettingsFrom(), starter: role });
  if (action === "ro-cancel") roBack();
  if (action === "ro-export") (ui.roFrom = roSettingsFrom(role)), roExportDialog(role);
  if (action === "ro-format") {
    roExportDialog(role, el.dataset.format);
    dialog.querySelector(`[data-format="${el.dataset.format}"]`)?.focus();
  }
  if (action === "ro-copy") {
    const text = dialog.querySelector(".ro-code")?.textContent || "";
    const fail = () => notify("Copy isn’t available here. Select the text instead.");
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => notify("Copied the file."), fail);
    else fail();
  }
  if (action === "ro-download") {
    const target = roFind(role);
    if (target) {
      const file = roExport(target, ui.roFormat || "claude");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([file.text], { type: "text/markdown" }));
      link.download = file.file || file.path.split("/").pop();
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      notify(`Downloaded ${link.download}.`);
    }
  }
  if (action === "ro-sample") {
    const input = document.getElementById("ro-import-source");
    if (input) (input.value = RO_SAMPLES[el.dataset.sample] || ""), roImportSync(input.form), input.focus();
  }
  if (action === "ro-delete") {
    const target = roState().items.find((r) => r.id === role && roCanUse(r));
    if (target)
      openDialog(`Delete ${target.name}?`, `<div class="ro-content"><p>Agents that started from ${esc(target.name)} keep their copy of it.${target.scope === "project" ? ` Members of ${esc(roProjectName(target.project))} won’t see it when they start an agent.` : ""}</p></div>`, `<button type="button" class="button" data-action="ro-edit" data-role="${esc(target.id)}">Keep it</button><button type="button" class="button danger" data-action="ro-confirm-delete" data-role="${esc(target.id)}">Delete role</button>`);
  }
  if (action === "ro-confirm-delete") {
    const target = roState().items.find((r) => r.id === role && roCanUse(r));
    if (target) {
      roState().items = roState().items.filter((r) => r !== target);
      save();
      ui.roFrom = { kind: "settings", scope: target.scope, project: target.project };
      roBack();
      notify(`${target.name} deleted. Agents that used it keep their copy.`);
    }
  }
  if (action === "ro-details") {
    const form = el.closest("#new-agent-form");
    if (form) {
      form.dataset.roDetails = form.dataset.roDetails === "open" ? "" : "open";
      roRenderSummary(form);
      form.querySelector('[data-action="ro-details"]')?.focus();
    }
  }
  if (action === "ro-clear") {
    const form = el.closest("#new-agent-form");
    if (form) {
      const id = roDefault().id;
      form.querySelector(`input[name="role"][value="${CSS.escape(id)}"]`).checked = true;
      form.dataset.roDetails = "";
      roApply(form, id);
      form.querySelector(`input[name="role"][value="${CSS.escape(id)}"]`)?.focus();
    }
  }
  if (action === "ro-agent") roAgentDialog(el.dataset.id);
  return true;
}
function roSubmitHook(form, data) {
  if (form.id === "ro-form") return roSubmit(form, data);
  if (form.id === "ro-import-form") return roImportSubmit(form, data);
  return false;
}
function roCreated(agent, form, data) {
  const role = roFind(String(data?.get("role") || ""));
  if (!role) return;
  agent.role = {
    id: role.id,
    name: role.name,
    icon: role.icon || "",
    color: role.color || "violet",
    scope: role.starter ? "starter" : role.scope,
    project: role.scope === "project" ? role.project : null,
    v: role.v || 1,
    snapshot: { purpose: role.purpose, model: { ...role.model }, rules: role.rules.map((r) => ({ text: r.text })), tools: [...role.tools], skills: [...role.skills], mode: role.mode, limit: role.limit, target: role.target },
  };
  if (role.mode) agent.workMode = role.mode;
}
function roInit() {
  roState();
  /* Escape in a role editor opened from Start agent returns to the draft instead of losing it. */
  dialog.addEventListener("cancel", (e) => {
    if (ui.roFrom?.kind !== "start" || !dialog.querySelector("#ro-form")) return;
    e.preventDefault();
    roBack();
  });
  document.addEventListener("change", (e) => {
    const form = e.target.form;
    if (form?.id === "new-agent-form" && e.target.name === "role") {
      form.dataset.roDetails = "";
      return roApply(form, e.target.value);
    }
    if (form?.id === "new-agent-form" && e.target.id === "agent-project")
      return queueMicrotask(() => {
        const keep = roOptions(form.elements.project.value).some((r) => r.id === form.dataset.roRole);
        roRenderStart(form);
        if (!keep) roApply(form, roDefault().id);
      });
    if (form?.id === "ro-form") roEditorSync(form);
  });
  document.addEventListener("input", (e) => {
    const form = e.target.form;
    if (form?.id === "ro-form" && e.target.name === "name") roEditorSync(form);
    if (form?.id === "ro-import-form" && e.target.name === "source") roImportSync(form);
  });
  document.addEventListener("mp-change", (e) => {
    if (e.target.id === "ro-form") roEditorSync(e.target);
    if (e.target.id === "new-agent-form" && e.target.roResolved && !e.target.roApplying) {
      e.target.roResolved = null;
      roRenderSummary(e.target);
    }
  });
}
(window.MVP_FEATURES ||= []).unshift({ init: roInit, render: roRender, dialog: roDialog, action: roAction, submit: roSubmitHook, agentCreated: roCreated });
