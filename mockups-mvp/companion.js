/* The phone companion. All execution, notifications, biometrics and dictation are browser simulations. */
const CP_TABS = [["home", "Home", "inbox"], ["agents", "Agents", "sparkles"], ["projects", "Projects", "layers"], ["you", "You", "user"]];
const CP_DICTATION = {
  "cp-message": ["Ignore unknown columns for now, but log each one so I can review them later.", "Add a loading state to the submit button and check it on a phone-sized screen."],
  "cp-start-prompt": ["Add a CSV export for the selected date range and show a toast when the file is ready."],
  "cp-compose-text": ["What did my agents finish while I was out?"],
  "cp-reply-text": ["Ignore them for now and list each unknown column in the import summary."],
};
let cpObserver = null;
let cpDictating = null;
let cpPull = null;

function cpPreferences() {
  state.companionPreferences ||= {};
  return state.companionPreferences[state.viewer] ||= { answers: true, blockers: true, reviews: true, completion: false, quiet: false, from: "22:00", until: "08:00", privatePreview: true, projects: null };
}
function cpOn(name) { return cpPreferences()[name] !== false; }
function cpHomePrefs() { return { ask: true, working: true, pins: true, ...(cpPreferences().home || {}) }; }
function cpDraftKey(id) { return `veltic.companion.draft.${state.viewer}.${id}`; }
function cpDraft(id) { return sessionStorage.getItem(cpDraftKey(id)) || ""; }
function cpOffline() { return !navigator.onLine || sessionStorage.getItem(`veltic.companion.offline.${state.viewer}`) === "yes"; }
function cpProject() { return projects().find((p) => p.id === params.get("project"))?.id; }
function cpView() { const view = params.get("view"); return ["agents", "projects", "you", "device"].includes(view) ? view : "home"; }
function cpHref(values = {}) { return href("companion", { view: params.get("view"), project: cpProject(), ...values }); }
function cpReduced() { return matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("st-reduce-motion"); }
function cpHaptic(pattern = 8) { if (cpOn("haptics") && navigator.vibrate && !navigator.webdriver) navigator.vibrate(pattern); }
function cpNavigate(url) {
  const target = new URL(url, location.href);
  history.pushState({}, "", target);
  for (const key of [...params.keys()]) params.delete(key);
  target.searchParams.forEach((value, key) => params.set(key, value));
  ui.cpEnter = true;
  cpRender();
  document.getElementById("main")?.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}
function cpGo(values) { cpNavigate(cpHref(values)); }
function cpInit() {
  if (route !== "companion") return;
  cpPreferences();
  ui.cpEnter = true;
}
function cpItems() {
  const items = attentionItems(cpProject());
  for (const agent of ownAgents(cpProject())) {
    if (typeof prAvailable === "function" && !prAvailable(agent)) { for (let i = items.length - 1; i >= 0; i--) if (items[i].agent?.id === agent.id) items.splice(i, 1); items.push({kind: "failure", agent, project: projectFor(agent.project), title: agent.name, detail: agent.pauseReason === "fallback" ? "Paid fallback allowance reached. Review before authorizing more usage." : "Your AI connection needs attention. No paid fallback was enabled.", action: "Inspect"}); continue; }
    if (agent.status === "failed" || agent.product?.phase === "failed") items.push({ kind: "failure", agent, project: projectFor(agent.project), title: agent.name, detail: agent.recovery ? "Worker interrupted. Your files and app data are retained." : agent.product?.phase === "failed" ? WF_SCENARIOS[agent.product.scenario]?.failure || "A check needs attention." : agent.progress, action: "Inspect" });
  }
  const rank = { question: 0, failure: 1, limit: 2, review: 3 };
  return items.map((item, i) => [item, i]).sort(([a, i], [b, j]) => (rank[a.kind] ?? 4) - (rank[b.kind] ?? 4) || i - j).map(([item]) => item);
}
function cpReviewShare(item) {
  return state.sharedChanges.find((s) => s.status === "review" && s.author !== state.viewer && s.project === item.project?.id && item.href?.endsWith(`task=${s.task}`));
}
function cpTag(agent) {
  if (typeof ifAgentReady === "function" && !ifAgentReady(agent)) return statePill("failed", "Target unavailable");
  if (typeof prAvailable === "function" && !prAvailable(agent)) return statePill("waiting", "AI access needed");
  if (agent.status === "paused" && agent.pauseReason === "limit") return statePill("waiting", "Limit reached");
  if (agent.recovery === "pending") return statePill("starting", "Restoring worker");
  return statePill(agent.status);
}
function cpMic(target, label = "Dictate") {
  const live = cpDictating?.target === target;
  return `<button type="button" class="icon-button cp-mic ${live ? "is-live" : ""}" data-action="cp-dictate" data-target="${target}" aria-label="${live ? "Stop dictation" : label}" aria-pressed="${live}"><svg class="ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg></button>`;
}

/* ---------- Shell ---------- */
function cpTopBar(back) {
  return `<header class="cp-topbar">${back ? `<a class="cp-topbar-back" href="${back.href}">${ico("arrowL", 17)}<span>${esc(back.label)}</span></a>` : `<div class="cp-brand-wrap"><a class="cp-brand" href="${cpHref({ view: undefined, id: undefined, review: undefined, board: undefined })}" aria-label="Veltic companion home"><img src="favicon.svg" alt=""><span>Veltic</span></a>${typeof prototypeTag === "function" ? prototypeTag() : ""}</div>`}<span class="cp-topbar-title" aria-hidden="true"></span><div class="cp-header-actions"><button class="icon-button" data-action="cp-notifications" aria-label="Notification preferences">${ico("bell", 19)}</button><button class="icon-button cp-account" data-action="account" aria-label="Open account menu" aria-haspopup="menu">${avatar(state.viewer)}</button></div></header>`;
}
function cpNavigation(items, tab) {
  const counts = { home: items.length, agents: ownAgents(cpProject()).length };
  const link = ([id, label, icon]) => `<a href="${cpHref({ view: id === "home" ? undefined : id, id: undefined, review: undefined, board: undefined })}" ${tab === id ? 'aria-current="page"' : ""}><span class="cp-nav-icon">${ico(icon, 21)}${counts[id] ? `<span class="cp-count ${id === "home" ? "attention" : ""}" aria-hidden="true">${counts[id]}</span>` : ""}</span><span>${label}</span>${counts[id] ? `<span class="sr-only">, ${id === "home" ? `${counts[id]} ${counts[id] === 1 ? "needs" : "need"} you` : cpCount(counts[id], "agent", "agents")}</span>` : ""}</a>`;
  return `<nav class="cp-nav" aria-label="Companion navigation">${CP_TABS.slice(0, 2).map(link).join("")}<button class="cp-compose-button" data-action="cp-compose" aria-label="Ask or start something">${ico("plus", 22)}</button>${CP_TABS.slice(2).map(link).join("")}</nav>`;
}
function cpLarge(title, subtitle, { eyebrow = "", extra = "" } = {}) {
  return `<div class="cp-large">${eyebrow ? `<p class="cp-eyebrow">${eyebrow}</p>` : ""}<div class="cp-heading"><h1>${title}</h1><div class="cp-heading-actions">${extra}<button class="icon-button" data-action="cp-tools" aria-label="Companion options">${ico("more", 21)}</button></div></div>${subtitle ? `<p class="cp-subtitle">${subtitle}</p>` : ""}</div>`;
}
function cpRender() {
  const composer = document.activeElement?.id === "cp-message" ? document.activeElement : null;
  const caret = composer && composer.form?.dataset.owner === state.viewer ? [composer.selectionStart, composer.selectionEnd] : null;
  for (const detail of app.querySelectorAll("details[data-disclosure]")) {
    const key = detail.dataset.disclosure;
    ui.disclosures[detail.open ? "add" : "delete"](key);
    ui.disclosures[detail.open ? "delete" : "add"](`${key}:closed`);
  }
  const terminal = app.querySelector(".cp-term");
  const atBottom = !terminal || terminal.scrollTop + terminal.clientHeight >= terminal.scrollHeight - 8;
  const items = cpItems();
  const view = cpView();
  const agent = currentAgent();
  const share = params.has("review") ? cpShare(params.get("review")) : null;
  const board = params.has("board") ? projects().find((p) => p.id === params.get("board")) : null;
  const detail = params.has("id") || params.has("review");
  const offline = cpOffline();
  const back = params.has("id") ? { href: cpHref({ id: undefined, tab: undefined }), label: view === "agents" ? "Agents" : "Home" } : params.has("review") ? { href: cpHref({ review: undefined, board: params.get("board") }), label: params.has("board") ? "Board" : "Home" } : view === "device" ? { href: cpHref({ view: "you" }), label: "You" } : board ? { href: cpHref({ board: undefined }), label: "Projects" } : null;
  let main;
  if (params.has("id")) main = agent ? cpDetail(agent) : cpUnavailable("Workspace unavailable", "This workspace is private or you no longer have access.", cpHref({ view: "agents", id: undefined }), "View my agents");
  else if (params.has("review")) main = share ? cpReview(share) : cpUnavailable("Review unavailable", "This review was merged, replaced or isn't shared with you.", cpHref({ review: undefined }), "Back to Needs you");
  else if (view === "agents") main = cpAgentsView();
  else if (view === "projects") main = params.has("board") ? board ? cpBoard(board) : cpUnavailable("Project unavailable", "You're not a member of this project.", cpHref({ board: undefined }), "All projects") : cpProjectsView();
  else if (view === "you") main = cpYouView();
  else if (view === "device") main = typeof cpnDeviceView === "function" ? cpnDeviceView() : "";
  else main = cpHomeView(items);
  const enter = ui.cpEnter && !cpReduced();
  ui.cpEnter = false;
  app.innerHTML = `<div class="cp-shell ${detail ? "is-detail" : ""} ${params.has("id") && cpTabName() === "progress" && agent ? "has-composer" : ""}" data-view="${view}">${cpTopBar(back)}${offline ? `<div class="cp-connection" role="status"><span>${ico("alert", 15)}Disconnected · changes stay on this phone</span><button data-action="cp-reconnect">Reconnect</button></div>` : ""}<div class="cp-pull" aria-hidden="true"><span class="cp-pull-spinner"></span></div><main class="cp-main ${enter ? "cp-enter" : ""}" id="main" tabindex="-1">${main}</main>${detail ? "" : cpNavigation(items, view === "device" ? "you" : view)}</div>`;
  document.title = `${agent?.name || share && rvTask(share.task)?.title || board?.name || "Companion"} · Veltic`;
  featureHook("render");
  cpWatchTitle();
  const term = app.querySelector(".cp-term");
  if (term && atBottom) term.scrollTop = term.scrollHeight;
  for (const line of app.querySelectorAll(".cp-diff[data-steer] .diff-line.add, .cp-diff[data-steer] .diff-line.del")) {
    line.tabIndex = 0;
    line.setAttribute("role", "button");
    line.setAttribute("aria-label", `Ask the agent about line ${cpLineNumber(line)}: ${line.querySelector(".line-text")?.textContent.trim() || "empty line"}`);
  }
  const restored = document.getElementById("cp-message");
  if (caret && restored && agent?.id === composer.form?.dataset.agent && !dialog.open) { restored.focus({ preventScroll: true }); restored.setSelectionRange(...caret); }
}
function cpWatchTitle() {
  cpObserver?.disconnect();
  const shell = app.querySelector(".cp-shell");
  const title = app.querySelector(".cp-large h1, .cp-detail-heading h1");
  const slot = app.querySelector(".cp-topbar-title");
  if (!title || !slot || !("IntersectionObserver" in window)) return;
  slot.textContent = title.textContent;
  cpObserver = new IntersectionObserver(([entry]) => shell.classList.toggle("is-scrolled", !entry.isIntersecting), { rootMargin: "-64px 0px 0px 0px" });
  cpObserver.observe(title);
}
function cpOpen(key, byDefault = false) { return ui.disclosures.has(key) || byDefault && !ui.disclosures.has(`${key}:closed`) ? "open" : ""; }
function cpUnavailable(title, copy, url, label) {
  return `<div class="cp-empty">${ico("lock", 26)}<h1>${title}</h1><p>${copy}</p><a class="button" href="${url}">${label}</a></div>`;
}
function cpScope(note) {
  return `<div class="cp-scope"><label for="cp-project">${ico("layers", 14)}<span class="sr-only">Filter by project</span></label><select id="cp-project" aria-label="Filter by project"><option value="">All projects</option>${projects().map((p) => `<option value="${esc(p.id)}" ${p.id === cpProject() ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select><span>${ico("lock", 12)}${note}</span></div>`;
}

/* ---------- Home ---------- */
function cpHomeView(items) {
  const home = cpHomePrefs();
  const working = ownAgents(cpProject()).filter((a) => ["running", "starting"].includes(a.status) || a.status === "waiting" && openQuestion(a) < 0);
  const pins = typeof todayPins === "function" ? todayPins().map((id) => projects().find((p) => p.id === id)).filter(Boolean) : [];
  const day = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  return `${cpLarge("Needs you", items.length ? `${items.length === 1 ? "One decision" : `${items.length} decisions`} to keep work moving.` : "Your agents have what they need.", { eyebrow: `${esc(day)} · ${esc(greeting())}` })}${home.ask && typeof askCompanionField === "function" ? askCompanionField() : ""}${cpScope("Your decisions")}<section class="cp-attention-list" aria-label="Needs your attention">${items.map(cpAttentionRow).join("") || `<div class="cp-empty">${ico("checkCircle", 29)}<h2>You're caught up</h2><p>Questions, spending limits and reviews will appear here when you can act on them.</p><a class="button" href="${cpHref({ view: "agents" })}">Check my agents</a></div>`}</section>${home.working && working.length ? `<section class="cp-section" aria-label="Working now"><div class="cp-section-head"><h2>Working now</h2><a href="${cpHref({ view: "agents" })}">All agents</a></div><div class="cp-strip">${working.map(cpWorkingCard).join("")}</div></section>` : ""}${home.pins && pins.length && !cpProject() ? `<section class="cp-section" aria-label="Today"><div class="cp-section-head"><h2>Today</h2><span>Your pinned projects</span></div><div class="cp-group">${pins.map(cpPinRow).join("")}</div></section>` : ""}<p class="cp-list-note">A quick check-in, then back to your day.</p>`;
}
function cpQuickAnswers(item) {
  const agent = item.agent;
  if (item.kind !== "question" || !agent || cpOffline() || !wfReady(agent)) return "";
  const index = openQuestion(agent);
  const question = agent.events[index];
  if (!question?.options?.length) return "";
  return `<div class="cp-row-answers" role="group" aria-label="Quick answers for ${esc(agent.name)}">${question.options.map((answer) => `<button class="button" data-action="cp-answer" data-agent="${esc(agent.id)}" data-id="${esc(agent.id)}" data-index="${index}" data-question="${esc(question.text)}" data-answer="${esc(answer)}">${esc(answer)}</button>`).join("")}</div>`;
}
function cpAttentionRow(item) {
  const labels = { question: "Needs your answer", limit: "Limit reached", review: "Review waiting", failure: "Needs attention" };
  const share = item.kind === "review" ? cpReviewShare(item) : null;
  const target = share ? cpHref({ review: share.id }) : item.handoff || (item.agent ? cpHref({ id: item.agent.id }) : item.href);
  return `<article class="cp-attention-row is-${esc(item.kind)}"><div class="cp-row-meta"><span class="cp-attention-label">${attentionIcon(item.kind)}${labels[item.kind] || item.chip}</span><span>${esc(item.project?.name)}</span></div><h2>${esc(item.agent?.name || item.title)}</h2><p>${esc(item.detail)}</p>${cpQuickAnswers(item)}<a class="cp-row-action" href="${target}">${item.cpAction || (item.kind === "review" ? "Open shared review" : item.kind === "limit" ? "Review limit" : item.kind === "failure" ? "Inspect issue" : "Answer agent")}${ico("arrowR", 15)}</a></article>`;
}
function cpCount(n, one, many) { return `${n} ${n === 1 ? one : many}`; }
function cpBudget(agent) {
  const u = usageOf(agent);
  return `<span class="cp-budget-bar" aria-hidden="true"><span style="width:${Math.min(100, u.total / u.limit * 100)}%" class="${u.total >= u.limit ? "at-limit" : ""}"></span></span>`;
}
function cpWorkingCard(agent) {
  const u = usageOf(agent);
  return `<a class="cp-working-card" href="${cpHref({ view: "agents", id: agent.id })}"><span class="cp-row-meta"><span>${esc(projectFor(agent.project)?.name)}</span>${cpTag(agent)}</span><strong>${esc(agent.name)}</strong><span class="cp-working-progress ${agent.status === "starting" ? "is-loading" : ""}">${esc(agent.progress)}</span>${cpBudget(agent)}<span class="cp-working-foot"><span>${cpCount(changedFiles(agent).length, "change", "changes")}</span><span>${money(u.total)} of ${money(u.limit)}</span></span></a>`;
}
function cpPinRow(project) {
  const needs = attentionItems(project.id).length;
  const working = ownAgents(project.id).filter((a) => a.status === "running").length;
  return `<a class="cp-list-row" href="${cpHref({ view: "projects", board: project.id })}">${glyph(project)}<span class="cp-list-copy"><strong>${esc(project.name)}</strong><small>${[needs ? `${needs} needs you` : "", working ? `${working} working` : "", cpCount(state.tasks.filter((t) => t.project === project.id && t.status !== "done").length, "open task", "open tasks")].filter(Boolean).join(" · ")}</small></span>${ico("chevronR", 16)}</a>`;
}

/* ---------- Agents ---------- */
function cpAgentsView() {
  const agents = ownAgents(cpProject());
  const groups = [
    ["Needs you", agents.filter((a) => openQuestion(a) >= 0 || a.status === "waiting" || a.status === "failed" || a.status === "paused" && a.pauseReason === "limit" || typeof prAvailable === "function" && !prAvailable(a))],
  ];
  const seen = new Set(groups[0][1]);
  groups.push(["Working", agents.filter((a) => !seen.has(a) && ["running", "starting"].includes(a.status))]);
  groups[1][1].forEach((a) => seen.add(a));
  groups.push(["Paused and stopped", agents.filter((a) => !seen.has(a))]);
  return `${cpLarge("My agents", "Your private workspaces, wherever you are.", { extra: `<button class="icon-button" data-action="cp-start-sheet" aria-label="Start an agent" ${cpOffline() ? "disabled" : ""}>${ico("plus", 20)}</button>` })}${cpScope("Only your agents")}<section class="cp-agent-list" aria-label="Your agents">${agents.length ? groups.filter(([, list]) => list.length).map(([title, list]) => `<h2 class="cp-group-title">${title}<span>${list.length}</span></h2><div class="cp-group">${list.map(cpAgentRow).join("")}</div>`).join("") : `<div class="cp-empty"><h2>No agents here yet</h2><p>Start one from your phone or the full app, then follow its work here.</p><button class="button primary" data-action="cp-start-sheet">${ico("plus", 15)}Start an agent</button></div>`}</section><p class="cp-list-note">Swipe a row for Pause or Answer.</p>`;
}
function cpAgentRow(agent) {
  const u = usageOf(agent);
  const question = openQuestion(agent) >= 0;
  const pausable = ["running", "waiting"].includes(agent.status);
  const disabled = cpOffline() ? "disabled" : "";
  const actions = `${question ? `<button class="cp-swipe-action answer" data-action="cp-open" data-agent="${esc(agent.id)}">${ico("chat", 16)}Answer</button>` : ""}${pausable || agent.status === "paused" && agent.pauseReason !== "limit" ? `<button class="cp-swipe-action pause" data-action="cp-pause" data-agent="${esc(agent.id)}" ${disabled}>${ico(pausable ? "pause" : "play", 16)}${pausable ? "Pause" : "Resume"}</button>` : ""}`;
  return `<div class="cp-swipe" data-swipe><a class="cp-agent-row" href="${cpHref({ view: "agents", id: agent.id })}"><div class="cp-row-meta"><span>${esc(projectFor(agent.project)?.name)}</span>${cpTag(agent)}</div><div class="cp-agent-name"><h2>${esc(agent.name)}</h2>${ico("chevronR", 17)}</div><p class="${agent.status === "starting" ? "is-loading" : ""}">${esc(agent.progress)}</p><div class="cp-agent-foot"><span>${esc(agent.model)}</span><span>${money(u.total)} <span class="muted">/ ${money(u.limit)}</span></span></div></a>${actions ? `<div class="cp-swipe-actions" role="group" aria-label="Actions for ${esc(agent.name)}">${actions}</div>` : ""}</div>`;
}

/* ---------- Agent detail ---------- */
function cpTabName() { return ["changes", "preview", "terminals"].includes(params.get("tab")) ? params.get("tab") : "progress"; }
function cpDetail(agent) {
  const tab = cpTabName();
  const changes = changedFiles(agent).length;
  const tabs = [["progress", "Progress"], ["changes", `Changes${changes ? ` <span>${changes}</span>` : ""}`], ["preview", "Preview"], ["terminals", "Terminals"]];
  const body = tab === "changes" ? cpChanges(agent) : tab === "preview" ? cpPreview(agent) : tab === "terminals" ? cpTerminals(agent) : cpProgressTab(agent);
  return `<div class="cp-detail-heading"><button class="icon-button cp-detail-options" data-action="cp-tools" aria-label="Companion options">${ico("more", 21)}</button><span class="cp-project-name">${esc(projectFor(agent.project)?.name)} · Your private agent</span><h1>${esc(agent.name)}</h1><div class="cp-detail-meta">${cpTag(agent)}<span>${esc(agent.model)}</span></div></div><nav class="cp-segments" aria-label="Agent views">${tabs.map(([id, label]) => `<a href="${cpHref({ id: agent.id, tab: id === "progress" ? undefined : id })}" ${tab === id ? 'aria-current="page"' : ""}>${label}</a>`).join("")}</nav>${body}`;
}
function cpProgressTab(agent) {
  const u = usageOf(agent), question = agent.events[openQuestion(agent)], online = !cpOffline();
  const ready = online && wfReady(agent);
  const queue = agent.instructionQueue || [];
  return `<section class="cp-progress" aria-label="Latest progress"><h2>Latest progress</h2><p class="${agent.status === "starting" ? "is-loading" : ""}">${esc(agent.progress)}</p><div class="cp-spend"><span>Veltic usage <strong>${money(u.total)}</strong><span class="muted"> of ${money(u.limit)}</span></span><button data-action="cp-limit" ${online ? "" : "disabled"}>Manage limit</button></div>${cpBudget(agent)}${typeof prAccess === "function" && prAccess(agent).source !== "veltic" ? `<p class="meta">${esc(PR_SOURCES[prAccess(agent).source].billing)} · provider usage is separate.</p>` : ""}</section>${question ? `<section class="cp-question" aria-label="Agent question"><span class="cp-attention-label">${ico("chat", 15)}Needs your answer</span><h2>${esc(question.text)}</h2><div class="cp-answers">${(question.options || []).map((answer) => `<button class="button" data-action="cp-answer" data-index="${openQuestion(agent)}" data-question="${esc(question.text)}" data-answer="${esc(answer)}" ${ready ? "" : "disabled"}>${esc(answer)}</button>`).join("")}</div><p class="meta">${ready ? "Or write your answer below." : !online ? "You're offline. Save your answer as a draft and send it after you reconnect." : "Resume the agent before answering. You can save an instruction below."}</p></section>` : ""}${cpIssue(agent)}${agent.status === "starting" && !agent.recovery && typeof bootSteps === "function" ? `<section class="cp-boot" aria-label="Workspace start">${bootSteps(agent)}</section>` : ""}${cpTimeline(agent)}${queue.length ? `<section class="cp-queue" aria-label="Queued instructions"><h2>${queue.length} queued ${queue.length === 1 ? "instruction" : "instructions"}</h2>${queue.map((item) => `<div class="cp-queued-item"><p>${esc(item.text)}</p><div><button class="button small" data-action="cp-run-queued" data-instruction="${esc(item.id)}" ${ready && !question ? "" : "disabled"}>Run instruction</button><button class="button ghost small" data-action="cp-cancel-queued" data-instruction="${esc(item.id)}" ${online ? "" : "disabled"}>Cancel</button></div></div>`).join("")}</section>` : ""}<div class="cp-controls">${cpLifecycle(agent)}</div><p class="cp-runtime-note">${typeof ifAgentReady === "function" && !ifAgentReady(agent) ? "Runner unreachable. Current process state is unconfirmed." : agent.status === "stopped" ? "Workspace compute is stopped. Files and app data are retained." : "Pausing stops model calls. App processes keep running."}</p><div class="cp-handoff"><a href="${agentHref(agent)}">Open full workspace${ico("external", 14)}</a><span>Files, terminals and detailed reviews</span></div>${cpComposer(agent)}`;
}
function cpTimeline(agent) {
  const open = openQuestion(agent);
  const events = agent.events.map((e, i) => ({ e, i })).filter(({ e, i }) => i !== open && !(e.kind === "question" && !e.answered));
  if (!events.length) return "";
  const bubble = ({ e }) => {
    const who = e.kind === "user" ? "You" : e.kind === "system" ? "Workspace" : e.kind === "handoff" ? "Handoff" : agent.name;
    const kind = e.kind === "user" ? "from-you" : e.kind === "system" || e.kind === "handoff" ? "from-system" : "from-agent";
    return `<li class="cp-bubble ${kind}"><span class="cp-bubble-meta">${esc(who)}<time>${esc(e.time)}</time></span><p>${esc(e.text)}${e.kind === "question" && e.answer ? `<span class="cp-answered">${ico("check", 11)}Answered: ${esc(e.answer)}</span>` : ""}</p></li>`;
  };
  const recent = events.slice(-6), earlier = events.slice(0, -6);
  return `<section class="cp-timeline" aria-label="Recent activity"><h2>Recent activity <span>${events.length} updates</span></h2>${earlier.length ? `<details class="cp-earlier" data-disclosure="cp-earlier" ${cpOpen("cp-earlier")}><summary>Show ${earlier.length} earlier ${earlier.length === 1 ? "update" : "updates"}</summary><ol>${earlier.map(bubble).join("")}</ol></details>` : ""}<ol>${recent.map(bubble).join("")}</ol></section>`;
}
function cpComposer(agent) {
  const question = agent.events[openQuestion(agent)], online = !cpOffline();
  const ready = online && wfReady(agent);
  const answering = ready && question;
  const label = answering ? "Your answer" : "Next instruction";
  return `<form id="cp-message-form" data-owner="${esc(state.viewer)}" data-agent="${esc(agent.id)}" data-delivery="${ready ? "send" : "queue"}" data-question-index="${answering ? openQuestion(agent) : ""}" data-question-text="${answering ? esc(question.text) : ""}" class="cp-composer"><label class="sr-only" for="cp-message">${label}</label><textarea name="message" id="cp-message" maxlength="4000" rows="2" placeholder="${answering ? "Tell the agent how to continue…" : "What should it do next?"}" required>${esc(cpDraft(agent.id))}</textarea><div class="cp-composer-foot">${cpMic("cp-message")}<span>${!online ? "Draft only · not sent" : ready ? question ? "Only to this agent" : `${agent.workMode || "build"} mode · private` : "Queued until you run it"}</span><button class="button primary" type="submit">${!online ? "Save draft" : answering ? "Send answer" : ready ? "Send instruction" : "Queue instruction"}${ico("arrowR", 14)}</button></div></form>`;
}
function cpChanges(agent) {
  const changes = changedFiles(agent);
  if (!changes.length) return `<div class="cp-empty compact">${ico("checkCircle", 26)}<h2>No unshared changes</h2><p>Working files match project main.${agent.changesShared ? " Snapshots you shared earlier stay on their tasks." : ""}</p></div>`;
  const totals = changes.reduce((acc, c) => { const s = diffStats(c.base, c.content); return { added: acc.added + s.added, removed: acc.removed + s.removed }; }, { added: 0, removed: 0 });
  return `<div class="cp-changes-head"><div><strong>${changes.length} changed ${changes.length === 1 ? "file" : "files"}</strong><span class="diff-stats"><span class="added">+${totals.added}</span><span class="removed">−${totals.removed}</span></span></div><span>${ico("lock", 12)}Private until you share for review · tap a changed line to ask about it</span></div><div class="cp-files">${changes.map((c, i) => { const bits = c.file.split("/"); const name = bits.pop(); return `<details class="cp-file" data-disclosure="cp-file-${esc(agent.id)}-${i}" ${cpOpen(`cp-file-${agent.id}-${i}`, i === 0)}><summary><span class="modified ${c.base ? "" : "added"}" aria-hidden="true">${c.base ? "M" : "A"}</span><span class="cp-file-path"><strong>${esc(name)}</strong><small>${esc(c.repo)}${bits.length ? " / " + esc(bits.join("/")) : ""}</small></span>${statsLabel(c.base, c.content)}</summary><div class="cp-diff" data-steer="${esc(agent.id)}" data-file="${esc(`${c.repo}/${c.file}`)}">${renderDiff(c.base, c.content, `${c.file} changes`)}</div></details>`; }).join("")}</div><div class="cp-controls"><button class="button" data-action="share-changes" data-id="${esc(agent.id)}" ${cpOffline() ? "disabled" : ""}>${ico("branch", 15)}Share for review…</button></div><p class="cp-runtime-note">You choose the task and files. Prompts and terminal output are never shared.</p>`;
}
function cpPreview(agent) {
  const web = frontendTerm(agent);
  if (!web) return `<div class="cp-empty compact">${ico("terminal", 26)}<h2>No app preview</h2><p>${agent.repos.map(esc).join(", ")} runs without a web frontend. Check Changes and Terminals instead.</p></div>`;
  if (agent.status === "stopped") return `<div class="cp-empty compact">${ico("stop", 26)}<h2>Workspace stopped</h2><p>No compute is running. Files, working changes and app data are retained.</p><button class="button primary" data-action="cp-start" ${cpOffline() ? "disabled" : ""}>${ico("play", 15)}Start workspace</button></div>`;
  if (agent.status === "starting" || web.status !== "running") return `<div class="cp-preview-loading" role="status"><span class="cp-skeleton wide"></span><span class="cp-skeleton"></span><span class="cp-skeleton short"></span><p>${agent.status === "starting" ? "Starting your app…" : "The app isn't running. Start it from Terminals in the full workspace."}</p></div>`;
  const url = href("preview", { agent: agent.id, service: web.id });
  return `<div class="cp-preview-bar"><span>${ico("lock", 12)}${esc(web.repo)} · :${web.port}</span><button class="icon-button" data-action="cp-reload-preview" aria-label="Reload preview">${ico("refresh", 16)}</button><a class="icon-button" href="${url}" target="_blank" rel="noopener" aria-label="Open preview full screen">${ico("external", 16)}</a></div><div class="cp-frame"><div class="cp-preview-loading" aria-hidden="true"><span class="cp-skeleton wide"></span><span class="cp-skeleton"></span><span class="cp-skeleton short"></span></div><iframe class="cp-frame-app" src="${url}" title="App preview for ${esc(agent.name)}"></iframe></div><p class="cp-runtime-note">${ico("lock", 12)} Only you can open this preview. Share the app from the full workspace.</p>`;
}
function cpTerminals(agent) {
  const term = agent.terminals.find((t) => t.id === ui.cpTerminals?.[agent.id]) || agent.terminals[0];
  if (!term) return `<div class="cp-empty compact"><h2>No terminals</h2></div>`;
  return `<div class="cp-term-tabs" role="group" aria-label="Terminal sessions">${agent.terminals.map((t) => `<button class="cp-chip" data-action="cp-terminal" data-terminal="${esc(t.id)}" aria-pressed="${t.id === term.id}"><span class="dot ${esc(t.status)}"></span>${esc(t.name)}${t.port ? ` <span class="muted">:${t.port}</span>` : ""}</button>`).join("")}</div><div class="cp-term-meta"><span>${esc(term.repo)} · ${esc(term.command)}</span><span>${ico("eye", 12)}Observe only</span></div><pre class="cp-term" data-theme="dark" role="log" aria-label="${esc(term.name)} terminal output" tabindex="0">${term.lines.slice(-60).map(terminalLine).join("\n")}</pre><p class="cp-runtime-note">Read-only on your phone. Run commands or restart ${term.port ? "this process" : "processes"} in the full workspace.</p>`;
}
function cpIssue(agent) {
  if (typeof ifAgentReady === "function" && !ifAgentReady(agent)) return `<section class="cp-issue"><h2>Execution target unavailable</h2><p>The last connection was lost. App availability and running work cannot be confirmed. No host shutdown was requested.</p><button class="button" data-action="if-open" data-agent="${agent.id}" ${cpOffline() ? "disabled" : ""}>Review execution target</button></section>`;
  if (typeof prAvailable === "function" && !prAvailable(agent)) return `<section class="cp-issue"><h2>${agent.pauseReason === "fallback" ? "Paid allowance reached" : "AI connection needs attention"}</h2><p>${PR_SOURCES[prAccess(agent).source].name}. Review access before continuing. Apps and files remain in place.</p><button class="button" data-action="${agent.pauseReason === "fallback" ? "pr-open" : "pr-attention"}" data-id="${agent.id}" ${cpOffline() ? "disabled" : ""}>Review AI access</button></section>`;
  if (agent.status === "paused" && agent.pauseReason === "limit") return `<section class="cp-issue"><h2>Spending limit reached</h2><p>Review the cost before choosing a higher limit. Your app can still be running.</p><button class="button" data-action="cp-limit" ${cpOffline() ? "disabled" : ""}>Review spending limit</button></section>`;
  if (agent.recovery) return `<section class="cp-issue"><h2>${agent.recovery === "pending" ? "Restoring worker…" : "Worker interrupted"}</h2><p>Files, working changes and app data are retained.</p>${agent.recovery === "interrupted" ? `<button class="button" data-action="cp-recover" ${cpOffline() ? "disabled" : ""}>Restore worker</button>` : '<span class="meta" role="status">Waiting for restoration to finish.</span>'}</section>`;
  if (agent.product?.phase === "failed") return `<section class="cp-issue"><h2>A check needs attention</h2><p>${esc(WF_SCENARIOS[agent.product.scenario]?.failure || "Inspect the failed check in your workspace.")}</p><div class="cp-controls"><button class="button" data-action="cp-fix" ${cpOffline() || !wfReady(agent) || openQuestion(agent) >= 0 ? "disabled" : ""}>${ico("sparkles", 14)}Fix with agent</button><a class="button ghost" href="${agentHref(agent)}">Inspect check${ico("external", 13)}</a></div></section>`;
  return "";
}
function cpLifecycle(agent) {
  const disabled = cpOffline() || typeof ifAgentReady === "function" && !ifAgentReady(agent) ? "disabled" : "";
  if (agent.status === "starting" && !agent.recovery) return '<button class="button" disabled>Workspace starting…</button>';
  if (agent.recovery) return `<button class="button ghost" data-action="cp-stop" ${disabled}>${ico("stop", 15)}Stop workspace…</button>`;
  if (agent.status === "stopped") return `<button class="button" data-action="cp-start" ${disabled}>${ico("play", 15)}Start workspace</button>`;
  return `${agent.status === "failed" || agent.status === "done" ? "" : `<button class="button" data-action="cp-pause" ${disabled}>${ico(agent.status === "paused" ? "play" : "pause", 15)}${agent.status === "paused" ? "Resume agent" : "Pause agent"}</button>`}<button class="button ghost" data-action="cp-stop" ${disabled}>${ico("stop", 15)}Stop workspace…</button>`;
}

function cpLineNumber(line) {
  const [old, now] = line.querySelectorAll(".diff-gutter");
  return (now?.textContent || old?.textContent || "").trim();
}
function cpLineSheet(line) {
  const diff = line.closest(".cp-diff[data-steer]");
  const agent = ownAgents().find((a) => a.id === diff?.dataset.steer);
  if (!agent) return;
  const code = line.querySelector(".line-text")?.textContent.trim() || "";
  const number = cpLineNumber(line);
  const ready = wfReady(agent) && openQuestion(agent) < 0 && !cpOffline();
  cpSheet("Ask about this line", `<form id="cp-line-form" data-owner="${esc(state.viewer)}" data-agent="${esc(agent.id)}" data-file="${esc(diff.dataset.file)}" data-line="${esc(number)}" data-code="${esc(code.slice(0, 120))}"><p class="meta">${esc(diff.dataset.file)} · line ${esc(number)} · ${line.classList.contains("add") ? "added" : "removed"}</p><pre class="cp-line-quote" data-theme="dark">${esc(code) || " "}</pre><div class="cp-prompt-field">${field(`What should ${esc(agent.name)} do about it?`, `<textarea name="message" id="cp-line-text" rows="3" maxlength="1000" required placeholder="e.g. Trim the email before sending it"></textarea>`)}${cpMic("cp-line-text")}</div><p class="meta">${ready ? "Sent to this agent only, with the line attached." : "The agent isn't ready, so this waits in its queue until you run it."}</p></form>`, `<button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="cp-line-form" ${cpOffline() ? "disabled" : ""}>${ready ? "Send to agent" : "Queue for agent"}</button>`);
}

/* ---------- Review on the phone ---------- */
function cpShare(id) {
  const share = typeof rvShare === "function" ? rvShare(id) : state.sharedChanges.find((s) => s.id === id && canAccessProject(s.project));
  return share && share.status !== "superseded" ? share : null;
}
function cpHeads(share) { return [...new Set(share.changes.map((c) => c.repo))].map((id) => `${id}:${state.repositories.find((r) => r.id === id)?.sha}`).join(","); }
function cpReview(share) {
  const task = state.tasks.find((t) => t.id === share.task);
  const author = MVP_USERS[share.author]?.name || share.author;
  const blocked = rvBlocked(share);
  const merged = share.status === "merged";
  const passed = share.checkRuns.filter((c) => c.status === "passed" && c.candidate === share.candidate).length;
  const mine = share.author === state.viewer;
  const approved = share.comments.some((c) => c.approval && c.author === state.viewer && c.candidate === share.candidate);
  const requested = share.comments.filter((c) => c.request && !c.resolved);
  const files = share.changes.length;
  const repos = [...new Set(share.changes.map((c) => c.repo))];
  return `<div class="cp-detail-heading"><span class="cp-project-name">${esc(projectFor(share.project)?.name)} · ${esc(share.task)} · Shared review</span><h1>${esc(task?.title || share.task)}</h1><div class="cp-detail-meta">${statePill(merged ? "done" : blocked ? "waiting" : "running", merged ? "Merged into main" : requested.length ? "Changes requested" : blocked ? "Not ready to merge" : "Ready to merge")}<span>Snapshot from ${esc(author)} · version ${share.version}</span></div></div>
    <section class="cp-review-card" aria-label="Checks"><div class="cp-review-check ${passed === share.checkRuns.length ? "" : "failed"}">${ico(passed === share.checkRuns.length ? "checkCircle" : "alert", 16)}<strong>${passed} of ${share.checkRuns.length} checks passed</strong><span class="mono">${esc(share.candidate)}</span></div><ul>${share.checkRuns.map((c) => `<li><span class="dot ${c.status === "passed" && c.candidate === share.candidate ? "running" : c.status === "failed" ? "failed" : "waiting"}"></span>${esc(c.name)}<span>${c.candidate !== share.candidate ? "outdated" : esc(c.status)}</span></li>`).join("")}</ul><p class="meta">Bound to this exact snapshot on ${repos.map((id) => `<span class="mono">${esc(id)} @ ${esc(share.changes.find((c) => c.repo === id).baseSha)}</span>`).join(", ")}. A new version needs new checks.</p></section>
    <h2 class="cp-group-title">${files} ${files === 1 ? "file" : "files"}</h2><div class="cp-files">${share.changes.map((c, i) => `<details class="cp-file" data-disclosure="cp-review-${esc(share.id)}-${i}" ${cpOpen(`cp-review-${share.id}-${i}`, i === 0)}><summary><span class="modified ${c.base ? "" : "added"}" aria-hidden="true">${c.base ? "M" : "A"}</span><span class="cp-file-path"><strong>${esc(c.file.split("/").pop())}</strong><small>${esc(c.repo)} / ${esc(c.file)}</small></span>${statsLabel(c.base, c.content)}</summary><div class="cp-diff">${renderDiff(c.base, c.content, `${c.file} changes`)}</div></details>`).join("")}</div>
    ${share.comments.length ? `<section class="cp-review-discussion" aria-label="Review discussion"><h2 class="cp-group-title">Discussion<span>${share.comments.length}</span></h2>${share.comments.map((c) => `<div class="cp-comment"><p class="meta">${esc(MVP_USERS[c.author]?.name || c.author)} · ${c.approval ? "Approved" : c.resolved ? "Resolved" : c.request ? "Changes requested" : "Comment"}</p><p>${esc(c.text)}</p></div>`).join("")}</section>` : ""}
    ${merged ? `<div class="cp-review-done" role="status">${ico("checkCircle", 18)}<span>Merged into project main${Object.values(share.mergeResults).map((r) => r.sha ? ` at <span class="mono">${esc(r.sha)}</span>` : "").join("")}. Agent workspaces stay private.</span></div>` : `<div class="cp-review-actions">${blocked ? `<p class="cp-review-blocked">${ico("alert", 14)}${esc(blocked)}</p>` : ""}${mine ? "" : `<div class="cp-review-buttons"><button class="button" data-action="cp-request" data-share="${esc(share.id)}" ${cpOffline() ? "disabled" : ""}>Request changes</button><button class="button" data-action="cp-approve" data-share="${esc(share.id)}" data-candidate="${esc(share.candidate)}" ${approved || cpOffline() ? "disabled" : ""}>${ico("check", 14)}${approved ? "Approved" : "Approve"}</button></div>`}<button class="button primary" data-action="cp-merge" data-share="${esc(share.id)}" data-candidate="${esc(share.candidate)}" data-heads="${esc(cpHeads(share))}" ${blocked || cpOffline() ? "disabled" : ""}>${cpOn("faceMerge") ? cpFaceGlyph(15) : ico("check", 14)}Merge ${files} ${files === 1 ? "file" : "files"} into main</button></div>`}
    <div class="cp-handoff"><a href="${href("project", { project: share.project, task: share.task })}">Open in full Veltic${ico("external", 14)}</a><span>Comment on files, rerun checks or update a snapshot</span></div>`;
}

/* ---------- Projects and boards ---------- */
function cpProjectsView() {
  return `${cpLarge("Projects", "Shared boards and repositories. Your agents stay private.")}<section class="cp-group" aria-label="Your projects">${projects().map(cpProjectRow).join("")}</section>`;
}
function cpProjectRow(project) {
  const open = state.tasks.filter((t) => t.project === project.id && t.status !== "done").length;
  const needs = attentionItems(project.id).length;
  const working = ownAgents(project.id).filter((a) => a.status === "running").length;
  return `<a class="cp-list-row" href="${cpHref({ view: "projects", board: project.id })}">${glyph(project)}<span class="cp-list-copy"><strong>${esc(project.name)}</strong><small>${esc(project.description || "")}</small><small class="cp-list-stats">${needs ? `<span class="attention">${needs} needs you</span>` : ""}${working ? `<span>${working} working</span>` : ""}<span>${open} open ${open === 1 ? "task" : "tasks"}</span></small></span>${ico("chevronR", 16)}</a>`;
}
function cpBoard(project) {
  const tasks = state.tasks.filter((t) => t.project === project.id);
  ui.cpColumns ||= {};
  const column = ui.cpColumns[project.id] || (tasks.some((t) => t.status === "doing") ? "doing" : "todo");
  const list = tasks.filter((t) => t.status === column);
  return `<div class="cp-large"><div class="cp-heading"><h1>${esc(project.name)}</h1><div class="cp-heading-actions">${glyph(project)}</div></div><p class="cp-subtitle">${ico("users", 13)} ${esc(memberNames(project))}</p></div><div class="cp-columns" role="group" aria-label="Board columns">${columns.map((c) => `<button class="cp-column" data-action="cp-column" data-project="${esc(project.id)}" data-column="${c.id}" aria-pressed="${c.id === column}">${c.name}<span>${tasks.filter((t) => t.status === c.id).length}</span></button>`).join("")}</div><section class="cp-task-list" aria-label="${esc(columns.find((c) => c.id === column).name)} tasks">${list.map(cpTaskCard).join("") || `<div class="cp-empty compact"><p>Nothing in ${esc(columns.find((c) => c.id === column).name)}.</p></div>`}</section><p class="cp-list-note">Moves are visible to everyone in ${esc(project.name)}.</p>`;
}
function cpTaskCard(task) {
  const own = ownAgents(task.project).find((a) => a.task === task.id);
  const review = state.sharedChanges.find((s) => s.task === task.id && s.status === "review");
  return `<button class="cp-task" data-action="cp-task" data-task="${esc(task.id)}"><span class="cp-task-top"><span class="mono">${esc(task.id)}</span>${task.priority === "high" ? `<span class="cp-priority">${ico("flag", 12)}High</span>` : ""}${task.assignee ? avatar(task.assignee) : ""}</span><strong>${esc(task.title)}</strong><span class="cp-task-repos">${task.repos.map((r) => repoLabel(task, r)).join("")}</span>${review ? `<span class="cp-task-review">${ico("branch", 12)}${review.author === state.viewer ? "Your snapshot · awaiting review" : `Review · ${review.changes.length} files from ${esc(MVP_USERS[review.author]?.name)}`}</span>` : ""}${own ? `<span class="cp-task-agent">${cpTag(own)}<span>${esc(own.name)}</span></span>` : ""}</button>`;
}
function cpTaskSheet(task) {
  const own = ownAgents(task.project).filter((a) => a.task === task.id);
  const review = state.sharedChanges.find((s) => s.task === task.id && s.status === "review" && s.author !== state.viewer);
  const offline = cpOffline() ? "disabled" : "";
  cpSheet(task.id, `<p class="cp-sheet-title">${esc(task.title)}</p>${task.description ? `<p class="meta">${esc(task.description)}</p>` : ""}<fieldset class="cp-move" ${cpOffline() ? "disabled" : ""}><legend>Move to</legend><div class="cp-move-options">${columns.map((c) => `<button type="button" class="button ${c.id === task.status ? "is-current" : ""}" data-action="cp-move" data-task="${esc(task.id)}" data-from="${esc(task.status)}" data-column="${c.id}" ${c.id === task.status ? 'aria-pressed="true" disabled' : ""}>${c.id === task.status ? ico("check", 13) : ""}${c.name}</button>`).join("")}</div></fieldset><div class="cp-option-list">${own.map((a) => `<a href="${cpHref({ view: "agents", id: a.id, board: undefined })}">${ico("sparkles", 17)}<span>Open ${esc(a.name)}<small>Your private agent · ${esc(statusLabel[a.status] || a.status)}</small></span>${ico("chevronR", 15)}</a>`).join("")}${own.length ? "" : `<button data-action="cp-start-sheet" data-project="${esc(task.project)}" data-task="${esc(task.id)}" ${offline}>${ico("plus", 17)}<span>Start my agent<small>A private workspace on this task.</small></span>${ico("chevronR", 15)}</button>`}${review ? `<a href="${cpHref({ review: review.id, board: task.project })}">${ico("branch", 17)}<span>Review on phone<small>${review.changes.length} files from ${esc(MVP_USERS[review.author]?.name)}</small></span>${ico("chevronR", 15)}</a>` : ""}<a href="${href("project", { project: task.project, task: task.id })}">${ico("monitor", 17)}<span>Open in full Veltic<small>Description, discussion and scope.</small></span>${ico("external", 15)}</a></div><p class="meta">Shared with project members. Agent prompts and unshared changes stay private.</p>`, '<button class="button" data-action="close">Done</button>');
}

/* ---------- You ---------- */
function cpSwitch(name, label, help, checked, attrs = "") {
  return `<label class="cp-preference"><span><strong>${label}</strong><small>${help}</small></span><input type="checkbox" role="switch" data-cp-pref="${name}" ${checked ? "checked" : ""} ${attrs}></label>`;
}
function cpYouView() {
  const p = cpPreferences(), home = cpHomePrefs();
  const off = cpOffline() ? "disabled" : "";
  const theme = typeof apGet === "function" ? apGet().theme : document.documentElement.dataset.themePref || "dark";
  const kinds = [p.answers && "answers", p.blockers && "blockers", p.reviews && "reviews", p.completion && "completions"].filter(Boolean);
  return `${cpLarge("You", `${esc(user().name)} · ${esc(typeof stOrganization === "function" ? stOrganization().name : "Larkspur")}`)}
    <section class="cp-settings" aria-label="Notifications"><h2 class="cp-group-title">Notifications</h2><div class="cp-group"><button class="cp-list-row" data-action="cp-notifications">${ico("bell", 18)}<span class="cp-list-copy"><strong>What notifies you</strong><small>${kinds.length ? esc(kinds.join(", ").replace(/^./, (c) => c.toUpperCase())) : "Nothing"}${p.quiet ? ` · quiet ${esc(p.from)}–${esc(p.until)}` : ""}</small></span>${ico("chevronR", 16)}</button>${cpSwitch("privatePreview", "Hide details on the lock screen", "Show only “Veltic needs your attention”.", p.privatePreview, off)}<label class="cp-preference"><span><strong>Daily brief</strong><small>What your agents did overnight.</small></span><select data-cp-pref="brief" ${off}>${[["off", "Off"], ["weekdays", "Weekdays at 9:00"]].map(([v, l]) => `<option value="${v}" ${(p.brief || "off") === v ? "selected" : ""}>${l}</option>`).join("")}</select></label><label class="cp-preference"><span><strong>Weekly recap</strong><small>Work finished, spend and what's waiting.</small></span><select data-cp-pref="recap" ${off}>${[["off", "Off"], ["friday", "Fridays at 16:00"]].map(([v, l]) => `<option value="${v}" ${(p.recap || "off") === v ? "selected" : ""}>${l}</option>`).join("")}</select></label></div><p class="cp-help">Brief and recap delivery is simulated in this prototype.</p></section>
    <section class="cp-settings" aria-label="Security"><h2 class="cp-group-title">Confirm with Face ID</h2><div class="cp-group">${cpSwitch("faceSpend", "Raising a spending limit", "Lowering a limit or pausing never asks.", cpOn("faceSpend"), off)}${cpSwitch("faceMerge", "Merging into main", "Checks must pass first either way.", cpOn("faceMerge"), off)}</div><p class="cp-help">Simulated in this prototype. A native app would use the device's own biometrics.</p></section>
    <section class="cp-settings" aria-label="This phone"><h2 class="cp-group-title">This phone</h2><div class="cp-group"><fieldset class="cp-theme"><legend>Theme</legend><div class="segmented" role="radiogroup" aria-label="Theme">${[["dark", "Dark"], ["light", "Light"], ["system", "System"]].map(([id, label]) => `<label><input type="radio" name="cp-theme" value="${id}" ${theme === id ? "checked" : ""}><span>${label}</span></label>`).join("")}</div></fieldset>${cpSwitch("haptics", "Haptics", "A light tap when an action lands.", cpOn("haptics"), off)}</div></section>
    <section class="cp-settings" aria-label="Home"><h2 class="cp-group-title">Home shows</h2><div class="cp-group">${cpSwitch("home.ask", "Ask Veltic", "The ask field above your decisions.", home.ask, off)}${cpSwitch("home.working", "Working now", "Cards for agents that are working.", home.working, off)}${cpSwitch("home.pins", "Today", "Your pinned projects.", home.pins, off)}</div><p class="cp-help">Needs you always stays first.</p></section>
    <section class="cp-settings" aria-label="Native app"><h2 class="cp-group-title">Native app</h2><div class="cp-group"><a class="cp-list-row" href="${cpHref({ view: "device" })}">${ico("phone", 18)}<span class="cp-list-copy"><strong>On your iPhone</strong><small>Lock screen, Live Activity, widgets and controls · concept</small></span>${ico("chevronR", 16)}</a></div>${typeof cpnGetApp === "function" ? cpnGetApp() : ""}</section>
    <div class="cp-group cp-you-links"><a class="cp-list-row" href="index.html">${ico("monitor", 18)}<span class="cp-list-copy"><strong>Open full Veltic</strong><small>Settings, repositories and full workspaces.</small></span>${ico("external", 15)}</a></div>`;
}

/* ---------- Sheets ---------- */
function cpSheet(title, body, footer) {
  openDialog(title, body, footer);
  dialog.classList.add("cp-sheet");
}
function cpStartSheet({ project, task, prompt = "" } = {}) {
  const projectId = projects().some((p) => p.id === project) ? project : cpProject() || projects()[0]?.id;
  if (!projectId) return notify("Join a project first.");
  const chosen = state.tasks.find((t) => t.id === task && t.project === projectId);
  const defaults = typeof npDefaults === "function" ? npDefaults() : { source: "veltic", model: "", target: "managed", limit: 10 };
  const choice = ui.cpStartChoice?.owner === state.viewer ? ui.cpStartChoice : defaults;
  const targetId = typeof ifDefault === "function" ? ifDefault(projectId) : "managed";
  const targets = typeof ifTargets === "function" ? ifTargets() : [{ id: "managed", name: "Veltic Cloud" }];
  const repos = chosen?.repos || projectRepos(projectId).map((r) => r.id);
  cpSheet("Start an agent", `<form id="cp-start-form" data-owner="${esc(state.viewer)}">${field("Project", `<select name="project" id="cp-start-project">${projectOptions(projectId)}</select>`)}${field("Task", `<select name="task" id="cp-start-task"><option value="">No task · describe the work</option>${state.tasks.filter((t) => t.project === projectId && t.status !== "done").map((t) => `<option value="${esc(t.id)}" ${t.id === chosen?.id ? "selected" : ""}>${esc(t.id)} · ${esc(t.title)}</option>`).join("")}</select>`)}<div class="cp-prompt-field">${field("What should it work on?", `<textarea name="prompt" id="cp-start-prompt" rows="4" maxlength="2000" placeholder="Describe the work. You can add detail later.">${esc(prompt || (chosen ? `${chosen.title}${chosen.description ? `. ${chosen.description}` : ""}` : ""))}</textarea>`)}${cpMic("cp-start-prompt")}</div>${typeof mpField === "function" ? mpField({ source: choice.source, model: choice.model }) : `<input type="hidden" name="aiSource" value="veltic"><input type="hidden" name="model" value="${esc(choice.model)}">`}<div class="field-pair">${field("Runs on", `<select name="executionTarget">${targets.map((t) => `<option value="${esc(t.id)}" ${t.id === targetId ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select>`)}${field("Spending limit", `<select name="limit">${LIMIT_OPTIONS.map((v) => `<option value="${v}" ${v === (defaults.limit || 10) ? "selected" : ""}>${money(v)}</option>`).join("")}</select>`)}</div><details class="cp-more"><summary>Name and repositories</summary>${field("Name", `<input name="name" maxlength="70" placeholder="${esc(chosen?.title || "Named from your description")}" value="">`)}<div class="field"><span>Repositories</span>${repoOptions(projectId, repos)}</div></details><p class="cp-start-note" aria-live="polite"></p></form>`, `<span class="na-foot-note">${ico("lock", 12)}Only you can see this agent</span><button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="cp-start-form">Start agent</button>`);
  cpStartNote();
}
function cpStartNote() {
  const form = document.getElementById("cp-start-form");
  const note = form?.querySelector(".cp-start-note");
  if (!note) return;
  const source = form.elements.aiSource?.value, target = form.elements.executionTarget?.value;
  const managed = typeof ifTarget !== "function" || ifTarget(target)?.kind === "managed" || target === "managed";
  note.textContent = source && typeof prKnown === "function" && prKnown(source) && !prHosted(source) && managed ? `${PR_SOURCES[source].name} runs on compute you control. Choose one of your machines, or the agent waits for you.` : source === "veltic" ? "Veltic AI is metered against this spending limit." : "";
}
function cpComposeSheet() {
  cpSheet("Ask or start", `<form id="cp-compose-form" data-owner="${esc(state.viewer)}"><div class="cp-prompt-field">${field("What’s on your mind?", `<textarea name="text" id="cp-compose-text" rows="4" maxlength="2000" placeholder="Ask about your work, or describe something to build" autofocus></textarea>`)}${cpMic("cp-compose-text")}</div><div class="cp-compose-choices"><button type="submit" class="cp-choice" name="intent" value="ask">${ico("sparkles", 18)}<span><strong>Ask Veltic</strong><small>Questions and actions you approve.</small></span></button><button type="submit" class="cp-choice" name="intent" value="start" ${cpOffline() ? "disabled" : ""}>${ico("plus", 18)}<span><strong>Start an agent</strong><small>A private workspace for this work.</small></span></button></div></form>`, "");
}
function cpFaceGlyph(size = 40) {
  return `<svg class="ico cp-face" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${size > 20 ? 1.4 : 1.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M9 9.5v1M15 9.5v1M12 9.5v3.5h-1M9.5 16a3.5 3.5 0 0 0 5 0"/></svg>`;
}
function cpFaceId(pending, what) {
  ui.cpPending = { ...pending, owner: state.viewer };
  cpSheet("Confirm with Face ID", `<div class="cp-faceid">${cpFaceGlyph(56)}<p>${what}</p><span class="meta">Simulated · no biometric check runs in this prototype.</span></div>`, `<button class="button" data-action="close">Cancel</button><button class="button" data-action="cp-faceid-confirm" data-method="passcode">Use passcode</button><button class="button primary" data-action="cp-faceid-confirm" data-method="face" autofocus>Confirm with Face ID</button>`);
}
function cpConfirmed(pending) {
  if (!pending || pending.owner !== state.viewer) { closeDialog(); cpRender(); return notify("Account changed. Nothing was changed."); }
  if (pending.kind === "limit") {
    const agent = ownAgents().find((a) => a.id === pending.agent);
    if (!agent) { closeDialog(); cpRender(); return notify("This private workspace is unavailable."); }
    const result = applyLimit(agent, pending.limit);
    closeDialog(); cpHaptic(); cpCommit(result === "resumed" ? "Limit updated. The agent resumed." : result === "paused" ? "Limit updated. The agent is paused." : "Spending limit updated.");
  }
  if (pending.kind === "merge") {
    const share = cpShare(pending.share);
    if (!share || share.candidate !== pending.candidate || cpHeads(share) !== pending.heads || rvBlocked(share)) { closeDialog(); cpRender(); return notify("This review changed while you were confirming. Nothing was merged."); }
    const complete = rvMerge(share);
    closeDialog(); cpHaptic([10, 40, 10]); cpCommit(complete ? "Merged into project main. Agent workspaces remain private." : "One repository merged. Retry from the full review to finish.");
  }
  if (pending.kind === "unlock") { ui.cpUnlocked = true; closeDialog(); cpRender(); }
}
function cpPauseAll() {
  const agents = ownAgents().filter((a) => ["running", "waiting"].includes(a.status));
  if (!agents.length) return notify("None of your agents are working right now.");
  cpSheet("Pause all my agents?", `<p>Pause ${agents.length === 1 ? "one agent" : `${agents.length} agents`}: ${agents.map((a) => `<strong>${esc(a.name)}</strong>`).join(", ")}.</p><p>Model work stops. Web and API processes keep running and compute keeps its current state. Stopping compute is a separate choice in each workspace.</p>`, `<button class="button" data-action="close">Keep working</button><button class="button primary" data-action="cp-pause-all-confirm" data-agents="${esc(agents.map((a) => a.id).join(","))}">Pause ${agents.length === 1 ? "agent" : `${agents.length} agents`}</button>`);
}
function cpPauseAgent(agent, source = "the companion") {
  const resume = agent.status === "paused";
  agent.status = resume ? openQuestion(agent) >= 0 ? "waiting" : "running" : "paused";
  agent.pauseReason = resume ? undefined : "user";
  const term = agent.terminals.find((t) => t.id === "agent"); if (term) term.status = agent.status;
  agent.progress = resume ? openQuestion(agent) >= 0 ? "Waiting for your answer" : "Ready for your next instruction" : "Paused · app processes keep running";
  event(agent, resume ? `Agent resumed from ${source}.` : `Agent paused from ${source}. App processes keep running.`, "system");
  return resume;
}
function cpDictate(target) {
  const field = document.getElementById(target);
  if (!field) return;
  if (cpDictating) {
    const same = cpDictating.target === target;
    cpDictating.stop();
    if (same) return;
  }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const button = document.querySelector(`[data-action="cp-dictate"][data-target="${target}"]`);
  const finish = (message) => { cpDictating = null; button?.classList.remove("is-live"); button?.setAttribute("aria-pressed", "false"); button?.setAttribute("aria-label", "Dictate"); field.dispatchEvent(new Event("input", { bubbles: true })); if (message) document.getElementById("announcer").textContent = message; };
  button?.classList.add("is-live"); button?.setAttribute("aria-pressed", "true"); button?.setAttribute("aria-label", "Stop dictation");
  cpHaptic();
  if (Recognition && !navigator.webdriver) {
    const recognition = new Recognition();
    const start = field.value ? field.value.replace(/\s*$/, " ") : "";
    recognition.interimResults = true;
    recognition.onresult = (e) => { field.value = start + [...e.results].map((r) => r[0].transcript).join(""); };
    recognition.onend = () => finish("Dictation finished.");
    recognition.onerror = () => finish("Dictation stopped. Type instead.");
    cpDictating = { target, stop: () => recognition.stop() };
    recognition.start();
    document.getElementById("announcer").textContent = "Listening…";
    return;
  }
  const lines = CP_DICTATION[target] || CP_DICTATION["cp-message"];
  const phrase = lines[(Number(field.dataset.dictations) || 0) % lines.length];
  field.dataset.dictations = String((Number(field.dataset.dictations) || 0) + 1);
  const start = field.value ? field.value.replace(/\s*$/, " ") : "";
  let i = 0;
  const timer = setInterval(() => {
    i = Math.min(phrase.length, i + 3);
    field.value = start + phrase.slice(0, i);
    if (i >= phrase.length) { clearInterval(timer); finish("Simulated dictation added. Review it before sending."); }
  }, cpReduced() ? 1 : 24);
  cpDictating = { target, stop: () => { clearInterval(timer); field.value = start + phrase; finish("Simulated dictation added. Review it before sending."); } };
  document.getElementById("announcer").textContent = "Simulated dictation. No microphone is used in this prototype.";
}

/* ---------- Existing dialogs ---------- */
function cpLimit(agent) {
  const u = usageOf(agent), resume = agent.status === "paused" && agent.pauseReason === "limit";
  openDialog("Agent spending limit", `<p><strong>${esc(agent.name)}</strong></p><div class="cp-cost-breakdown"><div><span>Model calls</span><strong>${money(u.model)}</strong></div><div><span>Workspace compute</span><strong>${money(u.compute)}</strong></div><div><span>Total spent</span><strong>${money(u.total)}</strong></div></div><form id="cp-limit-form" data-owner="${state.viewer}" data-agent="${agent.id}">${field("New spending limit ($)", `<input name="limit" type="number" min="0.01" max="1000" step="0.01" value="${u.limit}" required>`)}<p class="meta">${resume ? "A limit above current spend resumes this agent. Keeping the current limit leaves it paused." : "Lowering the limit below current spend pauses model calls. App processes stay running."}${cpOn("faceSpend") ? " Raising it asks for Face ID." : ""}</p></form><p class="meta">Demo estimates. No provider is billed.</p>`, '<button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="cp-limit-form">Update limit</button>');
}
function cpNotificationSettings() {
  const p = ui.cpNotificationDraft?.owner === state.viewer ? ui.cpNotificationDraft.value : cpPreferences();
  const toggle = (name, label, help) => `<label class="cp-preference"><span><strong>${label}</strong><small>${help}</small></span><input name="${name}" type="checkbox" ${p[name] ? "checked" : ""}></label>`;
  openDialog("Notification preferences", `<form id="cp-notification-form" data-owner="${state.viewer}"><p class="meta">Personal to ${esc(user().name)}, across your projects.</p>${toggle("answers", "Agent needs an answer", "A question you can resolve.")}${toggle("blockers", "Work is blocked", "Spending limits and interrupted workers.")}${toggle("reviews", "Shared review is ready", "Changes a teammate shared for review.")}${toggle("completion", "Work completes", "Optional updates when an agent finishes.")}<details class="cp-subscriptions"><summary aria-label="Projects for notifications">Projects <span>${p.projects === null || p.projects === undefined ? "All projects" : p.projects.length + " selected"}</span></summary><p class="meta">Only affects notifications. You can still find all your decisions in Needs you.</p>${projects().map((project) => `<label class="cp-project-preference"><input type="checkbox" name="projects" value="${project.id}" ${!p.projects || p.projects.includes(project.id) ? "checked" : ""}><span>${esc(project.name)}</span></label>`).join("")}</details>${toggle("privatePreview", "Hide details on the lock screen", "Show only “Veltic needs your attention”.")}${toggle("quiet", "Quiet hours", "Hold notifications until the next allowed time.")}<div class="field-pair">${field("Quiet from", `<input name="from" type="time" value="${esc(p.from)}" required>`)}${field("Until", `<input name="until" type="time" value="${esc(p.until)}" required>`)}</div><p class="meta">Times use this device’s local time. Decisions stay in Needs you during quiet hours.</p></form><div class="cp-notification-demo"><strong>Try a notification</strong>${field("Notification example", `<select id="cp-notification-kind">${[["answers", "Agent needs an answer"], ["blockers", "Limit or interruption"], ["reviews", "Shared review"], ["completion", "Work complete"]].map(([key, label]) => `<option value="${key}" ${ui.cpNotificationKind === key ? "selected" : ""}>${label}</option>`).join("")}</select>`)}<p>Preview a notification inside this mockup. Push delivery and browser permissions are not connected.</p><button class="button" data-action="cp-test-notification">Preview notification</button></div>`, '<button class="button" data-action="close">Cancel</button><button class="button primary" form="cp-notification-form" type="submit">Save preferences</button>');
}
function cpTestNotification() {
  const form = document.getElementById("cp-notification-form");
  if (form) ui.cpNotificationDraft = { owner: state.viewer, value: cpReadPreferences(new FormData(form)) };
  const p = ui.cpNotificationDraft?.owner === state.viewer ? ui.cpNotificationDraft.value : cpPreferences();
  const kind = document.getElementById("cp-notification-kind")?.value || "answers";
  ui.cpNotificationKind = kind;
  const example = cpNotificationExample(kind);
  const reasons = [];
  if (!p[kind]) reasons.push("This notification category is turned off.");
  if (example.project && p.projects && !p.projects.includes(example.project)) reasons.push(`${projectFor(example.project)?.name || "This project"} is not selected for notifications.`);
  if (p.quiet && cpInQuietHours(p)) reasons.push(`Quiet hours are active until ${p.until} in this device’s local time.`);
  const title = p.privatePreview ? "Veltic needs your attention" : example.title;
  const body = p.privatePreview ? "Open the companion to see what needs you." : example.body;
  openDialog("Notification preview", `<div class="cp-push-preview"><div>${ico("bell", 16)}<strong>Veltic</strong><span>sample</span></div><h3>${esc(title)}</h3><p>${esc(body)}</p></div><div class="cp-delivery-result" role="status"><strong>${reasons.length ? "Would not notify now" : "Would notify now"}</strong>${reasons.length ? `<ul>${reasons.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul>` : '<p>This category and project are enabled, and quiet hours are inactive.</p>'}</div><p class="meta">${example.sample ? "Sample event; your agent’s actual state has not changed. " : "Uses the current saved decision. "}This previews your draft preferences. No push was sent.</p>`, `<button class="button" data-action="cp-notifications">Back to preferences</button>${example.href ? `<a class="button primary" href="${example.href}">${kind === "reviews" ? "Open shared review" : "Open agent"}</a>` : '<button class="button primary" data-action="close">Done</button>'}`);
}
function cpInQuietHours(p) {
  const minutes = (value) => { const [h, m] = value.split(":").map(Number); return h * 60 + m; };
  const now = new Date(), time = now.getHours() * 60 + now.getMinutes(), from = minutes(p.from), until = minutes(p.until);
  return from === until || (from < until ? time >= from && time < until : time >= from || time < until);
}
function cpNotificationExample(kind) {
  const agents = ownAgents();
  if (kind === "reviews") {
    const review = attentionItems().find((item) => item.kind === "review");
    const share = review && cpReviewShare(review);
    return review ? { title: review.title, body: review.detail, project: review.project.id, href: share ? cpHref({ review: share.id }) : review.href } : { title: "A shared review is ready", body: "A teammate shared selected changes for your review.", project: projects()[0]?.id, sample: true };
  }
  const matched = agents.find((agent) => kind === "answers" ? openQuestion(agent) >= 0 : kind === "completion" ? agent.status === "done" : agent.pauseReason === "limit" || agent.status === "failed");
  const agent = matched || agents[0];
  const name = agent?.name || "Your agent";
  return {
    title: kind === "answers" ? `${name} needs your answer` : kind === "completion" ? `${name} finished` : `${name} needs attention`,
    body: matched ? kind === "answers" ? agent.events[openQuestion(agent)].text : kind === "completion" ? agent.progress : agent.pauseReason === "limit" ? `Spending limit reached at ${money(usageOf(agent).total)}. Review the limit to continue.` : "Worker interrupted. Your files and app data are retained." : kind === "answers" ? "Choose how the agent should continue." : kind === "completion" ? "Open the workspace to inspect the result." : "Work is paused at its spending limit or needs recovery.",
    project: agent?.project, href: agent ? cpHref({ id: agent.id }) : undefined, sample: !matched,
  };
}
function cpTools() {
  openDialog("Companion options", `<div class="cp-option-list"><button data-action="cp-scenarios">${ico("play", 17)}<span>Demo scenarios<small>Try a question, limit or interruption.</small></span>${ico("chevronR", 15)}</button><button data-action="cp-disconnect">${ico("globe", 17)}<span>Simulate disconnection<small>Save a draft and reconnect without sending it.</small></span>${ico("chevronR", 15)}</button><a href="${cpHref({ view: "device", id: undefined, review: undefined, board: undefined })}">${ico("phone", 17)}<span>On your iPhone<small>Native notification, Live Activity and widget concepts.</small></span>${ico("chevronR", 15)}</a><a href="index.html">${ico("monitor", 17)}<span>Open full Veltic<small>Projects, repositories and full workspaces.</small></span>${ico("external", 15)}</a></div>`, '<button class="button" data-action="close">Done</button>');
}
function cpScenarios() {
  openDialog("Companion demo scenarios", `<p>Apply an event to one of your agents. Existing files and app data stay retained.</p><form id="cp-scenario-form" data-owner="${state.viewer}">${field("Agent", `<select name="agent">${ownAgents().map((a) => `<option value="${a.id}" ${a.id === currentAgent()?.id ? "selected" : ""}>${esc(projectFor(a.project)?.name)} · ${esc(a.name)}</option>`).join("")}</select>`)}${field("Scenario", '<select name="scenario"><option value="question">Needs your answer</option><option value="limit">Spending limit reached</option><option value="failure">Worker interrupted</option><option value="finished">Work complete</option></select>')}<p class="meta">This changes local sample state only. No job runs and no notification is delivered.</p></form>`, '<button class="button" data-action="close">Cancel</button><button class="button primary" form="cp-scenario-form" type="submit">Apply demo scenario</button>');
}
function cpCommit(message) { save(); cpRender(); if (message) notify(message); }
function cpFresh() {
  const owner = state.viewer;
  state = readState();
  if (state.viewer !== owner) { closeDialog(); cpRender(); notify("Account changed. Review this page before continuing."); return false; }
  return true;
}
function cpReadPreferences(data) {
  const result = { from: String(data.get("from")), until: String(data.get("until")), projects: data.getAll("projects").filter((id) => canAccessProject(id)) };
  for (const name of ["answers", "blockers", "reviews", "completion", "quiet", "privatePreview"]) result[name] = data.has(name);
  if (result.projects.length === projects().length) result.projects = null;
  return result;
}
function cpDeliver(agent, message, questionIndex = null, mode = agent.workMode || "build") {
  if (typeof prCanWork === "function" && !prCanWork(agent)) return;
  const question = questionIndex === null ? null : agent.events[questionIndex];
  if (question?.workflow && agent.product && WF_SCENARIOS[agent.product.scenario]) {
    const example = WF_SCENARIOS[agent.product.scenario];
    const choice = example.options.indexOf(message);
    answerQuestion(agent, questionIndex, message);
    agent.product.choice = example.choices[choice >= 0 ? choice : /password|reject|session/i.test(message) ? 1 : 0];
    agent.progress = "Approach chosen · ready to build";
    if (agent.product.startMode === "build" && wfReady(agent)) wfQueueBuild(agent);
  } else if (question) answerQuestion(agent, questionIndex, message);
  else {
    event(agent, message, "user");
    agent.workMode = mode;
    if (agent.status === "done") agent.status = "running";
    if (mode === "discuss") wfDiscuss(agent, message);
    else if (mode === "build" && agent.product?.phase === "failed" && /fix|correct|repair|recheck/i.test(message)) wfFix(agent);
    else wfStart(agent, undefined, message);
    meterSpend(agent, 0.04);
  }
}

/* ---------- Actions ---------- */
function cpAction(el) {
  const action = el.dataset.action;
  if (action === "close" && dialog.querySelector("#cp-notification-form")) delete ui.cpNotificationDraft;
  if (action === "close" && dialog.querySelector("#cp-start-form")) delete ui.cpStartChoice;
  if (!action.startsWith("cp-")) return false;
  if (action === "cp-notifications") { cpNotificationSettings(); return true; }
  if (action === "cp-test-notification") { cpTestNotification(); return true; }
  if (action === "cp-tools") { cpTools(); return true; }
  if (action === "cp-scenarios") { cpScenarios(); return true; }
  if (action === "cp-disconnect") { sessionStorage.setItem(`veltic.companion.offline.${state.viewer}`, "yes"); closeDialog(); cpRender(); return true; }
  if (action === "cp-reconnect") {
    if (!navigator.onLine) { notify("Still offline. Your draft has not been sent."); return true; }
    sessionStorage.removeItem(`veltic.companion.offline.${state.viewer}`);
    state = readState(); cpRender(); notify("Reconnected. Review your draft, then send it when ready."); return true;
  }
  if (action === "cp-compose") { cpComposeSheet(); return true; }
  if (action === "cp-dictate") { cpDictate(el.dataset.target); return true; }
  if (action === "cp-terminal") { const agent = currentAgent(); if (agent) { (ui.cpTerminals ||= {})[agent.id] = el.dataset.terminal; cpRender(); app.querySelector(`[data-action="cp-terminal"][data-terminal="${CSS.escape(el.dataset.terminal)}"]`)?.focus(); } return true; }
  if (action === "cp-column") { (ui.cpColumns ||= {})[el.dataset.project] = el.dataset.column; cpRender(); app.querySelector(`[data-action="cp-column"][data-column="${el.dataset.column}"]`)?.focus(); return true; }
  if (action === "cp-reload-preview") { const frame = app.querySelector(".cp-frame-app"); if (frame) { frame.closest(".cp-frame").classList.remove("is-loaded"); frame.src = frame.src; } return true; }
  if (action === "cp-task") { const task = state.tasks.find((t) => t.id === el.dataset.task && canAccessProject(t.project)); if (task) cpTaskSheet(task); return true; }
  if (action === "cp-open") { cpGo({ view: "agents", id: el.dataset.agent }); return true; }
  if (action === "cp-faceid-confirm") { const pending = ui.cpPending; delete ui.cpPending; if (!cpOffline() && cpFresh()) cpConfirmed(pending); else closeDialog(); return true; }
  if (cpOffline()) { notify("Reconnect first. No change was sent."); return true; }
  if (!cpFresh()) return true;
  if (action === "cp-start-sheet") { closeDialog(); cpStartSheet({ project: el.dataset.project, task: el.dataset.task }); return true; }
  if (action === "cp-pause-all") { cpPauseAll(); return true; }
  if (action === "cp-pause-all-confirm") {
    const ids = String(el.dataset.agents || "").split(",");
    let paused = 0;
    for (const agent of ownAgents().filter((a) => ids.includes(a.id) && ["running", "waiting"].includes(a.status))) { cpPauseAgent(agent, "Pause all my agents"); paused++; }
    closeDialog(); cpHaptic(); cpCommit(paused ? `Paused ${paused === 1 ? "one agent" : `${paused} agents`}. App processes keep running.` : "Nothing to pause any more."); return true;
  }
  if (action === "cp-move") {
    const task = state.tasks.find((t) => t.id === el.dataset.task && canAccessProject(t.project));
    if (!task || !columns.some((c) => c.id === el.dataset.column)) return true;
    if (task.status !== el.dataset.from) { cpTaskSheet(task); notify(`Someone moved ${task.id} to ${columns.find((c) => c.id === task.status).name} in the meantime.`); return true; }
    const previous = task.status;
    task.status = el.dataset.column;
    save(); closeDialog(); cpHaptic(); cpRender();
    notify(`${task.id} moved to ${columns.find((c) => c.id === task.status).name}.`, { undo() { if (!canAccessProject(task.project) || task.status !== el.dataset.column) return; task.status = previous; save(); cpRender(); notify(`${task.id} returned to ${columns.find((c) => c.id === previous).name}.`); } });
    return true;
  }
  if (["cp-approve", "cp-request", "cp-merge"].includes(action)) {
    const share = cpShare(el.dataset.share);
    if (!share || share.status === "merged") { cpRender(); return true; }
    if (action === "cp-request") { cpSheet("Request changes", `<form id="cp-request-form" data-owner="${esc(state.viewer)}" data-share="${esc(share.id)}">${field("What should change?", '<textarea name="comment" rows="4" maxlength="2000" required placeholder="Be specific so the author can act on it"></textarea>')}${field("About", `<select name="file"><option value="">Whole snapshot</option>${share.changes.map((c) => `<option>${esc(c.repo + " / " + c.file)}</option>`).join("")}</select>`)}</form>`, `<button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="cp-request-form">Request changes</button>`); return true; }
    if (action === "cp-approve") {
      if (share.candidate !== el.dataset.candidate) { cpRender(); notify("A newer snapshot arrived. Review it before approving."); return true; }
      share.comments.push({ id: uid("thread"), author: state.viewer, text: "Approved from the companion.", approval: true, candidate: share.candidate, resolved: true });
      cpHaptic(); cpCommit(`Approved ${share.task}. Merging still needs passing checks.`); return true;
    }
    const blocked = rvBlocked(share);
    if (blocked || share.candidate !== el.dataset.candidate || cpHeads(share) !== el.dataset.heads) { cpRender(); notify(blocked || "This review changed. Check it again before merging."); return true; }
    const pending = { kind: "merge", share: share.id, candidate: share.candidate, heads: cpHeads(share) };
    const files = share.changes.length;
    if (cpOn("faceMerge")) cpFaceId(pending, `Merge ${files} ${files === 1 ? "file" : "files"} from ${esc(share.task)} into project main.`);
    else { ui.cpPending = { ...pending, owner: state.viewer }; cpAction({ dataset: { action: "cp-faceid-confirm" } }); }
    return true;
  }
  const agent = el.dataset.agent ? ownAgents().find((a) => a.id === el.dataset.agent) : currentAgent();
  if (!agent) { cpRender(); return true; }
  if ((["cp-start", "cp-answer", "cp-run-queued"].includes(action) || action === "cp-pause" && agent.status === "paused") && typeof prCanWork === "function" && !prCanWork(agent)) return true;
  if (action === "cp-limit") { cpLimit(agent); return true; }
  if (action === "cp-stop") {
    openDialog("Stop this workspace?", `<p>Stop <strong>${esc(agent.name)}</strong>, its model calls and its app processes.</p><p>Files, working changes and app data stay retained. Workspace compute stops costing. Kept tester versions use separate hosting until revoked or expired.</p><form id="cp-stop-form" data-owner="${state.viewer}" data-agent="${agent.id}"></form>`, '<button class="button" data-action="close">Keep running</button><button class="button danger" form="cp-stop-form" type="submit">Stop workspace</button>'); return true;
  }
  if (action === "cp-answer" && wfReady(agent)) {
    const question = agent.events[Number(el.dataset.index)];
    if (!question || openQuestion(agent) !== Number(el.dataset.index) || question.text !== el.dataset.question || question.answered || !question.options?.includes(el.dataset.answer)) { cpRender(); notify(el.dataset.source === "notification" ? "This question changed. Open the app to see the latest." : "This question changed. Review the latest progress."); return true; }
    cpDeliver(agent, el.dataset.answer, Number(el.dataset.index)); cpHaptic(); cpCommit(`Answer sent to ${agent.name}.`); return true;
  }
  if (action === "cp-pause" && !["stopped", "starting", "failed", "done"].includes(agent.status)) {
    if (agent.status === "paused" && usageOf(agent).total >= usageOf(agent).limit) { cpLimit(agent); return true; }
    const resume = cpPauseAgent(agent);
    cpHaptic(); cpCommit(resume ? "Agent resumed. Queued instructions wait for you to run them." : "Agent paused. App processes keep running."); return true;
  }
  if (action === "cp-start" && agent.status === "stopped") { if (usageOf(agent).total >= usageOf(agent).limit) { cpLimit(agent); notify("Review the spending limit before starting this agent."); return true; } startWorkspace(agent); cpCommit("Restoring workspace…"); return true; }
  if (action === "cp-recover" && agent.recovery === "interrupted") {
    agent.recovery = "pending"; state.operations.push({ kind: "wf-recover", id: agent.id, due: Date.now() + 1500 }); cpCommit("Restoration requested. Waiting for the worker."); return true;
  }
  if (action === "cp-fix" && agent.product?.phase === "failed") {
    if (!wfReady(agent) || openQuestion(agent) >= 0) { cpRender(); notify("Answer or resume the agent first."); return true; }
    cpDeliver(agent, "Fix the failing check and recheck it."); cpHaptic(); cpCommit("Sent to your agent: fix and recheck."); return true;
  }
  if (action === "cp-cancel-queued") { agent.instructionQueue = (agent.instructionQueue || []).filter((item) => item.id !== el.dataset.instruction); cpCommit("Queued instruction cancelled."); return true; }
  if (action === "cp-run-queued" && wfReady(agent)) {
    if (openQuestion(agent) >= 0) { cpRender(); notify("Answer the agent’s current question before running another instruction."); return true; }
    const item = agent.instructionQueue?.find((item) => item.id === el.dataset.instruction);
    if (item) { agent.instructionQueue = agent.instructionQueue.filter((i) => i !== item); cpDeliver(agent, item.text, null, item.mode); cpCommit("Queued instruction sent."); }
  }
  return true;
}
function cpSubmit(form, data) {
  if (route === "companion" && cpOffline() && !form.id.startsWith("cp-")) { notify("Reconnect to save changes. Nothing was sent."); return true; }
  if (!form.id.startsWith("cp-")) return false;
  if (form.dataset.owner !== state.viewer) { closeDialog(); cpRender(); notify("Account changed. Please try again."); return true; }
  if (form.id === "cp-message-form" && cpOffline()) { sessionStorage.setItem(cpDraftKey(form.dataset.agent), String(data.get("message") || "")); notify("Draft saved on this phone. It has not been sent."); return true; }
  if (form.id === "cp-compose-form") {
    const text = String(data.get("text") || "").trim();
    const intent = ui.cpComposeIntent || "ask";
    delete ui.cpComposeIntent;
    closeDialog();
    if (intent === "start") { if (cpOffline()) return notify("Reconnect first. No change was sent."), true; cpStartSheet({ prompt: text }); }
    else if (typeof askOpen === "function") askOpen(text);
    return true;
  }
  if (cpOffline()) { notify("Reconnect to save changes. Nothing was sent."); return true; }
  if (!cpFresh()) return true;
  if (form.id === "cp-notification-form") {
    const p = cpPreferences();
    for (const name of ["answers", "blockers", "reviews", "completion", "quiet", "privatePreview"]) p[name] = data.has(name);
    Object.assign(p, cpReadPreferences(data)); delete ui.cpNotificationDraft;
    closeDialog(); cpCommit("Notification preferences saved for this demo account."); return true;
  }
  if (form.id === "cp-start-form") return cpStartSubmit(form, data);
  if (form.id === "cp-request-form") {
    const share = cpShare(form.dataset.share);
    const comment = String(data.get("comment") || "").trim();
    if (!share || share.status === "merged" || !comment) return true;
    share.comments.push({ id: uid("thread"), author: state.viewer, text: comment, file: String(data.get("file") || ""), request: true, resolved: false });
    closeDialog(); cpHaptic(); cpCommit("Changes requested on this snapshot."); return true;
  }
  const agent = ownAgents().find((a) => a.id === (form.dataset.agent || data.get("agent")));
  if (!agent) { closeDialog(); cpRender(); notify("This private workspace is unavailable."); return true; }
  if (form.id === "cp-reply-form") {
    const message = String(data.get("message") || "").trim(); if (!message) return true;
    const index = Number(form.dataset.questionIndex);
    if (!wfReady(agent) || openQuestion(agent) !== index || agent.events[index]?.text !== form.dataset.questionText) { cpRender(); notify("This question changed. Open the app to see the latest."); return true; }
    cpDeliver(agent, message, index); cpHaptic(); cpCommit(`Reply sent to ${agent.name}.`); return true;
  }
  if (form.id === "cp-line-form") {
    const text = String(data.get("message") || "").trim(); if (!text) return true;
    const message = `About ${form.dataset.file} line ${form.dataset.line} (${form.dataset.code}): ${text}`;
    const ready = wfReady(agent) && openQuestion(agent) < 0;
    if (ready) cpDeliver(agent, message);
    else { (agent.instructionQueue ||= []).push({ id: uid("instruction"), text: message, mode: agent.workMode || "build" }); event(agent, "Instruction queued from the companion. Resume or start the workspace, then run the instruction.", "system"); }
    closeDialog(); cpHaptic(); cpCommit(ready ? `Sent to ${agent.name}.` : "Queued. Run it from Progress when the agent is ready."); return true;
  }
  if (form.id === "cp-message-form") {
    const message = String(data.get("message") || "").trim(); if (!message) return true;
    const queued = form.dataset.delivery === "queue";
    const answering = form.dataset.questionIndex !== "";
    const questionIndex = Number(form.dataset.questionIndex);
    if (!queued && (!wfReady(agent) || openQuestion(agent) !== (answering ? questionIndex : -1) || (answering && agent.events[questionIndex]?.text !== form.dataset.questionText))) { cpRender(); notify("This question or agent state changed. Your draft is saved; review it before sending."); return true; }
    if (!queued) cpDeliver(agent, message, answering ? questionIndex : null);
    else { (agent.instructionQueue ||= []).push({ id: uid("instruction"), text: message, mode: agent.workMode || "build" }); event(agent, "Instruction queued from the companion. Resume or start the workspace, then run the instruction.", "system"); }
    sessionStorage.removeItem(cpDraftKey(agent.id)); cpHaptic(); cpCommit(queued ? "Instruction queued. Run it when the workspace is ready." : "Sent to your agent."); return true;
  }
  if (form.id === "cp-limit-form") {
    const limit = Number(data.get("limit")); if (!Number.isFinite(limit) || limit <= 0 || limit > 1000) return true;
    if (limit > usageOf(agent).limit && cpOn("faceSpend")) { cpFaceId({ kind: "limit", agent: agent.id, limit }, `Raise the spending limit for <strong>${esc(agent.name)}</strong> from ${money(usageOf(agent).limit)} to ${money(limit)}.`); return true; }
    const result = applyLimit(agent, limit); closeDialog(); cpCommit(result === "resumed" ? "Limit updated. The agent resumed." : result === "paused" ? "Limit updated. The agent is paused." : "Spending limit updated."); return true;
  }
  if (form.id === "cp-stop-form") {
    if (agent.status === "starting") { closeDialog(); notify("Workspace is starting. Wait for it to finish before stopping."); return true; }
    state.operations = state.operations.filter((op) => op.id !== agent.id || op.kind !== "wf-recover");
    delete agent.recovery; delete agent.recoveryStatus;
    if (agent.status !== "stopped") stopWorkspace(agent); closeDialog(); cpCommit("Workspace stopped. Files and app data are retained."); return true;
  }
  if (form.id === "cp-scenario-form") {
    const scenario = data.get("scenario");
    if (["stopped", "starting"].includes(agent.status) || agent.recovery) { notify("Choose an available workspace, or start and restore this one first."); return true; }
    if (scenario === "question") {
      if (openQuestion(agent) < 0) event(agent, "Should this change be available to everyone or just invited testers?", "question", { options: ["Invited testers first", "Everyone"] });
      if (agent.status !== "paused") agent.status = "waiting";
      agent.progress = "Waiting for your rollout decision";
    }
    if (scenario === "limit") { if (!usageOf(agent).total) agent.usage = { model: .01, compute: 0, limit: 10 }; agent.usage = { ...usageOf(agent), limit: usageOf(agent).total }; delete agent.usage.total; pauseForLimit(agent); }
    if (scenario === "failure") {
      wfCheckpoint(agent, "Before companion interruption demo"); agent.recovery = "interrupted"; agent.recoveryStatus = agent.status; agent.status = "failed";
      for (const term of agent.terminals) { term.beforeRecovery = term.status; if (!term.nativeTarget) term.status = "stopped"; }
      event(agent, "Demo worker interrupted. Files and app data are retained. Restore the worker to continue.", "system"); agent.progress = "Worker interrupted · work retained";
    }
    if (scenario === "finished") {
      if (openQuestion(agent) >= 0 || agent.status === "paused") { notify("Answer the pending question and resume this agent before simulating completion."); return true; }
      if (agent.product?.phase === "failed" || state.operations.some((op) => op.id === agent.id)) { notify("Finish pending work and resolve failed checks before simulating completion."); return true; }
      agent.status = "done"; agent.progress = "Demo work complete · inspect your changes in the full workspace"; event(agent, "Demo completion event. No additional files or check results were generated.", "system");
    }
    const term = agent.terminals.find((t) => t.id === "agent"); if (term && scenario !== "failure") term.status = agent.status;
    save(); closeDialog(); cpGo({ id: agent.id, tab: undefined }); notify("Demo scenario applied."); return true;
  }
  return true;
}
function cpStartSubmit(form, data) {
  const value = (name) => String(data.get(name) || "").trim();
  const project = value("project");
  if (!canAccessProject(project)) return true;
  const task = state.tasks.find((t) => t.id === value("task") && t.project === project);
  const prompt = value("prompt") || (task ? `${task.title}${task.description ? `. ${task.description}` : ""}` : "");
  if (prompt.length < 3) { const input = form.elements.prompt; input.setCustomValidity("Describe the work in a sentence, or choose a task."); input.reportValidity(); input.setCustomValidity(""); return true; }
  const source = value("aiSource"), model = value("model");
  if (!source || typeof mdAllowed === "function" && !mdAllowed(source, model)) { form.querySelector(".mp-trigger")?.focus(); notify(source ? `${stOrganization().name} doesn’t allow ${model}. Choose another model.` : "Choose a model first."); return true; }
  const repos = data.getAll("repos").filter((id) => projectRepos(project).some((r) => r.id === id));
  if (!repos.length) { form.querySelector("details.cp-more").open = true; notify("Choose at least one repository."); return true; }
  const limit = LIMIT_OPTIONS.includes(Number(value("limit"))) ? Number(value("limit")) : 10;
  const words = prompt.replace(/[.!?].*$/, "").split(/\s+/).slice(0, 6).join(" ");
  const name = value("name") || task?.title || words.charAt(0).toUpperCase() + words.slice(1);
  const formData = typeof npFormData === "function" ? npFormData({ source, model, target: value("executionTarget") || "managed" }, project) : null;
  const agent = createAgent({ project, name: name.slice(0, 70), prompt, model, limit, repos, task, data: formData });
  agent.startedFrom = "companion";
  state.operations.push({ kind: "start", id: agent.id, due: Date.now() + 1800 });
  delete ui.cpStartChoice;
  save(); closeDialog(); cpHaptic();
  cpGo({ view: "agents", id: agent.id, board: undefined, tab: undefined, review: undefined });
  notify("Starting your private workspace…");
  return true;
}

/* ---------- Gestures ---------- */
function cpSwipeStart(e) {
  const row = e.target.closest?.(".cp-swipe");
  if (!row || e.pointerType === "mouse" || !row.querySelector(".cp-swipe-actions")) return;
  app.querySelectorAll(".cp-swipe.is-open").forEach((r) => r !== row && r.classList.remove("is-open"));
  const width = row.querySelector(".cp-swipe-actions").offsetWidth;
  ui.cpSwipe = { row, card: row.querySelector(".cp-agent-row"), id: e.pointerId, x: e.clientX, y: e.clientY, width, base: row.classList.contains("is-open") ? -width : 0, dx: 0, v: 0, t: performance.now(), active: false };
}
function cpSwipeMove(e) {
  const s = ui.cpSwipe;
  if (!s || e.pointerId !== s.id) return;
  const dx = e.clientX - s.x, dy = e.clientY - s.y;
  if (!s.active && Math.abs(dy) > Math.abs(dx)) { ui.cpSwipe = null; return; }
  if (!s.active && Math.abs(dx) < 8) return;
  if (!s.active) {
    s.active = true;
    s.dx = s.base;
    s.row.classList.add("is-dragging");
    try { s.row.setPointerCapture(e.pointerId); } catch {}
  }
  let x = s.base + dx;
  if (x < -s.width) x = -s.width + (x + s.width) * 0.3;
  if (x > 0) x *= 0.3;
  const now = performance.now();
  s.v = (x - s.dx) / Math.max(1, now - s.t);
  s.dx = x;
  s.t = now;
  s.card.style.transform = `translateX(${x}px)`;
}
function cpSwipeEnd() {
  const s = ui.cpSwipe;
  ui.cpSwipe = null;
  if (!s?.active) return;
  s.row.classList.remove("is-dragging");
  s.card.style.removeProperty("transform");
  const open = s.v < -0.11 || (s.v <= 0.11 && s.dx < -s.width / 2);
  s.row.classList.toggle("is-open", open);
  if (open) cpHaptic(6);
  s.row.dataset.swiped = String(Date.now());
}
function cpPullStart(e) {
  if (route !== "companion" || window.scrollY > 0 || params.has("id") || params.has("review") || dialog.open || e.touches.length !== 1 || e.target.closest(".cp-swipe, .cp-strip, .cp-columns")) return;
  cpPull = { y: e.touches[0].clientY, d: 0 };
}
function cpPullSet(d, dragging = false) {
  const main = app.querySelector(".cp-main");
  app.querySelector(".cp-pull")?.style.setProperty("--pull", String(Math.round(d)));
  app.querySelector(".cp-shell")?.classList.toggle("is-pulling", dragging);
  if (main) main.style.transform = d ? `translateY(${d}px)` : "";
}
function cpPullMove(e) {
  if (!cpPull) return;
  cpPull.d = Math.max(0, Math.min(90, (e.touches[0].clientY - cpPull.y) * 0.5));
  cpPullSet(cpPull.d, true);
}
function cpPullEnd() {
  if (!cpPull) return;
  const pulled = cpPull.d > 56;
  cpPull = null;
  if (!pulled) return cpPullSet(0);
  cpPullSet(52);
  app.querySelector(".cp-pull")?.classList.add("is-refreshing");
  cpHaptic();
  const done = () => { state = readState(); cpRender(); document.getElementById("announcer").textContent = "Updated just now."; };
  if (cpReduced()) return done();
  setTimeout(() => { cpPullSet(0); setTimeout(done, 180); }, 650);
}

document.addEventListener("click", (e) => {
  if (route !== "companion") return;
  const swiped = e.target.closest?.(".cp-swipe");
  if (swiped && Date.now() - Number(swiped.dataset.swiped || 0) < 350 && !e.target.closest(".cp-swipe-actions")) { e.preventDefault(); e.stopPropagation(); return; }
  if (!e.target.closest(".cp-swipe")) app.querySelectorAll(".cp-swipe.is-open").forEach((r) => r.classList.remove("is-open"));
  const link = e.target.closest?.("a[href]");
  if (!link || !app.contains(link) || link.target || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
  const url = new URL(link.href, location.href);
  if (url.origin !== location.origin || !url.pathname.endsWith("/companion.html")) return;
  e.preventDefault();
  cpNavigate(url);
}, true);
document.addEventListener("pointerdown", (e) => route === "companion" && cpSwipeStart(e));
document.addEventListener("pointermove", (e) => route === "companion" && cpSwipeMove(e));
document.addEventListener("pointerup", () => route === "companion" && cpSwipeEnd());
document.addEventListener("pointercancel", () => route === "companion" && cpSwipeEnd());
document.addEventListener("touchstart", cpPullStart, { passive: true });
document.addEventListener("touchmove", cpPullMove, { passive: true });
document.addEventListener("touchend", cpPullEnd);
document.addEventListener("focusin", (e) => {
  if (route !== "companion") return;
  const row = e.target.closest?.(".cp-swipe-actions")?.closest(".cp-swipe");
  app.querySelectorAll(".cp-swipe.is-open").forEach((r) => r !== row && r.classList.remove("is-open"));
  row?.classList.add("is-open");
});
document.addEventListener("keydown", (e) => {
  if (route !== "companion" || e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
  const row = e.target.closest?.(".cp-agent-row")?.closest(".cp-swipe");
  if (!row?.querySelector(".cp-swipe-actions")) return;
  if (e.key === "ArrowLeft") { row.classList.add("is-open"); row.querySelector(".cp-swipe-action")?.focus(); e.preventDefault(); }
});
document.addEventListener("click", (e) => { const line = route === "companion" && e.target.closest?.(".cp-diff[data-steer] .diff-line.add, .cp-diff[data-steer] .diff-line.del"); if (line && !window.getSelection()?.toString()) cpLineSheet(line); });
document.addEventListener("keydown", (e) => { const line = route === "companion" && (e.key === "Enter" || e.key === " ") && e.target.matches?.(".cp-diff[data-steer] .diff-line"); if (line) { e.preventDefault(); cpLineSheet(e.target); } });
document.addEventListener("load", (e) => { if (e.target.matches?.(".cp-frame-app")) e.target.closest(".cp-frame")?.classList.add("is-loaded"); }, true);
document.addEventListener("change", (e) => {
  if (route !== "companion") return;
  if (e.target.id === "cp-project") cpGo({ project: e.target.value, id: undefined });
  if (e.target.name === "cp-theme" && typeof apSetTheme === "function") { apSetTheme(e.target.value); cpHaptic(); }
  if (e.target.dataset.cpPref) {
    if (cpOffline()) { cpRender(); return notify("Reconnect to save changes. Nothing was sent."); }
    if (!cpFresh()) return;
    const [group, key] = e.target.dataset.cpPref.split(".");
    const value = e.target.type === "checkbox" ? e.target.checked : e.target.value;
    const p = cpPreferences();
    if (key) p[group] = { ...cpHomePrefs(), [key]: value };
    else p[group] = value;
    save(); cpHaptic();
    document.getElementById("announcer").textContent = "Saved.";
  }
  if (e.target.id === "cp-start-project" || e.target.id === "cp-start-task") {
    const form = e.target.form;
    ui.cpStartChoice = { owner: state.viewer, source: form.elements.aiSource?.value, model: form.elements.model?.value };
    cpStartSheet({ project: form.elements.project.value, task: e.target.id === "cp-start-task" ? form.elements.task.value : "", prompt: e.target.id === "cp-start-task" ? "" : form.elements.prompt.value });
  }
  if (e.target.form?.id === "cp-start-form" && e.target.name === "executionTarget") cpStartNote();
});
document.addEventListener("mp-change", (e) => { if (e.target.id === "cp-start-form") cpStartNote(); });
document.addEventListener("click", (e) => { const choice = e.target.closest?.("#cp-compose-form button[name=intent]"); if (choice) ui.cpComposeIntent = choice.value; }, true);
document.addEventListener("input", (e) => { if (e.target.id === "cp-message" && currentAgent()) sessionStorage.setItem(cpDraftKey(currentAgent().id), e.target.value); });
window.addEventListener("online", () => { if (route === "companion") cpRender(); });
window.addEventListener("offline", () => { if (route === "companion") cpRender(); });
window.addEventListener("popstate", () => { if (route === "companion") { for (const key of [...params.keys()]) params.delete(key); new URLSearchParams(location.search).forEach((v, k) => params.set(k, v)); cpRender(); } });
(window.MVP_FEATURES ||= []).unshift({ init: cpInit, action: cpAction, submit: cpSubmit, dialog: () => dialog.classList.remove("cp-sheet") });
