/* Automations: one of your private agents runs on a schedule or when something happens.
   Every run is capped per run and per month, reports through Needs you, and never moves to
   paid AI or paid compute on its own. Triggers, connections and webhooks are samples;
   nothing is scheduled outside this browser. */
const AU_REPEAT = { weekdays: "Every weekday", daily: "Every day", monday: "Every Monday", hourly: "Every hour" };
const AU_EVENTS = {
  "github-issue": { label: "A GitHub issue gets a label", demo: "Simulate a labelled issue", icon: "git", cost: 0.46 },
  sentry: { label: "Sentry reports a new issue", demo: "Simulate a Sentry issue", icon: "alert", cost: 0.52 },
  check: { label: "A check fails on main", demo: "Simulate a failing check", icon: "xCircle", cost: 0.58 },
  review: { label: "A teammate shares changes for your review", demo: "Simulate a shared review", icon: "review", cost: 0.32 },
  webhook: { label: "Its webhook is called", demo: "Simulate a webhook call", icon: "link", cost: 0.28 },
};
const AU_PER_RUN = [0.25, 0.5, 1, 2, 5];
const AU_CAPS = [2, 5, 10, 20, 50];
const AU_REPORT = { attention: "When it needs me or has changes", quiet: "Only when it needs an answer" };
const AU_OUTCOMES = {
  running: ["Running", "live"],
  continuing: ["Continuing", "live"],
  changes: ["Changes ready", "review"],
  notes: ["Review notes ready", "review"],
  nothing: ["Nothing to do", "quiet"],
  question: ["Needs your answer", "warn"],
  limit: ["Stopped at limit", "warn"],
  missed: ["Missed", "warn"],
  waiting: ["Waiting for AI access", "warn"],
  blocked: ["Didn’t run", "warn"],
  stopped: ["Stopped", "quiet"],
  skipped: ["Skipped", "quiet"],
};
const AU_TEMPLATES = {
  schedule: "Check dependencies against main and prepare safe updates for review. Last run: {{last_run}}.",
  "github-issue": "Fix GitHub issue {{issue.number}}: {{issue.title}}. Add a test that would have caught it.",
  sentry: "Investigate {{error.title}} ({{error.count}}). Find the cause and propose a fix.",
  check: "{{check.name}} failed on main at {{commit.sha}}. Find the cause and prepare a fix.",
  review: "Give {{review.title}} from {{review.author}} a first-pass review. Note bugs and missing tests; post nothing.",
  webhook: "Handle this event and report what you did: {{payload}}",
};
const AU_COMPUTE = 0.04;
let auParamHandled = false;

/* ---------- State and words ---------- */
function auState() {
  return (state.automations ||= []);
}
function auFor(agent) {
  return agent ? auState().find((x) => x.agent === agent.id) : null;
}
function auById(id) {
  return auState().find((x) => x.id === id);
}
function auAgent(au) {
  return state.agents.find((a) => a.id === au?.agent);
}
function auKind(au) {
  return au.when.kind === "schedule" ? "schedule" : au.when.event;
}
function auTz() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
function auMonth(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function auSpent(au) {
  return au.spent?.[auMonth()] || 0;
}
function auClock(time = "09:00") {
  return time.replace(/^0(\d)/, "$1");
}
function auNext(when, from = Date.now()) {
  if (when.kind !== "schedule") return null;
  const start = new Date(from);
  if (when.every === "hourly") {
    start.setMinutes(0, 0, 0);
    return start.getTime() + 36e5;
  }
  const [h, m] = (when.time || "09:00").split(":").map(Number);
  for (let i = 0; i < 9; i++) {
    const t = new Date(from);
    t.setDate(t.getDate() + i);
    t.setHours(h, m, 0, 0);
    const day = t.getDay();
    if (t.getTime() <= from || (when.every === "weekdays" && (day === 0 || day === 6)) || (when.every === "monday" && day !== 1)) continue;
    return t.getTime();
  }
  return null;
}
function auDay(ts) {
  const d = new Date(ts);
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  const days = Math.round((new Date(ts).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return `today ${time}`;
  if (days === 1) return `tomorrow ${time}`;
  if (days === -1) return `yesterday ${time}`;
  const weekday = d.toLocaleDateString("en-GB", { weekday: "short" });
  return Math.abs(days) < 7 ? `${weekday} ${time}` : `${weekday} ${d.getDate()} ${d.toLocaleDateString("en-GB", { month: "short" })} ${time}`;
}
function auRel(ts) {
  const diff = ts - Date.now(), abs = Math.abs(diff);
  if (abs < 6e4) return diff > 0 ? "in a moment" : "just now";
  const [n, unit] = abs < 36e5 ? [Math.round(abs / 6e4), "min"] : abs < 864e5 ? [Math.round(abs / 36e5), "h"] : [Math.round(abs / 864e5), abs < 1.5 * 864e5 ? "day" : "days"];
  return diff > 0 ? `in ${n} ${unit}` : `${n} ${unit} ago`;
}
function auCap(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
function auRepoName(id) {
  return state.repositories.find((r) => r.id === id)?.name || id;
}
function auWhenText(when) {
  if (when.kind === "schedule") return when.every === "hourly" ? "Every hour" : `${AU_REPEAT[when.every]} at ${auClock(when.time)}`;
  return {
    "github-issue": `When an issue in ${auRepoName(when.repo)} is labelled “${when.label}”`,
    sentry: "On new Sentry issues",
    check: "When a check fails on main",
    review: "When a teammate shares changes for your review",
    webhook: "When its webhook is called",
  }[when.event];
}
function auChipText(au) {
  if (au.status === "paused") return "Automation paused";
  return au.when.kind === "schedule" ? auWhenText(au.when) : { "github-issue": `On issues labelled “${au.when.label}”`, sentry: "On new Sentry issues", check: "On failing checks", review: "On shared reviews", webhook: "On its webhook" }[au.when.event];
}
function auListLine(au) {
  const last = au.runs.at(-1);
  if (au.status === "paused") return `${auWhenText(au.when)} · ${au.pauseReason === "cap" ? "paused, monthly cap reached" : "paused"}`;
  if (au.when.kind === "schedule" && au.nextRun) return `${auWhenText(au.when)} · next ${auRel(au.nextRun)}`;
  return `${auWhenText(au.when)} · ${last ? `last ran ${auRel(last.at)}` : "no runs yet"}`;
}
function auIdleLine(au) {
  if (au.status === "paused") return au.pauseReason === "cap" ? "Automation paused · monthly cap reached" : "Automation paused";
  return au.when.kind === "schedule" ? `Next run ${auDay(au.nextRun)}` : "Waiting for the next event";
}
function auIcon(au) {
  return au.when.kind === "schedule" ? "clock" : AU_EVENTS[au.when.event]?.icon || "zap";
}
function auVars(kind, n = 1, au = null) {
  const number = `#${141 + n}`;
  const repo = state.repositories.find((r) => r.id === au?.when.repo);
  const last = au?.runs.filter((r) => !["running", "continuing"].includes(r.outcome)).at(-1);
  return (
    {
      schedule: { date: new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }), last_run: last ? `${AU_OUTCOMES[last.outcome][0].toLowerCase()}, ${auDay(last.at)}` : "none yet" },
      "github-issue": { "issue.number": number, "issue.title": "Sign-in button overlaps the footer on small phones", "issue.label": au?.when.label || "bug", "issue.url": `github.com/${repo?.github || "Larkspur/lumen-web"}/issues/${141 + n}` },
      sentry: { "error.title": "TypeError: Cannot read properties of undefined (reading 'rows')", "error.count": "23 events", "error.url": "sentry.io/issues/481" },
      check: { "check.name": "test:e2e", "commit.sha": "a1b2c3d", "check.log": "2 failed, 41 passed" },
      review: { "review.title": "LUM-24 · Export a date range as CSV", "review.author": state.viewer === "pawel" ? "Sarah" : "Pawel", "review.files": "3 files" },
      webhook: { payload: '{"event":"deploy.finished","env":"staging"}' },
    }[kind] || {}
  );
}
/* A template with its variables marked, for reading. */
function auTokens(template) {
  return esc(template).replace(/\{\{\s*([\w.]+)\s*\}\}/g, '<span class="au-token">{{$1}}</span>');
}
function auRender(template, vars) {
  return String(template || "").replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key) => vars[key] ?? match);
}
function auCause(au, n) {
  const v = auVars(auKind(au), n, au);
  return {
    schedule: "Scheduled run",
    "github-issue": `GitHub issue ${v["issue.number"]} labelled “${v["issue.label"]}”`,
    sentry: "New Sentry issue · TypeError in the import preview",
    check: "Check “test:e2e” failed on main",
    review: `${v["review.author"]} shared changes for your review`,
    webhook: "Webhook called · deploy.finished",
  }[auKind(au)];
}
function auTarget(agent) {
  if (typeof ifState !== "function") return null;
  return ifState().targets.find((t) => t.id === (agent.infrastructureTarget || "managed") && (!t.owner || t.owner === agent.owner)) || null;
}
function auSource(agent) {
  return typeof prAccess === "function" ? prAccess(agent).source : "veltic";
}

/* ---------- Seed ---------- */
function auSeed() {
  if (state.automationsSeeded) return;
  state.automationsSeeded = true;
  const agent = state.agents.find((a) => a.id === "auth-api" && a.owner === "pawel");
  if (!agent || auFor(agent)) return;
  const when = { kind: "schedule", every: "weekdays", time: "09:00", tz: auTz() };
  const past = [];
  for (let t = Date.now(); past.length < 3; ) {
    const d = new Date(t);
    d.setDate(d.getDate() - 1);
    d.setHours(9, 0, 0, 0);
    t = d.getTime();
    if (d.getDay() !== 0 && d.getDay() !== 6) past.unshift(t);
  }
  const runs = [
    { outcome: "nothing", summary: "Nothing to do", cost: 0.18 },
    { outcome: "changes", summary: "1 test added for refresh-token reuse", cost: 0.42 },
    { outcome: "nothing", summary: "Nothing to do", cost: 0.16 },
  ].map((r, i) => ({ ...r, id: `run-seed-${i + 1}`, n: 12 + i, at: past[i], kind: "schedule", cause: "Scheduled run", limit: 1, seen: true }));
  auState().push({
    id: "au-auth-check",
    owner: "pawel",
    agent: agent.id,
    when,
    prompt: "Run the auth test suite against main and report any regression in token expiry or replay protection. Last run: {{last_run}}.",
    perRun: 1,
    cap: 20,
    report: "attention",
    status: "active",
    nextRun: auNext(when),
    spent: { [auMonth()]: 0.76 },
    runs,
  });
}

/* ---------- Fields: Start agent and the editor ---------- */
function auHookUrl(token) {
  return `https://hooks.veltic.dev/a/${token}`;
}
function auFields(v, { projectId, start = false, template = false, au = null }) {
  const mode = v.mode || (start ? "now" : "schedule");
  const modes = [...(start ? [["now", "Now"]] : []), ["schedule", "On a schedule"], ["trigger", "When something happens"]];
  const shown = (modes) => (modes.split(" ").includes(mode) ? "" : "hidden");
  const legend = uid("au-legend");
  return `<fieldset class="au-when"><legend id="${legend}">When should it run?</legend><div class="segmented au-modes" role="radiogroup" aria-labelledby="${legend}">${modes
    .map(([id, label]) => `<label><input type="radio" name="auMode" value="${id}" ${mode === id ? "checked" : ""}><span>${label}</span></label>`)
    .join("")}</div><div class="au-panel" data-au-panel="schedule" ${shown("schedule")}><div class="au-row">${field("Repeat", `<select name="auRepeat">${Object.entries(AU_REPEAT)
    .map(([id, label]) => `<option value="${id}" ${(v.every || "weekdays") === id ? "selected" : ""}>${label}</option>`)
    .join("")}</select>`)}${field("At", `<input type="time" name="auTime" value="${esc(v.time || "09:00")}" step="300" ${v.every === "hourly" ? "disabled" : ""}>`)}</div><p class="au-hint" data-au-next>${esc(auNextHint({ kind: "schedule", every: v.every || "weekdays", time: v.time || "09:00" }, start))}</p></div><div class="au-panel" data-au-panel="trigger" ${shown("trigger")}>${field("Event", `<select name="auEvent">${Object.entries(AU_EVENTS)
    .map(([id, e]) => `<option value="${id}" ${(v.event || "github-issue") === id ? "selected" : ""}>${e.label}</option>`)
    .join("")}</select>`)}<div class="au-event-detail">${auEventDetail(v, projectId)}</div></div>${template ? `<div class="au-panel" data-au-panel="schedule trigger" ${shown("schedule trigger")}>${field("What should each run do?", `<textarea name="auPrompt" rows="4" maxlength="1200">${esc(v.prompt || "")}</textarea>`)}</div>` : ""}<div class="au-panel au-vars" data-au-panel="schedule trigger" ${shown("schedule trigger")}>${auVarsMarkup(mode === "trigger" ? v.event || "github-issue" : "schedule", v.prompt || "", au)}</div><div class="au-panel au-limits" data-au-panel="schedule trigger" ${shown("schedule trigger")}><div class="au-row">${field("Each run stops at", `<select name="auPerRun">${AU_PER_RUN.map((n) => `<option value="${n}" ${(v.perRun || 1) === n ? "selected" : ""}>${money(n)}</option>`).join("")}</select>`)}${field("Each month pauses at", `<select name="auCap">${AU_CAPS.map((n) => `<option value="${n}" ${(v.cap || 20) === n ? "selected" : ""}>${money(n)}</option>`).join("")}</select>`)}</div>${field("Tell me", `<select name="auReport">${Object.entries(AU_REPORT)
    .map(([id, label]) => `<option value="${id}" ${(v.report || "attention") === id ? "selected" : ""}>${label}</option>`)
    .join("")}</select>`)}</div></fieldset>`;
}
function auNextHint(when, start) {
  const next = auNext(when);
  return `Times in ${auTz()}${next ? ` · ${start ? "first" : "next"} run ${auDay(next)}` : ""}`;
}
function auEventDetail(v, projectId) {
  const event = v.event || "github-issue";
  const project = projectFor(projectId);
  if (event === "github-issue") {
    const synced = projectRepos(projectId).filter((r) => r.github);
    if (!synced.length) return `<p class="au-hint warn">${ico("alert", 12)}<span>No repository in ${esc(project?.name || "this project")} syncs with GitHub yet. Turn on sync in Repositories, or choose another event.</span></p>`;
    return `<div class="au-row">${field("Repository", `<select name="auRepo">${synced.map((r) => `<option value="${esc(r.id)}" ${v.repo === r.id ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</select>`)}${field("Label", `<input name="auLabel" value="${esc(v.label || "bug")}" maxlength="40" autocomplete="off" spellcheck="false">`)}</div><p class="au-hint">Sample GitHub connection. One run per labelled issue.</p>`;
  }
  if (event === "sentry") return `<p class="au-hint">From the sample Sentry connection for ${esc(project?.name || "this project")}. Each new issue starts one run.</p>`;
  if (event === "check") return `<p class="au-hint">One run per failing revision of a published check on main.</p>`;
  if (event === "review") return `<p class="au-hint">When a teammate shares changes on a task you review. The agent drafts a first-pass review; only you post it.</p>`;
  const token = v.hook || Math.random().toString(36).slice(2, 10);
  return `<div class="au-webhook"><code>${esc(auHookUrl(token))}</code><button type="button" class="icon-button" data-action="au-copy" data-copy="${esc(auHookUrl(token))}" aria-label="Copy webhook URL" title="Copy">${ico("copy", 14)}</button></div><input type="hidden" name="auHook" value="${esc(token)}"><p class="au-hint">Sample URL. Nothing listens in this prototype.</p>`;
}
function auVarsMarkup(kind, prompt, au = null) {
  const vars = auVars(kind, 1, au?.runs ? au : null);
  const preview = auRender(prompt || AU_TEMPLATES[kind], vars);
  return `<div class="au-var-list" role="group" aria-label="Insert a variable"><span>Insert</span>${Object.keys(vars)
    .map((key) => `<button type="button" class="au-var" data-action="au-var" data-var="${esc(key)}">{{${esc(key)}}}</button>`)
    .join("")}</div><p class="au-preview"><span>Sample run</span><q data-au-preview>${esc(preview)}</q></p>`;
}
function auModeOf(form) {
  return form?.elements.auMode?.value || "now";
}
function auTemplateField(form) {
  return form.elements.auPrompt || form.elements.prompt;
}
function auEventKind(form) {
  return auModeOf(form) === "trigger" ? form.elements.auEvent.value : "schedule";
}
function auSync(form, changed) {
  if (!form?.querySelector(".au-when")) return;
  const mode = auModeOf(form);
  for (const panel of form.querySelectorAll("[data-au-panel]")) panel.hidden = !panel.dataset.auPanel.split(" ").includes(mode);
  const repeat = form.elements.auRepeat, time = form.elements.auTime;
  if (time) time.disabled = repeat.value === "hourly";
  const next = form.querySelector("[data-au-next]");
  if (next) next.textContent = auNextHint({ kind: "schedule", every: repeat.value, time: time.value || "09:00" }, form.id === "new-agent-form");
  const text = auTemplateField(form);
  const kind = auEventKind(form);
  if (["auMode", "auEvent"].includes(changed) && mode !== "now" && text && (!text.value.trim() || text.dataset.auTemplate === "true")) {
    text.value = AU_TEMPLATES[kind];
    text.dataset.auTemplate = "true";
  }
  if (changed === "auMode" && mode === "now" && text?.dataset.auTemplate === "true") {
    text.value = "";
    delete text.dataset.auTemplate;
  }
  if (["auMode", "auEvent", "project"].includes(changed)) {
    const au = auById(form.dataset.au);
    const vars = form.querySelector(".au-vars");
    if (vars) vars.innerHTML = auVarsMarkup(kind, text?.value, au);
    const detail = form.querySelector(".au-event-detail");
    if (detail && changed !== "auMode") detail.innerHTML = auEventDetail({ ...au?.when, event: form.elements.auEvent.value }, form.elements.project?.value || form.dataset.project);
  }
  auPreview(form);
  if (form.id === "new-agent-form") auCostRows(form);
}
function auPreview(form) {
  const out = form.querySelector("[data-au-preview]");
  if (!out) return;
  const text = auTemplateField(form)?.value.trim();
  const kind = auEventKind(form);
  out.textContent = auRender(text || AU_TEMPLATES[kind], auVars(kind, 1, auById(form.dataset.au)));
}
function auReadFields(form) {
  const e = form.elements, mode = auModeOf(form);
  if (mode === "now") return { mode };
  const when = mode === "schedule"
    ? { kind: "schedule", every: e.auRepeat.value, time: e.auTime.value || "09:00", tz: auTz() }
    : { kind: "trigger", event: e.auEvent.value, repo: e.auRepo?.value || "", label: String(e.auLabel?.value || "").trim(), hook: e.auHook?.value || "" };
  return { mode, when, perRun: Number(e.auPerRun.value), cap: Number(e.auCap.value), report: e.auReport.value };
}
function auProblem(values, projectId) {
  if (values.mode === "now") return null;
  const { when } = values;
  if (when.kind === "schedule" && !AU_REPEAT[when.every]) return ["Choose how often it runs.", "auRepeat"];
  if (when.kind === "schedule" && when.every !== "hourly" && !/^\d{2}:\d{2}$/.test(when.time)) return ["Choose a time for the schedule.", "auTime"];
  if (when.kind === "trigger" && !AU_EVENTS[when.event]) return ["Choose the event that starts a run.", "auEvent"];
  if (when.kind === "trigger" && when.event === "github-issue") {
    if (!projectRepos(projectId).some((r) => r.id === when.repo && r.github)) return ["Turn on GitHub sync for a repository first, or choose another event.", "auEvent"];
    if (!when.label) return ["Enter the label that starts a run.", "auLabel"];
  }
  if (!AU_PER_RUN.includes(values.perRun) || !AU_CAPS.includes(values.cap)) return ["Choose a run limit and a monthly cap.", "auPerRun"];
  if (values.cap < values.perRun) return ["The monthly cap must cover at least one run.", "auCap"];
  if (!AU_REPORT[values.report]) return ["Choose when Veltic tells you about runs.", "auReport"];
  return null;
}
function auCostRows(form) {
  const dl = form.querySelector(".na-cost dl");
  if (!dl) return;
  dl.querySelectorAll(".au-cost").forEach((row) => row.remove());
  if (auModeOf(form) === "now") return;
  const plan = typeof prSpec === "function" && prSpec(form.elements.aiSource?.value).kind === "tool";
  dl.insertAdjacentHTML(
    "beforeend",
    `<div class="au-cost"><dt>Each run</dt><dd><strong>Stops at ${money(Number(form.elements.auPerRun.value))}</strong><small>${plan ? "Veltic compute; your plan covers the model" : "Model use and compute; work so far is saved"}</small></dd></div><div class="au-cost"><dt>Each month</dt><dd><strong>Pauses at ${money(Number(form.elements.auCap.value))}</strong><small>The automation pauses; the agent stays</small></dd></div>`,
  );
}
function auWatchCost(form) {
  const cost = form.querySelector(".na-cost");
  if (!cost || cost.auObserved) return;
  cost.auObserved = true;
  new MutationObserver(() => auCostRows(form)).observe(cost, { childList: true });
}

/* ---------- Runs ---------- */
function auFire(au, { kind = auKind(au), cause, cloud = false } = {}) {
  const agent = auAgent(au);
  if (!agent || au.status !== "active") return null;
  if (au.when.kind === "schedule") au.nextRun = auNext(au.when);
  if (auSpent(au) >= au.cap) {
    auPauseForCap(au, agent);
    return null;
  }
  const n = (au.runs.at(-1)?.n || 0) + 1;
  const run = { id: uid("run"), n, at: Date.now(), kind, cause: cause || auCause(au, n), outcome: "running", cost: 0, limit: Math.min(au.perRun, Math.round((au.cap - auSpent(au)) * 100) / 100), cloud };
  au.runs.push(run);
  const source = auSource(agent), spec = typeof prSpec === "function" ? prSpec(source) : { name: "Veltic AI" };
  const target = auTarget(agent);
  const org = typeof stOrganization === "function" ? stOrganization().name : "Your organization";
  const block = (outcome, reason) => {
    run.outcome = outcome;
    run.reason = reason;
    event(agent, `Run ${n} didn’t start · ${run.cause}. ${reason}`, "system");
    if (agent.pauseReason === "automation") agent.progress = auIdleLine(au);
    return run;
  };
  if (typeof mdAllowed === "function" && !mdAllowed(source, agent.model)) return block("blocked", `${org} doesn’t allow ${agent.model}. Choose another model for ${agent.name}.`);
  if (typeof prHosted === "function" && !prHosted(source) && (cloud || target?.kind === "managed")) return block("blocked", `${spec.name} runs only on compute you control.`);
  if (usageOf(agent).total >= usageOf(agent).limit) return block("blocked", `${agent.name} is at its ${money(usageOf(agent).limit)} spending limit.`);
  if (!cloud && target && target.status !== "online") {
    run.outcome = "missed";
    run.reason = `${target.name} was offline`;
    event(agent, `Run ${n} missed · ${run.cause}. ${target.name} was offline, so nothing ran. Run it on Veltic Cloud or skip it.`, "system");
    return run;
  }
  /* A device that paused hosting or sleeps is away, like an offline one: the run asks before using the cloud. */
  const host = !cloud && typeof hsTargetHost === "function" ? hsTargetHost(target) : null;
  if (host && (hsPaused(host) || host.scenario.sleep)) {
    run.outcome = "missed";
    run.reason = host.scenario.sleep ? `${target.name} was asleep` : `${target.name} had paused hosting`;
    event(agent, `Run ${n} missed · ${run.cause}. ${run.reason}, so nothing ran. Run it on Veltic Cloud or skip it.`, "system");
    return run;
  }
  if (typeof prConnection === "function" && prConnection(source, agent.owner).status !== "connected") {
    run.outcome = "waiting";
    run.reason = `${spec.name}: ${typeof prStatus === "function" ? prStatus(source) : "not available"}. It runs when your plan is available again.`;
    event(agent, `Run ${n} is waiting · ${run.cause}. ${run.reason} Nothing switches to paid AI.`, "system");
    return run;
  }
  auStart(au, run, agent);
  return run;
}
function auStart(au, run, agent) {
  run.outcome = "running";
  run.at = Date.now();
  delete run.reason;
  /* A run sent to Veltic Cloud leaves the agent's own workspace exactly as it is. */
  if (!run.cloud) {
    run.prev = { status: agent.status, pauseReason: agent.pauseReason, progress: agent.progress };
    agent.status = "running";
    agent.pauseReason = undefined;
    agent.progress = `Run ${run.n} · ${run.cause}`;
    const term = agent.terminals.find((t) => t.id === "agent");
    if (term) {
      term.status = "running";
      term.lines.push(`Run ${run.n} started · ${run.cause}`);
    }
  }
  const prompt = auRender(au.prompt, auVars(run.kind === "manual" ? auKind(au) : run.kind, run.n, au));
  run.event = agent.events.length;
  event(agent, prompt, "automation", { au: au.id, run: run.id, n: run.n, cause: run.cause });
  state.operations.push({ kind: "au-run", id: run.id, agent: agent.id, run: run.id, due: Date.now() + 2600 });
}
function auPauseForCap(au, agent) {
  if (au.status === "paused") return;
  au.status = "paused";
  au.pauseReason = "cap";
  event(agent, `Automation paused: ${money(auSpent(au))} of its ${money(au.cap)} monthly cap is used. ${agent.name} and its workspace stay as they are.`, "system");
  if (agent.pauseReason === "automation") agent.progress = auIdleLine(au);
}
const AU_RESULTS = {
  schedule: (v, prompt) =>
    /depend|update|upgrade|package/i.test(prompt)
      ? { outcome: "changes", summary: "2 updates ready to review", message: "Checked dependencies against main. Two patch updates are safe (zod 3.25.2 and fastify 5.4.1) and the tests pass. The changes are ready for your review.", line: "Patch updates: zod 3.25.2, fastify 5.4.1" }
      : { outcome: "changes", summary: "1 change ready to review", message: "Ran the scheduled work against main and found one small fix. It’s ready for your review.", line: "Scheduled fix" },
  "github-issue": (v) => ({ outcome: "changes", summary: `Fix for ${v["issue.number"]} ready to review`, message: `Fixed ${v["issue.number"]}: ${v["issue.title"]}. The button now wraps below the footer on narrow screens, and a regression test covers it. Ready for your review.`, line: `Fix for ${v["issue.number"]}` }),
  sentry: () => ({ outcome: "question", summary: "Needs your answer", question: "The import preview crashes when a file has no rows. Should it show an empty state, or reject empty files before upload?", options: ["Show an empty state", "Reject empty files"] }),
  check: (v) => ({ outcome: "changes", summary: `Fix for ${v["check.name"]} ready to review`, message: `${v["check.name"]} failed because a fixture date crossed midnight. I pinned the clock in the test and both failures pass now. Ready for your review.`, line: `Fix for ${v["check.name"]}` }),
  review: (v) => ({ outcome: "notes", summary: "Review notes ready", message: `First-pass review of ${v["review.title"]} from ${v["review.author"]}: 3 notes. A possible off-by-one at the end of the date range, a missing test for an empty export, and one naming nit. Nothing is posted until you choose.` }),
  webhook: (v) => ({ outcome: "nothing", summary: "Nothing to do", message: `Received ${JSON.parse(v.payload).event}. Staging looks healthy, so nothing needed doing.` }),
};
function auFinish(au, run, agent) {
  const source = auSource(agent);
  const kind = run.kind === "manual" ? auKind(au) : run.kind;
  const planned = run.continuing ? 0.22 : AU_EVENTS[kind]?.cost || 0.38;
  const billed = Math.round((source === "veltic" || run.cloud ? planned + (run.cloud ? 0.02 : 0) : AU_COMPUTE) * 100) / 100;
  const interrupted = !run.cloud && agent.status !== "running";
  let result;
  if (interrupted) {
    run.outcome = "stopped";
    run.cost = Math.min(run.limit, Math.round(billed * 50) / 100);
    run.summary = agent.infrastructureBlocked ? `Stopped: ${auTarget(agent)?.name || "its machine"} went offline` : "Stopped by you";
  } else if (billed > run.limit) {
    run.outcome = "limit";
    run.cost = run.limit;
    run.summary = `Stopped at its ${money(run.limit)} run limit`;
    event(agent, `Run ${run.n} stopped at its ${money(run.limit)} run limit. Work so far is saved in the workspace; nothing more was spent.`, "system");
  } else {
    result = run.continuing ? { outcome: "changes", summary: "Changes ready after your answer", message: "Done, using your answer. The change and a test are ready for your review.", line: "Change after your answer" } : AU_RESULTS[kind](auVars(kind, run.n, au), au.prompt);
    run.outcome = result.outcome;
    run.summary = result.summary;
    run.cost = billed;
    if (result.question) {
      event(agent, result.question, "question", { options: result.options });
      run.question = agent.events.length - 1;
    } else event(agent, result.message);
    if (result.line) auChange(agent, run, result.line);
  }
  run.done = Date.now();
  au.spent ||= {};
  au.spent[auMonth()] = Math.round((auSpent(au) + run.cost) * 100) / 100;
  const model = source === "veltic" || run.cloud ? Math.max(0, run.cost - AU_COMPUTE) : 0;
  const u = usageOf(agent);
  agent.usage = { model: Math.round((u.model + model) * 100) / 100, compute: Math.round((u.compute + run.cost - model) * 100) / 100, limit: u.limit };
  const term = agent.terminals.find((t) => t.id === "agent");
  if (term) term.lines.push(`Run ${run.n} · ${AU_OUTCOMES[run.outcome][0]} · ${money(run.cost)}`);
  if (run.cloud) {
    /* The local workspace keeps its state; the result waits in the conversation. */
  } else if (run.outcome === "question") {
    agent.status = "waiting";
    agent.progress = `Run ${run.n} needs your answer`;
    if (term) term.status = "waiting";
  } else if (!interrupted) auSettle(au, run, agent);
  if (auSpent(au) >= au.cap) auPauseForCap(au, agent);
  if (usageOf(agent).total >= usageOf(agent).limit && ["running", "waiting"].includes(agent.status)) pauseForLimit(agent);
}
/* After a run the agent returns to what it was doing, or waits for the next run. */
function auSettle(au, run, agent) {
  const prev = run.prev || {};
  const idle = !prev.status || (prev.status === "paused" && ["automation", undefined].includes(prev.pauseReason)) || prev.status === "starting";
  const term = agent.terminals.find((t) => t.id === "agent");
  if (idle) {
    agent.status = "paused";
    agent.pauseReason = "automation";
    agent.progress = auIdleLine(au);
  } else {
    agent.status = prev.status;
    agent.pauseReason = prev.pauseReason;
    agent.progress = prev.progress;
  }
  if (term) term.status = agent.status === "paused" ? "paused" : agent.status;
}
function auChange(agent, run, line) {
  const repo = agent.repos[0];
  const files = agent.files[repo];
  if (!files) return;
  const path = Object.keys(files).find((p) => /\.(tsx?|jsx?|css|rs)$/.test(p)) || Object.keys(files).find((p) => p.endsWith(".md"));
  if (!path) return;
  files[path] = `${files[path].replace(/\n?$/, "\n")}${path.endsWith(".md") ? `- Run ${run.n}: ${line}` : `// Run ${run.n}: ${line}`}\n`;
}
function auTick() {
  let changed = false;
  for (const au of auState()) {
    const agent = auAgent(au);
    if (!agent) continue;
    if (au.status === "active" && au.when.kind === "schedule" && au.nextRun && au.nextRun <= Date.now()) {
      const due = au.fastForward || au.nextRun;
      delete au.fastForward;
      auFire(au, { kind: "schedule", cause: `Scheduled run · ${auDay(due)}` });
      changed = true;
    }
    const last = au.runs.at(-1);
    if (au.status === "active" && last?.outcome === "waiting" && typeof prConnection === "function" && prConnection(auSource(agent), agent.owner).status === "connected") {
      auStart(au, last, agent);
      changed = true;
    }
    const asked = au.runs.find((r) => r.outcome === "question" && agent.events[r.question]?.answered && !r.answered);
    if (asked) {
      asked.answered = true;
      const next = { ...asked, id: uid("run"), continuing: true, at: Date.now(), cost: 0, cause: `Continuing run ${asked.n} after your answer`, n: asked.n, limit: Math.min(au.perRun, Math.max(0, au.cap - auSpent(au))) };
      delete next.question;
      delete next.answered;
      au.runs.push(next);
      next.prev = { status: "paused", pauseReason: "automation" };
      next.outcome = "continuing";
      state.operations.push({ kind: "au-run", id: next.id, agent: agent.id, run: next.id, due: Date.now() + 2400 });
      changed = true;
    }
  }
  for (const op of [...state.operations]) {
    if (op.kind !== "au-run" || op.due > Date.now()) continue;
    const agent = state.agents.find((a) => a.id === (op.agent || op.id));
    const au = auFor(agent);
    const run = au?.runs.find((r) => r.id === op.run);
    if (agent && run && !run.cloud && agent.status === "starting") {
      op.due = Date.now() + 1000;
      continue;
    }
    state.operations = state.operations.filter((o) => o !== op);
    if (agent && run && ["running", "continuing"].includes(run.outcome)) {
      if (run.outcome === "continuing") agent.status = agent.status === "waiting" || agent.status === "running" ? "running" : agent.status;
      auFinish(au, run, agent);
    }
    changed = true;
  }
  if (changed) {
    save();
    rerender();
    auRefreshDialog();
  }
}

/* ---------- Needs you ---------- */
function auAttention(projectId) {
  const items = [];
  for (const au of auState()) {
    if (au.owner !== state.viewer) continue;
    const agent = ownAgents(projectId).find((a) => a.id === au.agent);
    if (!agent) continue;
    const link = href("agent", { id: agent.id, automation: "1" });
    const base = { kind: "automation", agent, project: projectFor(agent.project), href: link, handoff: link, cpAction: "Open in the full app" };
    const last = au.runs.at(-1);
    if (au.status === "paused" && au.pauseReason === "cap")
      items.push({ ...base, tone: "warn", chip: "Automation paused", title: `${agent.name} · automation paused`, detail: `Monthly cap reached: ${money(auSpent(au))} of ${money(au.cap)}. Raise the cap, or runs wait for next month.`, action: "Review" });
    const missed = au.runs.filter((r) => r.outcome === "missed" && !r.resolved).at(-1);
    if (missed) items.push({ ...base, tone: "warn", chip: "Missed run", title: `${agent.name} missed a run`, detail: `${missed.reason} when run ${missed.n} was due, ${auDay(missed.at)}. Run it on Veltic Cloud, or skip it.`, action: "Decide" });
    if (last && ["waiting", "blocked"].includes(last.outcome) && !last.resolved)
      items.push({ ...base, tone: "warn", chip: last.outcome === "waiting" ? "Run waiting" : "Run blocked", title: `${agent.name} · run ${last.outcome === "waiting" ? "waiting" : "didn’t start"}`, detail: last.reason, action: "Open" });
    if (au.report === "attention")
      for (const run of au.runs.filter((r) => ["changes", "notes"].includes(r.outcome) && !r.seen))
        items.push({ ...base, tone: "review", chip: "Run finished", title: `${agent.name} · ${run.summary}`, detail: `Run ${run.n} · ${run.cause} · ${money(run.cost)}`, action: "Review" });
  }
  return items;
}

/* ---------- Dialogs ---------- */
function auOpen(agentId) {
  const agent = ownAgents().find((a) => a.id === agentId);
  if (!agent) return;
  const au = auFor(agent);
  if (!au) return auEditor(agent);
  for (const run of au.runs) if (["changes", "notes"].includes(run.outcome)) run.seen = true;
  save();
  rerender();
  openDialog("Schedule and triggers", auView(agent, au), `<button type="button" class="button danger au-delete" data-action="au-delete" data-id="${agent.id}">Delete automation</button><button class="button primary" data-action="close">Done</button>`);
}
function auView(agent, au) {
  const spent = auSpent(au), pct = Math.min(100, Math.round((spent / au.cap) * 100));
  const paused = au.status === "paused";
  const status = paused ? (au.pauseReason === "cap" ? "Paused · monthly cap reached" : "Paused by you") : "Active";
  const when = au.when.kind === "schedule" ? (paused ? "No runs while paused" : `Next run ${auDay(au.nextRun)} · ${auRel(au.nextRun)}`) : au.runs.length ? `Last event ${auRel(au.runs.at(-1).at)}` : "Waiting for the first event";
  const runs = [...au.runs].reverse().slice(0, 8);
  const demo = au.when.kind === "schedule" ? ["au-simulate", "Fast-forward to the next run"] : ["au-simulate", AU_EVENTS[au.when.event].demo];
  return `<div class="au-view" data-agent="${agent.id}"><div class="au-summary"><span class="au-summary-icon" aria-hidden="true">${ico(auIcon(au), 16)}</span><div><strong>${esc(auWhenText(au.when))}</strong><p>${esc(when)}${au.when.kind === "schedule" ? ` · ${esc(au.when.tz || auTz())}` : ""}</p></div><span class="au-state ${paused ? "paused" : "active"}">${esc(status)}</span></div><blockquote class="au-template"><span>Each run</span><p>${auTokens(au.prompt)}</p></blockquote><div class="au-budget"><div class="au-budget-bar ${pct >= 100 ? "full" : pct >= 80 ? "warn" : ""}" role="img" aria-label="${money(spent)} of ${money(au.cap)} used this month"><span style="width:${pct}%"></span></div><p><strong>${money(spent)}</strong> of ${money(au.cap)} this month · each run stops at ${money(au.perRun)} · ${au.report === "attention" ? "tells you when it needs you or has changes" : "tells you only when it needs an answer"}</p></div><div class="au-actions"><button type="button" class="button small" data-action="au-run-now" data-id="${agent.id}" ${paused ? "disabled" : ""}>${ico("play", 12)}Run now</button><button type="button" class="button small" data-action="${paused ? "au-resume" : "au-pause"}" data-id="${agent.id}">${ico(paused ? "play" : "pause", 12)}${paused ? "Resume automation" : "Pause automation"}</button><button type="button" class="button small" data-action="au-edit" data-id="${agent.id}">${ico("edit", 12)}Edit</button></div><section class="au-runs" aria-labelledby="au-runs-h"><h3 id="au-runs-h">Runs</h3>${runs.length ? `<ol class="au-run-list">${runs.map((r) => auRunRow(agent, au, r)).join("")}</ol>` : '<p class="meta au-empty">No runs yet.</p>'}</section><details class="au-demo"><summary>Demo · simulate</summary><p class="meta">Simulated in this browser. No service sends events and nothing runs on a schedule outside this page.</p><button type="button" class="button small" data-action="${demo[0]}" data-id="${agent.id}" ${paused ? "disabled" : ""}>${esc(demo[1])}</button></details><p class="meta au-foot">Pausing or deleting the automation leaves ${esc(agent.name)} and its workspace as they are. Pausing the agent is separate.</p></div>`;
}
function auRunRow(agent, au, run) {
  const [label, tone] = AU_OUTCOMES[run.outcome] || AU_OUTCOMES.nothing;
  const view = run.event !== undefined && agent.events[run.event]?.run === run.id ? `<button type="button" class="link-button" data-action="au-view" data-id="${agent.id}" data-run="${run.id}" aria-label="View run ${run.n} in the conversation">View</button>` : "";
  const decide = run.outcome === "missed" && !run.resolved ? `<div class="au-run-actions"><button type="button" class="button small" data-action="au-cloud" data-id="${agent.id}" data-run="${run.id}">Run on Veltic Cloud…</button><button type="button" class="button small ghost" data-action="au-skip" data-id="${agent.id}" data-run="${run.id}">Skip</button></div>` : "";
  const fix = run.outcome === "waiting" && typeof prOpen === "function" ? `<div class="au-run-actions"><button type="button" class="button small" data-action="pr-open" data-id="${agent.id}">AI access</button></div>` : "";
  const detail = run.reason || (run.summary && !["running", "continuing"].includes(run.outcome) ? run.summary : "");
  return `<li class="au-run ${tone}"><div class="au-run-main"><strong>Run ${run.n} · ${esc(run.cause)}</strong><span>${esc(auCap(auDay(run.at)))}${run.cloud ? " · Veltic Cloud, once" : ""}${detail && detail !== label ? ` · ${esc(detail)}` : ""}</span></div><span class="au-outcome ${tone}">${["running", "continuing"].includes(run.outcome) ? '<span class="boot-spinner" aria-hidden="true"></span>' : ""}${esc(label)}</span><span class="au-run-cost">${["running", "continuing"].includes(run.outcome) ? "" : ["missed", "waiting", "blocked", "skipped"].includes(run.outcome) ? '<span aria-label="Nothing spent">–</span>' : money(run.cost)}</span><span class="au-run-link">${view}</span>${decide}${fix}</li>`;
}
function auRefreshDialog() {
  const view = dialog.open && dialog.querySelector(".au-view");
  if (!view) return;
  const agent = ownAgents().find((a) => a.id === view.dataset.agent);
  const au = auFor(agent);
  if (!agent || !au) return;
  const focused = document.activeElement?.closest?.(".au-view") ? document.activeElement : null;
  const key = focused && ["action", "run"].map((k) => (focused.dataset[k] ? `[data-${k}="${CSS.escape(focused.dataset[k])}"]` : "")).join("");
  const open = view.querySelector(".au-demo")?.open;
  view.outerHTML = auView(agent, au);
  if (open) dialog.querySelector(".au-demo").open = true;
  if (key) (dialog.querySelector(`.au-view ${key}`) || dialog.querySelector(".au-view .au-actions button"))?.focus({ preventScroll: true });
}
function auEditor(agent, au = auFor(agent)) {
  const values = au ? { mode: au.when.kind, ...au.when, perRun: au.perRun, cap: au.cap, report: au.report, prompt: au.prompt } : { mode: "schedule", prompt: AU_TEMPLATES.schedule };
  openDialog(
    au ? "Edit automation" : "Schedule and triggers",
    `<form id="au-form" class="au-form" data-agent="${agent.id}" data-project="${esc(agent.project)}" ${au ? `data-au="${au.id}"` : ""}><p class="au-intro">${au ? `Changes apply to ${esc(agent.name)}’s next runs. Past runs stay as they were.` : `Run ${esc(agent.name)} on a schedule or when something happens. Each run is capped, and you choose when Veltic tells you.`}</p>${auFields(values, { projectId: agent.project, template: true, au })}</form>`,
    `<button type="button" class="button" data-action="${au ? "au-back" : "close"}" data-id="${agent.id}">${au ? "Back" : "Cancel"}</button><button class="button primary" type="submit" form="au-form">${au ? "Save automation" : "Create automation"}</button>`,
  );
  const text = dialog.querySelector('[name="auPrompt"]');
  if (text && !au) text.dataset.auTemplate = "true";
}
function auConfirmDelete(agent) {
  openDialog("Delete this automation?", `<p>Future runs of <strong>${esc(agent.name)}</strong> stop. The agent, its workspace and past runs in the conversation stay.</p>`, `<button class="button" data-action="au-back" data-id="${agent.id}">Keep automation</button><button class="button danger" data-action="au-delete-confirm" data-id="${agent.id}">Delete automation</button>`);
}
function auCloudDialog(agent, au, run) {
  const source = auSource(agent), spec = typeof prSpec === "function" ? prSpec(source) : { name: "Veltic AI" };
  const target = auTarget(agent);
  const org = typeof stOrganization === "function" ? stOrganization().name : "your organization";
  const blocked = typeof prHosted === "function" && !prHosted(source) ? `${spec.name} can’t run on Veltic Cloud yet. This run waits until ${target?.name || "your machine"} is back.` : typeof cmAllowed === "function" && !cmAllowed("managed") ? `Veltic Cloud isn’t allowed in ${org}.` : "";
  const limit = Math.min(au.perRun, Math.max(0, au.cap - auSpent(au)));
  openDialog(
    "Run once on Veltic Cloud?",
    `<p>${esc(run.reason)} when run ${run.n} was due, ${esc(auDay(run.at))}. Veltic can run this once on Veltic Cloud from your last saved files, then stop. ${esc(agent.name)} stays on ${esc(target?.name || "its machine")}.</p><dl class="au-facts"><div><dt>Compute</dt><dd>About ${money(0.08)}/h while it runs, billed with your usage</dd></div><div><dt>This run</dt><dd>Stops at ${money(limit)}${source === "veltic" ? ", model use included" : `; ${esc(spec.name)} covers the model`}</dd></div></dl>${blocked ? `<p class="pr-status warn">${ico("alert", 13)}<span>${esc(blocked)}</span></p>` : ""}`,
    `<button class="button" data-action="au-back" data-id="${agent.id}">Back</button><button class="button primary" data-action="au-cloud-confirm" data-id="${agent.id}" data-run="${run.id}" ${blocked ? "disabled" : ""}>Run on Veltic Cloud</button>`,
  );
}

/* ---------- Transcript entries ---------- */
function auSetupView(agent, e, index) {
  const au = auById(e.au);
  const key = `event:${index}`;
  return `<details class="chat-event au-event" data-disclosure="${key}" ${disclosureOpen(key)}><summary>${ico("clock", 13)}<span>Automation set up${au ? ` · ${esc(auWhenText(au.when))}` : ""}</span>${ico("chevronD", 11)}</summary><div class="chat-event-detail"><p>${esc(e.text)}</p>${au ? `<p class="au-event-meta">Each run stops at ${money(au.perRun)} · each month at ${money(au.cap)}</p><button type="button" class="link-button" data-action="au-open" data-id="${agent.id}">Schedule and triggers</button>` : ""}<time>${esc(e.time)}</time></div></details>`;
}
function auRunView(agent, e, index) {
  const au = auById(e.au);
  const run = au?.runs.find((r) => r.id === e.run);
  const [label, tone] = AU_OUTCOMES[run?.outcome] || ["Automation removed", "quiet"];
  const key = `event:${index}`;
  return `<details class="chat-event au-event" id="au-run-${esc(e.run)}" data-disclosure="${key}" ${disclosureOpen(key)}><summary>${ico(au ? auIcon(au) : "clock", 13)}<span>Run ${e.n} · ${esc(e.cause)}</span><span class="au-outcome ${tone}">${esc(label)}</span>${ico("chevronD", 11)}</summary><div class="chat-event-detail"><p>${esc(e.text)}</p>${run && !["running", "continuing"].includes(run.outcome) ? `<p class="au-event-meta">${money(run.cost)} of its ${money(run.limit)} run limit${run.cloud ? " · Veltic Cloud, once" : ""}</p>` : ""}<time>${esc(e.time)}</time></div></details>`;
}
(window.MVP_EVENT_VIEWS ||= {})["automation-setup"] = auSetupView;
window.MVP_EVENT_VIEWS.automation = auRunView;

/* ---------- Hooks ---------- */
function auInit() {
  auSeed();
  document.addEventListener("change", (e) => {
    const form = e.target.form;
    if (!form?.querySelector?.(".au-when")) return;
    if (e.target.name?.startsWith("au") || e.target.id === "agent-project") auSync(form, e.target.id === "agent-project" ? "project" : e.target.name);
  });
  document.addEventListener("input", (e) => {
    const form = e.target.form;
    if (!form?.querySelector?.(".au-when")) return;
    if (e.target === auTemplateField(form)) {
      delete e.target.dataset.auTemplate;
      auPreview(form);
    }
  });
}
function auDialogHook(title) {
  dialog.classList.toggle("au-dialog", !!dialog.querySelector(".au-view, #au-form"));
  const form = dialog.querySelector("#new-agent-form");
  const where = form?.querySelector(".na-where");
  if (title === "Start an agent" && where && !form.querySelector(".au-when")) {
    where.insertAdjacentHTML("afterend", `<div class="au-start">${auFields({ mode: "now" }, { projectId: form.elements.project.value, start: true })}</div>`);
    auWatchCost(form);
  }
  if (title === "Workspace") {
    const agent = currentAgent();
    const au = auFor(agent);
    if (agent) dialog.querySelector(".lifecycle-list")?.insertAdjacentHTML("beforeend", `<div class="lifecycle-row"><div><strong>Schedule and triggers</strong><p>${au ? esc(auListLine(au)) : "Run this agent on a schedule or when something happens, with a limit per run."}</p></div><button class="button" data-action="au-open" data-id="${agent.id}" aria-label="${au ? "Open" : "Set up"} schedule and triggers">${au ? "Open" : "Set up"}</button></div>`);
  }
}
function auRenderHook() {
  for (const au of auState()) {
    if (au.owner !== state.viewer) continue;
    const agent = ownAgents().find((a) => a.id === au.agent);
    if (!agent) continue;
    const link = agentHref(agent), line = auListLine(au);
    for (const el of document.querySelectorAll(".side-run")) if (el.getAttribute("href") === link) el.insertAdjacentHTML("beforeend", `<span class="au-side" title="${esc(line)}">${ico("clock", 11)}<span class="sr-only">${esc(line)}</span></span>`);
    for (const row of document.querySelectorAll(".agent-row")) if (row.getAttribute("href") === link) row.querySelector(".agent-row-title > div")?.insertAdjacentHTML("beforeend", `<p class="au-line">${ico(auIcon(au), 11)}<span>${esc(line)}</span></p>`);
  }
  const agent = route === "agent" ? currentAgent() : null;
  const au = auFor(agent);
  if (agent && au) {
    document.querySelector(".workspace-title > p")?.insertAdjacentHTML("beforeend", `<span class="sep au-sep">·</span><button class="au-chip" data-action="au-open" data-id="${agent.id}" title="Schedule and triggers" aria-label="Schedule and triggers: ${esc(auChipText(au))}">${ico(auIcon(au), 12)}<span>${esc(auChipText(au))}</span></button>`);
    if (agent.pauseReason === "automation") {
      const line = document.querySelector(".conversation-status span[title]");
      if (line) line.textContent = line.title = agent.progress;
    }
  }
  if (agent && params.get("automation") && !auParamHandled) {
    auParamHandled = true;
    const url = new URL(location.href);
    url.searchParams.delete("automation");
    history.replaceState(history.state, "", url);
    setTimeout(() => auOpen(agent.id), 80);
  }
}
function auShowRun(agent, runId) {
  const run = auFor(agent)?.runs.find((r) => r.id === runId);
  if (!run || run.event === undefined) return;
  run.seen = true;
  if (matchMedia("(max-width: 760px)").matches) ui.mobilePanel = "activity";
  closeDialog();
  save();
  rerender();
  /* After the re-render, which reads open state from the page; the toggle event is async. */
  ui.disclosures?.add(`event:${run.event}`);
  const entry = document.getElementById(`au-run-${runId}`);
  if (!entry) return;
  entry.open = true;
  entry.scrollIntoView({ block: "center" });
  entry.querySelector("summary")?.focus({ preventScroll: true });
}
function auAction(el) {
  const action = el.dataset.action;
  if (!action?.startsWith("au-")) return false;
  if (action === "au-var") {
    const form = el.closest("form");
    const text = form && auTemplateField(form);
    if (!text) return true;
    const insert = `{{${el.dataset.var}}}`;
    const [start, end] = [text.selectionStart ?? text.value.length, text.selectionEnd ?? text.value.length];
    text.value = text.value.slice(0, start) + insert + text.value.slice(end);
    delete text.dataset.auTemplate;
    text.focus();
    text.setSelectionRange(start + insert.length, start + insert.length);
    auPreview(form);
    return true;
  }
  if (action === "au-copy") {
    const done = () => notify("Sample webhook URL copied. Nothing listens at it.");
    navigator.clipboard?.writeText(el.dataset.copy).then(done, done) ?? done();
    return true;
  }
  const agent = ownAgents().find((a) => a.id === (el.dataset.id || currentAgent()?.id));
  if (!agent) return true;
  const au = auFor(agent);
  const run = au?.runs.find((r) => r.id === el.dataset.run);
  if (action === "au-open" || action === "au-back") return auOpen(agent.id), true;
  if (action === "au-edit") return auEditor(agent, au), true;
  if (action === "au-view") return auShowRun(agent, el.dataset.run), true;
  if (!au) return true;
  if (action === "au-run-now" || action === "au-simulate") {
    const manual = action === "au-run-now";
    if (au.when.kind === "schedule" && !manual) {
      au.fastForward = au.nextRun;
      au.nextRun = Date.now() - 1;
    }
    const fired = au.when.kind === "schedule" && !manual ? (auTick(), au.runs.at(-1)) : auFire(au, manual ? { kind: "manual", cause: "Run now by you" } : {});
    if (!fired && au.status === "paused") notify("The automation is paused. Its monthly cap is used.");
    else if (fired?.outcome === "running") notify(`Run ${fired.n} started.`);
    else if (fired) notify(`Run ${fired.n}: ${AU_OUTCOMES[fired.outcome][0].toLowerCase()}.`);
  }
  if (action === "au-pause") {
    au.status = "paused";
    au.pauseReason = "user";
    if (agent.pauseReason === "automation") agent.progress = auIdleLine(au);
    event(agent, "Automation paused. No runs start until you resume it; the agent and its workspace stay as they are.", "system");
    notify("Automation paused. The agent is unchanged.");
  }
  if (action === "au-resume") {
    if (au.pauseReason === "cap" && auSpent(au) + Math.min(au.perRun, 0.01) > au.cap) {
      notify("This month’s cap is used. Raise it in Edit, or the automation waits for next month.");
      return true;
    }
    au.status = "active";
    delete au.pauseReason;
    if (au.when.kind === "schedule") au.nextRun = auNext(au.when);
    if (agent.pauseReason === "automation") agent.progress = auIdleLine(au);
    event(agent, `Automation resumed · ${auWhenText(au.when)}.`, "system");
    notify("Automation resumed.");
  }
  if (action === "au-delete") return auConfirmDelete(agent), true;
  if (action === "au-delete-confirm") {
    state.automations = auState().filter((x) => x !== au);
    state.operations = state.operations.filter((op) => !(op.kind === "au-run" && op.agent === agent.id));
    if (agent.pauseReason === "automation") agent.progress = "Waiting for your next message";
    event(agent, "Automation deleted. Future runs stop; this agent, its workspace and past runs stay.", "system");
    save();
    rerender();
    closeDialog();
    notify(`Automation deleted. ${agent.name} is still here.`);
    return true;
  }
  if (action === "au-cloud" && run) return auCloudDialog(agent, au, run), true;
  if (action === "au-cloud-confirm" && run?.outcome === "missed" && !run.resolved) {
    run.resolved = "cloud";
    const fired = auFire(au, { kind: run.kind, cause: `Missed run ${run.n}, on Veltic Cloud`, cloud: true });
    notify(fired?.outcome === "running" ? `Run ${fired.n} started on Veltic Cloud, once.` : "That run couldn’t start.");
  }
  if (action === "au-skip" && run) {
    run.resolved = "skipped";
    run.outcome = "skipped";
    notify(`Run ${run.n} skipped.`);
  }
  save();
  rerender();
  if (dialog.open && dialog.querySelector(".au-view")) auRefreshDialog();
  else if (["au-cloud-confirm", "au-skip"].includes(action)) auOpen(agent.id);
  if (action === "au-pause" || action === "au-resume") dialog.querySelector(`[data-action="${action === "au-pause" ? "au-resume" : "au-pause"}"]`)?.focus();
  return true;
}
function auSubmit(form, data) {
  if (form.id === "new-agent-form") {
    const problem = auProblem(auReadFields(form), String(data.get("project")));
    if (!problem) return false;
    notify(problem[0]);
    form.elements[problem[1]]?.focus();
    return true;
  }
  if (form.id !== "au-form") return false;
  const agent = ownAgents().find((a) => a.id === form.dataset.agent);
  if (!agent) return true;
  const values = auReadFields(form);
  const prompt = String(data.get("auPrompt") || "").trim();
  const problem = auProblem(values, agent.project) || (prompt.length < 3 ? ["Describe what each run should do.", "auPrompt"] : null);
  if (problem) {
    notify(problem[0]);
    form.elements[problem[1]]?.focus();
    return true;
  }
  const existing = auFor(agent);
  const au = existing || { id: uid("au"), owner: agent.owner, agent: agent.id, status: "active", spent: {}, runs: [] };
  Object.assign(au, { when: values.when, prompt, perRun: values.perRun, cap: values.cap, report: values.report });
  au.nextRun = auNext(au.when);
  if (au.status === "paused" && au.pauseReason === "cap" && auSpent(au) < au.cap) {
    au.status = "active";
    delete au.pauseReason;
  }
  if (!existing) auState().push(au);
  event(agent, existing ? `Automation updated · ${auWhenText(au.when)}. Each run stops at ${money(au.perRun)}.` : `Automation set up · ${auWhenText(au.when)}. Each run stops at ${money(au.perRun)}; the month pauses at ${money(au.cap)}.`, "system");
  if (agent.pauseReason === "automation") agent.progress = auIdleLine(au);
  save();
  rerender();
  auOpen(agent.id);
  notify(existing ? "Automation saved for future runs." : "Automation created.");
  return true;
}
function auCreated(agent, form, data) {
  if (form?.id !== "new-agent-form" || !data) return;
  const values = auReadFields(form);
  if (values.mode === "now") return;
  const prompt = String(data.get("prompt") || "").trim();
  const au = { id: uid("au"), owner: agent.owner, agent: agent.id, when: values.when, prompt, perRun: values.perRun, cap: values.cap, report: values.report, status: "active", spent: {}, runs: [] };
  au.nextRun = auNext(au.when);
  auState().push(au);
  const first = agent.events.findIndex((e) => e.kind === "user" && e.text === prompt);
  const setup = { kind: "automation-setup", text: prompt, time: "Now", au: au.id };
  if (first >= 0) agent.events[first] = setup;
  else agent.events.unshift(setup);
  agent.auWaitFirst = true;
}
/* A new automated agent prepares its workspace once, then waits for its first run. */
function auReady(agent) {
  if (!agent.auWaitFirst) return;
  delete agent.auWaitFirst;
  const au = auFor(agent);
  if (!au || agent.status !== "running") return;
  agent.status = "paused";
  agent.pauseReason = "automation";
  agent.progress = auIdleLine(au);
  const term = agent.terminals.find((t) => t.id === "agent");
  if (term) term.status = "paused";
  event(agent, `Waiting for its first run · ${auWhenText(au.when)}${au.nextRun ? `, ${auDay(au.nextRun)}` : ""}. No model work happens until then; app services follow your idle policy.`, "system");
}
(window.MVP_FEATURES ||= []).push({ init: auInit, render: auRenderHook, dialog: auDialogHook, action: auAction, submit: auSubmit, tick: auTick, agentCreated: auCreated, agentReady: auReady });
