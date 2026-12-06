"use strict";
const params = new URLSearchParams(location.search);
const route = document.body.dataset.page;
const app = document.getElementById("app");
const dialog = document.getElementById("dialog");
const clone = (value) => JSON.parse(JSON.stringify(value));
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const ico = (name, size = 16) => icon(name, size);
const statusLabel = {
  running: "Working",
  waiting: "Needs your answer",
  paused: "Paused",
  starting: "Starting",
  stopped: "Stopped",
  failed: "Failed",
  done: "Done",
};
const columns = [
  { id: "todo", name: "To do" },
  { id: "doing", name: "In progress" },
  { id: "review", name: "In review" },
  { id: "done", name: "Done" },
];
let state = readState();
let ui = {
  filter: params.get("filter") === "mine" ? "mine" : "all",
  search: params.get("q") || "",
  inspection: "preview",
  mobilePanel: "activity",
  terminal: null,
  file: null,
  repo: null,
  previewService: null,
  expanded: false,
  disclosures: new Set(),
};
let dialogTrigger = null;
let toastTimer;
function featureHook(name, ...args) {
  for (const feature of window.MVP_FEATURES || [])
    if (feature[name]?.(...args) === true) return true;
  return false;
}
function readState() {
  try {
    const saved = JSON.parse(localStorage.getItem(MVP_KEY) || "null");
    if (saved?.agents && saved?.repositories && saved?.tasks)
      return upgradeDemo({
        ...saved,
        handoffs: saved.handoffs || clone(MVP_SEED.handoffs),
        projects: saved.projects || clone(MVP_PROJECTS),
      });
  } catch {}
  return { ...clone(MVP_SEED), projects: clone(MVP_PROJECTS) };
}
function save() {
  for (const a of state.agents)
    if (!a.baseSha)
      a.baseSha = Object.fromEntries(
        a.repos.map((id) => [
          id,
          state.repositories.find((r) => r.id === id)?.sha,
        ]),
      );
  const json = JSON.stringify(state);
  localStorage.setItem(MVP_KEY, json);
  for (const frame of document.querySelectorAll("iframe[data-bridged]"))
    frame.contentWindow?.postMessage({ type: "mvp-preview-state", state: json }, "*");
}
/* Previews that cannot read this page's storage (file://, partitioned storage) ask
   for the demo state here and send their app-data writes back. */
window.addEventListener("message", (e) => {
  const frame = [...document.querySelectorAll("iframe")].find((f) => f.contentWindow === e.source);
  if (!frame) return;
  if (e.data?.type === "mvp-preview-state-request") {
    frame.dataset.bridged = "true";
    e.source.postMessage({ type: "mvp-preview-state", state: localStorage.getItem(MVP_KEY) }, "*");
  }
  if (e.data?.type === "mvp-preview-write" && typeof e.data.state === "string") {
    localStorage.setItem(MVP_KEY, e.data.state);
    applyPreviewUpdate();
  }
});
function user() {
  return MVP_USERS[state.viewer] || MVP_USERS.pawel;
}
function projects() {
  return state.projects.filter((p) => p.members.includes(state.viewer));
}
function ownAgents(projectId) {
  return state.agents.filter(
    (a) =>
      a.owner === state.viewer &&
      (!projectId || a.project === projectId) &&
      projects().some((p) => p.id === a.project),
  );
}
function currentAgent() {
  return ownAgents().find((a) => a.id === params.get("id"));
}
function currentRepo() {
  return state.repositories.find(
    (r) =>
      r.id === params.get("repo") && projects().some((p) => p.id === r.project),
  );
}
function currentProject() {
  if (route === "index" || route === "companion" || (route === "agents" && !params.get("project")))
    return undefined;
  const id =
    route === "agent"
      ? currentAgent()?.project
      : route === "repository"
        ? currentRepo()?.project
        : params.get("project");
  return projects().find((p) => p.id === (id || "lumen"));
}
function projectRepos(projectId) {
  return state.repositories.filter((r) => r.project === projectId);
}
function href(page, values = {}) {
  const q = new URLSearchParams(Object.entries(values).filter(([, v]) => v));
  return `${page}.html${q.size ? "?" + q : ""}`;
}
function projectHref(page, project = currentProject()?.id) {
  return href(page, { project });
}
function agentHref(agent) {
  return href("agent", { id: agent.id });
}
function glyph(project, size = "") {
  const inner = project.image ? `<img src="${esc(project.image)}" alt="">` : esc(project.icon || project.mark);
  return `<span class="project-glyph ${esc(project.color || "")}${project.image ? " is-image" : project.icon ? " is-emoji" : ""}${size ? " " + size : ""}" aria-hidden="true">${inner}</span>`;
}
function taskKey(project) {
  return project.key || project.name.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() || "TSK";
}
function nextTaskId(project) {
  const numbers = state.tasks.filter((t) => t.project === project.id).map((t) => Number(t.id.split("-").pop()) || 0);
  return `${taskKey(project)}-${Math.max(0, ...numbers) + 1}`;
}
function avatar(id) {
  const u = MVP_USERS[id];
  return u
    ? `<span class="avatar ${esc(id)}" title="${esc(u.name)}" aria-label="${esc(u.name)}">${u.initials}</span>`
    : "";
}
function statePill(status, label = statusLabel[status] || status) {
  return `<span class="state"><span class="dot ${esc(status)}"></span>${esc(label)}</span>`;
}
function button(label, action, options = "") {
  return `<button type="button" class="button" data-action="${action}" ${options}>${label}</button>`;
}
const WARN_NOTICE =
  /^(Choose|Select|Start |Raise|Pause model|Reconnect before|Project main changed|That |A repository with|Make a change|This (file|source)|Snapshot content|Files changed|Add a web|Demo storage|Attachment could not|The paid|Connect an available|Only |Required|Resolve)/;
let toastUndo = null;
function notify(message, { tone, undo } = {}) {
  document.getElementById("announcer").textContent = message;
  const toast = document.getElementById("toast");
  const kind =
    tone || (WARN_NOTICE.test(message) ? "warn" : /…$/.test(message) ? "info" : "done");
  toast.dataset.tone = kind;
  toast.innerHTML = `<span class="toast-icon">${ico(kind === "warn" ? "alert" : kind === "info" ? "clock" : "checkCircle", 15)}</span><span>${esc(message)}</span>${undo ? '<button type="button" class="toast-action" data-toast-undo>Undo</button>' : ""}`;
  toastUndo = undo || null;
  toast.hidden = false;
  scheduleToastHide(undo ? 6500 : 4200);
}
function scheduleToastHide(delay) {
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    document.getElementById("toast").hidden = true;
    toastUndo = null;
  }, delay);
}
document.addEventListener("click", (e) => {
  if (!e.target.closest("[data-toast-undo]") || !toastUndo) return;
  const undo = toastUndo;
  toastUndo = null;
  document.getElementById("toast").hidden = true;
  undo();
});
document.addEventListener("pointerover", (e) => {
  if (e.target.closest?.("#toast")) clearTimeout(toastTimer);
});
document.addEventListener("pointerout", (e) => {
  const toast = document.getElementById("toast");
  if (toast && !toast.hidden && e.target.closest?.("#toast") && !toast.contains(e.relatedTarget))
    scheduleToastHide(2000);
});
function canAccessProject(id) {
  return projects().some((p) => p.id === id);
}
function sideShown(id) {
  return typeof cuSideShown !== "function" || cuSideShown(id);
}
function projectNavigation(project) {
  if (!project)
    return `<div class="brand"><a href="index.html"><img src="favicon.svg" alt="">Veltic</a>${prototypeTag()}</div><nav class="side-nav" aria-label="Workspace"><a href="index.html" class="${route === "index" ? "active" : ""}" ${route === "index" ? 'aria-current="page"' : ""}>${ico("layers")}Projects</a>${sideShown("agents") || route === "agents" ? `<a href="agents.html" class="${route === "agents" ? "active" : ""}" ${route === "agents" ? 'aria-current="page"' : ""}>${ico("terminal")}All my agents</a>` : ""}${sideShown("companion") ? `<a href="companion.html">${ico("phone")}Mobile companion</a>` : ""}<div class="launcher-note">Open a project to enter its workspace.</div></nav>`;
  const selected =
    route === "agent"
      ? "agents"
      : route === "repository"
        ? "repositories"
        : route;
  return `<div class="brand"><a href="index.html" aria-label="Veltic projects"><img src="favicon.svg" alt="">Veltic</a>${prototypeTag()}</div>
    <nav class="side-nav" aria-label="Workspace">${[
      ["project", "Board", "board"],
      ["repositories", "Repositories", "git"],
      ["agents", "My agents", "terminal"],
    ]
      .filter(([page]) => page !== "repositories" || sideShown("repositories") || selected === page)
      .map(
        ([page, label, icon]) =>
          `<a href="${href(page, { project: project.id })}" class="${selected === page ? "active" : ""}" ${selected === page ? 'aria-current="page"' : ""}>${selected === page ? tabIndicator("nav-pill") : ""}${ico(icon)}${label}</a>`,
      )
      .join(
        "",
      )}<div class="side-label"><span>Your agents</span>${ico("lock", 12)}</div>${
      ownAgents(project.id)
        .map(
          (a) =>
            `<a class="side-run ${currentAgent()?.id === a.id ? "active" : ""} ${a.status === "stopped" ? "stopped" : ""}" href="${agentHref(a)}" ${currentAgent()?.id === a.id ? 'aria-current="page"' : ""}><span class="dot ${a.status}"></span><span>${esc(a.name)}</span>${sideTag(a)}</a>`,
        )
        .join("") ||
      '<span class="meta side-empty">No agents in this project</span>'
    }</nav>`;
}
/* FLIP: remember where keyed elements were, re-render, then animate each from its
   old box. Elements keep their normal stacking, so nothing covers text mid-motion. */
function flipRects(filter = () => true) {
  const rects = new Map();
  for (const el of document.querySelectorAll("[data-flip]"))
    if (filter(el.dataset.flip)) rects.set(el.dataset.flip, el.getBoundingClientRect().toJSON());
  return rects;
}
function playFlip(rects) {
  if (!rects?.size || revealDisabled()) return;
  for (const el of document.querySelectorAll("[data-flip]")) {
    const from = rects.get(el.dataset.flip);
    if (!from) continue;
    const to = el.getBoundingClientRect();
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const scale = el.hasAttribute("data-flip-scale") && to.width ? from.width / to.width : 1;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(scale - 1) < 0.01) continue;
    const lift = !el.hasAttribute("data-flip-scale");
    if (lift) el.style.zIndex = "5";
    const animation = el.animate(
      [{ transform: `translate(${dx}px, ${dy}px) scaleX(${scale})` }, { transform: "none" }],
      { duration: 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    if (lift) animation.onfinish = animation.oncancel = () => (el.style.zIndex = "");
  }
}
function tabIndicator(name) {
  return `<span class="tab-indicator" data-flip="ind-${name}" data-flip-scale aria-hidden="true"></span>`;
}
/* Indicators slide across page loads too: their last position is kept briefly. */
const FLIP_KEY = "veltic.mvp.flip";
window.addEventListener("pagehide", () => {
  try {
    sessionStorage.setItem(FLIP_KEY, JSON.stringify({ at: Date.now(), rects: [...flipRects((k) => k.startsWith("ind-"))] }));
  } catch {}
});
function playPageFlip() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(FLIP_KEY) || "null");
    sessionStorage.removeItem(FLIP_KEY);
    if (saved && Date.now() - saved.at < 2000) playFlip(new Map(saved.rects));
  } catch {}
}
function staggerEntrance() {
  if (revealDisabled()) return;
  document
    .querySelectorAll(".needs-row, .today-card, .continue-card, .project-row-wrap, .task-card, .agent-row, .repo-row")
    .forEach((el, i) => {
      el.style.setProperty("--i", Math.min(i, 8));
      el.classList.add("enter-item");
    });
}
function prototypeTag() {
  return '<button type="button" class="demo-tag" data-action="about-prototype" title="What this prototype simulates">Prototype</button>';
}
function aboutPrototype() {
  openDialog(
    "About this prototype",
    `<p>An interactive design prototype of Veltic. Projects, agents, apps and costs are sample data saved in this browser.</p><ul class="about-list"><li>${ico("sparkles", 14)}<span>Agent replies, builds and checks are scripted.</span></li><li id="about-ai">${ico("zap", 14)}<span>Checking for the local live AI server…</span></li><li>${ico("cpu", 14)}<span>Workspaces, hosted Git, GitHub sync, email, billing and push notifications are simulated.</span></li><li>${ico("phone", 14)}<span>Native iOS and Android previews are HTML concepts, not compiled apps.</span></li><li>${ico("lock", 14)}<span>Switching demo users shows intended privacy; it is not authentication.</span></li></ul>`,
    `<button class="button ghost" data-action="account-demo">Demo tools</button><button class="button" data-action="wf-examples">Try a workflow</button><button class="button primary" data-action="close">Got it</button>`,
  );
  aboutLiveAi();
}
async function aboutLiveAi() {
  const row = document.getElementById("about-ai");
  if (!row || typeof aiStatus !== "function") return;
  const status = await aiStatus();
  const scripted = aiPreference() === "scripted";
  row.querySelector("span").innerHTML = status.live
    ? `Live AI is on through your local server: DeepSeek V4.1 Flash writes, Jev decides. Used by Ask Veltic, new projects, instruction suggestions, where-to-run hints and build briefs. <button type="button" class="link-button" data-action="ai-mode" data-mode="scripted">Use scripted replies</button>`
    : scripted
      ? `No model provider is called; scripted replies are on. <button type="button" class="link-button" data-action="ai-mode" data-mode="auto">Use live AI when available</button>`
      : "No model provider is called. Run <code>pnpm preview:mockups:live</code> with keys in <code>.env.local</code> to try live AI.";
}
function sideTag(agent) {
  if (agent.status === "waiting" || openQuestion(agent) >= 0)
    return '<span class="side-tag warn">Input</span>';
  if (agent.status === "paused" && agent.pauseReason === "limit")
    return '<span class="side-tag limit">Limit</span>';
  if (agent.status === "stopped") return '<span class="side-tag">Off</span>';
  return "";
}
let projectMenuTrigger = null;
function projectSwitcher(trigger) {
  const anchor = trigger?.closest?.(".breadcrumb") ? trigger : document.querySelector(".crumb-project");
  return anchor ? openProjectMenu(anchor) : projectSwitcherDialog();
}
function openProjectMenu(anchor) {
  let menu = document.getElementById("project-menu");
  if (!menu) {
    menu = document.createElement("div");
    menu.id = "project-menu";
    menu.className = "project-menu";
    menu.setAttribute("popover", "auto");
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "Switch project");
    menu.addEventListener("toggle", (e) => {
      document.querySelectorAll(".crumb-project").forEach((b) => b.setAttribute("aria-expanded", String(e.newState === "open")));
      if (e.newState === "closed" && menu.contains(document.activeElement)) projectMenuTrigger?.focus();
    });
    menu.addEventListener("keydown", (e) => {
      const items = [...menu.querySelectorAll(".project-menu-link, .project-menu-foot > *")];
      const i = items.indexOf(document.activeElement);
      const next = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : null;
      if (next === null) return;
      e.preventDefault();
      items[(next + items.length) % items.length]?.focus();
    });
    document.body.append(menu);
  }
  if (menu.matches(":popover-open")) return menu.hidePopover();
  projectMenuTrigger = anchor;
  const current = currentProject()?.id;
  menu.innerHTML = `<div class="project-menu-list">${projects()
    .map(
      (p) =>
        `<div class="project-menu-row"><a class="project-menu-link" href="${href("project", { project: p.id })}" aria-label="${esc(p.name)}" ${p.id === current ? 'aria-current="page"' : ""}>${glyph(p)}<span><strong>${esc(p.name)}</strong><small>${esc(p.description || "")}</small></span>${p.id === current ? ico("check", 14) : ""}</a><a class="icon-button" href="${href("project", { project: p.id })}" target="_blank" rel="noopener" aria-label="Open ${esc(p.name)} in a new tab" title="Open in a new tab">${ico("external", 13)}</a></div>`,
    )
    .join("")}</div><div class="project-menu-foot"><a href="index.html">${ico("layers", 14)}All projects</a><button type="button" data-action="new-project">${ico("plus", 14)}New project</button></div>`;
  menu.showPopover();
  const box = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${box.bottom + 6}px`;
  (menu.querySelector(".project-menu-link[aria-current]") || menu.querySelector(".project-menu-link"))?.focus();
}
function projectSwitcherDialog() {
  openDialog(
    "Switch project",
    `<p>Each project opens with its own repositories, board and agents.</p><div class="switch-project-list">${projects()
      .map(
        (p) =>
          `<div class="switch-project-row">${glyph(p)}<a href="${href("project", { project: p.id })}">${esc(p.name)}</a><a class="icon-button" href="${href("project", { project: p.id })}" target="_blank" rel="noopener" aria-label="Open ${esc(p.name)} in a new tab">${ico("external", 14)}</a></div>`,
      )
      .join("")}</div>`,
    `<a class="button ghost" href="index.html">All projects</a><button class="button" data-action="close">Close</button>`,
  );
}
function render() {
  if (route === "companion") return cpRender();
  if (route === "host" && typeof hsRender === "function") return hsRender();
  const project = currentProject();
  app.innerHTML = `<div class="layout"><aside class="sidebar" id="sidebar" aria-label="Workspace navigation">${projectNavigation(project)}<div class="sidebar-bottom"><button class="account-button" data-action="account">${avatar(state.viewer)}<span>${esc(user().name)}<br><span class="muted">${esc(user().email)}</span></span>${ico("chevronD", 13)}</button><div class="demo-footer"><span>Interactive demo</span><button data-action="reset">Reset</button></div></div>
  </aside><main class="main" id="main" tabindex="-1"><header class="topbar"><button class="icon-button mobile-menu" data-action="menu" aria-label="Open navigation" aria-expanded="false">${ico("sidebar")}</button><nav class="breadcrumb" aria-label="Breadcrumb">${breadcrumb(project)}</nav><div class="topbar-right">${attentionChips(project)}${route === "agent" ? `<span class="topbar-note">${ico("lock", 13)}Only you can see this workspace</span>` : ""}<button class="icon-button" data-action="account" aria-label="Switch demo user">${ico("user", 15)}</button></div></header>${renderPage(project)}</main></div>`;
  const pageName =
    route === "agent"
      ? currentAgent()?.name || "Private workspace"
      : route === "repository"
        ? currentRepo()?.name || "Repository"
        : route === "index"
          ? "Projects"
          : route === "agents"
            ? "My agents"
            : route === "repositories"
              ? "Repositories"
              : "Board";
  document.title = `${project ? project.name + " · " : ""}${pageName} · Veltic`;
  featureHook("render");
}
/* Breadcrumbs show where a page lives, not the page itself: the page title below
   names the current page, so the last segment is always an ancestor. */
function breadcrumb(project) {
  const org = esc(typeof accountOrganization === "function" ? accountOrganization() : "Veltic");
  if (route === "index") return `<span class="crumb-root">${typeof orgMark === "function" ? orgMark() : ""}${org}</span>`;
  if (
    (route === "agents" && !params.get("project")) ||
    (route === "agent" && !currentAgent()) ||
    (route === "repository" && !currentRepo()) ||
    !project
  )
    return `<a href="index.html">${org}</a>`;
  const switcher = `<button type="button" class="crumb-project" data-action="switch-project" aria-label="Switch project, ${esc(project.name)}" aria-haspopup="dialog" aria-expanded="false" aria-controls="project-menu">${glyph(project)}<span>${esc(project.name)}</span>${ico("chevronD", 12)}</button>`;
  if (route === "repository")
    return `${switcher}<span class="sep">/</span><a href="${href("repositories", { project: project.id })}">Repositories</a>`;
  if (route === "agent")
    return `${switcher}<span class="sep">/</span><a href="${href("agents", { project: project.id })}">My agents</a>`;
  return switcher;
}
/* The breadcrumb names the project and the sidebar navigates, so the page header
   carries only this page: its title, one line of context and its actions. */
const PAGE_TITLES = { project: "Board", repositories: "Repositories", agents: "My agents" };
function memberNames(project) {
  if (project.members.length === 1) return "Just you";
  const names = project.members.map((m) => (m === state.viewer ? "you" : MVP_USERS[m]?.name || m));
  return `Shared with ${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
function projectSummary(project, selected) {
  if (selected === "agents") {
    const count = ownAgents(project.id).length;
    return `${ico("lock", 12)}Private to ${esc(user().name)} · ${count} ${count === 1 ? "agent" : "agents"}`;
  }
  if (selected === "repositories") {
    const count = projectRepos(project.id).length;
    return `${ico("users", 12)}${count} ${count === 1 ? "repository" : "repositories"} hosted in Veltic · shared with project members`;
  }
  const stage = typeof sgStageChip === "function" ? sgStageChip(project) : project.stage === "explore" ? `<span class="stage-chip">${ico("compass", 11)}Explore stage</span>` : "";
  return `${ico("users", 12)}${esc(memberNames(project))}${stage}`;
}
function projectHeader(project, selected) {
  const [action, label] =
    selected === "repositories"
      ? ["new-repo", "Add repository"]
      : selected === "agents"
        ? ["new-agent", "Start agent"]
        : ["new-task", "New task"];
  return `<div class="project-header"><div class="project-title"><div class="project-title-main"><h1>${PAGE_TITLES[selected]}</h1><p class="project-summary">${projectSummary(project, selected)}</p></div><div class="actions">${selected === "agents" ? "" : `<button class="button ghost" data-action="members" data-project="${project.id}">${ico("users", 14)}${project.members.length} ${project.members.length === 1 ? "member" : "members"}</button>`}<button class="button primary" data-action="${action}" data-project="${project.id}">${ico("plus", 14)}${label}</button></div></div><nav class="project-tabs" aria-label="Project views">${[
    ["project", "Board", "board"],
    ["repositories", "Repositories", "git"],
    ["agents", "My agents", "terminal"],
  ]
    .map(
      ([key, name, ic]) =>
        `<a href="${href(key, { project: project.id })}" class="${selected === key ? "active" : ""}" ${selected === key ? 'aria-current="page"' : ""}>${ico(ic, 14)}${name}${selected === key ? tabIndicator("project-tab") : ""}</a>`,
    )
    .join("")}</nav></div>`;
}
function renderPage(project) {
  if (route === "index") return renderProjects();
  if (route === "agents" && !params.get("project")) return renderAgents(null);
  if (route === "agent")
    return currentAgent()
      ? renderAgent(currentAgent())
      : unavailable(
          "This workspace is private",
          "Agent workspaces are visible only to their developer. Return to your agents to continue.",
          "agents.html",
          "Open my agents",
        );
  if (route === "repository")
    return currentRepo()
      ? renderRepository(currentRepo())
      : unavailable(
          "Repository unavailable",
          "You need project access to view this repository.",
          "index.html",
          "Open projects",
        );
  if (!project)
    return unavailable(
      "Project unavailable",
      "Choose a project you belong to.",
      "index.html",
      "Open projects",
    );
  if (route === "project") return renderBoard(project);
  if (route === "repositories") return renderRepositories(project);
  if (route === "agents") return renderAgents(project);
  return "";
}
function unavailable(title, copy, url, label) {
  return `<section class="empty">${ico("lock", 25)}<h1>${esc(title)}</h1><p>${esc(copy)}</p><a class="button" href="${url}">${label}</a></section>`;
}
function projectAgentsSummary(agents) {
  if (!agents.length) return '<span class="meta">No agents yet</span>';
  const parts = agentSummary(agents);
  const status = agents.some((a) => a.status === "waiting" || openQuestion(a) >= 0)
    ? "waiting"
    : agents.some((a) => a.pauseReason === "limit")
      ? "failed"
      : agents.some((a) => ["running", "starting"].includes(a.status))
        ? "running"
        : "stopped";
  return statePill(status, parts.join(" · "));
}
function greeting() {
  const hour = new Date().getHours();
  return `Good ${hour < 5 ? "evening" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}, ${user().name}`;
}
function launcherSummary() {
  const agents = ownAgents();
  const parts = [];
  const working = agents.filter((a) => ["running", "starting"].includes(a.status)).length;
  const waiting = agents.filter((a) => a.status === "waiting" || openQuestion(a) >= 0).length;
  const apps = agents.filter((a) => a.status !== "stopped" && frontendTerm(a)?.status === "running").length;
  const reviews = attentionItems().filter((i) => i.kind === "review").length;
  if (working) parts.push(`<span><span class="dot running"></span>${working} ${working === 1 ? "agent" : "agents"} working</span>`);
  if (waiting) parts.push(`<span><span class="dot waiting"></span>${waiting} ${waiting === 1 ? "needs" : "need"} your answer</span>`);
  if (apps) parts.push(`<span>${ico("globe", 13)}${apps} ${apps === 1 ? "app" : "apps"} running</span>`);
  if (reviews) parts.push(`<span>${ico("branch", 13)}${reviews} ${reviews === 1 ? "review" : "reviews"} waiting</span>`);
  return parts.length ? `<p class="launcher-summary">${parts.join("")}</p>` : '<p class="launcher-summary">Everything is quiet. Start an agent from a project.</p>';
}
function continueWindow(agent) {
  const web = frontendTerm(agent);
  if (web && web.status === "running" && agent.status !== "starting")
    return `<div class="continue-window app" aria-hidden="true"><span class="continue-chrome"><i></i><i></i><i></i><span>${esc(web.repo)} · :${web.port}</span></span><iframe src="${href("preview", { agent: agent.id, service: web.id })}" title="" tabindex="-1" loading="lazy"></iframe></div>`;
  const term = agent.terminals.find((t) => t.id === "agent") || agent.terminals[0];
  return `<div class="continue-window terminal" aria-hidden="true"><span class="continue-chrome"><i></i><i></i><i></i><span>${esc(term.name)} · ${esc(term.repo)}</span></span><pre><code>${term.lines.slice(-4).map(terminalLine).join("\n")}<span class="continue-caret"></span></code></pre></div>`;
}
function continueCard(agent) {
  const waiting = agent.status === "waiting" || openQuestion(agent) >= 0;
  const status = waiting ? "waiting" : agent.status;
  return `<a class="continue-card spotlight" href="${agentHref(agent)}" aria-label="Open ${esc(agent.name)} workspace">${continueWindow(agent)}<div class="continue-copy"><span class="state"><span class="dot ${esc(status)}"></span>${esc(waiting ? "Needs your answer" : statusLabel[agent.status])}</span><strong>${esc(agent.name)}</strong><p>${esc(state.projects.find((p) => p.id === agent.project).name)} · ${esc(agent.progress)}</p></div></a>`;
}
function renderProjects() {
  const recent = ownAgents()
    .filter((a) => a.status !== "stopped")
    .slice(0, 3);
  const sections = {
    ask: () => (typeof askLauncher === "function" ? askLauncher() : ""),
    needs: needsYouSection,
    today: () => (typeof todaySection === "function" ? todaySection() : ""),
    resume: () => (recent.length ? `<div class="section-heading"><h2>Pick up where you left off</h2><a href="agents.html">All my agents →</a></div><section class="continue-grid" aria-label="Resume your work">${recent.map(continueCard).join("")}</section>` : ""),
  };
  const order = typeof cuHomeSections === "function" ? cuHomeSections() : Object.keys(sections);
  return `<div class="page launcher"><div class="page-heading"><div><p class="launcher-greeting">${esc(greeting())}</p><h1>Projects</h1>${launcherSummary()}</div><button class="button primary" data-action="new-project">${ico("plus", 14)}New project</button></div>${order.map((id) => sections[id]?.() || "").join("")}<div class="section-heading"><h2>Your projects</h2>${typeof todayPins === "function" && todayPins().length < 2 ? '<span class="meta">Pin the ones you’re working on today</span>' : ""}</div><section class="project-list" aria-label="Your projects">${projects()
    .map((p) => {
      const own = ownAgents(p.id);
      const repos = projectRepos(p.id).length;
      return `<div class="project-row-wrap" data-flip="row-${esc(p.id)}"><a class="project-row spotlight" href="${href("project", { project: p.id })}"><div class="project-identity">${glyph(p)}<div><h2>${esc(p.name)}</h2><p>${esc(p.description)}</p></div></div><span class="project-meta">${repos} ${repos === 1 ? "repository" : "repositories"}<br><span class="project-members">${p.members.map(avatar).join("")}${p.members.length === 1 ? "Just you" : `${p.members.length} members`}</span></span><div>${projectAgentsSummary(own)}</div>${ico("arrowR", 16)}</a>${typeof todayPinButton === "function" ? todayPinButton(p) : ""}</div>`;
    })
    .join("")}</section></div>`;
}
function boardTasks(project) {
  return state.tasks.filter(
    (t) =>
      t.project === project.id &&
      (ui.filter !== "mine" || t.assignee === state.viewer) &&
      `${t.title} ${t.id} ${t.repos.join(" ")}`
        .toLowerCase()
        .includes(ui.search.toLowerCase()),
  );
}
function repoLabel(task, repoId) {
  const prefix = task.project + "-";
  const short = repoId.startsWith(prefix) ? repoId.slice(prefix.length) : repoId;
  return `<span class="repo-label" title="${esc(repoId)}">${esc(short)}</span>`;
}
function taskReviews(taskId) {
  return state.sharedChanges.filter(
    (s) => s.task === taskId && s.status === "review",
  );
}
function taskCard(task) {
  const own = ownAgents().find((a) => a.task === task.id);
  const reviews = taskReviews(task.id);
  const merged = state.sharedChanges.some(
    (s) => s.task === task.id && s.status === "merged",
  );
  const files = reviews.reduce((n, s) => n + s.changes.length, 0);
  const review = reviews.length
    ? `<div class="task-card-review">${ico("branch", 11)}<span>${reviews.every((s) => s.author === state.viewer) ? "Your snapshot · awaiting review" : `Review · ${files} ${files === 1 ? "file" : "files"} from ${[...new Set(reviews.map((s) => MVP_USERS[s.author]?.name))].join(", ")}`}</span></div>`
    : "";
  const footer = own
    ? taskAgentLine(own)
    : task.status === "done"
      ? `<span>${merged ? "Merged into main" : "Completed"}</span>`
      : "<span></span>";
  return `<article class="task-card spotlight" draggable="true" data-task="${task.id}" data-flip="card-${esc(task.id)}" aria-label="${esc(task.id + " " + task.title)}"><div class="task-card-id"><span class="mono">${task.id}</span>${task.priority === "high" ? `<span class="task-priority">${ico("flag", 11)}High</span>` : ""}</div><h2><button data-action="task" data-id="${task.id}">${esc(task.title)}</button></h2><div class="task-card-repos">${task.repos.map((r) => repoLabel(task, r)).join("")}</div>${review}<div class="task-card-footer">${footer}${avatar(task.assignee)}</div></article>`;
}
function taskAgentLine(agent) {
  const waiting = agent.status === "waiting" || openQuestion(agent) >= 0;
  const limit = agent.status === "paused" && agent.pauseReason === "limit";
  const failed = agent.product?.phase === "failed";
  const changes = changedFiles(agent).length;
  const status = waiting ? "waiting" : limit || failed ? "failed" : agent.status;
  const label = waiting
    ? "Needs your answer"
    : limit
      ? "Limit reached"
      : failed
        ? "A check needs a fix"
        : `${statusLabel[agent.status] || "Working"}${changes ? ` · ${changes} ${changes === 1 ? "change" : "changes"}` : ""}`;
  return `<a class="task-card-agent ${waiting ? "waiting" : ""}" href="${agentHref(agent)}" aria-label="Your workspace: ${esc(label)}" title="Your private workspace · ${esc(agent.name)}"><span class="dot ${esc(status)}"></span><span class="${status === "running" ? "shimmer" : ""}">${esc(label)}</span></a>`;
}
function renderBoard(project) {
  const tasks = boardTasks(project);
  const repos = projectRepos(project.id);
  return `${projectHeader(project, "project")}<div class="project-body">${
    repos.length
      ? ""
      : `<div class="page-hint">${ico("git", 14)}<span>This project has no repositories yet. Add one so tasks and agents have code to work on.</span><a class="button small" href="${href("repositories", { project: project.id })}">Repositories</a></div>`
  }<div class="board-toolbar"><div class="filter-bar"><button class="filter-chip" data-action="filter" data-filter="all" aria-pressed="${ui.filter === "all"}">All tasks</button><button class="filter-chip" data-action="filter" data-filter="mine" aria-pressed="${ui.filter === "mine"}">Assigned to me</button><span class="meta filter-count">${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}</span></div><label class="search">${ico("search", 14)}<input type="search" id="board-search" placeholder="Find a task…" aria-label="Find a task" value="${esc(ui.search)}"><kbd aria-hidden="true">/</kbd></label></div><section class="kanban" aria-label="Project Kanban board" tabindex="0">${columns
    .map(
      (col) =>
        `<section class="kanban-column" data-status="${col.id}" aria-label="${col.name}"><div class="column-head"><span class="dot"></span>${col.name}<span class="column-count">${tasks.filter((t) => t.status === col.id).length}</span></div>${tasks
          .filter((t) => t.status === col.id)
          .map(taskCard)
          .join(
            "",
          )}${!tasks.some((t) => t.status === col.id) ? `<div class="board-empty">${ui.search || ui.filter !== "all" ? "No matching tasks" : "Nothing here yet"}</div>` : ""}<button class="add-task" data-action="new-task" data-status="${col.id}" aria-label="Add task to ${col.name}">${ico("plus", 13)}Add task</button></section>`,
    )
    .join(
      "",
    )}</section><p class="board-footer">${ico("users", 13)}Tasks and repositories are shared with project members. Agent workspaces stay private to their developer.</p></div>`;
}
function syncBoardUrl() {
  const next = new URLSearchParams(location.search);
  for (const [key, value] of [
    ["filter", ui.filter === "mine" ? "mine" : ""],
    ["q", ui.search.trim()],
  ])
    value ? next.set(key, value) : next.delete(key);
  history.replaceState(history.state, "", `${location.pathname}?${next}`);
}
function syncLabel(repo) {
  return (
    {
      none: "GitHub not connected",
      synced: "Up to date",
      ahead: `${repo.ahead} commits to sync`,
      syncing: "Syncing…",
      conflict: "Remote has changes",
    }[repo.sync] || "Not connected"
  );
}
function syncState(repo) {
  return (
    {
      none: "",
      synced: "running",
      ahead: "waiting",
      syncing: "starting",
      conflict: "conflict",
    }[repo.sync] || ""
  );
}
function renderRepositories(project) {
  const repos = projectRepos(project.id);
  if (!repos.length)
    return `${projectHeader(project, "repositories")}<div class="project-body"><section class="empty-block" aria-label="No repositories">${ico("git", 24)}<h2>No repositories yet</h2><p>Create a repository hosted in Veltic, or import one from GitHub. Tasks and agents in ${esc(project.name)} work against these repositories.</p><button class="button primary" data-action="new-repo" data-project="${project.id}">${ico("plus", 14)}Add your first repository</button></section></div>`;
  return `${projectHeader(project, "repositories")}<div class="project-body"><div class="repo-list">${repos
    .map(
      (r) =>
        `<article class="repo-row spotlight"><div><h2>${ico("git", 16)}<a href="${href("repository", { repo: r.id })}">${esc(r.name)}</a></h2><p>${esc(r.description)} · ${esc(r.stack)}</p></div><div class="repo-sync"><span class="origin-label">${ico("checkCircle", 13)}<span>Hosted in Veltic</span><span class="mono">${esc(r.branch)} ${esc(r.sha)}</span></span><p>${r.github ? `<span class="mono">${esc(r.github)}</span>` : ""}${statePill(syncState(r), syncLabel(r))}</p></div><div class="actions"><button class="button ghost" data-action="sync-settings" data-repo="${r.id}">${ico("git", 13)}${r.github ? "GitHub sync" : "Connect GitHub"}</button><a class="button" href="${href("repository", { repo: r.id })}">Open files ${ico("arrowR", 13)}</a></div></article>`,
    )
    .join(
      "",
    )}</div><p class="repo-note">Veltic keeps the project’s Git repositories. GitHub sync is optional and applies per repository to the published main branch only.</p></div>`;
}
function renderAgents(project) {
  const agents = ownAgents(project?.id);
  const top = project
    ? projectHeader(project, "agents")
    : `<div class="page-heading"><div><h1>My agents</h1><p>${ico("lock", 12)} Your private workspaces across projects. Only ${esc(user().name)} can see them.</p></div><button class="button primary" data-action="new-agent">${ico("plus", 14)}Start agent</button></div>`;
  return `${project ? "" : '<div class="page">'}${top}<div class="${project ? "project-body" : ""}"><section class="agent-list" aria-label="Your private agents">${
    agents
      .map((a) => {
        const task = state.tasks.find((t) => t.id === a.task);
        const question = openQuestion(a) >= 0 ? a.events[openQuestion(a)] : null;
        const limit = a.status === "paused" && a.pauseReason === "limit";
        return `<a class="agent-row spotlight ${esc(a.status)}" href="${agentHref(a)}"><div class="agent-row-title">${ico("terminal", 17)}<div><h2>${esc(a.name)}</h2><p>${esc(a.model)}${task ? ` · <span class="mono">${esc(task.id)}</span>` : ""}${project ? "" : ` · ${esc(state.projects.find((p) => p.id === a.project)?.name || "")}`}</p></div></div><div>${statePill(limit ? "waiting" : a.status, limit ? "Limit reached" : statusLabel[a.status])}<p class="${question ? "agent-question" : ""}">${esc(question ? question.text : a.progress)}</p></div><div><p class="agent-repos">${a.repos.map(esc).join(" + ")}</p><p>${a.collaborators.length ? `${a.collaborators.length} connected · ` : ""}${esc(a.updated)} · ${money(usageOf(a).total)} used</p></div>${ico("arrowR", 15)}</a>`;
      })
      .join("") ||
    `<div class="empty-block"><h2>No agents yet</h2><p>Start an agent with a task or a short prompt, choose its model and repositories, and Veltic prepares a private workspace on your selected target with its own worktrees, terminals and preview.</p></div>`
  }</section><p class="agent-privacy">Shared tasks never expose another developer’s prompts, terminals or private changes.</p></div>${project ? "" : "</div>"}`;
}
function renderAgent(agent) {
  const layout = workspaceLayout(agent);
  if (ui.inspectionFor !== agent.id) {
    ui.inspectionFor = agent.id;
    if (ui.inspection === "preview" && !frontendTerm(agent) && !agent.mobileTargets?.length)
      ui.inspection = changedFiles(agent).length ? "changes" : "files";
  }
  const selectedRepo = agent.repos.includes(ui.repo) ? ui.repo : agent.repos[0];
  ui.repo = selectedRepo;
  if (!ui.terminal || !agent.terminals.some((t) => t.id === ui.terminal))
    ui.terminal =
      agent.terminals.find((t) => isFrontend(t))?.id || agent.terminals[0].id;
  trackSeen(agent);
  const task = state.tasks.find((t) => t.id === agent.task);
  const limitPause = agent.status === "paused" && agent.pauseReason === "limit";
  const question = openQuestion(agent) >= 0;
  const statusLine =
    agent.status === "stopped"
      ? "Stopped · files and app data retained, no compute running"
      : limitPause
        ? "Paused · spending limit reached, app processes keep running"
        : agent.status === "paused"
          ? "Paused · app processes keep running"
          : agent.progress;
  return `<section class="workspace"><header class="workspace-top"><div class="workspace-title"><h1>${esc(agent.name)}</h1><p>${statePill(limitPause ? "waiting" : agent.status, limitPause ? "Limit reached" : statusLabel[agent.status])}<span class="sep workspace-model">·</span><span class="workspace-model">${esc(agent.model)}</span>${task ? `<span class="sep">·</span><button class="task-chip" data-action="task" data-id="${task.id}" title="Open ${esc(task.id)}"><span class="mono">${esc(task.id)}</span><span>${esc(task.title)}</span></button>` : ""}</p></div><div class="actions">${usageMeter(agent)}${lifecycleButton(agent)}<button class="button share-changes-button" data-action="share-changes" data-id="${agent.id}">${ico("branch", 13)}Share changes</button>${frontendTerm(agent) ? `<button class="button ${agent.status === "stopped" ? "" : "primary"}" data-action="share-preview" aria-label="Share app">${ico("external", 13)}<span>Share app</span></button>` : ""}<button class="icon-button" data-action="workspace-menu" aria-label="Workspace options" title="Usage, stop, discard or delete">${ico("more", 15)}</button></div></header>
    <nav class="mobile-work-tabs" role="tablist" aria-label="Workspace panels">${[
      ["activity", "Chat"],
      ["preview", "Preview"],
      ["files", "Files"],
      ["changes", "Changes"],
      ["terminal", "Terminals"],
    ]
      .map(
        ([id, label]) =>
          `<button role="tab" data-action="mobile-panel" data-panel="${id}" aria-selected="${ui.mobilePanel === id}">${label}${ui.mobilePanel === id ? tabIndicator("mobile-tab") : ""}</button>`,
      )
      .join("")}</nav>
    <div class="workspace-grid ${layout.collapsed ? "progress-collapsed" : ""}" style="${layoutStyle(layout)}" data-mobile-panel="${ui.mobilePanel}" id="workspace-grid"><aside class="activity-pane conversation-pane" aria-label="Agent conversation"><header class="conversation-heading"><div><h2>${esc(agent.name)}</h2><p>${esc(agent.model)}</p></div><span class="conversation-private" title="Private conversation" aria-label="Private conversation">${ico("lock", 13)}</span></header><div class="conversation-status ${limitPause ? "limit" : ""}" role="status" aria-label="Current work"><span class="dot ${limitPause ? "failed" : esc(agent.status)}"></span><span title="${esc(statusLine)}" class="${["running", "starting"].includes(agent.status) ? "shimmer" : ""}">${esc(statusLine)}</span></div>${cooperation(agent)}<div class="activity-feed conversation-feed" id="activity-feed" role="log" aria-label="${esc(agent.name)} conversation">${conversation(agent)}</div><form class="composer ${question ? "answering" : ""}" id="message-form"><textarea aria-label="Message ${esc(agent.name)}" id="agent-message" name="message" placeholder="${question ? `Answer ${esc(agent.name)}…` : `Message ${esc(agent.name)}…`}" required></textarea><div class="composer-footer"><span>${agent.status === "stopped" ? "Queued until the workspace starts" : agent.status === "paused" ? "Queued until you resume" : `Only to ${esc(agent.name)}`}</span><span class="composer-hint" aria-hidden="true"><kbd>Enter</kbd> to send</span><button class="send-button" aria-label="Send message">${ico("arrowR", 14)}</button></div></form></aside>${paneDivider("progress", layout.progressWidth)}
    <div class="workbench ${ui.expanded ? "terminal-expanded" : ""}" id="workbench"><section class="inspection"><div class="inspection-bar"><div class="inspection-tabs" role="tablist" aria-label="Inspect workspace">${[
      ["preview", "Preview", "globe"],
      ["files", "Files", "file"],
      ["changes", "Changes", "branch"],
    ]
      .map(
        ([id, label, ic]) =>
          `<button role="tab" data-action="inspect" data-panel="${id}" aria-selected="${ui.inspection === id}">${ui.inspection === id ? tabIndicator("inspect-tab") : ""}${ico(ic, 13)}${label}${id === "changes" ? `<span class="change-count">${changedFiles(agent).length}</span>` : ""}</button>`,
      )
      .join(
        "",
      )}</div><div class="layout-tools"><button class="icon-button" data-action="toggle-progress" aria-label="${layout.collapsed ? "Show conversation" : "Hide conversation"}" title="${layout.collapsed ? "Show conversation" : "Hide conversation"}" aria-expanded="${!layout.collapsed}">${ico("sidebar", 14)}</button><button class="icon-button" data-action="reset-layout" aria-label="Reset workspace layout" title="Reset workspace layout">${ico("refresh", 13)}</button></div></div><div class="inspection-body" id="inspection-body">${inspection(agent)}</div></section>${paneDivider("terminal", layout.terminalHeight)}<section class="terminal-pane" aria-label="Workspace terminals" id="terminal-pane">${terminals(agent)}</section></div></div><footer class="workspace-footer" aria-label="Workspace status"><span>${ico("branch", 11)} ${esc(agent.branch)}</span>${agent.mobileTargets?.length ? "<span>Native runtime not connected</span>" : ""}<span>Files and app data retained</span></footer></section>`;
}
function changedFiles(agent) {
  return agent.repos.flatMap((repo) =>
    Object.entries(agent.files[repo] || {})
      .filter(
        ([file, content]) =>
          state.repositories.find((r) => r.id === repo)?.files[file] !==
          content,
      )
      .map(([file, content]) => ({
        repo,
        file,
        content,
        base: state.repositories.find((r) => r.id === repo)?.files[file] || "",
      })),
  );
}
function isFrontend(term) {
  return term.service === "web" || term.port === 3000;
}
function frontendTerm(agent) {
  return (
    agent.terminals.find((t) => isFrontend(t) && t.id === ui.previewService) ||
    agent.terminals.find(isFrontend)
  );
}
function inspection(agent) {
  if (
    ui.inspection === "preview" &&
    agent.mobileTargets?.length &&
    ui.nativeTarget !== "web"
  )
    return nativePreview(agent);
  if (ui.inspection === "preview" && typeof setupPanel === "function") {
    const panel = setupPanel(agent);
    if (panel) return panel;
  }
  if (ui.inspection === "files") return fileViewer(agent);
  if (ui.inspection === "changes") {
    const changes = changedFiles(agent);
    if (!changes.length)
      return `<div class="preview-empty">${ico("checkCircle", 26)}<h2>No unshared changes</h2><p>Your working files match project main.${agent.changesShared ? " Snapshots you shared earlier stay on their tasks." : ""}</p></div>`;
    const change =
      changes.find((c) => `${c.repo}:${c.file}` === ui.file) || changes[0];
    const totals = changes.reduce(
      (acc, c) => {
        const s = diffStats(c.base, c.content);
        return { added: acc.added + s.added, removed: acc.removed + s.removed };
      },
      { added: 0, removed: 0 },
    );
    return `<div class="changes-summary"><strong>${changes.length} changed ${changes.length === 1 ? "file" : "files"}</strong><span class="diff-stats"><span class="added">+${totals.added}</span><span class="removed">−${totals.removed}</span></span><span class="muted">Private until you share for review</span><button class="button small" data-action="share-changes" data-id="${agent.id}">${ico("branch", 12)}Share…</button></div><div class="files-layout"><nav class="file-tree" aria-label="Changed files">${changes
      .map((c) => {
        const bits = c.file.split("/");
        const name = bits.pop();
        return `<button class="file-button change-button ${c === change ? "active" : ""}" data-action="change-file" data-file="${esc(c.repo + ":" + c.file)}" aria-label="${esc(c.repo + " / " + c.file)}"><span class="modified ${c.base ? "" : "added"}" aria-hidden="true">${c.base ? "M" : "A"}</span><span class="change-path"><strong>${esc(name)}</strong><small>${esc(c.repo)}${bits.length ? " / " + esc(bits.join("/")) : ""}</small></span></button>`;
      })
      .join("")}</nav><div class="code-pane"><div class="code-heading"><span>${esc(change.repo + " / " + change.file)}</span><span>${statsLabel(change.base, change.content)} · ${change.base ? "against project main" : "new file"}</span></div>${renderDiff(change.base, change.content, "Change diff")}</div></div>`;
  }
  const web = frontendTerm(agent);
  if (!web)
    return `<div class="preview-empty">${ico("terminal", 28)}<h2>No frontend in this workspace</h2><p>${agent.repos.map(esc).join(", ")} runs without a web frontend. Use Files and Terminals to inspect its work.</p><button class="button" data-action="inspect" data-panel="files">Open files</button></div>`;
  if (agent.status === "stopped")
    return `<div class="preview-empty">${ico("stop", 26)}<h2>Workspace stopped</h2><p>No compute is running. Files, working changes and app data are retained. Start the workspace to bring the app back.</p><button class="button" data-action="start-workspace" data-id="${agent.id}">${ico("play", 13)}Start workspace</button></div>`;
  const available = web.status === "running" && agent.status !== "starting";
  const device = ui.previewDevice === "phone" ? "phone" : "desktop";
  return `${agent.mobileTargets?.length ? nativeToolbar(agent) : ""}<div class="preview-toolbar"><div class="preview-address">${ico("lock", 11)}<span>${esc(web.repo)} · :${web.port}</span></div>${
    agent.terminals.filter(isFrontend).length > 1
      ? `<select id="preview-service" aria-label="Preview service">${agent.terminals
          .filter(isFrontend)
          .map(
            (t) =>
              `<option value="${t.id}" ${t.id === web.id ? "selected" : ""}>${esc(t.repo)} :${t.port}</option>`,
          )
          .join("")}</select>`
      : ""
  }<div class="device-toggle" role="group" aria-label="Preview width"><button class="icon-button" data-action="preview-device" data-device="desktop" aria-pressed="${device === "desktop"}" aria-label="Desktop width" title="Desktop width">${ico("monitor", 13)}</button><button class="icon-button" data-action="preview-device" data-device="phone" aria-pressed="${device === "phone"}" aria-label="Phone width" title="Phone width">${ico("phone", 13)}</button></div><button class="icon-button" data-action="refresh-preview" aria-label="Refresh preview">${ico("refresh", 13)}</button><a class="icon-button" href="${href("preview", { agent: agent.id, service: web.id })}" target="_blank" rel="noopener" aria-label="Open preview in new tab">${ico("external", 13)}</a></div>${available ? `<div class="preview-stage ${device}"><iframe class="preview-frame" title="${esc(web.repo)} live preview" src="${href("preview", { agent: agent.id, service: web.id })}"></iframe></div>` : agent.status === "starting" ? `<div class="preview-empty"><h2>Starting your preview</h2><p>It appears here as soon as the frontend is ready.</p>${bootSteps(agent)}</div>` : `<div class="preview-empty">${ico("play", 26)}<h2>Web process is stopped</h2><p>The frontend process was stopped. The API and agent keep their own state in Terminals.</p><button class="button" data-action="start-web" data-id="${agent.id}">Start frontend</button></div>`}`;
}
function bootSteps(agent) {
  const op = state.operations.find((o) => o.kind === "start" && o.id === agent.id);
  const restoring = agent.events.some((e) => e.kind === "system" && /Workspace stopped/.test(e.text));
  const services = agent.terminals.filter((t) => t.port && !t.nativeTarget).map((t) => `${t.name} :${t.port}`).join(" and ") || "app services";
  const steps = [
    restoring ? "Reattach retained files and app data" : "Create your private workspace",
    restoring ? "Restore compute" : "Check out isolated worktrees",
    `Start ${services}`,
    "Wait for the frontend to respond",
  ];
  const progress = op ? Math.min(0.999, Math.max(0, 1 - (op.due - Date.now()) / 1800)) : 0;
  const current = Math.min(steps.length - 1, Math.floor(progress * steps.length));
  return `<ol class="boot-steps" id="boot-steps" aria-label="Workspace start progress">${steps
    .map((step, i) => `<li class="${i < current ? "done" : i === current ? "active" : "pending"}">${i < current ? ico("check", 12) : i === current ? '<span class="boot-spinner" aria-hidden="true"></span>' : ""}<span>${esc(step)}</span></li>`)
    .join("")}</ol>`;
}
function fileViewer(agentOrRepo, isRepo = false) {
  const choices = isRepo ? [agentOrRepo.id] : agentOrRepo.repos;
  const selected = choices.includes(ui.repo) ? ui.repo : choices[0];
  ui.repo = selected;
  const files = isRepo ? agentOrRepo.files : agentOrRepo.files[selected] || {};
  const file = Object.hasOwn(files, ui.file)
    ? ui.file
    : Object.keys(files).find((p) => p.endsWith("login.tsx")) ||
      Object.keys(files)[0];
  ui.file = file;
  if (!file)
    return '<div class="empty"><h2>No files yet</h2><p>Start an agent to add the first files to this repository.</p></div>';
  return `<div class="files-layout"><nav class="file-tree" aria-label="Repository files"><label><span class="sr-only">Selected repository</span><select id="file-repo" ${isRepo ? "disabled" : ""}>${choices.map((r) => `<option value="${esc(r)}" ${r === selected ? "selected" : ""}>${esc(r)}</option>`).join("")}</select></label>${tree(files, file, isRepo ? null : selected)}</nav><section class="code-pane" aria-label="File viewer"><div class="code-heading"><span>${esc(file)}</span><span class="meta">${isRepo ? "Project main · read only" : "Your workspace · read only"}</span></div><pre class="code-lines" tabindex="0" aria-label="File contents">${files[
    file
  ]
    .split("\n")
    .map(
      (line, i) =>
        `<span class="code-line"><span class="line-number" aria-hidden="true">${i + 1}</span><span class="line-text">${highlight(line)}</span></span>`,
    )
    .join("")}</pre></section></div>`;
}
function tree(files, selected, privateRepo) {
  const root = {};
  for (const file of Object.keys(files)) {
    const bits = file.split("/");
    let node = root;
    bits.forEach((bit, i) => {
      if (i === bits.length - 1) node[bit] = file;
      else node = node[bit] || (node[bit] = {});
    });
  }
  const branch = (node) =>
    Object.entries(node)
      .sort(
        ([a, x], [b, y]) =>
          (typeof x === "string") - (typeof y === "string") ||
          a.localeCompare(b),
      )
      .map(([name, value]) =>
        typeof value === "string"
          ? `<button class="file-button ${value === selected ? "active" : ""}" data-action="file" data-file="${esc(value)}" aria-label="Open ${esc(value)}">${ico("file", 12)}<span>${esc(name)}</span>${privateRepo && state.repositories.find((r) => r.id === privateRepo)?.files[value] !== files[value] ? '<span class="modified" aria-label="Modified">M</span>' : ""}</button>`
          : `<details open><summary>${ico("folder", 12)}${esc(name)}</summary>${branch(value)}</details>`,
      )
      .join("");
  return branch(root);
}
const SYNTAX =
  /(\/\/.*$|#.*$)|('(?:[^'\\]|\\.)*'?|"(?:[^"\\]|\\.)*"?|`(?:[^`\\]|\\.)*`?)|(<\/?[A-Za-z][\w.]*)|\b(import|from|export|default|function|const|let|var|return|async|await|if|else|type|interface|new|for|of|in|try|catch|throw|fn|pub|use|mod|struct|impl|match|mut)\b|\b(true|false|null|undefined|\d+(?:\.\d+)?)\b|([A-Za-z_$][\w$]*)(?=\()/g;
const SYNTAX_CLASS = ["comment", "string", "tag", "keyword", "literal", "call"];
function highlight(line) {
  let out = "";
  let last = 0;
  for (const match of line.matchAll(SYNTAX)) {
    const kind = SYNTAX_CLASS[match.slice(1).findIndex((group) => group !== undefined)];
    if (kind === "comment" && match[1].startsWith("#") && match.index && /\S/.test(line.slice(0, match.index))) continue;
    out += esc(line.slice(last, match.index)) + `<span class="syntax-${kind}">${esc(match[0])}</span>`;
    last = match.index + match[0].length;
  }
  return out + esc(line.slice(last));
}
function terminalLine(line) {
  const text = esc(line);
  if (/^\$ /.test(line)) return `<span class="t-prompt">$</span> <span class="t-command">${text.slice(2)}</span>`;
  if (line.includes("✓")) return `<span class="terminal-success">${text}</span>`;
  if (/^\? /.test(line)) return `<span class="t-question">${text}</span>`;
  if (/\b(error|failed|fail|stopped)\b/i.test(line)) return `<span class="t-error">${text}</span>`;
  return text
    .replace(/^(\d\d:\d\d:\d\d)/, '<span class="t-faint">$1</span>')
    .replace(/(https?:\/\/[^\s<]+)/g, '<span class="t-link">$1</span>')
    .replace(/\b(VITE|GET|POST|PUT|DELETE)\b/g, '<span class="t-accent">$1</span>')
    .replace(/(\[[\w:-]+\])/g, '<span class="t-faint">$1</span>');
}
function terminals(agent) {
  const term =
    agent.terminals.find((t) => t.id === ui.terminal) || agent.terminals[0];
  return `<div class="terminal-bar"><div class="terminal-tabs" role="tablist" aria-label="Open terminals">${agent.terminals.map((t) => `<button role="tab" data-action="terminal" data-terminal="${t.id}" aria-selected="${t.id === term.id}" aria-label="${esc(t.name)}${t.port ? " port " + t.port : ""}">${t.id === term.id ? tabIndicator("terminal-tab") : ""}<span class="dot ${t.status}"></span>${esc(t.name)}${t.port ? ` <span class="muted">:${t.port}</span>` : ""}</button>`).join("")}</div><div class="terminal-tools"><button class="icon-button" data-action="add-terminal" aria-label="New terminal">${ico("plus", 13)}</button><button class="icon-button" data-action="expand-terminal" aria-pressed="${Boolean(ui.expanded)}" aria-label="${ui.expanded ? "Restore layout" : "Expand terminal"}">${ico("chevronD", 13)}</button></div></div><div class="terminal-meta"><span>${esc(term.repo)}</span><span>·</span><span>${esc(term.command)}</span><span class="process-action">${term.nativeTarget ? `<span>Runner not connected</span>` : term.id !== "agent" ? `<button class="button ghost small" data-action="process" data-terminal="${term.id}" aria-label="${term.status === "running" ? "Stop" : "Start"} ${esc(term.name)} process">${ico(term.status === "running" ? "stop" : "play", 10)}${term.status === "running" ? "Stop" : "Start"}</button>` : "Agent output"}</span></div><pre class="terminal-output" role="log" aria-label="${esc(term.name)} terminal output">${term.lines.map(terminalLine).join("\n")}</pre><form class="terminal-input" id="terminal-form"><span>›</span><input id="terminal-command" aria-label="Terminal command" autocomplete="off" placeholder="Try pwd, status or help (demo)"></form>`;
}
function renderRepository(repo) {
  return `<header class="repository-header"><div><h1>${esc(repo.name)}</h1><p>${esc(repo.description)} · ${esc(repo.stack)}</p></div><div class="actions"><button class="button" data-action="sync-settings" data-repo="${repo.id}">${ico("git", 14)}${repo.github ? "GitHub sync" : "Connect GitHub"}</button><button class="button primary" data-action="new-agent" data-project="${repo.project}" data-repo="${repo.id}">${ico("plus", 14)}Start agent</button></div></header><div class="repository-toolbar"><span class="repository-branch">${ico("branch", 13)}<span class="mono">${esc(repo.branch)}</span><span class="mono muted">${esc(repo.sha)}</span><span class="muted">Shared project files</span></span><span class="origin-label">${ico("checkCircle", 13)}Hosted in Veltic</span></div><section class="repository-workbench">${fileViewer(repo, true)}</section><footer class="workspace-footer" aria-label="Workspace status"><span>${esc(syncLabel(repo))}</span><span>Private agent branches aren’t shown or synced</span></footer>`;
}

function openDialog(title, body, footer = "") {
  const swapping = dialog.open;
  if (!swapping) {
    dialogTrigger = document.activeElement;
    dialogOpenedAt = Date.now();
  }
  dialog.innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${esc(title)}</h2><button class="icon-button" data-action="close" aria-label="Close dialog">${ico("close", 16)}</button></div><div class="dialog-body">${body}</div>${footer ? `<div class="dialog-foot">${footer}</div>` : ""}`;
  if (!swapping) dialog.showModal();
  if (!swapping || !dialog.contains(document.activeElement)) {
    const first = dialog.querySelector("[autofocus]");
    if (first) first.focus({ preventScroll: true });
    else {
      dialog.tabIndex = -1;
      dialog.focus({ preventScroll: true });
    }
  }
  featureHook("dialog", title);
}
/* The spotlight follows the cursor on rows and cards; touch screens never show it. */
if (matchMedia("(hover: hover) and (pointer: fine)").matches)
  document.addEventListener(
    "pointermove",
    (e) => {
      const card = e.target.closest?.(".spotlight");
      if (!card) return;
      const r = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${Math.round(e.clientX - r.left)}px`);
      card.style.setProperty("--my", `${Math.round(e.clientY - r.top)}px`);
    },
    { passive: true },
  );
/* A click on the backdrop closes a dialog, unless it lands right after opening or the
   press began inside the dialog (for example selecting text into the margin). */
let dialogOpenedAt = 0;
let pressOnBackdrop = false;
function onBackdrop(e) {
  const box = dialog.getBoundingClientRect();
  return e.target === dialog && (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom);
}
dialog.addEventListener("pointerdown", (e) => {
  pressOnBackdrop = onBackdrop(e);
});
dialog.addEventListener("click", (e) => {
  if (pressOnBackdrop && onBackdrop(e) && Date.now() - dialogOpenedAt > 300) closeDialog();
  pressOnBackdrop = false;
});
function closeDialog() {
  dialog.close();
  dialogTrigger?.isConnected && dialogTrigger.focus();
}
function field(label, input) {
  const id = uid("field");
  return `<label class="field"><span id="${id}">${label}</span>${input.replace(/^<(input|select|textarea)\b/, `<$1 aria-labelledby="${id}"`)}</label>`;
}
function projectOptions(selected) {
  return projects()
    .map(
      (p) =>
        `<option value="${p.id}" ${p.id === selected ? "selected" : ""}>${esc(p.name)}</option>`,
    )
    .join("");
}
function repoOptions(projectId, selected = []) {
  return (
    projectRepos(projectId)
      .map(
        (r) =>
          `<label class="check-option"><input type="checkbox" name="repos" value="${r.id}" ${selected.includes(r.id) ? "checked" : ""}><span>${esc(r.name)}<small>${esc(r.stack)}</small></span></label>`,
      )
      .join("") || "<p>Add a repository to this project first.</p>"
  );
}
function taskDialog(id) {
  const task = state.tasks.find(
    (t) => t.id === id && canAccessProject(t.project),
  );
  if (!task) return;
  const agents = ownAgents(task.project).filter((a) => a.task === id);
  const shares = state.sharedChanges.filter(
    (s) => s.task === id && s.project === task.project,
  );
  openDialog(
    task.id,
    `<form id="task-form" data-id="${task.id}">${field("Task", `<input name="title" value="${esc(task.title)}" required maxlength="100" autofocus>`)}${field("Description", `<textarea name="description">${esc(task.description)}</textarea>`)}<div class="field-pair">${field("Status", `<select name="status">${columns.map((c) => `<option value="${c.id}" ${c.id === task.status ? "selected" : ""}>${c.name}</option>`).join("")}</select>`)}${field(
      "Assigned to",
      `<select name="assignee">${state.projects
        .find((p) => p.id === task.project)
        .members.map(
          (m) =>
            `<option value="${m}" ${m === task.assignee ? "selected" : ""}>${esc(MVP_USERS[m].name)}</option>`,
        )
        .join("")}</select>`,
    )}</div><p class="meta">${task.repos.map(esc).join(" + ")}</p></form>${agents.length ? `<div class="notice">${ico("lock", 13)}<span>Your private workspace${agents.length > 1 ? "s" : ""}: ${agents.map((a) => `<a href="${agentHref(a)}">${esc(a.name)}</a>`).join(", ")}</span></div>` : ""}${shares.map(reviewSection).join("")}<p class="meta">Project members can edit this task and merge explicitly shared snapshots. Agent prompts, terminals and unshared changes stay private.</p>`,
    `${agents.length ? `<a class="button ghost" href="${agentHref(agents[0])}">${ico("terminal", 13)}Open your workspace</a>` : `<button class="button ghost" data-action="new-agent" data-project="${task.project}" data-task="${task.id}">Start my agent</button>`}<button class="button primary" type="submit" form="task-form">Save task</button>`,
  );
}
function shareIsStale(share) {
  return (
    share.status !== "merged" &&
    share.changes.some(
      (c) => state.repositories.find((r) => r.id === c.repo)?.sha !== c.baseSha,
    )
  );
}
function reviewSection(share) {
  const stale = shareIsStale(share);
  const author = MVP_USERS[share.author]?.name || share.author;
  const files = share.changes.length;
  const fileWord = files === 1 ? "file" : "files";
  const repos = [...new Set(share.changes.map((c) => c.repo))];
  const bases = repos
    .map(
      (id) =>
        `${id} @ ${share.changes.find((c) => c.repo === id)?.baseSha || "?"}`,
    )
    .join(", ");
  return `<section class="shared-change" aria-label="Snapshot from ${esc(author)}"><div class="shared-change-head"><div><h3>Snapshot from ${esc(author)}</h3><p class="meta">${files} ${fileWord} · based on <span class="mono">${esc(bases)}</span>${share.time ? " · " + esc(share.time) : ""}</p></div>${statePill(share.status === "merged" ? "done" : stale ? "failed" : "running", share.status === "merged" ? "Merged into main" : stale ? "Base moved" : "Ready to merge")}</div><p class="check-line ${share.checks?.failed ? "failed" : share.checks ? "" : "none"}">${ico(share.checks?.failed ? "xCircle" : share.checks ? "checkCircle" : "clock", 13)}${share.checks ? `${share.checks.passed} checks passed${share.checks.failed ? `, ${share.checks.failed} failed` : ""} at <span class="mono">${esc(share.checks.revision)}</span>` : "No checks recorded for this snapshot"}</p>${share.changes
    .map(
      (c) =>
        `<details class="review-file"><summary>${ico("file", 12)}<span>${esc(c.repo + " / " + c.file)}</span>${statsLabel(c.base, c.content)}</summary>${renderDiff(c.base, c.content, `${c.file} changes`)}</details>`,
    )
    .join(
      "",
    )}${stale ? `<div class="notice warn">${ico("alert", 13)}<span>Project main changed since this snapshot (${repos.map((id) => `${esc(id)} is now <span class="mono">${esc(state.repositories.find((r) => r.id === id)?.sha || "?")}</span>`).join(", ")}). Ask ${esc(author)} to update and share a new snapshot before merging.</span></div>` : ""}${share.status !== "merged" ? `<button class="button primary" data-action="merge" data-share="${share.id}" ${stale ? "disabled" : ""}>${ico("check", 13)}Merge ${files} ${fileWord} into main</button>` : ""}</section>`;
}
function newTask(projectId, status = "todo") {
  if (!canAccessProject(projectId)) return;
  openDialog(
    "New task",
    `<form id="new-task-form" data-project="${projectId}" data-status="${status}">${field("Task", '<input name="title" placeholder="What needs to happen?" required maxlength="100">')}${field("Description", '<textarea name="description" placeholder="A little context for you and your team"></textarea>')}<div class="field"><span>Repositories</span>${repoOptions(
      projectId,
      projectRepos(projectId).map((r) => r.id),
    )}</div><p class="meta">Shared with project members. Assigned to you.</p></form>`,
    `<button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="new-task-form">Create task</button>`,
  );
}
function newAgent(projectId, repoId, taskId) {
  projectId = projectId || projects()[0]?.id;
  if (!canAccessProject(projectId)) return;
  const task = state.tasks.find(
    (t) => t.id === taskId && t.project === projectId,
  );
  const selected = repoId
    ? [repoId]
    : task?.repos || projectRepos(projectId).map((r) => r.id);
  const project = projects().find((p) => p.id === projectId);
  /* The work on the left; how it runs, where, and what it costs on the right. The model,
     compute and cost sections are filled by providers.js and compute.js. */
  openDialog(
    "Start an agent",
    `<form id="new-agent-form" class="na-form" data-task="${task?.id || ""}"><div class="na-work">${currentProject() ? `<input type="hidden" name="project" value="${esc(projectId)}"><p class="agent-project-context">${glyph(project, "small")}<span>${esc(project.name)} · private workspace</span>${ico("lock", 12)}</p>` : field("Project", `<select name="project" id="agent-project">${projectOptions(projectId)}</select>`)}${field("Name", `<input name="name" value="${esc(task?.title || "")}" placeholder="e.g. Build the billing page" required maxlength="70">`)}${field("What should it work on?", `<textarea name="prompt" rows="7" placeholder="Describe the work. You can add detail later." required>${esc(task?.description || "")}</textarea>`)}<div class="field na-repos"><span>Repositories</span><div id="agent-repos">${repoOptions(projectId, selected)}</div></div>${field(
      "Connect one of your agents (optional)",
      `<select name="collaborator" id="agent-collaborator"><option value="">Work independently</option>${ownAgents(
        projectId,
      )
        .map(
          (a) =>
            `<option value="${a.id}">${esc(a.name)} · ${esc(a.model)}</option>`,
        )
        .join("")}</select>`,
    )}<p class="meta na-work-note">A connected agent receives the task context and the selected repository scope.</p></div><section class="na-run" aria-label="How it runs"><div class="na-model">${field("Model", `<select name="model">${["GPT-6 Astra", "GPT-6 Luna", "DeepSeek V4.1 Flash", "Claude Sonnet 5.5"].map((m) => `<option>${m}</option>`).join("")}</select>`)}</div><div class="na-where"></div><label class="na-limit"><span id="na-limit-label">Spending limit</span><select name="limit" aria-labelledby="na-limit-label">${LIMIT_OPTIONS.map((v) => `<option value="${v}" ${v === 10 ? "selected" : ""}>${money(v)}</option>`).join("")}</select></label><div class="na-cost" aria-live="polite"></div></section></form>`,
    `<span class="na-foot-note">${ico("lock", 12)}Only you can see this agent and its workspace</span><button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="new-agent-form">Start agent</button>`,
  );
}
function syncDialog(repoId) {
  const repo = state.repositories.find(
    (r) => r.id === repoId && canAccessProject(r.project),
  );
  if (!repo) return;
  openDialog(
    `${repo.name} · GitHub`,
    `<p>Veltic hosts this repository. GitHub sync applies only to its published main branch.</p><form id="github-form" data-repo="${repo.id}">${field("GitHub repository", `<input name="remote" value="${esc(repo.github || "")}" placeholder="owner/repository" pattern="[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+" required>`)}<p class="meta">${esc(syncLabel(repo))}. Private workspaces and unshared branches are excluded. Project members can manage this connection.</p>${repo.sync === "conflict" ? '<div class="notice">The remote has new commits. Reconcile them in a private workspace, then review the result. Sync never force pushes.</div>' : ""}</form>`,
    `${repo.github ? `<button class="button ghost" data-action="disconnect" data-repo="${repo.id}">Disconnect</button>` : ""}<button class="button primary" type="submit" form="github-form" ${repo.sync === "syncing" || repo.sync === "conflict" ? "disabled" : ""}>${repo.github ? "Sync main" : "Connect GitHub"}</button>`,
  );
}
function shareChanges(agent) {
  const changes = changedFiles(agent);
  openDialog(
    "Share changes for review",
    `<p>Publish a snapshot of these files to a shared project task. Your live workspace stays private.</p><form id="share-form" data-agent="${agent.id}">${field(
      "Project task",
      `<select name="task" required>${state.tasks
        .filter((t) => t.project === agent.project)
        .map(
          (t) =>
            `<option value="${t.id}" ${t.id === agent.task ? "selected" : ""}>${esc(t.id + " · " + t.title)}</option>`,
        )
        .join("")}</select>`,
    )}<div class="field"><span>Files to share</span>${changes.map((c, i) => `<label class="check-option"><input type="checkbox" name="changes" value="${i}" checked><span>${esc(c.file)}<small>${esc(c.repo)}</small></span></label>`).join("") || "<p>No working changes to share.</p>"}</div><p class="meta">Project members can review and merge only the selected files. Prompts, terminal output and credentials are never included.</p></form>`,
    `<button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="share-form" ${changes.length ? "" : "disabled"}>Share for review</button>`,
  );
}
function previewDialog(agent) {
  shareAppDialog(agent);
}

/* Terminals follow each repository's stack: web and API services get their own named
   process, native targets get a planned build terminal that never claims success. */
function agentTerminals(repos) {
  const terminals = [
    {
      id: "agent",
      name: "Agent",
      repo: repos[0],
      command: "agent run",
      status: "starting",
      lines: ["Allocating your private workspace…"],
    },
  ];
  const mobileTargets = [];
  for (const repoId of repos) {
    const r = state.repositories.find((r) => r.id === repoId);
    const nativeTarget = /Swift/.test(r.stack)
      ? "ios"
      : /Kotlin/.test(r.stack)
        ? "android"
        : null;
    if (nativeTarget) {
      if (!mobileTargets.includes(nativeTarget)) mobileTargets.push(nativeTarget);
      terminals.push({
        id: `${nativeTarget}-${repoId}`,
        name: nativeTarget === "ios" ? "iOS build" : "Android build",
        repo: repoId,
        nativeTarget,
        status: "stopped",
        command:
          nativeTarget === "ios"
            ? "xcodebuild (planned)"
            : "gradle assembleDebug (planned)",
        lines: [
          "Concept only. No native build executed.",
          "Connect a compatible native runner to build and stream this app.",
        ],
      });
    }
    const web = /React|Vite/.test(r.stack),
      api = /Fastify|Node/.test(r.stack);
    if (web || api) {
      const service = web ? "web" : "api";
      const offset = terminals.filter((t) => t.service === service).length;
      terminals.push({
        id: `${service}-${repoId}`,
        name: `${web ? "Web" : "API"}${offset ? " · " + r.name : ""}`,
        repo: repoId,
        service,
        port: (web ? 3000 : 4000) + offset,
        command: "pnpm dev",
        status: "starting",
        lines: ["Waiting for workspace…"],
      });
    }
  }
  return { terminals, mobileTargets };
}
/* Creates a private agent record in the starting state. Callers queue its start. */
function createAgent({ project, name, prompt, model, limit = 10, repos, task, collaborator, form = null, data = null }) {
  const id = uid("agent");
  const { terminals, mobileTargets } = agentTerminals(repos);
  const a = {
    id,
    project,
    owner: state.viewer,
    name,
    model,
    repos,
    task: task?.id || null,
    status: "starting",
    branch: `${state.viewer}/${id}`,
    collaborators: collaborator ? [collaborator.id] : [],
    progress: "Preparing private workspace",
    updated: "Just now",
    usage: { model: 0, compute: 0, limit },
    events: prompt ? [{ kind: "user", text: prompt, time: "Now" }] : [],
    files: Object.fromEntries(
      repos.map((id) => [
        id,
        clone(state.repositories.find((r) => r.id === id).files),
      ]),
    ),
    terminals,
    mobileTargets,
    shares: [],
    changesShared: false,
  };
  if (collaborator) {
    collaborator.collaborators.push(id);
    event(
      a,
      `Connected to ${collaborator.name}. Task context and repository scope shared. Full terminal history stays in its own workspace.`,
      "handoff",
    );
    a.events[a.events.length - 1].agent = collaborator.id;
  }
  if (task) {
    task.status = "doing";
    task.assignee = state.viewer;
  }
  state.agents.push(a);
  featureHook("agentCreated", a, form, data);
  return a;
}
function rerender() {
  const rects = flipRects();
  const draft = document.getElementById("agent-message")?.value;
  const scroll = document.getElementById("activity-feed")?.scrollTop;
  for (const detail of document.querySelectorAll("details[data-disclosure]")) {
    if (detail.open) ui.disclosures.add(detail.dataset.disclosure);
    else ui.disclosures.delete(detail.dataset.disclosure);
  }
  const focused = document.activeElement;
  const action = focused?.dataset.action;
  const disclosure = focused?.closest("details[data-disclosure]")?.dataset
    .disclosure;
  const focusSelector = [
    "action",
    "panel",
    "terminal",
    "file",
    "id",
    "handoff",
    "peer",
  ]
    .filter((key) => focused?.dataset[key])
    .map((key) => `[data-${key}="${CSS.escape(focused.dataset[key])}"]`)
    .join("");
  const field = focused?.id && focused.matches("input, textarea, select") ? focused : null;
  const caret = field ? [field.selectionStart, field.selectionEnd] : null;
  const frames = keepFrames();
  render();
  restoreFrames(frames);
  if (draft && document.getElementById("agent-message"))
    document.getElementById("agent-message").value = draft;
  const refocus = field && document.getElementById(field.id);
  if (refocus && !dialog.open) {
    refocus.focus({ preventScroll: true });
    try {
      refocus.setSelectionRange(...caret);
    } catch {}
  }
  playFlip(rects);
  if (scroll) document.getElementById("activity-feed")?.scrollTo(0, scroll);
  if (!dialog.open && action && focusSelector)
    document.querySelector(focusSelector)?.focus({ preventScroll: true });
  if (
    !dialog.open &&
    disclosure &&
    !document.querySelector(focusSelector || "[data-no-match]")
  )
    document
      .querySelector(
        `details[data-disclosure="${CSS.escape(disclosure)}"] > summary`,
      )
      ?.focus({ preventScroll: true });
}
/* Re-rendering rebuilds the page, which would reload every preview. moveBefore keeps a
   live iframe (and the app inside it) while its place in the page is rebuilt. */
function keepFrames() {
  if (!("moveBefore" in Element.prototype)) return [];
  let holder = document.getElementById("frame-holder");
  if (!holder) {
    holder = document.createElement("div");
    holder.id = "frame-holder";
    holder.hidden = true;
    document.body.append(holder);
  }
  return [...app.querySelectorAll("iframe[src]")].map((frame) => {
    holder.moveBefore(frame, null);
    return frame;
  });
}
function restoreFrames(frames) {
  for (const frame of frames) {
    const fresh = [...app.querySelectorAll("iframe[src]")].find((f) => !f.dataset.kept && f.getAttribute("src") === frame.getAttribute("src") && f.className === frame.className);
    if (fresh) {
      fresh.parentNode.moveBefore(frame, fresh);
      fresh.remove();
      frame.dataset.kept = "true";
    } else frame.remove();
  }
  for (const frame of frames) delete frame.dataset.kept;
}
function uid(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
function event(agent, text, kind = "agent", metadata = {}) {
  agent.events.push({ kind, text, time: "Now", ...metadata });
  agent.updated = "Just now";
}
function settleOperations() {
  featureHook("tick");
  const booting = currentAgent();
  const steps = document.getElementById("boot-steps");
  if (booting?.status === "starting" && steps) steps.outerHTML = bootSteps(booting);
  let changed = false;
  state.operations = state.operations.filter((op) => {
    if (op.due > Date.now()) return true;
    if (op.kind === "start") {
      const a = state.agents.find((x) => x.id === op.id);
      if (a && (a.status === "starting" || a.aiStartPending && a.status !== "stopped")) {
        if (typeof ifAgentReady === "function" && !ifAgentReady(a)) { op.due = Date.now() + 1000; return true; }
        const restored = a.events.some((e) => e.kind === "system" && /Workspace stopped/.test(e.text));
        const providerBlocked = typeof prAvailable === "function" && !prAvailable(a);
        a.status = providerBlocked || a.status === "paused" ? "paused" : "running";
        if (providerBlocked) a.pauseReason = prAccess(a).fallback ? "fallback" : "provider";
        delete a.aiStartPending;
        a.progress = providerBlocked ? "Workspace ready · AI access needs attention" : a.status === "paused" ? "Workspace ready · resume the agent when ready" : restored
          ? "Workspace restored. Waiting for your next message."
          : "Working on your request";
        a.terminals.forEach((t) => {
          if (t.nativeTarget) return;
          t.status = t.id === "agent" ? a.status : "running";
          t.lines.push(
            t.port ? `✓ Ready on port ${t.port}` : "✓ Workspace ready",
          );
        });
        const toast = document.getElementById("toast");
        if (a.id === currentAgent()?.id && !toast.hidden && /…$/.test(toast.textContent))
          notify(a.status === "paused" ? "Workspace ready. Resume the agent when you’re ready." : "Workspace ready. App services are running.");
        event(
          a,
          a.mobileTargets?.length
            ? "Workspace ready. Native previews are UI concepts; build runners are not connected."
            : restored
              ? "Workspace restored from retained files and app data. App services are running again in their own terminals."
              : "Workspace ready. Supported app services are running in their own terminals.",
          "system",
        );
        featureHook("agentReady", a);
      }
    }
    if (op.kind === "sync") {
      const r = state.repositories.find((x) => x.id === op.id);
      if (r?.sync === "syncing") {
        r.sync = "synced";
        r.ahead = 0;
      }
    }
    changed = true;
    return false;
  });
  if (changed) {
    save();
    rerender();
    if (dialog.open && dialog.querySelector("#github-form"))
      syncDialog(dialog.querySelector("#github-form").dataset.repo);
  }
}
document.addEventListener("click", (e) => {
  const drawer = document.querySelector(".sidebar.mobile-open");
  if (drawer && (e.target === document.body || e.target === document.documentElement)) {
    drawer.classList.remove("mobile-open");
    document.querySelector('[data-action="menu"]')?.setAttribute("aria-expanded", "false");
    return;
  }
  const card = e.target.closest(".task-card[data-task]");
  if (card && !e.target.closest("a, button, input, select, textarea, summary"))
    return taskDialog(card.dataset.task);
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const { action, id, project, repo, task, panel, terminal } = el.dataset;
  const agent = currentAgent();
  if (featureHook("action", el)) return;
  if (handleWorkspaceAction(el)) return;
  if (handleLifecycleAction(el)) return;
  if (action === "close") return closeDialog();
  if (action === "about-prototype") return aboutPrototype();
  if (action === "ai-mode") {
    aiSetPreference(el.dataset.mode);
    aboutLiveAi();
    return notify(el.dataset.mode === "scripted" ? "Scripted replies on. No AI calls are made." : "Live AI will be used when the local server is running.");
  }
  if (action === "switch-project") return projectSwitcher(el);
  if (action === "menu") {
    const sidebar = document.getElementById("sidebar");
    const opened = sidebar.classList.toggle("mobile-open");
    el.setAttribute("aria-expanded", String(opened));
    el.setAttribute(
      "aria-label",
      opened ? "Close navigation" : "Open navigation",
    );
    return;
  }
  if (action === "account")
    return openDialog(
      "Demo account",
      `<p>Switch developer to explore the shared project and private workspaces.</p><div class="field">${Object.values(
        MVP_USERS,
      )
        .map(
          (u) =>
            `<button class="check-option" data-action="switch-user" data-id="${u.id}">${avatar(u.id)}<span>${esc(u.name)}<small>${u.id === state.viewer ? "Current developer" : "View their private workspaces"}</small></span></button>`,
        )
        .join(
          "",
        )}</div><p class="meta">These are local demo identities, not authentication. Production privacy requires server authorization.</p>`,
    );
  if (action === "switch-user") {
    if (!MVP_USERS[id]) return;
    state.viewer = id;
    save();
    closeDialog();
    location.href = route === "companion" ? "companion.html" : "index.html";
    return;
  }
  if (action === "reset") {
    localStorage.removeItem(MVP_KEY);
    localStorage.removeItem(LAYOUT_KEY);
    location.href = "index.html";
    return;
  }
  if (action === "members") return membersDialog(project);
  if (action === "revoke-invite") {
    const p = projects().find((p) => p.id === project);
    if (!p) return;
    p.invites = (p.invites || []).filter((e) => e !== el.dataset.email);
    save();
    membersDialog(p.id);
    return notify("Invitation revoked.");
  }
  if (action === "new-project") {
    const menu = document.getElementById("project-menu");
    if (menu?.matches(":popover-open")) menu.hidePopover();
  }
  if (action === "new-project") return newProjectDialog();
  if (action === "new-repo") {
    const p = projects().find((p) => p.id === project);
    if (!p) return;
    return openDialog(
      "Add repository",
      `<form id="repo-form" data-project="${project}"><div class="segmented" role="radiogroup" aria-label="Repository source"><label><input type="radio" name="source" value="new" checked><span>${ico("plus", 13)}New repository</span></label><label><input type="radio" name="source" value="github"><span>${ico("git", 13)}Import from GitHub</span></label></div><div data-source="new">${field("Repository name", '<input name="name" required pattern="[a-zA-Z0-9_.-]+" maxlength="60" placeholder="my-app">')}</div><div data-source="github" hidden>${field("GitHub repository", '<input name="remote" pattern="[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+" maxlength="120" placeholder="owner/repository">')}<p class="meta field-note">Copies the default branch into Veltic-hosted Git and keeps the connection for optional sync. Only the published main branch is ever synced back.</p></div>${field("Project type", '<select name="stack"><option>React · TypeScript</option><option>Fastify · Postgres</option><option>Other</option></select>')}<p class="meta">Veltic hosts the repository either way.</p></form>`,
      '<button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="repo-form" id="repo-submit">Create repository</button>',
    );
  }
  if (action === "new-task")
    return newTask(
      project || currentProject()?.id,
      el.dataset.status || "todo",
    );
  if (action === "task") return taskDialog(id);
  if (action === "filter") {
    ui.filter = el.dataset.filter;
    syncBoardUrl();
    return rerender();
  }
  if (action === "new-agent")
    return newAgent(project || currentProject()?.id, repo, task);
  if (action === "sync-settings") return syncDialog(repo);
  if (action === "disconnect") {
    const r = state.repositories.find(
      (r) => r.id === repo && canAccessProject(r.project),
    );
    if (!r) return;
    const before = { github: clone(r.github), sync: r.sync };
    r.github = null;
    r.sync = "none";
    state.operations = state.operations.filter(
      (o) => !(o.kind === "sync" && o.id === repo),
    );
    save();
    closeDialog();
    rerender();
    return notify("GitHub disconnected. Veltic repository retained.", {
      undo: () => {
        const again = state.repositories.find((x) => x.id === repo);
        if (!again || again.github) return;
        Object.assign(again, before);
        save();
        rerender();
        notify("GitHub connection restored.");
      },
    });
  }
  if (action === "merge") {
    const share = state.sharedChanges.find(
      (s) =>
        s.id === el.dataset.share &&
        canAccessProject(s.project) &&
        s.status !== "merged",
    );
    if (!share) return;
    if (
      share.changes.some(
        (c) =>
          state.repositories.find((r) => r.id === c.repo)?.sha !== c.baseSha,
      )
    )
      return notify(
        "Project main changed. Ask the author to update and share a new snapshot before merging.",
      );
    const affected = new Set();
    for (const c of share.changes) {
      const r = state.repositories.find((r) => r.id === c.repo);
      r.files[c.file] = c.content;
      affected.add(r);
    }
    affected.forEach((r) => {
      r.sha = Math.random().toString(16).slice(2, 9);
      if (r.github) {
        r.ahead = (r.ahead || 0) + 1;
        r.sync = "ahead";
      }
    });
    share.status = "merged";
    state.tasks.find((t) => t.id === share.task).status = "done";
    save();
    rerender();
    taskDialog(share.task);
    return notify(
      "Selected changes merged into project main. Agent workspaces remain private.",
    );
  }
  if (action === "file" || action === "change-file") {
    ui.file = el.dataset.file;
    return rerender();
  }
  if (!agent) return;
  if (action === "inspect") {
    ui.inspection = panel;
    if (panel === "files" || panel === "changes") ui.mobilePanel = panel;
    return rerender();
  }
  if (action === "mobile-panel") {
    ui.mobilePanel = panel;
    if (["files", "preview", "changes"].includes(panel)) ui.inspection = panel;
    return rerender();
  }
  if (action === "terminal") {
    ui.terminal = terminal;
    return rerender();
  }
  if (action === "expand-terminal") {
    updateLayout({ expanded: !ui.expanded });
    return;
  }
  if (action === "pause") {
    if (agent.status === "stopped" || agent.status === "starting") return;
    if (agent.status === "paused") {
      const u = usageOf(agent);
      if (u.total >= u.limit) {
        usageDialog(agent);
        return notify("Raise the spending limit to resume this agent.");
      }
      agent.status = "running";
      agent.pauseReason = undefined;
    } else {
      agent.status = "paused";
      agent.pauseReason = "user";
    }
    agent.terminals.find((t) => t.id === "agent").status = agent.status;
    event(
      agent,
      agent.status === "paused"
        ? "Agent paused. App processes keep running."
        : "Agent resumed.",
      "system",
    );
    save();
    rerender();
    return notify(
      agent.status === "paused"
        ? "Agent paused. Web and API processes are still running."
        : "Agent resumed.",
    );
  }
  if (action === "process" || action === "start-web") {
    if (agent.status === "stopped")
      return notify("Start the workspace first. Its compute is stopped.");
    const t = agent.terminals.find((t) =>
      action === "start-web"
        ? t.id === frontendTerm(agent)?.id
        : t.id === terminal,
    );
    if (!t || t.id === "agent" || t.nativeTarget) return;
    t.status = t.status === "running" ? "stopped" : "running";
    t.lines.push(
      `$ ${t.status === "running" ? t.command : "stop"}`,
      t.status === "running"
        ? `✓ Ready${t.port ? " on port " + t.port : ""}`
        : "Process stopped",
    );
    save();
    rerender();
    return notify(`${t.name} process ${t.status}.`);
  }
  if (action === "add-terminal")
    return openDialog(
      "New terminal",
      `<form id="terminal-new-form">${field("Repository", `<select name="repo">${agent.repos.map((r) => `<option>${esc(r)}</option>`).join("")}</select>`)}${field("Terminal name", '<input name="name" placeholder="e.g. Database" required maxlength="24">')}<p class="meta">An additional shell inside your private workspace. No commands run outside this demo.</p></form>`,
      '<button class="button primary" type="submit" form="terminal-new-form">Open terminal</button>',
    );
  if (action === "refresh-preview") {
    const frame = document.querySelector(".preview-frame");
    if (frame) frame.src = frame.src;
    return notify("Preview refreshed.");
  }
  if (action === "share-changes") return shareChanges(agent);
  if (action === "share-preview") return previewDialog(agent);
  if (action === "revoke-preview") {
    const s = state.previewShares.find(
      (s) =>
        s.id === el.dataset.share &&
        s.owner === state.viewer &&
        s.agent === agent.id,
    );
    if (!s) return;
    s.active = false;
    save();
    previewDialog(agent);
    return notify("Preview link revoked.");
  }
});
document.addEventListener("change", (e) => {
  if (e.target.name === "source" && e.target.form?.id === "repo-form") {
    const github = e.target.value === "github";
    const form = e.target.form;
    form.querySelector('[data-source="new"]').hidden = github;
    form.querySelector('[data-source="github"]').hidden = !github;
    form.querySelector('[name="name"]').required = !github;
    form.querySelector('[name="remote"]').required = github;
    const submit = document.getElementById("repo-submit");
    if (submit)
      submit.textContent = github ? "Import repository" : "Create repository";
  }
  if (e.target.id === "preview-service") {
    ui.previewService = e.target.value;
    rerender();
  }
  if (e.target.id === "file-repo") {
    ui.repo = e.target.value;
    ui.file = null;
    rerender();
  }
  if (e.target.id === "agent-project") {
    document.getElementById("agent-repos").innerHTML = repoOptions(
      e.target.value,
      projectRepos(e.target.value).map((r) => r.id),
    );
    document.getElementById("agent-collaborator").innerHTML =
      '<option value="">Work independently</option>' +
      ownAgents(e.target.value)
        .map(
          (a) =>
            `<option value="${a.id}">${esc(a.name)} · ${esc(a.model)}</option>`,
        )
        .join("");
  }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "board-search") {
    const pos = e.target.selectionStart;
    ui.search = e.target.value;
    syncBoardUrl();
    render();
    const input = document.getElementById("board-search");
    input.focus();
    try {
      input.setSelectionRange(pos, pos);
    } catch {}
  }
});
document.addEventListener("submit", (e) => {
  const form = e.target;
  const data = new FormData(form);
  const value = (name) => String(data.get(name) || "").trim();
  e.preventDefault();
  if (featureHook("submit", form, data)) return;
  if (handleWorkspaceForm(form, data)) return;
  if (handleLifecycleForm(form, data)) return;
  if (form.id === "invite-form") {
    const p = projects().find((p) => p.id === form.dataset.project);
    const email = value("email").toLowerCase();
    if (!p || !email) return;
    if (
      p.members.some((m) => MVP_USERS[m]?.email === email) ||
      (p.invites || []).includes(email)
    )
      return notify("That person is already in this project.");
    (p.invites ||= []).push(email);
    save();
    membersDialog(p.id);
    return notify(`Invitation sent to ${email}.`);
  }
  if (form.id === "repo-form") {
    if (!canAccessProject(form.dataset.project)) return;
    const github = value("source") === "github";
    const remote = value("remote");
    const name = github ? remote.split("/").pop() : value("name");
    if (!name) return;
    if (projectRepos(form.dataset.project).some((r) => r.name === name))
      return notify(
        "A repository with that name already exists in this project.",
      );
    const r = {
      id: uid(name),
      name,
      project: form.dataset.project,
      stack: value("stack"),
      description: github ? "Imported from GitHub" : "Project repository",
      branch: "main",
      sha: github ? "b19e4c7" : "e71a300",
      github: github ? remote : null,
      sync: github ? "syncing" : "none",
      ahead: 0,
      files: {
        "README.md": github
          ? `# ${name}\n\nImported from ${remote}. Veltic hosts this copy; sync back to GitHub is optional.\n`
          : `# ${name}\n\nHosted in Veltic.\n`,
      },
    };
    state.repositories.push(r);
    featureHook("repoCreated", r, form, data);
    if (github)
      state.operations.push({ kind: "sync", id: r.id, due: Date.now() + 1600 });
    save();
    location.href = href("repository", { repo: r.id, setup: data.get("envTemplate") ? "1" : "" });
    return;
  }
  if (form.id === "new-task-form") {
    const p = projects().find((p) => p.id === form.dataset.project);
    if (!p) return;
    const task = {
      id: nextTaskId(p),
      project: p.id,
      title: value("title"),
      description: value("description"),
      repos: data
        .getAll("repos")
        .filter((id) => projectRepos(p.id).some((r) => r.id === id)),
      status: form.dataset.status,
      assignee: state.viewer,
      priority: "normal",
    };
    state.tasks.push(task);
    save();
    closeDialog();
    rerender();
    return notify("Task added to the shared board.");
  }
  if (form.id === "task-form") {
    const task = state.tasks.find(
      (t) => t.id === form.dataset.id && canAccessProject(t.project),
    );
    if (!task) return;
    task.title = value("title");
    task.description = value("description");
    task.status = value("status");
    task.assignee = value("assignee");
    save();
    closeDialog();
    rerender();
    return notify("Shared task updated.");
  }
  if (form.id === "new-agent-form") {
    const project = value("project");
    if (!canAccessProject(project)) return;
    const repos = data
      .getAll("repos")
      .filter((id) => projectRepos(project).some((r) => r.id === id));
    if (!repos.length) return notify("Choose at least one repository.");
    const a = createAgent({
      project,
      name: value("name"),
      prompt: value("prompt"),
      model: value("model"),
      limit: Number(value("limit")) || 10,
      repos,
      task: state.tasks.find((t) => t.id === form.dataset.task && t.project === project),
      collaborator: ownAgents(project).find((a) => a.id === value("collaborator")),
      form,
      data,
    });
    state.operations.push({ kind: "start", id: a.id, due: Date.now() + 1800 });
    save();
    location.href = agentHref(a);
    return;
  }
  if (form.id === "github-form") {
    const r = state.repositories.find(
      (r) => r.id === form.dataset.repo && canAccessProject(r.project),
    );
    if (!r || r.sync === "conflict" || r.sync === "syncing") return;
    r.github = value("remote");
    r.sync = "syncing";
    state.operations.push({ kind: "sync", id: r.id, due: Date.now() + 1400 });
    save();
    rerender();
    syncDialog(r.id);
    return notify("Syncing published main…");
  }
  const agent = currentAgent();
  if (!agent) return;
  if (form.id === "message-form") {
    const message =
      value("message") || document.getElementById("agent-message").value.trim();
    if (!message) return;
    const answered = resolveQuestion(agent, message);
    event(agent, message, "user");
    event(
      agent,
      agent.status === "stopped"
        ? "Your message is queued until the workspace starts."
        : agent.status === "paused"
          ? "Your message is queued until you resume this agent."
          : answered
            ? `Got it: ${message}. I’ll apply that and continue with the current step.`
            : `Noted. I’ll fold that into ${agent.progress ? "the current step: " + agent.progress.charAt(0).toLowerCase() + agent.progress.slice(1) : "the current step"}.`,
    );
    if (agent.status === "waiting") {
      agent.status = "running";
      agent.terminals.find((t) => t.id === "agent").status = "running";
      agent.progress = "Continuing after your answer";
    }
    if (["running", "waiting"].includes(agent.status)) meterSpend(agent, 0.04);
    document.getElementById("agent-message").value = "";
    save();
    rerender();
    document.getElementById("activity-feed")?.scrollTo(0, 1e6);
    document.getElementById("agent-message")?.focus();
    return;
  }
  if (form.id === "terminal-form") {
    const t =
      agent.terminals.find((t) => t.id === ui.terminal) || agent.terminals[0];
    const command = document.getElementById("terminal-command").value.trim();
    if (!command) return;
    if (command === "clear") t.lines = [];
    else {
      t.lines.push(`$ ${command}`);
      t.lines.push(
        command === "pwd"
          ? `/workspace/${t.repo}`
          : command === "status"
            ? `${t.name}: ${t.status}${t.port ? " · port " + t.port : ""}`
            : command === "help"
              ? "Demo commands: pwd, status, clear, help. No real shell is connected."
              : "This prototype does not execute commands. Try help.",
      );
    }
    save();
    rerender();
    document.getElementById("terminal-command").focus();
    document.querySelector(".terminal-output")?.scrollTo(0, 1e6);
    return;
  }
  if (form.id === "terminal-new-form") {
    const repo = value("repo");
    if (!agent.repos.includes(repo)) return;
    const id = uid("terminal");
    agent.terminals.push({
      id,
      name: value("name"),
      repo,
      command: "bash",
      status: "running",
      lines: [
        `Private shell · /workspace/${repo}`,
        "Type help for demo commands.",
      ],
    });
    ui.terminal = id;
    ui.mobilePanel = "terminal";
    save();
    closeDialog();
    rerender();
    return notify("Terminal opened in your workspace.");
  }
  if (form.id === "share-form") {
    const task = state.tasks.find(
      (t) => t.id === value("task") && t.project === agent.project,
    );
    if (!task) return notify("Choose a project task first.");
    const changes = changedFiles(agent);
    const selected = data
      .getAll("changes")
      .map((i) => changes[Number(i)])
      .filter(Boolean);
    if (!selected.length) return notify("Choose at least one file to share.");
    const lastCheck = [...agent.events]
      .reverse()
      .find((e) => e.kind === "check" && /(\d+) checks? passed/.test(e.text));
    state.sharedChanges.push({
      id: uid("review"),
      project: agent.project,
      task: task.id,
      author: state.viewer,
      status: "review",
      time: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      }),
      checks: lastCheck
        ? {
            passed: Number(lastCheck.text.match(/(\d+) checks? passed/)[1]),
            failed: 0,
            revision: agent.baseSha[selected[0].repo],
          }
        : null,
      changes: selected.map((c) => ({ ...c, baseSha: agent.baseSha[c.repo] })),
    });
    task.status = "review";
    agent.changesShared = true;
    event(
      agent,
      `Shared ${selected.length} file snapshots on ${task.id}. Your workspace remains private.`,
    );
    save();
    closeDialog();
    rerender();
    return notify(`Changes shared on ${task.id} for project review.`);
  }
});
let draggedTask = null;
function clearDragState() {
  document
    .querySelectorAll(".kanban-column.drag-over, .task-card.dragging")
    .forEach((el) => el.classList.remove("drag-over", "dragging"));
}
document.addEventListener("dragstart", (e) => {
  const card = e.target.closest?.(".task-card[data-task]");
  if (!card) return;
  draggedTask = card.dataset.task;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", draggedTask);
  requestAnimationFrame(() => card.classList.add("dragging"));
});
document.addEventListener("dragover", (e) => {
  const column = e.target.closest?.(".kanban-column");
  if (!column || !draggedTask) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  if (column.classList.contains("drag-over")) return;
  document
    .querySelectorAll(".kanban-column.drag-over")
    .forEach((el) => el.classList.remove("drag-over"));
  column.classList.add("drag-over");
});
document.addEventListener("dragleave", (e) => {
  const column = e.target.closest?.(".kanban-column");
  if (column && !column.contains(e.relatedTarget)) column.classList.remove("drag-over");
});
document.addEventListener("dragend", () => {
  clearDragState();
  draggedTask = null;
});
document.addEventListener("drop", (e) => {
  const column = e.target.closest?.(".kanban-column");
  clearDragState();
  if (!column) return;
  e.preventDefault();
  const task = state.tasks.find(
    (t) => t.id === draggedTask && canAccessProject(t.project),
  );
  draggedTask = null;
  if (!task || task.status === column.dataset.status) return;
  const previous = task.status;
  task.status = column.dataset.status;
  save();
  rerender();
  notify(`${task.id} moved to ${columns.find((c) => c.id === task.status).name}.`, {
    undo() {
      if (!canAccessProject(task.project)) return;
      task.status = previous;
      save();
      rerender();
      notify(`${task.id} returned to ${columns.find((c) => c.id === previous).name}.`);
    },
  });
});
const enterSends = matchMedia("(hover: hover) and (pointer: fine)");
document.addEventListener("keydown", (e) => {
  if (
    e.key === "Enter" &&
    !e.shiftKey &&
    !e.isComposing &&
    enterSends.matches &&
    e.target.matches?.("#agent-message, [data-enter-sends]")
  ) {
    e.preventDefault();
    if (e.target.value.trim()) e.target.form?.requestSubmit();
    return;
  }
  if (
    e.key === "/" &&
    !e.metaKey &&
    !e.ctrlKey &&
    !dialog.open &&
    !e.target.closest?.("input, textarea, select, [contenteditable]") &&
    document.getElementById("board-search")
  ) {
    e.preventDefault();
    document.getElementById("board-search").focus();
    return;
  }
  if (e.key === "Escape" && !dialog.open) {
    document.getElementById("sidebar")?.classList.remove("mobile-open");
    document
      .querySelector('[data-action="menu"]')
      ?.setAttribute("aria-expanded", "false");
  }
  if (
    ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) &&
    e.target.matches("[role=tab]")
  ) {
    const tabs = [...e.target.parentElement.querySelectorAll("[role=tab]")];
    const i = tabs.indexOf(e.target);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? tabs.length - 1
          : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    e.preventDefault();
    tabs[next].click();
    const fresh = [
      ...document.querySelectorAll(
        `[aria-label="${e.target.parentElement.getAttribute("aria-label")}"] [role=tab]`,
      ),
    ];
    fresh[next]?.focus();
  }
});
function refreshFromPreview(eventCount) {
  const agent = currentAgent();
  const feed = document.getElementById("activity-feed");
  if (agent && feed && eventCount !== agent.events.length) feed.innerHTML = conversation(agent);
  if (dialog.open && document.getElementById("dialog-title")?.textContent === "Share app" && currentAgent()) shareAppDialog(currentAgent());
}
function applyPreviewUpdate() {
  const eventCount = currentAgent()?.events.length;
  state = readState();
  refreshFromPreview(eventCount);
}
dialog.addEventListener(
  "close",
  () => dialogTrigger?.isConnected && dialogTrigger.focus(),
);
window.addEventListener("storage", (e) => {
  if (e.key === MVP_KEY) {
    const previousViewer = state.viewer;
    const projectId = currentProject()?.id;
    const agentId = currentAgent()?.id;
    const eventCount = currentAgent()?.events.length;
    state = readState();
    const previewUpdate = e.url && new URL(e.url).pathname.endsWith("/preview.html");
    if (previewUpdate && route !== "companion" && previousViewer === state.viewer && (!projectId || canAccessProject(projectId)) && (!agentId || currentAgent()))
      return refreshFromPreview(eventCount);
    if (
      dialog.open &&
      (previousViewer !== state.viewer ||
        (projectId && !canAccessProject(projectId)) ||
        (agentId && !currentAgent()))
    )
      closeDialog();
    rerender();
  }
});
function membersDialog(projectId) {
  const p = projects().find((p) => p.id === projectId);
  if (!p) return;
  openDialog(
    `${p.name} members`,
    `<div class="member-list">${p.members.map((m) => `<div class="check-option">${avatar(m)}<span>${esc(MVP_USERS[m].name)}<small>${esc(MVP_USERS[m].email)} · ${m === state.viewer ? "You" : "Project member"}</small></span></div>`).join("")}${(p.invites || []).map((email) => `<div class="check-option invited"><span class="avatar pending" aria-hidden="true">?</span><span>${esc(email)}<small>Invited · not yet accepted</small></span><button class="button small ghost" data-action="revoke-invite" data-project="${p.id}" data-email="${esc(email)}">Revoke</button></div>`).join("")}</div><form id="invite-form" data-project="${p.id}" class="invite-form">${field("Invite by email", '<input name="email" type="email" required placeholder="teammate@company.com" autocomplete="off">')}</form><div class="notice">${ico("users", 13)}<span>Members share tasks, repository main and explicitly shared snapshots. Each developer’s agents, terminals and working changes stay private.</span></div>`,
    '<button class="button" data-action="close">Done</button><button class="button primary" type="submit" form="invite-form">Send invite</button>',
  );
}
/* Runs after every module has added its rows: group the Workspace menu by intent,
   with daily tools first and irreversible operations last. */
(window.MVP_FEATURES ||= []).push({ dialog: groupWorkspaceMenu });
function groupWorkspaceMenu(title) {
  const list = dialog.querySelector(".lifecycle-list");
  if (title !== "Workspace" || !list || list.dataset.grouped) return;
  const rows = [...list.querySelectorAll(":scope > .lifecycle-row")];
  const lifecycle = rows.filter((row) =>
    row.querySelector('[data-action="stop-workspace"], [data-action="start-workspace"], [data-action="discard-changes"], [data-action="delete-workspace"]'),
  );
  const settings = rows.filter((row) => row.querySelector('[data-action^="env-"], [data-action^="dg-"]'));
  const work = rows.filter((row) => !lifecycle.includes(row) && !settings.includes(row));
  const ai = dialog.querySelector(".pr-menu-entry");
  const usage = work.find((row) => row.querySelector('[data-action="usage"]'));
  if (ai && usage) {
    const actions = document.createElement("div");
    actions.className = "wf-actions";
    actions.append(...ai.querySelectorAll("button"), usage.querySelector('[data-action="usage"]'));
    usage.querySelectorAll("button").forEach((b) => b.classList.add("small"));
    actions.querySelectorAll("button").forEach((b) => b.classList.add("small"));
    usage.append(actions);
    usage.querySelector("strong").textContent = "Usage and AI access";
    ai.remove();
  }
  list.querySelector('[data-action="wf-examples"]')?.remove();
  list.replaceChildren();
  list.dataset.grouped = "true";
  for (const [label, group] of [
    ["Work", work],
    ["Workspace settings", settings],
    ["Stop, discard or delete", lifecycle],
  ]) {
    if (!group.length) continue;
    list.insertAdjacentHTML("beforeend", `<h3 class="menu-group">${label}</h3>`);
    list.append(...group);
  }
}
featureHook("init");
save();
render();
staggerEntrance();
playPageFlip();
if (route === "agent" && currentAgent()) scrollConversation();
if (route === "project" && params.get("task") && currentProject())
  taskDialog(params.get("task"));
settleOperations();
setInterval(settleOperations, 600);
