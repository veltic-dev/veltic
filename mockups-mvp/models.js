/* Every model an agent can use, and the three ways to reach one: a subscription through the
   company's own coding tool, Veltic AI through the metered gateway, or your own API key.
   Illustrative model capabilities, plans and token prices based on research dated 2026-10-09,
   not a current provider catalog or pricing offer. Nothing here contacts a provider. */
const MD_COMPANIES = {
  veltic: { name: "Veltic" },
  anthropic: { name: "Anthropic", mark: "A", hue: 28 },
  openai: { name: "OpenAI", mark: "O", hue: 158 },
  google: { name: "Google", mark: "G", hue: 214 },
  xai: { name: "xAI", mark: "X" },
  github: { name: "GitHub", mark: "GH", hue: 262 },
  cursor: { name: "Cursor", mark: "C" },
  amazon: { name: "Amazon", mark: "Ki", hue: 36 },
  deepseek: { name: "DeepSeek", mark: "D", hue: 222 },
  moonshot: { name: "Moonshot AI", mark: "K", hue: 238 },
  alibaba: { name: "Alibaba", mark: "Q", hue: 276 },
  zai: { name: "Z.ai", mark: "Z", hue: 188 },
  mistral: { name: "Mistral", mark: "M", hue: 16 },
  minimax: { name: "MiniMax", mark: "MM", hue: 330 },
  xiaomi: { name: "Xiaomi", mark: "Mi", hue: 22 },
  openrouter: { name: "OpenRouter", mark: "OR", hue: 232 },
};
/* price: list dollars per million input and output tokens on Veltic AI. tier groups models for
   suggestions (frontier models are never suggested, only accepted); long marks a context window
   of a million tokens or more. */
const MD_MODELS = [
  { id: "Claude Opus 5.5", tier: "deep", long: true, lab: "anthropic", note: "Strong default for long agentic work", price: [4, 20] },
  { id: "Claude Sonnet 5.5", tier: "balanced", long: true, lab: "anthropic", note: "Fast, strong everyday coder", price: [2, 10] },
  { id: "Claude Haiku 5.5", tier: "fast", lab: "anthropic", note: "Quick, low-cost edits", price: [0.1, 0.5] },
  { id: "Claude Fable 5.1", tier: "frontier", long: true, lab: "anthropic", note: "Hardest reasoning, long-horizon runs", price: [10, 50] },
  { id: "GPT-6.1 Sol", tier: "deep", long: true, lab: "openai", note: "Codex’s pick for complex agentic coding", price: [2, 10] },
  { id: "GPT-6 Astra", tier: "frontier", long: true, lab: "openai", note: "OpenAI’s flagship for the hardest problems", price: [10, 50] },
  { id: "GPT-6 Luna", tier: "fast", long: true, lab: "openai", note: "Cheap, focused, high volume", price: [0.1, 0.5] },
  { id: "Gemini 3.1 Pro", tier: "deep", long: true, lab: "google", note: "Google’s newest Pro, in preview", price: [2, 12] },
  { id: "Gemini 3.8 Flash", tier: "fast", long: true, lab: "google", note: "Long tasks at Flash cost", price: [0.75, 3.75] },
  { id: "Grok 4.7", tier: "balanced", lab: "xai", note: "xAI’s flagship, Grok Build’s default", price: [2, 6] },
  { id: "Grok Build 0.1", tier: "fast", lab: "xai", note: "Fast, cheap agentic coding", price: [1, 2] },
  { id: "DeepSeek V4 Pro", tier: "deep", long: true, lab: "deepseek", note: "Open weights, hard repository tasks", price: [1.32, 3.96] },
  { id: "DeepSeek V4.1 Flash", tier: "fast", long: true, lab: "deepseek", note: "Most-used coding model, very cheap", price: [0.3, 1.2] },
  { id: "Kimi K3", tier: "deep", long: true, lab: "moonshot", note: "Frontier open weights, long runs", price: [3, 15] },
  { id: "Qwen3.8 Max", tier: "balanced", long: true, lab: "alibaba", note: "Alibaba’s flagship coder", price: [2, 6] },
  { id: "GLM-5.3", tier: "balanced", long: true, lab: "zai", note: "Open weights, long agentic runs", price: [1.4, 4.4] },
  { id: "GLM-5.3 Flash", tier: "fast", long: true, lab: "zai", note: "Fast and very cheap", price: [0.15, 0.5] },
  { id: "Mistral Medium 3.5", tier: "balanced", lab: "mistral", note: "Mistral’s agentic coder", price: [1.5, 7.5] },
  { id: "MiniMax-M3", tier: "balanced", long: true, lab: "minimax", note: "Multimodal, long-horizon agents", price: [0.3, 1.2] },
  { id: "MiMo-V2.6 Flash", tier: "fast", long: true, lab: "xiaomi", note: "Ultra-cheap, high volume", price: [0.14, 0.28] },
  { id: "Cursor Composer", tier: "balanced", lab: "cursor", note: "Cursor’s own model", veltic: false },
  { id: "Grok 4.7 Fast", tier: "fast", lab: "xai", note: "Plan-only fast Grok", veltic: false },
];
const MD_VELTIC = MD_MODELS.filter((m) => m.veltic !== false).map((m) => m.id);
/* Names used before the 2026-10-09 catalog, so saved agents and defaults keep working. */
const MD_RENAMED = {
  "Claude Sonnet": "Claude Sonnet 5.5", "Claude Opus": "Claude Opus 5.5", "Claude Haiku": "Claude Haiku 5.5", "GPT-5.6 Luna": "GPT-6 Luna",
  "Gemini 3 Pro": "Gemini 3.1 Pro", "Gemini 3 Flash": "Gemini 3.8 Flash", "DeepSeek 4.1 Flash": "DeepSeek V4.1 Flash", "Qwen 4 Coder": "Qwen3.8 Max",
  "GLM-5": "GLM-5.3", "Devstral 2": "Mistral Medium 3.5", "Grok Code Fast": "Grok Build 0.1",
};

/* hosted: false means the company has not confirmed its plan may run on a hosted platform,
   so it runs only on compute the developer controls (their cloud account or machines). */
const PR_SOURCES = {
  veltic: { name: "Veltic AI", kind: "managed", company: "veltic", models: MD_VELTIC, billing: "Veltic-billed API usage", detail: "Every major lab through Veltic’s metered gateway, on one bill. Counts toward each agent’s spending limit." },
  claude: { name: "Claude Code", kind: "tool", company: "anthropic", plan: "Claude", tier: "Pro or Max", tool: "Claude Code", models: ["Claude Opus 5.5", "Claude Sonnet 5.5", "Claude Haiku 5.5", "Claude Fable 5.1"], billing: "Your Claude subscription", detail: "Unmodified Claude Code, signed in through Anthropic’s own flow, which Anthropic permits on hosted platforms. Your plan’s limits apply; Fable needs Max." },
  codex: { name: "Codex", kind: "tool", company: "openai", plan: "ChatGPT", tier: "Plus, Pro or Business", tool: "Codex", models: ["GPT-6.1 Sol", "GPT-6 Astra", "GPT-6 Luna"], billing: "Your ChatGPT subscription", detail: "Official Codex with Sign in with ChatGPT. Your plan’s limits and the weekly cap you set for Veltic apply." },
  copilot: { name: "GitHub Copilot", kind: "tool", company: "github", plan: "GitHub Copilot", tier: "Pro, Pro+ or Business", tool: "Copilot CLI", models: ["Claude Sonnet 5.5", "Claude Opus 5.5", "GPT-6.1 Sol", "Gemini 3.1 Pro"], billing: "Your Copilot subscription", detail: "Copilot CLI with your own GitHub sign-in. Models draw on your plan’s AI credits. Separate from repository sync." },
  cursor: { name: "Cursor", kind: "tool", company: "cursor", plan: "Cursor", tier: "Pro, Pro+ or Ultra", tool: "Cursor CLI", models: ["Cursor Composer", "Claude Sonnet 5.5", "GPT-6.1 Sol", "Grok 4.7 Fast"], billing: "Your Cursor subscription", detail: "Cursor CLI with your own Cursor key, billed to your plan. Cursor permits its agent inside other products." },
  grok: { name: "Grok Build", kind: "tool", company: "xai", plan: "SuperGrok", tier: "SuperGrok or X Premium+", tool: "Grok Build", models: ["Grok 4.7", "Grok 4.7 Fast", "Grok Build 0.1"], billing: "Your SuperGrok subscription", detail: "xAI’s official Grok Build CLI with your own sign-in. Chat, Build and API use share your plan’s weekly pool.", hosted: false },
  antigravity: { name: "Antigravity CLI", kind: "tool", company: "google", plan: "Google AI", tier: "Pro or Ultra", tool: "Antigravity CLI", models: ["Gemini 3.1 Pro", "Gemini 3.8 Flash"], billing: "Your Google AI subscription", detail: "Google’s Antigravity CLI with your own Google sign-in. Google forbids reusing that sign-in in other tools.", hosted: false },
  mistral: { name: "Mistral Vibe", kind: "tool", company: "mistral", plan: "Mistral Vibe", tier: "Pro or Team", tool: "Vibe CLI", models: ["Mistral Medium 3.5"], billing: "Your Mistral Vibe subscription", detail: "Mistral’s Vibe CLI with your own Mistral sign-in.", hosted: false },
  kiro: { name: "Kiro", kind: "tool", company: "amazon", plan: "Kiro", tier: "Pro, Pro+ or Power", tool: "Kiro CLI", models: ["Claude Sonnet 5.5"], billing: "Your Kiro subscription", detail: "Amazon’s official Kiro CLI with your Kiro key, billed to your plan.", hosted: false },
  anthropic: { name: "Anthropic API key", kind: "api", company: "anthropic", models: ["Claude Opus 5.5", "Claude Sonnet 5.5", "Claude Haiku 5.5", "Claude Fable 5.1"], billing: "Your Anthropic API account", detail: "Bring your own key for a custom API agent. A Claude subscription is not an API key.", sample: "sk-ant-sample-veltic-demo" },
  openai: { name: "OpenAI API key", kind: "api", company: "openai", models: ["GPT-6.1 Sol", "GPT-6 Astra", "GPT-6 Luna"], billing: "Your OpenAI API account", detail: "Bring your own key. API billing is separate from a ChatGPT subscription.", sample: "sk-proj-sample-veltic-demo" },
  google: { name: "Google AI API key", kind: "api", company: "google", models: ["Gemini 3.1 Pro", "Gemini 3.8 Flash"], billing: "Your Google AI Studio account", detail: "A Gemini API key from Google AI Studio. Separate from a Google AI subscription.", sample: "AIza-sample-veltic-demo" },
  xai: { name: "xAI API key", kind: "api", company: "xai", models: ["Grok 4.7", "Grok Build 0.1"], billing: "Your xAI API account", detail: "An xAI API key. Separate from a SuperGrok subscription.", sample: "xai-sample-veltic-demo" },
  openrouter: { name: "OpenRouter key", kind: "api", company: "openrouter", models: MD_VELTIC, billing: "Your OpenRouter account", detail: "One key for models from every major lab. OpenRouter bills you at its rates.", sample: "sk-or-sample-veltic-demo" },
};
/* Coding plans whose terms allow only interactive use; their models stay on Veltic AI and keys. */
const MD_INTERACTIVE_ONLY = ["Kimi", "Z.ai", "MiniMax", "Qwen"];

function mdRenameModels(saved) {
  const rename = (m) => MD_RENAMED[m] || m;
  for (const agent of saved.agents || []) if (agent.model) agent.model = rename(agent.model);
  for (const choice of Object.values(saved.aiDefaults || {})) if (choice?.model) choice.model = rename(choice.model);
  if (saved.organization?.defaults?.model) saved.organization.defaults.model = rename(saved.organization.defaults.model);
  for (const project of saved.projects || []) if (project.agentDefaults?.model) project.agentDefaults.model = rename(project.agentDefaults.model);
  return saved;
}
function mdModel(id) {
  return MD_MODELS.find((m) => m.id === id) || { id, lab: "", note: "" };
}
function mdCompany(id) {
  return MD_COMPANIES[id] || { name: id || "" };
}
function mdMark(company) {
  if (company === "veltic") return '<span class="md-mark veltic" aria-hidden="true"><img src="favicon.svg" alt=""></span>';
  const c = mdCompany(company);
  return `<span class="md-mark ${c.hue === undefined ? "neutral" : ""}" style="--md-hue: ${c.hue ?? 0}" aria-hidden="true">${esc(c.mark || "?")}</span>`;
}
function mdDollars(n) {
  return "$" + (Number.isInteger(n) ? n : n.toFixed(2));
}
function mdPrice(id) {
  const p = mdModel(id).price;
  return p ? `${mdDollars(p[0])} · ${mdDollars(p[1])}` : "";
}
function mdPriceLong(id) {
  const p = mdModel(id).price;
  return p ? `${mdDollars(p[0])} in · ${mdDollars(p[1])} out per million tokens` : "";
}
function mdLabs(models) {
  return new Set(models.map((m) => mdModel(m).lab)).size;
}
/* Organization policy: the ways to pay and the labs the owner turned off. Labs added later
   start allowed. Existing agents keep their model until their owner changes it. */
const MD_KINDS = { tool: ["Subscriptions", "Members’ own coding plans. Each company bills them."], managed: ["Veltic AI", "Metered through Veltic and billed to the organization."], api: ["API keys", "Members’ own provider accounts, through Veltic’s gateway."] };
function mdPolicy() {
  const org = typeof stOrganization === "function" ? stOrganization() : {};
  return (org.models ||= { kindsOff: [], labsOff: [] });
}
function mdAllowed(source, model, policy = mdPolicy()) {
  const spec = PR_SOURCES[source];
  if (!spec) return true;
  return !policy.kindsOff.includes(spec.kind) && !policy.labsOff.includes(mdModel(model).lab || spec.company);
}
function mdLabIds() {
  return [...new Set(MD_MODELS.map((m) => m.lab))];
}
function mdAllowedCount(policy = mdPolicy()) {
  const pairs = Object.keys(PR_SOURCES).flatMap((id) => PR_SOURCES[id].models.map((m) => [id, m]));
  const models = (filter) => new Set(pairs.filter(filter).map(([, m]) => m)).size;
  return { allowed: models(([id, m]) => mdAllowed(id, m, policy)), total: models(() => true) };
}
function prModelFor(source, preferred) {
  const models = PR_SOURCES[source]?.models || [];
  const allowed = models.filter((m) => mdAllowed(source, m));
  return allowed.includes(preferred) ? preferred : allowed[0] || (models.includes(preferred) ? preferred : models[0] || preferred);
}
function prHosted(source) {
  return PR_SOURCES[source]?.hosted !== false;
}
function prSourceIds(kind) {
  return Object.keys(PR_SOURCES).filter((id) => PR_SOURCES[id].kind === kind);
}

/* ---------- Model picker ---------- */
/* A trigger mirrors its choice into hidden aiSource and model inputs; one popover serves
   every trigger. Choosing fires "mp-change" on the form. */
const MP_FILTERS = { all: "All", plans: "Subscriptions", veltic: "Veltic AI", keys: "API keys" };
let mpState = null;

function mpField({ source = "", model = "", label = "Model" } = {}) {
  const id = uid("mp");
  return `<div class="mp-field"><span class="mp-label" id="${id}-label">${esc(label)}</span><button type="button" class="mp-trigger" data-action="mp-open" aria-haspopup="dialog" aria-expanded="false" aria-labelledby="${id}-label ${id}-value"><span class="mp-trigger-inner" id="${id}-value">${mpTriggerInner(source, model)}</span>${ico("chevronD", 14)}</button><input type="hidden" name="aiSource" value="${esc(source)}"><input type="hidden" name="model" value="${esc(model)}"></div>`;
}
function mpVia(source, model) {
  const spec = prSpec(source);
  if (spec.retired) return `${spec.name} · no longer offered`;
  if (source === "veltic") return `Veltic AI · ${mdPrice(model)} per M tokens`;
  if (spec.kind === "tool") return `${spec.name} · ${prProfile()[source]?.label || "your subscription"}`;
  return spec.name;
}
function mpTriggerInner(source, model) {
  if (!source) return `<span class="md-mark empty" aria-hidden="true">${ico("sparkles", 13)}</span><span class="mp-copy"><strong>Choose a model</strong><small>Nothing selected yet</small></span>`;
  return `${mdMark(mdModel(model).lab || prSpec(source).company)}<span class="mp-copy"><strong>${esc(model)}</strong><small>${esc(mpVia(source, model))}</small></span>`;
}
function mpSync(form) {
  const inner = form?.querySelector(".mp-trigger-inner");
  if (inner) inner.innerHTML = mpTriggerInner(form.elements.aiSource.value, form.elements.model.value);
}
function mpMatches(text, query) {
  const haystack = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
}
function mpItems({ query = "", filter = "all" }) {
  const status = (id) => prConnection(id).status;
  const option = (source, model) => ({ source, model, text: [model, mdCompany(mdModel(model).lab).name, PR_SOURCES[source].name, PR_SOURCES[source].plan, mdModel(model).note].join(" ") });
  const from = (ids) => ids.flatMap((id) => PR_SOURCES[id].models.filter((model) => mdAllowed(id, model)).map((model) => option(id, model)));
  const groups = [
    { id: "plans", label: "Your subscriptions", options: from(prSourceIds("tool").filter((id) => status(id) !== "disconnected")) },
    { id: "veltic", label: "Veltic AI · pay as you go", options: from(["veltic"]) },
    { id: "keys", label: "Your API keys", options: from(prSourceIds("api").filter((id) => status(id) !== "disconnected")) },
  ]
    .filter((g) => filter === "all" || g.id === filter)
    .map((g) => ({ ...g, options: g.options.filter((o) => mpMatches(o.text, query)) }))
    .filter((g) => g.options.length);
  const connect = [...(["all", "plans"].includes(filter) ? prSourceIds("tool") : []), ...(["all", "keys"].includes(filter) ? prSourceIds("api") : [])]
    .filter((id) => status(id) === "disconnected" && PR_SOURCES[id].models.some((m) => mdAllowed(id, m)))
    .filter((id) => mpMatches([PR_SOURCES[id].name, PR_SOURCES[id].plan, mdCompany(PR_SOURCES[id].company).name, ...PR_SOURCES[id].models].join(" "), query));
  return { groups, connect };
}
function mpOption(o, index, current) {
  const spec = PR_SOURCES[o.source], model = mdModel(o.model), selected = o.source === current.source && o.model === current.model;
  const status = prConnection(o.source).status;
  const meta = o.source === "veltic" ? `${mdCompany(model.lab).name} · ${model.note}` : spec.kind === "tool" ? `${spec.name}${prHosted(o.source) ? "" : " · your compute only"}` : `${spec.name} · ${mdCompany(model.lab).name}`;
  const side = o.source === "veltic" ? `<span class="mp-price">${mdPrice(o.model)}</span>` : status !== "connected" ? `<span class="mp-state warn">${esc(prStatus(o.source))}</span>` : spec.kind === "tool" ? '<span class="mp-state">Included</span>' : '<span class="mp-state">Your key</span>';
  return `<div role="option" id="mp-o-${index}" class="mp-option ${selected ? "is-selected" : ""}" aria-selected="${selected}" data-source="${o.source}" data-model="${esc(o.model)}">${mdMark(model.lab)}<span class="mp-copy"><strong>${esc(o.model)}</strong><small>${esc(meta)}</small></span>${side}<span class="mp-check">${selected ? ico("check", 14) : ""}</span></div>`;
}
function mpConnectRow(id) {
  const spec = PR_SOURCES[id], pending = ui.prPending?.source === id && ui.prPending.owner === state.viewer;
  const title = spec.kind === "tool" ? spec.plan : spec.name;
  const line = spec.kind === "tool" ? `${spec.tool} · ${spec.models.join(", ")}` : id === "openrouter" ? `${spec.models.length} models from ${mdLabs(spec.models)} labs, one key` : spec.models.join(", ");
  const action = pending
    ? `<span class="mp-pending" role="status"><span class="boot-spinner" aria-hidden="true"></span>${spec.kind === "tool" ? "Signing in…" : "Saving key…"}</span>`
    : `<button type="button" class="button small" data-action="mp-connect" data-source="${id}" aria-label="${spec.kind === "tool" ? `Connect ${esc(spec.name)}` : `Add a sample ${esc(spec.name)}`}">${spec.kind === "tool" ? "Connect" : "Add sample key"}</button>`;
  return `<li class="mp-connect-row">${mdMark(spec.company)}<span class="mp-copy"><strong>${esc(title)}${prHosted(id) ? "" : '<span class="md-tag">Your compute only</span>'}</strong><small>${esc(line)}</small></span>${action}</li>`;
}
function mpShell() {
  const { allowed, total } = mdAllowedCount();
  const policy = allowed < total ? `${esc(stOrganization().name)} allows ${allowed} of ${total} models. ` : "";
  const kinds = Object.entries(MP_FILTERS).filter(([id]) => id === "all" || !mdPolicy().kindsOff.includes({ plans: "tool", veltic: "managed", keys: "api" }[id]));
  return `<div class="mp-head"><label class="mp-search">${ico("search", 14)}<input type="text" role="combobox" aria-label="Search models" aria-expanded="true" aria-controls="mp-list" aria-autocomplete="list" placeholder="Search models, labs or plans" autocomplete="off" spellcheck="false"></label><div class="mp-filters" role="group" aria-label="Show">${kinds.map(([id, label]) => `<button type="button" class="mp-filter" data-mp-filter="${id}" aria-pressed="${id === mpState.filter}">${label}</button>`).join("")}</div></div><div class="mp-body"></div><p class="mp-foot">${policy}Veltic AI list prices per million tokens, input · output, as of October 2026. Subscriptions follow each company’s plan limits.</p>`;
}
function mpRenderBody(focusCurrent = false) {
  const pop = document.getElementById("mp-pop");
  if (!pop || !mpState) return;
  const current = { source: mpState.form.elements.aiSource.value, model: mpState.form.elements.model.value };
  const { groups, connect } = mpItems(mpState);
  const flat = groups.flatMap((g) => g.options);
  if (focusCurrent) mpState.active = Math.max(0, flat.findIndex((o) => o.source === current.source && o.model === current.model));
  mpState.active = Math.min(Math.max(mpState.active, 0), Math.max(flat.length - 1, 0));
  let index = 0;
  const list = groups.map((g) => `<div role="group" class="mp-group" aria-labelledby="mp-g-${g.id}"><div class="mp-group-head" id="mp-g-${g.id}">${esc(g.label)}</div>${g.options.map((o) => mpOption(o, index++, current)).join("")}</div>`).join("");
  const query = mpState.query.trim();
  const empty = flat.length ? "" : `<p class="mp-empty">${query ? `No model matches “${esc(query)}”.` : "Nothing here yet."}${mpState.filter === "keys" || !query ? "" : " An OpenRouter key reaches models beyond this list."}</p>`;
  pop.querySelector(".mp-body").innerHTML = `<div id="mp-list" role="listbox" aria-label="Models">${list}</div>${empty}${connect.length ? `<section class="mp-connect" aria-labelledby="mp-connect-h"><h3 id="mp-connect-h">${mpState.filter === "keys" ? "Add an API key" : mpState.filter === "plans" ? "Connect a subscription" : "Connect a subscription or key"}</h3><ul>${connect.map(mpConnectRow).join("")}</ul></section>` : ""}`;
  for (const button of pop.querySelectorAll("[data-mp-filter]")) button.setAttribute("aria-pressed", String(button.dataset.mpFilter === mpState.filter));
  mpSetActive(focusCurrent);
}
/* On open, show the list from the top unless the current model is further down; then centre it. */
function mpSetActive(opening = false) {
  const pop = document.getElementById("mp-pop");
  const input = pop?.querySelector(".mp-search input");
  if (!input) return;
  const options = [...pop.querySelectorAll(".mp-option")];
  options.forEach((o, i) => o.classList.toggle("is-active", i === mpState.active));
  const active = options[mpState.active];
  if (active) input.setAttribute("aria-activedescendant", active.id);
  else input.removeAttribute("aria-activedescendant");
  if (!active) return;
  const body = pop.querySelector(".mp-body");
  if (!opening) return active.scrollIntoView({ block: "nearest" });
  const offset = active.getBoundingClientRect().bottom - body.getBoundingClientRect().top + body.scrollTop;
  if (offset <= body.clientHeight) body.scrollTop = 0;
  else active.scrollIntoView({ block: "center" });
}
function mpPlace() {
  const pop = document.getElementById("mp-pop");
  if (!pop?.matches(":popover-open") || !mpState?.trigger.isConnected) return;
  for (const key of ["top", "bottom", "left", "width", "maxHeight"]) pop.style[key] = "";
  if (matchMedia("(max-width: 600px)").matches) return;
  const box = mpState.trigger.getBoundingClientRect();
  const width = Math.min(460, innerWidth - 16);
  const below = innerHeight - box.bottom - 14, above = box.top - 14;
  const up = below < 380 && above > below;
  pop.style.width = `${width}px`;
  pop.style.left = `${Math.max(8, Math.min(box.right - width, innerWidth - width - 8))}px`;
  pop.style.maxHeight = `${Math.min(540, up ? above : below)}px`;
  if (up) pop.style.bottom = `${innerHeight - box.top + 6}px`;
  else pop.style.top = `${box.bottom + 6}px`;
}
function mpCreate() {
  const pop = document.createElement("div");
  pop.id = "mp-pop";
  pop.className = "mp-pop";
  pop.setAttribute("popover", "auto");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "Choose a model");
  pop.addEventListener("input", (e) => {
    if (!e.target.matches(".mp-search input")) return;
    mpState.query = e.target.value;
    mpState.active = 0;
    mpRenderBody();
  });
  pop.addEventListener("keydown", mpKeys);
  pop.addEventListener("click", (e) => {
    const filter = e.target.closest("[data-mp-filter]");
    if (filter) {
      mpState.filter = filter.dataset.mpFilter;
      mpState.active = 0;
      return mpRenderBody();
    }
    const option = e.target.closest(".mp-option");
    if (option) mpPick(option.dataset.source, option.dataset.model);
  });
  /* Options are not focusable: keep focus in the search box while choosing. */
  pop.addEventListener("mousedown", (e) => {
    if (e.target.closest(".mp-option")) e.preventDefault();
  });
  pop.addEventListener("focusout", (e) => {
    const next = e.relatedTarget;
    if (next && !pop.contains(next) && !next.contains(pop) && next !== mpState?.trigger) pop.hidePopover();
  });
  /* beforetoggle fires synchronously, before the click that caused a light dismiss arrives.
     Only a light dismiss (a press outside, including on the trigger) is remembered. */
  pop.addEventListener("beforetoggle", (e) => {
    if (e.newState !== "closed" || !mpState) return;
    mpState.closedAt = mpState.closing ? 0 : Date.now();
    mpState.closing = false;
  });
  pop.addEventListener("toggle", (e) => {
    mpState?.trigger.setAttribute("aria-expanded", String(e.newState === "open"));
    if (e.newState === "closed" && (pop.contains(document.activeElement) || document.activeElement === document.body)) mpState?.trigger.focus({ preventScroll: true });
  });
  return pop;
}
function mpOpen(trigger) {
  const form = trigger.closest("form") || document.getElementById(trigger.getAttribute("form"));
  if (!form?.elements.aiSource) return;
  const pop = document.getElementById("mp-pop") || mpCreate();
  const host = trigger.closest("dialog") || document.body;
  if (pop.parentElement !== host) host.append(pop);
  const same = mpState?.trigger === trigger;
  if (pop.matches(":popover-open")) {
    pop.hidePopover();
    if (same) return;
  }
  /* A press on the trigger light-dismisses the open picker before this click arrives. */
  if (same && Date.now() - (mpState.closedAt || 0) < 300) return;
  mpState = { trigger, form, query: "", filter: "all", active: 0 };
  pop.innerHTML = mpShell();
  pop.showPopover();
  mpPlace();
  mpRenderBody(true);
  pop.querySelector(".mp-search input").focus({ preventScroll: true });
}
function mpClose() {
  const pop = document.getElementById("mp-pop");
  if (!pop?.matches(":popover-open")) return;
  if (mpState) mpState.closing = true;
  pop.hidePopover();
}
function mpKeys(e) {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    return mpClose();
  }
  if (e.key === "Tab") {
    const focusable = [...e.currentTarget.querySelectorAll("input, button:not([disabled])")];
    const edge = e.shiftKey ? focusable[0] : focusable.at(-1);
    if (e.target === edge) {
      e.preventDefault();
      (e.shiftKey ? focusable.at(-1) : focusable[0])?.focus();
    }
    return;
  }
  if (!e.target.matches(".mp-search input")) return;
  const options = [...e.currentTarget.querySelectorAll(".mp-option")];
  if (["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(e.key)) {
    e.preventDefault();
    if (!options.length) return;
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 6, PageUp: -6 }[e.key];
    mpState.active = Math.abs(step) === 1 ? (mpState.active + step + options.length) % options.length : Math.min(options.length - 1, Math.max(0, mpState.active + step));
    return mpSetActive();
  }
  if (e.key === "Enter") {
    e.preventDefault();
    const option = options[mpState.active];
    if (option) mpPick(option.dataset.source, option.dataset.model);
  }
}
function mpPick(source, model) {
  mpClose();
  mpSet(mpState.form, source, model);
}
/* A deliberate choice, from the picker or a suggestion the developer accepted. */
function mpSet(form, source, model) {
  const changed = form.elements.aiSource.value !== source || form.elements.model.value !== model;
  form.elements.aiSource.value = source;
  form.elements.model.value = model;
  form.dataset.mpPicked = "true";
  mpSync(form);
  if (changed) form.dispatchEvent(new CustomEvent("mp-change", { bubbles: true }));
}
/* Connection changes elsewhere (for example an inline sign-in) refresh an open picker. */
function mpRefresh() {
  if (document.getElementById("mp-pop")?.matches(":popover-open")) mpRenderBody();
}
function mpAction(el) {
  if (el.dataset.action === "mp-open") return mpOpen(el), true;
  if (el.dataset.action === "mp-connect") {
    const form = mpState?.form;
    if (form && typeof prInlineConnect === "function") prInlineConnect(form, el.dataset.source, { picker: true });
    return true;
  }
  return false;
}
function mpInit() {
  addEventListener("resize", mpPlace);
  document.addEventListener("scroll", (e) => {
    if (!document.getElementById("mp-pop")?.contains(e.target)) mpPlace();
  }, true);
}
(window.MVP_FEATURES ||= []).unshift({ init: mpInit, action: mpAction });
