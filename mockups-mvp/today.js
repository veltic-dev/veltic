/* Today: two to four pinned projects on the launcher, each one click from its own
   browser tab. Projects stay route-scoped; Today only makes the set easy to reopen. */
const TODAY_MAX = 4;

function todayPins() {
  state.pins ||= {};
  if (!(state.viewer in state.pins)) state.pins[state.viewer] = state.viewer === "pawel" ? ["lumen", "ferryman"] : [];
  return state.pins[state.viewer].filter((id) => projects().some((p) => p.id === id));
}
function todayPinned(id) {
  return todayPins().includes(id);
}
function todayPinButton(project) {
  const pinned = todayPinned(project.id);
  return `<button type="button" class="icon-button today-pin${pinned ? " is-pinned" : ""}" data-action="today-pin" data-project="${esc(project.id)}" aria-pressed="${pinned}" aria-label="${pinned ? "Unpin" : "Pin"} ${esc(project.name)} ${pinned ? "from" : "to"} Today" title="${pinned ? "Pinned to Today" : "Pin to Today"}">${ico("bookmark", 14)}</button>`;
}
function todayFacts(project) {
  const agents = ownAgents(project.id);
  const needs = attentionItems(project.id);
  const working = agents.filter((a) => ["running", "starting"].includes(a.status)).length;
  const waiting = agents.filter((a) => a.status === "waiting" || openQuestion(a) >= 0).length;
  const apps = agents.filter((a) => !["stopped", "starting"].includes(a.status) && frontendTerm(a)?.status === "running").length;
  const open = state.tasks.filter((t) => t.project === project.id && t.status !== "done").length;
  const facts = [];
  if (needs.length) facts.push(`<li class="attention"><span class="dot waiting" aria-hidden="true"></span>${needs.length} ${needs.length === 1 ? "needs" : "need"} you</li>`);
  if (working) facts.push(`<li><span class="dot running" aria-hidden="true"></span>${working} ${working === 1 ? "agent" : "agents"} working</li>`);
  else if (!waiting) facts.push(`<li class="quiet"><span class="dot stopped" aria-hidden="true"></span>No agents working</li>`);
  if (apps) facts.push(`<li>${ico("globe", 12)}${apps === 1 ? "App running" : `${apps} apps running`}</li>`);
  facts.push(`<li class="quiet">${ico("board", 12)}${open} open ${open === 1 ? "task" : "tasks"}</li>`);
  return facts.join("");
}
function todayCard(project) {
  const url = href("project", { project: project.id });
  return `<article class="today-card spotlight" aria-labelledby="today-${esc(project.id)}" data-flip="today-${esc(project.id)}"><div class="today-card-head">${glyph(project)}<div><h3 id="today-${esc(project.id)}"><a class="today-open" href="${url}">${esc(project.name)}</a></h3><p>${esc(project.description)}</p></div>${todayPinButton(project)}</div><ul class="today-facts">${todayFacts(project)}</ul><a class="today-tab" href="${url}" target="_blank" rel="noopener" aria-label="Open ${esc(project.name)} in a new tab">${ico("external", 12)}New tab</a></article>`;
}
function todaySection() {
  const pins = todayPins().map((id) => projects().find((p) => p.id === id));
  if (!pins.length) return "";
  return `<div class="section-heading"><h2>Today</h2>${pins.length > 1 ? `<button type="button" class="button ghost small" data-action="today-open-all">${ico("external", 13)}Open all in tabs</button>` : ""}</div><div class="today-blocked" id="today-blocked" role="status" hidden></div><section class="today-grid" aria-label="Today" style="--today-cols: ${Math.min(4, Math.max(2, pins.length))}">${pins.map(todayCard).join("")}</section>`;
}
/* One click may open only one pop-up; offer the rest as one-click links. */
function todayOpenAll() {
  const pins = todayPins().map((id) => projects().find((p) => p.id === id));
  const blocked = [];
  for (const project of pins) {
    const tab = window.open(new URL(href("project", { project: project.id }), location.href).href, "_blank");
    if (tab) tab.opener = null;
    else blocked.push(project);
  }
  const note = document.getElementById("today-blocked");
  if (!blocked.length || !note) return notify(`Opened ${pins.length} projects in new tabs.`);
  note.hidden = false;
  note.innerHTML = `<span>${ico("info", 13)}Your browser opened ${pins.length - blocked.length} of ${pins.length}. Open the rest:</span>${blocked.map((p) => `<a class="button small" href="${href("project", { project: p.id })}" target="_blank" rel="noopener" data-today-rest>${glyph(p, "small")}${esc(p.name)}${ico("external", 12)}</a>`).join("")}`;
}
function todayAction(el) {
  if (el.dataset.action === "today-open-all") return todayOpenAll(), true;
  if (el.dataset.action !== "today-pin") return false;
  const project = projects().find((p) => p.id === el.dataset.project);
  if (!project) return true;
  const pins = todayPins();
  if (pins.includes(project.id)) state.pins[state.viewer] = pins.filter((id) => id !== project.id);
  else if (pins.length >= TODAY_MAX) return notify(`Today holds up to ${TODAY_MAX} projects. Unpin one first.`), true;
  else state.pins[state.viewer] = [...pins, project.id];
  const pinned = todayPinned(project.id);
  save();
  const rects = flipRects();
  rerender();
  playFlip(rects);
  document.querySelector(`.project-row-wrap [data-project="${CSS.escape(project.id)}"]`)?.focus({ preventScroll: true });
  notify(pinned ? `${project.name} pinned to Today.` : `${project.name} removed from Today.`);
  return true;
}
document.addEventListener("click", (e) => {
  const rest = e.target.closest?.("[data-today-rest]");
  if (!rest) return;
  setTimeout(() => {
    const note = rest.parentElement;
    rest.remove();
    if (note && !note.querySelector("[data-today-rest]")) note.hidden = true;
  });
});

(window.MVP_FEATURES ||= []).push({ action: todayAction });
