/* Command palette: search or jump anywhere with Cmd/Ctrl+K. Local demo data only. */
const CMDK_MAC = /Mac|iPhone|iPad/.test(navigator.platform || "");
const CMDK_LIMIT = { empty: 4, query: 8 };
let cmdkRoot = null;
let cmdkReturnFocus = null;
let cmdkItems = [];
let cmdkActive = 0;
let cmdkCloseTimer = null;

/* The companion has no palette, but it can open the same panel to Ask Veltic. */
function cmdkAvailable(ask = false) {
  return (ask || route !== "companion") && !document.getElementById("dialog")?.open;
}
function cmdkAsking() {
  return Boolean(cmdkRoot?.classList.contains("is-ask"));
}
function cmdkShortcut() {
  return CMDK_MAC ? "⌘K" : "Ctrl K";
}
function cmdkTrigger(kind) {
  if (kind === "mobile")
    return `<button type="button" class="icon-button cmdk-mobile-trigger" data-cmdk-open aria-label="Search or jump to" aria-keyshortcuts="Control+K Meta+K" title="Search or jump to (${cmdkShortcut()})">${ico("search", 15)}</button>`;
  return `<button type="button" class="cmdk-trigger" data-cmdk-open aria-label="Search or jump to" aria-keyshortcuts="Control+K Meta+K">${ico("search", 13)}<span>Search</span><kbd>${cmdkShortcut()}</kbd></button>`;
}
function cmdkRender() {
  if (route === "companion") return;
  const anchor = document.querySelector(".sidebar .brand");
  if (anchor && !document.querySelector(".cmdk-trigger")) anchor.insertAdjacentHTML("afterend", cmdkTrigger("sidebar"));
  const topbar = document.querySelector(".topbar-right");
  if (topbar && !topbar.querySelector(".cmdk-mobile-trigger")) topbar.insertAdjacentHTML("afterbegin", cmdkTrigger("mobile"));
}

/* Every entry: { group, label, meta, icon, keywords, href | action } */
function cmdkEntries() {
  const project = currentProject();
  const accessible = new Set(projects().map((p) => p.id));
  const projectName = (id) => state.projects.find((p) => p.id === id)?.name || "";
  const entries = [];
  if (project)
    for (const [page, label, icon] of [
      ["project", "Board", "board"],
      ["repositories", "Repositories", "git"],
      ["agents", "My agents", "terminal"],
    ])
      entries.push({ group: "Jump to", label, meta: project.name, icon, keywords: "go open view", href: href(page, { project: project.id }) });
  else {
    entries.push({ group: "Jump to", label: "Projects", meta: "Launcher", icon: "layers", keywords: "home launcher", href: "index.html" });
    entries.push({ group: "Jump to", label: "All my agents", meta: "Across projects", icon: "terminal", keywords: "agents", href: "agents.html" });
  }
  for (const agent of ownAgents())
    entries.push({
      group: "Your agents",
      label: agent.name,
      meta: `${projectName(agent.project)} · ${statusLabel[agent.status] || agent.status}`,
      status: agent.status,
      keywords: `${agent.model} ${agent.task || ""} ${agent.repos.join(" ")} agent workspace`,
      href: agentHref(agent),
    });
  for (const task of state.tasks.filter((t) => accessible.has(t.project)))
    entries.push({
      group: "Tasks",
      label: task.title,
      prefix: task.id,
      meta: `${projectName(task.project)} · ${columns.find((c) => c.id === task.status)?.name || task.status}`,
      icon: task.status === "done" ? "checkCircle" : "board",
      keywords: `${task.id} ${task.repos.join(" ")} task`,
      href: href("project", { project: task.project, task: task.id }),
    });
  for (const p of projects())
    entries.push({ group: "Projects", label: p.name, meta: p.description, icon: "layers", keywords: "project switch", href: href("project", { project: p.id }) });
  if (project) entries.push({ group: "Actions", label: "New task", meta: project.name, icon: "plus", keywords: "create add task", action: { action: "new-task", project: project.id } });
  entries.push({ group: "Actions", label: "Start agent", meta: project ? project.name : "Choose a project", icon: "sparkles", keywords: "new create agent workspace", action: { action: "new-agent", ...(project ? { project: project.id } : {}) } });
  entries.push({ group: "Actions", label: "Try a workflow", meta: "Scripted example", icon: "play", keywords: "example demo workflow", action: { action: "wf-examples" } });
  entries.push({ group: "Actions", label: "Switch project", meta: `${projects().length} projects`, icon: "layers", keywords: "change project", action: { action: "switch-project" } });
  entries.push({ group: "Actions", label: "Personal preferences", meta: user().name, icon: "settings", keywords: "settings preferences account ai connections", action: { action: "st-open", scope: "personal" } });
  entries.push({ group: "Actions", label: "Open mobile companion", meta: "Phone view", icon: "phone", keywords: "mobile phone companion", href: "companion.html" });
  if (typeof cuPaletteEntries === "function") entries.unshift(...cuPaletteEntries());
  return entries;
}
function cmdkScore(entry, query) {
  if (!query) return 1;
  const label = `${entry.prefix ? entry.prefix + " " : ""}${entry.label}`.toLowerCase();
  const hay = `${label} ${entry.meta} ${entry.keywords}`.toLowerCase();
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.every((t) => hay.includes(t))) {
    // Fall back to word initials in order, e.g. "emsi" → Email sign-in, never loose letters.
    const initials = entry.label.toLowerCase().split(/[\s·-]+/).filter(Boolean);
    let word = 0;
    let rest = query.toLowerCase().replace(/\s+/g, "");
    while (rest && word < initials.length) {
      const w = initials[word++];
      let take = 0;
      while (take < w.length && rest[take] === w[take]) take++;
      rest = rest.slice(take);
    }
    return rest ? 0 : 0.2;
  }
  return tokens.reduce((score, t) => score + (label.startsWith(t) ? 3 : new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(label) ? 2 : label.includes(t) ? 1.5 : 0.5), 0);
}
const CMDK_GROUPS = ["Your commands", "Jump to", "Your agents", "Tasks", "Projects", "Actions"];
/* A sentence falls through to Ask Veltic first; a short search keeps Ask last. */
function cmdkGroups(query) {
  if (!query || typeof askPaletteEntry !== "function") return CMDK_GROUPS;
  return askLooksLikeQuestion(query) ? ["Ask Veltic", ...CMDK_GROUPS] : [...CMDK_GROUPS, "Ask Veltic"];
}
function cmdkFilter(query) {
  const limit = query ? CMDK_LIMIT.query : CMDK_LIMIT.empty;
  const scored = cmdkEntries()
    .map((entry) => ({ ...entry, score: cmdkScore(entry, query) }))
    .filter((entry) => entry.score > 0);
  if (query && typeof askPaletteEntry === "function") scored.push({ ...askPaletteEntry(query), score: 1 });
  return cmdkGroups(query).flatMap((group) =>
    scored
      .filter((e) => e.group === group)
      .sort((a, b) => b.score - a.score)
      .slice(0, group === "Actions" || group === "Jump to" ? 6 : limit),
  );
}
function cmdkHighlight(text, query) {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return esc(text);
  const lower = text.toLowerCase();
  const marks = new Array(text.length).fill(false);
  for (const t of tokens) {
    const at = lower.indexOf(t);
    if (at >= 0) for (let i = at; i < at + t.length; i++) marks[i] = true;
  }
  let out = "";
  let open = false;
  [...text].forEach((ch, i) => {
    if (marks[i] && !open) (out += "<mark>"), (open = true);
    if (!marks[i] && open) (out += "</mark>"), (open = false);
    out += esc(ch);
  });
  return open ? out + "</mark>" : out;
}
function cmdkListMarkup(query) {
  cmdkItems = cmdkFilter(query);
  cmdkActive = Math.min(cmdkActive, Math.max(0, cmdkItems.length - 1));
  const empty = `<div class="cmdk-empty" role="presentation">${ico("search", 20)}<p>No results for “${esc(query)}”</p><span>Try an agent, a task ID like LUM-19, or ask Veltic in a sentence.</span></div>`;
  if (!cmdkItems.length) return empty;
  let html = cmdkItems.some((e) => !e.ask) || askLooksLikeQuestion(query) ? "" : empty;
  let index = 0;
  for (const group of cmdkGroups(query)) {
    const items = cmdkItems.filter((e) => e.group === group);
    if (!items.length) continue;
    html += `<div class="cmdk-group" role="group" aria-labelledby="cmdk-group-${group.replace(/\s+/g, "-")}"><div class="cmdk-group-label" id="cmdk-group-${group.replace(/\s+/g, "-")}" role="presentation">${group}</div>`;
    for (const item of items) {
      const i = index++;
      if (item.ask) {
        html += `<div class="cmdk-item cmdk-ask" role="option" id="cmdk-option-${i}" data-index="${i}" aria-selected="${i === cmdkActive}"><span class="cmdk-icon">${ico("sparkles", 14)}</span><span class="cmdk-label"><span class="cmdk-ask-label">Ask Veltic</span> ${esc(item.label)}</span><kbd class="cmdk-enter" aria-hidden="true">↵</kbd></div>`;
        continue;
      }
      const glyph = item.status
        ? `<span class="cmdk-icon cmdk-agent"><span class="dot ${esc(item.status)}"></span></span>`
        : `<span class="cmdk-icon">${ico(item.icon, 14)}</span>`;
      html += `<div class="cmdk-item" role="option" id="cmdk-option-${i}" data-index="${i}" aria-selected="${i === cmdkActive}">${glyph}<span class="cmdk-label">${item.prefix ? `<span class="cmdk-prefix">${esc(item.prefix)}</span>` : ""}${cmdkHighlight(item.label, query)}</span><span class="cmdk-meta">${esc(item.meta || "")}</span><kbd class="cmdk-enter" aria-hidden="true">↵</kbd></div>`;
    }
    html += "</div>";
  }
  return html;
}
function cmdkBuild() {
  if (cmdkRoot) return cmdkRoot;
  cmdkRoot = document.createElement("div");
  cmdkRoot.className = "cmdk";
  cmdkRoot.hidden = true;
  cmdkRoot.innerHTML = `<div class="cmdk-backdrop" data-cmdk-close></div><div class="cmdk-panel" role="dialog" aria-modal="true" aria-label="Command palette"><div class="cmdk-search"><span class="cmdk-search-icon" aria-hidden="true">${ico("search", 16)}</span><span class="cmdk-ask-icon" aria-hidden="true">${ico("sparkles", 16)}</span><input id="cmdk-input" type="text" role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-autocomplete="list" aria-label="Search or jump to" placeholder="Search agents, tasks, projects and actions…" autocomplete="off" spellcheck="false"><button type="button" class="ask-scope" data-action="ask-scope" data-ask-scope hidden></button><button type="button" class="cmdk-esc" data-cmdk-close aria-label="Close"><span class="cmdk-esc-key">esc</span><span class="cmdk-esc-touch">Close</span></button></div><div class="cmdk-list" id="cmdk-list" role="listbox" aria-label="Results"></div><div class="ask-thread" id="ask-thread" role="log" aria-label="Ask Veltic conversation"></div><div class="cmdk-footer" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> to move</span><span><kbd>↵</kbd> to open</span><span><kbd>Tab</kbd> to ask Veltic</span><span><kbd>esc</kbd> to close</span></div><div class="ask-footer"><button type="button" class="link-button" data-action="ask-clear" hidden>New conversation</button><span>${ico("lock", 11)}Sees only what you can see. Actions wait for your approval.</span></div></div>`;
  document.body.append(cmdkRoot);
  const input = cmdkRoot.querySelector("#cmdk-input");
  input.addEventListener("input", () => {
    if (cmdkAsking()) return;
    cmdkActive = 0;
    cmdkUpdate();
  });
  input.addEventListener("keydown", (e) => (cmdkAsking() && typeof askKeydown === "function" ? askKeydown(e) : cmdkKeydown(e)));
  cmdkRoot.addEventListener("pointermove", (e) => {
    const item = e.target.closest(".cmdk-item");
    if (item && Number(item.dataset.index) !== cmdkActive) cmdkSetActive(Number(item.dataset.index), false);
  });
  cmdkRoot.addEventListener("click", (e) => {
    if (e.target.closest("[data-cmdk-close]")) return cmdkClose();
    const item = e.target.closest(".cmdk-item");
    if (item && !cmdkAsking()) cmdkRun(cmdkItems[Number(item.dataset.index)]);
  });
  return cmdkRoot;
}
function cmdkUpdate() {
  const input = cmdkRoot.querySelector("#cmdk-input");
  const list = cmdkRoot.querySelector("#cmdk-list");
  list.innerHTML = cmdkListMarkup(input.value.trim());
  cmdkSetActive(cmdkActive, true);
}
function cmdkSetActive(index, scroll) {
  if (!cmdkItems.length) {
    cmdkRoot.querySelector("#cmdk-input").removeAttribute("aria-activedescendant");
    return;
  }
  cmdkActive = (index + cmdkItems.length) % cmdkItems.length;
  for (const el of cmdkRoot.querySelectorAll(".cmdk-item"))
    el.setAttribute("aria-selected", String(Number(el.dataset.index) === cmdkActive));
  const active = cmdkRoot.querySelector(`#cmdk-option-${cmdkActive}`);
  cmdkRoot.querySelector("#cmdk-input").setAttribute("aria-activedescendant", `cmdk-option-${cmdkActive}`);
  if (scroll) active?.scrollIntoView({ block: "nearest" });
}
function cmdkKeydown(e) {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    cmdkSetActive(cmdkActive + (e.key === "ArrowDown" ? 1 : -1), true);
  } else if (e.key === "Home" && e.ctrlKey) {
    e.preventDefault();
    cmdkSetActive(0, true);
  } else if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    if (cmdkItems[cmdkActive]) cmdkRun(cmdkItems[cmdkActive]);
  } else if (e.key === "Escape") {
    e.preventDefault();
    cmdkClose();
  } else if (e.key === "Tab") {
    e.preventDefault();
    if (typeof askEnter === "function" && !e.shiftKey) askEnter(e.currentTarget.value.trim());
  }
  else return;
  e.stopPropagation();
}
function cmdkOpen({ ask = null } = {}) {
  if (!cmdkAvailable(ask !== null)) return;
  cmdkBuild();
  clearTimeout(cmdkCloseTimer);
  if (!cmdkRoot.hidden && !cmdkRoot.classList.contains("is-closing")) {
    if (ask !== null) askEnter(ask);
    return cmdkRoot.querySelector("#cmdk-input").focus();
  }
  cmdkReturnFocus = document.activeElement;
  document.getElementById("sidebar")?.classList.remove("mobile-open");
  document.querySelector('[data-action="menu"]')?.setAttribute("aria-expanded", "false");
  cmdkRoot.classList.remove("is-closing");
  cmdkRoot.hidden = false;
  if (app) app.inert = true;
  const input = cmdkRoot.querySelector("#cmdk-input");
  input.value = "";
  cmdkActive = 0;
  if (ask !== null && typeof askEnter === "function") return askEnter(ask);
  if (typeof askLeave === "function") askLeave();
  cmdkUpdate();
  input.focus();
}
function cmdkReducedMotion() {
  return matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("st-reduce-motion");
}
function cmdkClose({ restoreFocus = true } = {}) {
  if (!cmdkRoot || cmdkRoot.hidden) return;
  if (app) app.inert = false;
  const finish = () => {
    cmdkRoot.hidden = true;
    cmdkRoot.classList.remove("is-closing");
    if (typeof askLeave === "function") askLeave();
  };
  finish();
  if (restoreFocus && cmdkReturnFocus?.isConnected) cmdkReturnFocus.focus({ preventScroll: true });
}
function cmdkRun(entry) {
  if (!entry) return;
  if (entry.ask) return askEnter(entry.label);
  if (entry.askQ) return askEnter(entry.askQ);
  cmdkClose();
  if (entry.href) {
    location.href = entry.href;
    return;
  }
  // Reuse the app's delegated [data-action] handling so behaviour stays identical.
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.hidden = true;
  for (const [key, value] of Object.entries(entry.action)) trigger.dataset[key] = value;
  document.body.append(trigger);
  trigger.click();
  trigger.remove();
}

document.addEventListener(
  "keydown",
  (e) => {
    if (!(e.key === "k" || e.key === "K") || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    if (!cmdkAvailable()) return;
    e.preventDefault();
    e.stopPropagation();
    if (cmdkRoot && !cmdkRoot.hidden && !cmdkRoot.classList.contains("is-closing")) cmdkClose();
    else cmdkOpen();
  },
  true,
);
document.addEventListener("click", (e) => {
  if (!e.target.closest?.("[data-cmdk-open]")) return;
  e.preventDefault();
  cmdkOpen();
});

(window.MVP_FEATURES ||= []).push({ render: cmdkRender });
