/* Personal AI connections, the model choice when starting an agent, and billing-source
   exploration. Sources and the model catalog live in models.js. No credentials or network calls. */
/* Sources offered by earlier demos stay readable for saved agents, but are never listed
   and never available: those agents wait for an explicit new choice. */
const PR_RETIRED = {
  deepseek: ["DeepSeek API", "DeepSeek API is no longer offered as an agent source. Use its models through Veltic AI or an OpenRouter key."],
  gemini: ["Gemini CLI", "Gemini CLI no longer serves Google AI plans. Connect Antigravity CLI, or use Gemini through Veltic AI or your own key."],
  kimi: ["Kimi CLI", "Kimi’s coding plans allow only interactive use, so agents can’t run on them. Use Kimi K3 through Veltic AI or an OpenRouter key."],
};
for (const [id, [name, detail]] of Object.entries(PR_RETIRED))
  Object.defineProperty(PR_SOURCES, id, { enumerable: false, value: { name, kind: "retired", models: [], billing: "No longer offered", detail: `${detail} Nothing switches to paid AI automatically.`, retired: true } });
const PR_UNAVAILABLE = { name: "Unavailable source", kind: "retired", models: [], billing: "No longer offered", detail: "Choose another source; nothing switches to paid AI automatically.", retired: true };
function prKnown(id) { return Object.keys(PR_SOURCES).includes(id); }
function prSpec(id) { return PR_SOURCES[id] || PR_UNAVAILABLE; }
function prProfile() { state.aiConnections ||= {}; return state.aiConnections[state.viewer] ||= {}; }
function prSavedDefault() { return state.aiDefaults?.[state.viewer] || null; }
function prDefaultSource() { return prSavedDefault()?.source || "veltic"; }
/* Your saved default, else Veltic AI with the project's default model. A default that is no
   longer offered, or that the organization no longer allows, selects nothing, so the choice
   waits for you. */
function prDefaultChoice(projectId) {
  const saved = prSavedDefault(), source = saved?.source || "veltic";
  if (!prKnown(source) || (saved && !mdAllowed(source, saved.model))) return { source: "", model: "" };
  const projectModel = typeof stDefaults === "function" ? stDefaults(projectId).model : "";
  const model = prModelFor(source, saved?.model || projectModel);
  if (mdAllowed(source, model)) return { source, model };
  const plan = [...prSourceIds("tool"), ...prSourceIds("api")].find((id) => prConnection(id).status === "connected" && PR_SOURCES[id].models.some((m) => mdAllowed(id, m)));
  return plan ? { source: plan, model: prModelFor(plan, projectModel) } : { source: "", model: "" };
}
function prBlockedDefault() {
  const saved = prSavedDefault();
  return saved && prKnown(saved.source) && !mdAllowed(saved.source, saved.model) ? saved : null;
}
function prIsDefault(source, model, projectId) {
  const choice = prDefaultChoice(projectId);
  return Boolean(source) && source === choice.source && model === choice.model;
}
function prAgent(id = currentAgent()?.id) { return ownAgents().find((a) => a.id === id); }
function prAccess(agent) { return agent?.aiAccess || { source: "veltic", session: 1 }; }
function prConnection(source, owner = state.viewer) {
  if (source === "veltic") return { status: "connected" };
  if (!prKnown(source)) return { status: "retired" };
  return state.aiConnections?.[owner]?.[source] || { status: "disconnected" };
}
function prButton(label, action, attrs = "", style = "") { return `<button type="button" class="button ${style}" data-action="pr-${action}" ${attrs}>${label}</button>`; }
function prStatus(source) { return ({ connected: "Connected", quota: "Allowance reached", expired: "Sign-in needed", disconnected: "Not connected", retired: "No longer offered" })[prConnection(source).status] || "Not connected"; }
function prModels(source, selected) {
  const models = prSpec(source).models;
  const option = (m) => `<option ${m === selected ? "selected" : ""}>${esc(m)}</option>`;
  if (models.length < 6) return models.map(option).join("");
  const labs = [...new Set(models.map((m) => mdModel(m).lab))];
  return labs.map((lab) => `<optgroup label="${esc(mdCompany(lab).name)}">${models.filter((m) => mdModel(m).lab === lab).map(option).join("")}</optgroup>`).join("");
}
function prSectionFor(source) { return prSpec(source).kind === "api" ? "keys" : "subscriptions"; }
function prConnections(section = "subscriptions") { stOpen("personal", state.viewer, section); }

/* ---------- Settings: Subscriptions and API keys ---------- */
function prPlanRow(id) {
  const spec = PR_SOURCES[id], tool = spec.kind === "tool", profile = prProfile()[id], status = prConnection(id).status;
  const pending = ui.prPending?.source === id && ui.prPending.owner === state.viewer;
  const title = tool ? spec.plan : mdCompany(spec.company).name;
  const tier = tool ? spec.tier : id === "google" ? "AI Studio" : "";
  const line = tool ? `Runs in ${spec.tool} · ${spec.models.join(", ")}` : id === "openrouter" ? `${spec.models.length} models from ${mdLabs(spec.models)} labs with one key` : spec.models.join(", ");
  const off = !spec.models.some((m) => mdAllowed(id, m));
  const offBadge = `<span class="pr-plan-state off">Off in ${esc(stOrganization().name)}</span>`;
  const badge = pending
    ? `<span class="pr-plan-state pending" role="status"><span class="boot-spinner" aria-hidden="true"></span>${tool ? "Signing in…" : "Saving key…"}</span>`
    : profile ? (off ? offBadge : `<span class="pr-plan-state ${status}">${ico(status === "connected" ? "check" : "alert", 12)}${esc(status === "connected" ? profile.label || "Connected" : prStatus(id))}</span>`) : "";
  const action = pending ? "" : profile
    ? prButton("Manage", "connect", `data-source="${id}" aria-label="Manage ${esc(spec.name)}"`, "small")
    : off ? offBadge
    : tool ? prButton("Connect", "inline-connect", `data-source="${id}" aria-label="Connect ${esc(spec.name)}"`, "small") : prButton("Add key", "authorize", `data-source="${id}" aria-label="Add ${esc(spec.name)}"`, "small");
  return `<li class="pr-plan ${profile ? "is-connected" : ""} ${off ? "is-off" : ""}" data-source="${id}">${mdMark(spec.company)}<div class="pr-plan-copy"><strong>${esc(title)}${tier ? `<span class="pr-plan-tier">${esc(tier)}</span>` : ""}${prHosted(id) ? "" : '<span class="md-tag">Your compute only</span>'}</strong><small>${esc(line)}</small></div><div class="pr-plan-side">${badge}${action}</div></li>`;
}
function prPlansSettings() {
  ui.prOwner = state.viewer;
  const choice = prDefaultChoice(currentProject()?.id);
  const saved = prSavedDefault();
  const retired = saved && !prKnown(saved.source) ? prWarn(`Your default, ${prSpec(saved.source).name}, is no longer offered. New agents wait until you choose another.`) : prBlockedDefault() ? prWarn(`${prBlockedText(saved)} New agents wait until you choose another.`) : "";
  return `<p class="st-intro">Run agents on the coding plans you already pay for. Each company bills you and its plan limits apply. Veltic never turns a subscription into an API key.</p><div class="pr-default">${mpField({ ...choice, label: "Default model for new agents" })}${retired}<p class="st-help">Only your new agents start with it, including guided examples. Existing agents and teammates keep their choices. If it becomes unavailable, new agents wait for you; nothing switches to paid AI.</p></div><ul class="pr-plans" aria-label="Subscriptions">${prSourceIds("tool").map(prPlanRow).join("")}</ul><p class="st-help pr-plans-note"><strong>Your compute only</strong> means the company hasn’t confirmed its plan may run on a hosted platform, so agents using it run on your own cloud or machines. ${esc(MD_INTERACTIVE_ONLY.join(", ").replace(/, ([^,]*)$/, " and $1"))} coding plans allow only interactive use, so agents use those models through Veltic AI or your own key. Sign-in is simulated here; no provider is contacted.</p>`;
}
function prKeysSettings() {
  ui.prOwner = state.viewer;
  return `<p class="st-intro">Use your own provider accounts. Keys go into an encrypted store and never appear in a workspace’s files or terminals. Veltic’s own agents use them through its metered gateway; Claude Code and other coding tools call the provider with them directly. Your limits apply either way. Each provider bills you at its rates.</p><ul class="pr-plans" aria-label="API keys">${prSourceIds("api").map(prPlanRow).join("")}</ul><p class="st-help">This prototype accepts only sample keys. A Claude or ChatGPT subscription is not an API key; connect those under Subscriptions.</p>`;
}
function prRefreshSettings(form) {
  const list = form?.querySelector(".pr-plans");
  if (list) list.innerHTML = prSourceIds(form.dataset.section === "keys" ? "api" : "tool").map(prPlanRow).join("");
  if (form?.elements.aiSource) mpSync(form);
}

/* ---------- Organization → Models ---------- */
const PR_KIND_ICONS = { tool: "user", managed: "sparkles", api: "key" };
function prPolicySettings() {
  const org = stOrganization(), owner = org.owner === state.viewer, policy = mdPolicy();
  const models = (lab) => MD_MODELS.filter((m) => m.lab === lab).map((m) => m.id);
  return `<p class="st-intro">Which models agents in ${esc(org.name)} may use. People still connect their own subscriptions and keys; this decides what they can choose.</p><fieldset class="cm-policy" ${owner ? "" : "disabled"}><legend>Ways to reach a model</legend>${Object.entries(MD_KINDS)
    .map(([kind, [name, copy]]) => `<label class="cm-policy-option"><input type="checkbox" name="kind-${kind}" ${policy.kindsOff.includes(kind) ? "" : "checked"}><span class="cm-kind-mark" aria-hidden="true">${ico(PR_KIND_ICONS[kind], 14)}</span><span><strong>${name}</strong><small>${copy}</small></span></label>`)
    .join("")}</fieldset><fieldset class="md-policy-labs" ${owner ? "" : "disabled"}><legend>Labs</legend><div class="md-lab-grid">${mdLabIds()
    .map((lab) => `<label class="md-lab-option"><input type="checkbox" name="lab-${lab}" ${policy.labsOff.includes(lab) ? "" : "checked"}>${mdMark(lab)}<span><strong>${esc(mdCompany(lab).name)}</strong><small>${esc(models(lab).join(", "))}</small></span></label>`)
    .join("")}</div></fieldset><p class="md-policy-summary" id="md-policy-summary" aria-live="polite">${prPolicySummary(policy)}</p><p class="st-help">${owner ? "Turning something off hides it when anyone chooses a model. Existing agents keep their model until their owner changes it." : "The organization owner sets which models are allowed."} Veltic AI sends open-weights models only to providers that don’t keep or train on prompts.</p>`;
}
function prPolicyFrom(data) {
  return { kindsOff: Object.keys(MD_KINDS).filter((k) => !data.has(`kind-${k}`)), labsOff: mdLabIds().filter((l) => !data.has(`lab-${l}`)) };
}
function prPolicySummary(policy) {
  const { allowed, total } = mdAllowedCount(policy);
  return allowed === total ? `Members can choose all ${total} models.` : allowed ? `Members can choose ${allowed} of ${total} models.` : "Nothing is allowed. Turn on at least one way and one lab.";
}

/* ---------- Suggested model ---------- */
/* A reversible hint from what the agent should work on. It never changes the choice itself,
   and it stays within what is connected and allowed. */
const PR_TASKS = {
  deep: { rule: /\b(refactor|migrat|architect|rewrite|race condition|deadlock|concurren|security|vulnerab|performance|optimi[sz]|flaky|root cause|across the (?:code|app|repo))/i, why: "This reads like multi-step work across files", gain: "usually needs fewer retries" },
  fast: { rule: /\b(typo|rename|wording|bump|tweak|small|tiny|colou?r|padding|margin|one[- ]line|lint)/i, why: "This reads like a small, contained change", gain: "is quicker" },
  context: { rule: /\b(summari[sz]|document|docs\b|explain|audit|research|investigate|logs?\b|onboard)/i, why: "This is mostly reading", gain: "reads a whole codebase for a fraction of the cost" },
};
function prFits(model, task, chosen = false) {
  const { tier, long } = mdModel(model);
  if (task === "context") return !!long && !["deep", "frontier"].includes(tier);
  return tier === task || (chosen && task === "deep" && tier === "frontier");
}
function prSuggestFor(form, task) {
  const current = { source: form.elements.aiSource.value, model: form.elements.model.value };
  if (!task || prFits(current.model, task, true)) return null;
  const lab = mdModel(current.model).lab, own = prTargetKind(form) !== "managed";
  const usable = (id) => prKnown(id) && (id === "veltic" || prConnection(id).status === "connected") && (prHosted(id) || own || id === current.source);
  const cost = (m) => (mdModel(m).price || [0, 0])[1];
  const sources = [...new Set([current.source, ...prSourceIds("tool"), ...prSourceIds("api"), "veltic"])].filter(usable);
  for (const source of sources) {
    const fits = PR_SOURCES[source].models.filter((m) => mdAllowed(source, m) && prFits(m, task));
    fits.sort((a, b) => (mdModel(b).lab === lab) - (mdModel(a).lab === lab) || (task === "deep" ? cost(b) - cost(a) : cost(a) - cost(b)));
    if (fits.length) return { source, model: fits[0] };
  }
  return null;
}
function prSuggestMarkup(form) {
  const task = form.prSuggestion, pick = prSuggestFor(form, task);
  if (!pick) return "";
  const spec = PR_SOURCES[pick.source], current = form.elements.model.value;
  const cost = pick.source === "veltic" ? `Veltic AI · ${mdPrice(pick.model)}` : spec.kind === "tool" ? `${spec.name} · included in your plan` : `${spec.name}`;
  const ratio = form.elements.aiSource.value === "veltic" && pick.source === "veltic" && mdModel(current).price ? mdModel(current).price[1] / mdModel(pick.model).price[1] : 0;
  const gain = task === "fast" && ratio >= 2 ? `${PR_TASKS.fast.gain} and about ${Math.round(ratio)}× cheaper` : PR_TASKS[task].gain;
  return `<div class="pr-suggest">${mdMark(mdModel(pick.model).lab)}<p><span class="pr-suggest-head"><span class="np-tag suggested">${ico("sparkles", 11)}Suggested</span><strong>${esc(pick.model)}</strong></span><small>${esc(PR_TASKS[task].why)}. ${esc(pick.model)} ${esc(gain)}. ${esc(cost)}</small></p><button type="button" class="button small" data-action="pr-suggest-use" data-source="${pick.source}" data-model="${esc(pick.model)}" aria-label="Use ${esc(pick.model)}">Use</button></div>`;
}
function prRenderSuggestion(form) {
  const slot = form?.querySelector(".pr-suggest-slot");
  const markup = slot ? prSuggestMarkup(form) : "";
  if (slot && slot.dataset.markup !== markup) (slot.innerHTML = markup), (slot.dataset.markup = markup);
}
async function prSuggest(form) {
  const prompt = String(form.elements.prompt?.value || "").trim();
  let task = prompt.length < 12 ? null : Object.keys(PR_TASKS).find((id) => PR_TASKS[id].rule.test(prompt)) || null;
  if (prompt.length >= 12 && (await aiStatus()).decide) {
    const answers = await aiDecide(`A developer is starting a coding agent with this request: "${prompt}"`, {
      task: {
        type: "choice",
        instructions: "Which kind of coding work is this?",
        criteria: {
          deep: "Hard multi-step work across several files: a refactor, migration, architecture change, tricky bug, security or performance work",
          fast: "A small contained change: a typo, wording, a rename, a style tweak or a version bump",
          context: "Mostly reading and summarising: documentation, an audit, research or explaining a codebase",
          balanced: "Ordinary feature work or a normal bug fix",
        },
      },
    });
    const choice = answers?.task?.choice;
    if (choice && (answers.task.confidence ?? 1) >= 0.4) task = PR_TASKS[choice] ? choice : null;
  }
  if (!form.isConnected || String(form.elements.prompt?.value || "").trim() !== prompt) return;
  form.prSuggestion = task;
  prRenderSuggestion(form);
}

/* ---------- Connection dialogs ---------- */
function prConnect(source, stage = "manage") {
  if (!prKnown(source) || source === "veltic") return;
  const spec = PR_SOURCES[source], tool = spec.kind === "tool", company = mdCompany(spec.company).name;
  ui.prOwner = state.viewer;
  const profile = prProfile()[source], existing = !!profile, authorizing = stage === "authorize";
  const facts = `<dl class="pr-facts"><div><dt>Billed by</dt><dd>${esc(company)} · ${esc(spec.billing.replace(/^Your/, "your"))}</dd></div><div><dt>Models</dt><dd>${esc(spec.models.length > 4 ? `${spec.models.length} models from ${mdLabs(spec.models)} labs` : spec.models.join(", "))}</dd></div>${tool ? `<div><dt>Runs on</dt><dd>${prHosted(source) ? "Veltic Cloud, your cloud or your machines" : `Your cloud or machines only, until ${esc(company)} confirms hosted use`}</dd></div>` : ""}<div><dt>Status</dt><dd>${existing ? `${esc(prStatus(source))}${profile.label ? ` · ${esc(profile.label)}` : ""}` : "Not connected"}</dd></div></dl>`;
  const name = field("Connection name", `<input name="label" value="${esc(existing ? profile.label : tool ? `${user().name}’s ${spec.plan}` : `My ${spec.name}`)}" required maxlength="60">`);
  const authorize = tool
    ? `<div class="pr-auth"><strong>Continue in ${esc(company)}’s sign-in</strong><p>In the product, ${esc(spec.tool)} handles sign-in on your runner. Veltic never sees your password or turns your plan into an API key.</p><p class="meta">This preview uses a sample connection. Do not enter a real key or password.</p><form id="pr-connect-form" data-source="${source}" data-owner="${state.viewer}">${name}</form></div>`
    : `<div class="pr-auth"><form id="pr-key-form" data-source="${source}" data-owner="${state.viewer}">${field("API key", `<input name="key" id="pr-key" type="password" autocomplete="off" spellcheck="false" placeholder="Paste a key">`)}<div class="pr-key-actions">${prButton("Use sample key", "sample-key", `data-source="${source}"`, "small")}<span class="meta">Do not enter a real key. This prototype accepts only the sample key and sends nothing anywhere.</span></div>${name}</form><p class="meta">In the product, your key goes into an encrypted credential store with a revocable reference. Agents reach it only through Veltic’s gateway.</p></div>`;
  const scenarios = existing ? `<details class="pr-details"><summary>Connection scenarios</summary><div class="pr-actions">${prButton("Allowance reached", "scenario", `data-source="${source}" data-status="quota"`)}${prButton("Session expired", "scenario", `data-source="${source}" data-status="expired"`)}${prButton("Available again", "scenario", `data-source="${source}" data-status="connected"`)}</div></details>` : "";
  const manage = `<p class="meta">${tool ? "Allowance and model access follow your plan. Exact remaining quota may be unavailable; it is never converted to a fictional dollar balance." : "Provider charges are external to Veltic. Usage estimates do not replace your provider’s bill or account limits."}</p>${scenarios}`;
  const primary = authorizing
    ? `<button type="submit" class="button primary" form="${tool ? "pr-connect-form" : "pr-key-form"}">${tool ? "Complete demo connection" : "Save key"}</button>`
    : prButton(tool ? (existing ? "Reconnect demo" : "Try sign-in flow") : existing ? "Replace key" : "Add key", "authorize", `data-source="${source}"`, "primary");
  openDialog(spec.name, `<div class="pr-content"><header class="pr-connect-head">${mdMark(spec.company)}<div><strong>${esc(tool ? `${spec.plan} ${spec.tier}` : spec.name)}</strong><p>${esc(spec.detail)}</p></div></header>${facts}${authorizing ? authorize : manage}<p class="meta">Credentials stay with ${esc(user().name)}’s tool or secret store. They are never pooled across teammates.</p></div>`, `${prButton("Back", "connections", `data-section="${prSectionFor(source)}"`)}${existing && !authorizing ? prButton("Disconnect", "disconnect", `data-source="${source}"`, "danger") : ""}${primary}`);
  if (authorizing) (dialog.querySelector("#pr-key") || dialog.querySelector('[name="label"]'))?.focus();
}
function prOpen(agentId = currentAgent()?.id) {
  const agent = prAgent(agentId); if (!agent) return;
  ui.prOwner = state.viewer;
  const access = prAccess(agent), spec = prSpec(access.source);
  openDialog("AI access & billing", `<div class="pr-content"><p class="st-intro">${esc(agent.name)} · only you. Choose the model and who bills for it.</p><form id="pr-agent-form" data-id="${agent.id}" data-owner="${state.viewer}">${mpField({ source: access.source, model: agent.model })}<div class="pr-model-status" aria-live="polite"></div><p class="pr-source-note meta">${esc(spec.billing)}. ${esc(spec.detail)}</p>${access.fallback ? field("Paid fallback cap ($)", `<input name="fallbackCap" type="number" min="0.10" max="100" step="0.10" value="${access.fallback.cap}" required>`) + `<p class="meta">${money(access.fallback.used)} used of this additional allowance. Raising it authorizes more Veltic model usage, still within the workspace limit.</p>` : ""}<div class="pr-note">Changing tool or model starts a compatible session with selected task context. Working files stay in place. Provider caches do not transfer.</div><p class="meta">Completed work is not replayed. A paused step continues through your selected tool after you resume. Veltic usage remains capped at ${money(usageOf(agent).limit)} for this workspace. Models shown here are examples, not a live entitlement check.</p></form><div class="pr-billing"><div><span>Veltic AI, recorded</span><strong>${money(usageOf(agent).model)}</strong></div><div><span>Veltic compute, recorded</span><strong>${money(usageOf(agent).compute)}</strong></div><div><span>External AI account</span><strong>${access.source === "veltic" ? "Not in use" : "Provider-managed"}</strong></div></div>${access.source !== "veltic" ? `<p class="meta">Provider allowance: ${prStatus(access.source)} · exact quota unavailable in this demo. A Veltic dollar limit cannot cap your subscription allowance.</p>` : ""}<div class="pr-actions">${prButton("Manage subscriptions", "connections")}${access.source !== "veltic" ? prButton("Try quota pause", "quota", `data-id="${agent.id}"`) : ""}</div><p class="meta">No automatic paid fallback. Switching to Veltic AI always requires a choice and an explicit spending cap.</p></div>`, '<button class="button" data-action="close">Close</button><button class="button primary" type="submit" form="pr-agent-form">Save AI source</button>');
  prAgentSync(dialog.querySelector("#pr-agent-form"));
}
function prQuota(agent) {
  const access = prAccess(agent), spec = prSpec(access.source);
  ui.prOwner = state.viewer;
  openDialog("AI connection needs attention", `<div class="pr-content"><p class="st-intro">${esc(agent.name)} · ${spec.name}</p><div class="notice warn">${prStatus(access.source)}. New model work is paused. App processes and saved files stay in place.</div><p>Wait for your provider, reconnect, or choose another model. No paid fallback has been enabled.</p><form id="pr-fallback-form" data-id="${agent.id}" data-owner="${state.viewer}">${field("Veltic fallback model", `<select name="model">${prModels("veltic", "DeepSeek 4.1 Flash")}</select>`)}${field("Additional Veltic AI budget ($)", '<input type="number" name="budget" min="0.10" max="100" step="0.10" value="2" required>')}<p class="meta">A separate fallback allowance for future model work, within the workspace’s overall limit. Your provider subscription is unchanged. Files are retained; context starts in a compatible model session.</p></form></div>`, `${prButton("Wait for provider", "wait", `data-id="${agent.id}"`)}${prButton("Change source", "open", `data-id="${agent.id}"`)}<button class="button primary" type="submit" form="pr-fallback-form">Use capped Veltic AI</button>`);
}
function prSet(agent, source, model) {
  const previous = prAccess(agent);
  if (previous.source !== source || agent.model !== model) {
    agent.aiAccess = { source, session: (previous.session || 1) + 1, ...(source === "veltic" && previous.source === "veltic" && previous.fallback ? { fallback: { ...previous.fallback } } : {}) };
    event(agent, `Future instructions use ${prSpec(source).name} / ${model}. A compatible session receives task context and references; full transcripts and provider caches are not transferred.`, "system");
  } else agent.aiAccess ||= { ...previous };
  agent.model = model;
}
function prCanSwitch(agent, source, model) {
  if (prAccess(agent).source === source && agent.model === model) return true;
  const active = !["paused", "stopped"].includes(agent.status) && state.operations.some((op) => op.id === agent.id && ["start", "wf-build"].includes(op.kind));
  if (active) notify("Pause model work before changing its source or model. The remaining step can continue after you choose a source and resume.");
  return !active;
}
function prAvailable(agent) {
  const access = prAccess(agent);
  return prConnection(access.source, agent.owner).status === "connected" && (!access.fallback || access.fallback.used < access.fallback.cap);
}
function prCanWork(agent) {
  if (!agent) return true;
  const access = prAccess(agent);
  if (access.fallback && access.fallback.used >= access.fallback.cap) { prOpen(agent.id); notify("The paid fallback allowance is used. Review its cap before resuming."); return false; }
  if (prConnection(prAccess(agent).source).status !== "connected") { prQuota(agent); return false; }
  return true;
}
function prPause(source) {
  for (const agent of ownAgents().filter((a) => prAccess(a).source === source && ["running", "waiting", "starting"].includes(a.status))) {
    if (agent.status === "starting") agent.aiStartPending = true;
    agent.status = "paused"; agent.pauseReason = "provider"; agent.progress = "AI connection needs attention";
    const term = agent.terminals.find((t) => t.id === "agent"); if (term) term.status = "paused";
    event(agent, "AI connection needs attention. Model work paused; app services remain running. No paid fallback.", "system");
  }
}

/* ---------- Start agent: model, status, default and cost ---------- */
function prTargetKind(form) {
  if (form.id === "pr-agent-form") return typeof ifAgentTarget === "function" ? ifAgentTarget(prAgent(form.dataset.id))?.kind || "managed" : "managed";
  return prTarget(form)?.kind || "managed";
}
function prTarget(form) {
  if (typeof ifTarget !== "function") return null;
  const chosen = String(new FormData(form).get("executionTarget") || "");
  return ifTarget(chosen || (typeof ifDefault === "function" ? ifDefault(form.elements.project?.value) : "managed"));
}
function prWarn(text, action = "") {
  return `<p class="pr-status warn">${ico("alert", 13)}<span>${esc(text)}</span>${action}</p>`;
}
function prBlockedText(saved) {
  return `Your default, ${saved.model} through ${prSpec(saved.source).name}, isn’t allowed in ${stOrganization().name}.`;
}
function prStatusMarkup(form) {
  const source = form.elements.aiSource.value, model = form.elements.model.value, spec = prSpec(source), saved = prSavedDefault();
  if (!source) return prWarn(saved && !prKnown(saved.source) ? `Your default needs attention: ${prSpec(saved.source).name} is no longer offered. Choose a model to continue.` : prBlockedDefault() ? `${prBlockedText(saved)} Choose a model to continue.` : "Choose a model to start.");
  if (!prKnown(source)) return prWarn(`${spec.name} is no longer offered. Choose another model.`);
  if (!mdAllowed(source, model)) return prWarn(form.id === "pr-agent-form" ? `${stOrganization().name} no longer allows ${model} through ${spec.name}. This agent keeps it until you choose another.` : `${stOrganization().name} doesn’t allow ${model} through ${spec.name}. Choose another model.`);
  if (ui.prPending?.source === source && ui.prPending.owner === state.viewer) return `<p class="pr-status pending" role="status"><span class="boot-spinner" aria-hidden="true"></span><span>${spec.kind === "tool" ? `Signing in to ${esc(spec.name)}…` : "Saving the sample key…"}</span></p>`;
  const status = prConnection(source).status, company = mdCompany(spec.company).name, lines = [];
  if (status === "disconnected")
    lines.push(spec.kind === "tool" ? prWarn(`${spec.name} isn’t connected.`, prButton("Connect", "inline-connect", `data-source="${source}" aria-label="Connect ${esc(spec.name)}"`, "small")) : prWarn(`No ${company} key yet.`, prButton("Use sample key", "inline-key", `data-source="${source}"`, "small")));
  else if (status !== "connected") lines.push(prWarn(`${source === prDefaultSource() ? "Your default needs attention. " : ""}${spec.name}: ${prStatus(source)}. Wait, reconnect or choose another model. Nothing switches to paid AI.`));
  if (spec.kind === "tool" && !prHosted(source) && prTargetKind(form) === "managed") lines.push(prWarn(`${spec.name} runs on compute you control until ${company} confirms hosted use. ${form.id === "pr-agent-form" ? "This workspace runs on Veltic Cloud." : "Choose Your cloud or Your machine."}`));
  return lines.join("");
}
function prCostMarkup(form) {
  const source = form.elements.aiSource.value, model = form.elements.model.value, spec = prSpec(source);
  const target = prTarget(form), limit = Number(form.elements.limit?.value || 10), company = mdCompany(spec.company).name;
  const modelRow = !source || !prKnown(source) ? ["Choose a model", ""] : source === "veltic" ? [`${mdPrice(model)} per M tokens`, "Veltic AI, input · output"] : spec.kind === "tool" ? ["Included in your plan", `${company} bills you · plan limits apply`] : [`Billed by ${company}`, "Your key, at their rates"];
  const provider = target?.kind === "cloud" && typeof CM_PROVIDERS !== "undefined" ? CM_PROVIDERS[target.provider]?.name : "";
  const computeRow = !target ? ["Not chosen", ""] : target.kind === "managed" ? [`${money(0.08)}/h while active`, `Veltic Cloud · ${target.location || "EU"}`] : target.kind === "cloud" ? [target.rate ? `${target.rate} while running` : "At your provider’s rates", `${target.name} · billed by ${provider || "your provider"}`] : ["No Veltic charge", target.name];
  const metered = source === "veltic" || target?.kind === "managed";
  const limitRow = [`Pauses at ${money(limit)}`, source === "veltic" ? "Model calls and Veltic compute count toward it. Apps keep running." : metered ? "Covers Veltic compute and any paid fallback you approve." : "Nothing here is metered by Veltic unless you approve paid fallback."];
  return `<h3>What this costs</h3><dl>${[["Model", modelRow], ["Compute", computeRow], ["Limit", limitRow]].map(([term, [value, note]]) => `<div><dt>${term}</dt><dd><strong>${esc(value)}</strong>${note ? `<small>${esc(note)}</small>` : ""}</dd></div>`).join("")}</dl>`;
}
function prModelSection(form) {
  const choice = prDefaultChoice(form.elements.project?.value);
  return `${mpField(choice)}<div class="pr-model-status" aria-live="polite"></div><div class="pr-suggest-slot" aria-live="polite"></div><label class="pr-default-check" hidden><input type="checkbox" name="aiDefault"><span>Make this my default for new agents</span></label><p class="pr-default-note meta" hidden>${ico("check", 12)}Your default for new agents</p>`;
}
function prSync(form, { targets = true } = {}) {
  if (!form?.isConnected || !form.elements.aiSource) return;
  const source = form.elements.aiSource.value;
  if (prKnown(source) && !PR_SOURCES[source].models.includes(form.elements.model.value)) form.elements.model.value = prModelFor(source, form.elements.model.value);
  mpSync(form);
  form.querySelector(".pr-model-status").innerHTML = prStatusMarkup(form);
  prRenderSuggestion(form);
  const isDefault = prKnown(source) && prIsDefault(source, form.elements.model.value, form.elements.project?.value);
  const check = form.querySelector(".pr-default-check"), note = form.querySelector(".pr-default-note");
  if (check) {
    check.hidden = isDefault || !prKnown(source);
    if (check.hidden) check.querySelector("input").checked = false;
  }
  if (note) note.hidden = !isDefault;
  const cost = form.querySelector(".na-cost");
  if (cost) cost.innerHTML = prCostMarkup(form);
  if (targets && typeof cmRefreshPicker === "function") cmRefreshPicker(form);
}
function prAgentSync(form) {
  if (!form?.isConnected) return;
  const spec = prSpec(form.elements.aiSource.value);
  mpSync(form);
  form.querySelector(".pr-model-status").innerHTML = prStatusMarkup(form);
  const note = form.querySelector(".pr-source-note");
  if (note) note.textContent = `${spec.billing}. ${spec.detail}`;
}
function prAfterConnection(form) {
  if (form?.isConnected) {
    if (form.id === "st-form") prRefreshSettings(form);
    else if (form.id === "new-agent-form") prSync(form, { targets: false });
    else if (form.id === "pr-agent-form") prAgentSync(form);
  }
  mpRefresh();
}
/* Connecting happens in place, so a draft agent or unsaved setting survives. */
function prInlineConnect(form, source, { picker = false } = {}) {
  if (!form || !prKnown(source) || source === "veltic" || ui.prPending) return;
  const owner = state.viewer, spec = PR_SOURCES[source], apiKey = spec.kind === "api";
  ui.prPending = { source, owner };
  prAfterConnection(form);
  if (picker) document.querySelector("#mp-pop .mp-search input")?.focus({ preventScroll: true });
  setTimeout(() => {
    ui.prPending = null;
    if (state.viewer !== owner) return;
    prProfile()[source] = { status: "connected", label: apiKey ? `Sample ${spec.name}` : `${user().name}’s ${spec.plan}`, connectedAt: new Date().toISOString() };
    save();
    prAfterConnection(form);
    if (picker && mpState && document.getElementById("mp-pop")?.matches(":popover-open")) {
      const options = [...document.querySelectorAll("#mp-pop .mp-option")];
      mpState.active = Math.max(0, options.findIndex((o) => o.dataset.source === source));
      mpSetActive();
    }
    notify(apiKey ? `${spec.name} saved. Sample key only; nothing was sent to a provider.` : `${spec.name} connected. Sample sign-in; no provider was contacted.`);
  }, apiKey ? 500 : 900);
}

/* ---------- Hooks ---------- */
function prDialog(title) {
  dialog.classList.toggle("pr-dialog", !!dialog.querySelector(".pr-content"));
  dialog.classList.toggle("na-dialog", !!dialog.querySelector("#new-agent-form"));
  const settings = dialog.querySelector("#st-form");
  if (settings && settings.dataset.scope === "agent" && settings.dataset.section === "general") {
    settings.querySelector("fieldset").insertAdjacentHTML("beforeend", stRow("AI access", "Use a signed-in coding tool, your API account or Veltic AI.", prButton("AI access & billing", "open", `data-id="${settings.dataset.id}"`, "small")));
    const agent = prAgent(settings.dataset.id); if (agent) settings.elements.model.innerHTML = prModels(prAccess(agent).source, agent.model);
  }
  if (title === "Workspace") dialog.querySelector(".dialog-body")?.insertAdjacentHTML("afterbegin", `<div class="pr-menu-entry">${prButton("AI access & billing", "open", `data-id="${currentAgent()?.id}"`)}</div>`);
  const form = dialog.querySelector("#new-agent-form");
  const slot = form?.querySelector(".na-model");
  if (slot) {
    ui.prOwner = state.viewer;
    slot.innerHTML = prModelSection(form);
    queueMicrotask(() => prSync(form));
  }
  if (title === "Usage and spending limit" && currentAgent()) {
    const source = prAccess(currentAgent()).source;
    dialog.querySelector(".dialog-body").insertAdjacentHTML("afterbegin", `<div class="pr-note">AI source: ${prSpec(source).name} · ${prSpec(source).billing}. Recorded dollars below are Veltic usage.${source !== "veltic" ? " External provider usage is separate; exact allowance is unavailable." : ""}</div>`);
    const notes = dialog.querySelectorAll(".dialog-body > .meta"); for (const note of notes) if (note.textContent.includes("Every model call")) note.textContent = "Demo figures. Veltic bills managed API usage and infrastructure; personal provider accounts have separate limits and billing.";
  }
}
function prRender() {
  const agent = currentAgent(); if (!agent || route === "companion") return;
  const source = prAccess(agent).source;
  document.querySelector(".workspace-title > p")?.insertAdjacentHTML("beforeend", `<span class="sep">·</span><button class="pr-source-chip" data-action="pr-open" data-id="${agent.id}">${esc(prSpec(source).name)}</button>`);
  if (source !== "veltic" && prConnection(source).status !== "connected") document.querySelector(".workspace-top")?.insertAdjacentHTML("afterend", `<div class="pr-attention"><span>${esc(prSpec(source).name)} · ${prStatus(source)}</span>${prButton("Review options", "attention", `data-id="${agent.id}"`, "small")}</div>`);
}
function prInit() {
  prProfile();
  document.addEventListener("change", (e) => {
    const target = e.target.name === "executionTarget" || e.target.matches?.(".cm-run-select");
    const form = e.target.form || (target ? document.getElementById("new-agent-form") : null);
    if (form?.id !== "new-agent-form" || !form.elements.aiSource) return;
    if (e.target.id === "agent-project")
      return queueMicrotask(() => {
        if (!form.dataset.mpPicked) {
          const choice = prDefaultChoice(form.elements.project.value);
          form.elements.aiSource.value = choice.source;
          form.elements.model.value = choice.model;
        }
        prSync(form);
      });
    if (target || e.target.name === "limit") prSync(form, { targets: false });
  });
  document.addEventListener("mp-change", (e) => {
    const form = e.target;
    if (form.id === "new-agent-form") prSync(form);
    if (form.id === "pr-agent-form") prAgentSync(form);
    if (form.id === "st-form") {
      const status = dialog.querySelector(".st-save-status");
      if (status) status.textContent = "Unsaved changes";
    }
  });
  document.addEventListener("input", (e) => {
    const form = e.target.form;
    if (form?.id === "new-agent-form" && e.target.name === "prompt") {
      clearTimeout(form.prSuggestTimer);
      form.prSuggestTimer = setTimeout(() => prSuggest(form), 700);
    }
  });
  document.addEventListener("change", (e) => {
    const form = e.target.form;
    if (form?.id === "st-form" && form.dataset.section === "models") document.getElementById("md-policy-summary").textContent = prPolicySummary(prPolicyFrom(new FormData(form)));
  });
  document.addEventListener("keydown", (e) => {
    const form = e.target.closest?.("#new-agent-form");
    if (form && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
}
function prAction(el) {
  const action = el.dataset.action;
  if (["start-workspace", "wf-build", "wf-fix", "wf-run-queued", "cp-start", "cp-run-queued", "answer", "cp-answer"].includes(action) && !prCanWork(prAgent(el.dataset.id || currentAgent()?.id))) return true;
  if (["pause", "cp-pause"].includes(action) && currentAgent()?.status === "paused" && !prCanWork(currentAgent())) return true;
  if (!action?.startsWith("pr-")) return false;
  if (route === "companion" && typeof cpOffline === "function" && cpOffline()) { notify("Reconnect before changing AI access."); return true; }
  if (ui.prOwner && ui.prOwner !== state.viewer) { closeDialog(); return true; }
  const source = el.dataset.source, agent = prAgent(el.dataset.id);
  if (["pr-inline-connect", "pr-inline-key"].includes(action)) { prInlineConnect(el.closest("form"), source); return true; }
  if (action === "pr-suggest-use") {
    const form = el.closest("form");
    if (form && prKnown(source) && mdAllowed(source, el.dataset.model)) {
      mpSet(form, source, el.dataset.model);
      form.querySelector(".mp-trigger")?.focus();
    }
    return true;
  }
  if (action === "pr-connections") prConnections(el.dataset.section);
  if (action === "pr-open") prOpen(agent?.id);
  if (["pr-connect", "pr-authorize"].includes(action) && dialog.querySelector("#st-form") && typeof stRemember === "function") stRemember();
  if (action === "pr-connect") prConnect(source);
  if (action === "pr-authorize") prConnect(source, "authorize");
  if (action === "pr-sample-key") {
    const input = document.getElementById("pr-key");
    if (input && prKnown(source)) Object.assign(input, { value: PR_SOURCES[source].sample, type: "text" }).focus();
  }
  if (["pr-scenario", "pr-disconnect"].includes(action) && prProfile()[source]) {
    prProfile()[source].status = action === "pr-disconnect" ? "disconnected" : el.dataset.status;
    if (prProfile()[source].status !== "connected") prPause(source);
    if (action === "pr-disconnect") delete prProfile()[source];
    save(); rerender();
    if (action === "pr-disconnect") { prConnections(prSectionFor(source)); notify(`${PR_SOURCES[source].name} disconnected. Agents using it wait for you; nothing switches to paid AI.`); }
    else prConnect(source);
  }
  if (action === "pr-quota" && agent && prAccess(agent).source !== "veltic") { prProfile()[prAccess(agent).source].status = "quota"; prPause(prAccess(agent).source); save(); rerender(); prQuota(agent); }
  if (action === "pr-attention" && agent) prQuota(agent);
  if (action === "pr-wait" && agent) { closeDialog(); notify("Waiting for your provider. No paid usage enabled."); }
  return true;
}
function prSubmit(form, data) {
  if (form.id === "new-agent-form") {
    const source = String(data.get("aiSource") || ""), model = String(data.get("model") || "");
    if (!source) { notify("Choose a model for this agent."); return true; }
    if (prKnown(source) && source !== "veltic" && prConnection(source).status === "disconnected") { notify(`Connect ${PR_SOURCES[source].name} first, or choose another model.`); return true; }
    if (!prKnown(source) || !PR_SOURCES[source].models.includes(model) || prConnection(source).status !== "connected") { notify("Choose an available model and a connected way to run it."); return true; }
    if (!mdAllowed(source, model)) { notify(`${stOrganization().name} doesn’t allow ${model} through ${PR_SOURCES[source].name}. Choose another model.`); return true; }
    if (!prHosted(source) && prTargetKind(form) === "managed") { notify(`${PR_SOURCES[source].name} can’t run on Veltic Cloud yet. Choose Your cloud or Your machine.`); return true; }
  }
  if (form.id === "st-form" && form.dataset.scope === "organization" && form.dataset.section === "models") {
    const policy = prPolicyFrom(data);
    if (!mdAllowedCount(policy).allowed) { notify("Allow at least one way to reach a model and one lab."); return true; }
    Object.assign(mdPolicy(), policy);
    return false;
  }
  if (form.id === "st-form" && form.dataset.scope === "personal" && form.dataset.section === "subscriptions") {
    const source = String(data.get("aiSource") || ""), model = String(data.get("model") || "");
    if (!prKnown(source) || !PR_SOURCES[source].models.includes(model)) { notify("Choose an available model before saving your default."); return true; }
    if (!mdAllowed(source, model)) { notify(`${stOrganization().name} doesn’t allow ${model}. Choose another default.`); return true; }
    if (source !== prDefaultSource() && prConnection(source).status !== "connected") { notify(`Connect ${PR_SOURCES[source].name} before making it your default.`); return true; }
    state.aiDefaults ||= {}; state.aiDefaults[state.viewer] = { source, model };
    return false;
  }
  if (form.id === "st-form" && form.dataset.scope === "agent" && form.dataset.section === "general") {
    const agent = prAgent(form.dataset.id); if (agent && !prSpec(prAccess(agent).source).models.includes(String(data.get("model")))) { notify("Choose a model supported by this AI source."); return true; }
    if (agent && !prCanSwitch(agent, prAccess(agent).source, String(data.get("model")))) return true;
  }
  if (["message-form", "cp-message-form"].includes(form.id) && !prCanWork(prAgent(form.dataset.agent || form.dataset.id || currentAgent()?.id))) return true;
  if (!form.id.startsWith("pr-")) return false;
  if (form.dataset.owner !== state.viewer || route === "companion" && typeof cpOffline === "function" && cpOffline()) return true;
  if (form.id === "pr-connect-form" && prKnown(form.dataset.source)) {
    prProfile()[form.dataset.source] = { status: "connected", label: String(data.get("label")).trim(), connectedAt: new Date().toISOString() };
    save(); rerender(); prConnections(prSectionFor(form.dataset.source)); notify("Sample connection saved. No provider was contacted."); return true;
  }
  if (form.id === "pr-key-form" && prKnown(form.dataset.source)) {
    const spec = PR_SOURCES[form.dataset.source], key = String(data.get("key") || "").trim();
    if (key !== spec.sample) {
      const input = form.elements.key; input.value = ""; input.type = "password"; input.focus();
      notify(key ? "This prototype accepts only the sample key. Nothing was sent anywhere." : "Paste a key, or use the sample key.");
      return true;
    }
    prProfile()[form.dataset.source] = { status: "connected", label: String(data.get("label")).trim() || `Sample ${spec.name}`, connectedAt: new Date().toISOString() };
    save(); rerender(); prConnections("keys"); notify(`${spec.name} saved. Sample key only; nothing was sent to a provider.`); return true;
  }
  const agent = prAgent(form.dataset.id); if (!agent) return true;
  if (form.id === "pr-agent-form") {
    const source = String(data.get("aiSource")), model = String(data.get("model"));
    if (!prKnown(source) || !PR_SOURCES[source].models.includes(model) || prConnection(source).status !== "connected") { notify("This source needs a connection or available allowance."); return true; }
    const unchanged = prAccess(agent).source === source && agent.model === model;
    if (!unchanged && !mdAllowed(source, model)) { notify(`${stOrganization().name} doesn’t allow ${model} through ${PR_SOURCES[source].name}.`); return true; }
    if (!prHosted(source) && prTargetKind(form) === "managed") { notify(`${PR_SOURCES[source].name} can’t run on Veltic Cloud yet. Move this workspace to your own compute first.`); return true; }
    if (!prCanSwitch(agent, source, model)) return true;
    const fallback = prAccess(agent).fallback;
    if (fallback && source === "veltic") { const cap = Number(data.get("fallbackCap")); if (!(cap >= .1 && cap <= 100)) return true; prSet(agent, source, model); agent.aiAccess.fallback = { used: fallback.used, cap }; } else prSet(agent, source, model);
    save(); rerender(); prOpen(agent.id); notify("AI source saved for future instructions. Resume explicitly when ready.");
  }
  if (form.id === "pr-fallback-form") {
    const budget = Number(data.get("budget")), model = String(data.get("model"));
    if (!(budget >= .1 && budget <= 100) || !PR_SOURCES.veltic.models.includes(model)) return true;
    prSet(agent, "veltic", model); agent.aiAccess.fallback = { cap: budget, used: 0 };
    agent.status = "paused"; agent.pauseReason = "user"; agent.progress = "Paid source ready · resume when ready";
    event(agent, `Approved an additional ${money(budget)} of Veltic model usage, bounded by the workspace limit. No work has started.`, "system");
    save(); rerender(); prOpen(agent.id); notify("Capped paid source selected. Resume to continue.");
  }
  return true;
}
function prCreated(agent, form, data) {
  const source = String(data?.get("aiSource") || "") || prDefaultSource();
  agent.aiAccess = { source, session: 1 };
  if (!data?.get("aiSource") && prKnown(source)) agent.model = prModelFor(source, prSavedDefault()?.model || agent.model);
  const models = prSpec(source).models;
  if (models.length && !models.includes(agent.model)) agent.model = prModelFor(source, agent.model);
  if (data?.has("aiDefault") && prKnown(source)) { state.aiDefaults ||= {}; state.aiDefaults[state.viewer] = { source, model: agent.model }; }
  const targetId = String(data?.get("executionTarget") || "") || (typeof ifDefault === "function" ? ifDefault(agent.project) : "managed");
  if (prKnown(source) && !prHosted(source) && (typeof ifTarget !== "function" || ifTarget(targetId)?.kind === "managed")) {
    if (agent.status === "starting") agent.aiStartPending = true;
    agent.status = "paused"; agent.pauseReason = "provider"; agent.progress = `${PR_SOURCES[source].name} needs your own compute`;
    const term = agent.terminals.find((t) => t.id === "agent"); if (term) term.status = "paused";
    event(agent, `${PR_SOURCES[source].name} runs on compute you control until ${mdCompany(PR_SOURCES[source].company).name} confirms hosted use. Model work waits for you to move this workspace or choose another model.`, "system");
  } else if (prKnown(source) && !mdAllowed(source, agent.model)) {
    if (agent.status === "starting") agent.aiStartPending = true;
    agent.status = "paused"; agent.pauseReason = "provider"; agent.progress = `Choose a model ${stOrganization().name} allows`;
    const term = agent.terminals.find((t) => t.id === "agent"); if (term) term.status = "paused";
    event(agent, `${stOrganization().name} doesn’t allow ${agent.model} through ${PR_SOURCES[source].name}. Model work waits for you to choose another model.`, "system");
  } else if (prConnection(source).status !== "connected") {
    if (agent.status === "starting") agent.aiStartPending = true;
    agent.status = "paused"; agent.pauseReason = "provider"; agent.progress = "Default AI source needs attention";
    const term = agent.terminals.find((t) => t.id === "agent"); if (term) term.status = "paused";
    event(agent, "Your default AI source is unavailable. Model work waits for you to reconnect or explicitly choose another source.", "system");
  }
}
function prMeter(agent, amount) {
  const access = prAccess(agent);
  if (access.source !== "veltic") { agent.externalUsage = { ...(agent.externalUsage || {}), recordedByProvider: true }; return 0; }
  amount = Math.min(amount, Math.max(0, usageOf(agent).limit - usageOf(agent).total));
  if (access.fallback) {
    const remaining = Math.max(0, access.fallback.cap - access.fallback.used);
    amount = Math.min(amount, remaining); access.fallback.used = Math.round((access.fallback.used + amount) * 100) / 100;
    if (access.fallback.used >= access.fallback.cap) { agent.status = "paused"; agent.pauseReason = "fallback"; agent.progress = "Paid fallback allowance reached"; const term = agent.terminals.find((t) => t.id === "agent"); if (term) term.status = "paused"; }
  }
  return amount;
}
(window.MVP_FEATURES ||= []).unshift({ init: prInit, render: prRender, dialog: prDialog, action: prAction, submit: prSubmit, agentCreated: prCreated });
