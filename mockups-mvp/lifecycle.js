/* Usage limits, workspace lifecycle, agent questions and attention. Local demo only. */
const LIMIT_OPTIONS = [2, 5, 10, 20, 50];
function money(value) {
  return `$${Number(value || 0).toFixed(2)}`;
}
function usageOf(agent) {
  const usage = agent.usage || { model: 0, compute: 0, limit: 10 };
  const model = Number(usage.model) || 0;
  const compute = Number(usage.compute) || 0;
  return { model, compute, limit: Number(usage.limit) || 10, total: model + compute };
}
function usageLevel(agent) {
  const u = usageOf(agent);
  if (u.total >= u.limit) return "limit";
  if (u.total / u.limit >= 0.8) return "warn";
  return "";
}
function usageMeter(agent) {
  const u = usageOf(agent);
  const pct = Math.min(100, Math.round((u.total / u.limit) * 100));
  return `<button class="usage-meter ${usageLevel(agent)}" data-action="usage" aria-label="Usage ${money(u.total)} of ${money(u.limit)} limit" title="Model and compute usage"><span class="usage-bar" aria-hidden="true"><span style="width:${pct}%"></span></span><span class="usage-text">${money(u.total)}<span class="muted"> / ${money(u.limit)}</span></span></button>`;
}
function pauseForLimit(agent) {
  agent.status = "paused";
  agent.pauseReason = "limit";
  agent.progress = "Paused · spending limit reached";
  const term = agent.terminals.find((t) => t.id === "agent");
  if (term) {
    term.status = "paused";
    term.lines.push(`Spending limit ${money(usageOf(agent).limit)} reached. Agent paused.`);
  }
  event(
    agent,
    `Spending limit of ${money(usageOf(agent).limit)} reached. The agent is paused; app processes keep running.`,
    "system",
  );
}
function meterSpend(agent, amount) {
  if (typeof prMeter === "function") amount = prMeter(agent, amount);
  agent.usage = { ...usageOf(agent) };
  agent.usage.model = Math.round((agent.usage.model + amount) * 100) / 100;
  delete agent.usage.total;
  if (
    ["running", "waiting"].includes(agent.status) &&
    usageOf(agent).total >= usageOf(agent).limit
  )
    pauseForLimit(agent);
}
function applyLimit(agent, limit) {
  agent.usage = { ...usageOf(agent), limit };
  delete agent.usage.total;
  const u = usageOf(agent);
  if (u.total >= limit && ["running", "waiting"].includes(agent.status)) {
    pauseForLimit(agent);
    return "paused";
  }
  if (agent.status === "paused" && agent.pauseReason === "limit" && u.total < limit && (typeof prAvailable !== "function" || prAvailable(agent))) {
    agent.status = "running";
    agent.pauseReason = undefined;
    agent.progress = "Resumed after raising the limit";
    const term = agent.terminals.find((t) => t.id === "agent");
    if (term) term.status = "running";
    event(agent, `Limit raised to ${money(limit)}. Agent resumed.`, "system");
    return "resumed";
  }
  return "updated";
}
function usageDialog(agent) {
  const u = usageOf(agent);
  const level = usageLevel(agent);
  const options = [...new Set([...LIMIT_OPTIONS, u.limit])].sort((a, b) => a - b);
  openDialog(
    "Usage and spending limit",
    `<div class="usage-summary"><div><strong>${money(u.total)}</strong><span>of ${money(u.limit)} limit for ${esc(agent.name)}</span></div>${statePill(level === "limit" ? "waiting" : level === "warn" ? "waiting" : "running", level === "limit" ? "Limit reached" : level === "warn" ? "Near limit" : "Within limit")}</div>
    <div class="usage-rows" aria-label="Usage breakdown">
      <div class="usage-row"><span>${ico("sparkles", 13)}Model calls · ${esc(agent.model)}</span><span>${money(u.model)}</span></div>
      <div class="usage-row"><span>${ico("cpu", 13)}Compute · ${agent.status === "stopped" ? "stopped, not billing" : "running"}</span><span>${money(u.compute)}</span></div>
      <div class="usage-row"><span>${ico("database", 13)}Files and app data · retained</span><span>Included</span></div>
    </div>
    <form id="limit-form">${field("Spending limit", `<select name="limit">${options.map((v) => `<option value="${v}" ${v === u.limit ? "selected" : ""}>${money(v)}</option>`).join("")}</select>`)}<p class="meta">The agent pauses when the limit is reached. App processes keep running until you stop the workspace.</p></form>
    <p class="meta">Veltic AI and hosting are metered separately from your provider subscriptions and API accounts.</p>`,
    `<button class="button" data-action="close">Close</button><button class="button primary" type="submit" form="limit-form">Update limit</button>`,
  );
}
function openQuestion(agent) {
  for (let i = agent.events.length - 1; i >= 0; i--)
    if (agent.events[i].kind === "question" && !agent.events[i].answered) return i;
  return -1;
}
function questionEntry(agent, e, index) {
  const open = !e.answered;
  return `<article class="chat-message from-agent chat-question ${open ? "open" : "answered"}" aria-label="Question from ${esc(agent.name)}"><div class="chat-message-heading"><strong>${esc(agent.name)}</strong>${open ? '<span class="question-tag">Needs your answer</span>' : ""}<time>${esc(e.time)}</time></div><p>${esc(e.text)}</p>${
    open
      ? `<div class="question-options" role="group" aria-label="Quick answers">${(e.options || []).map((o) => `<button class="button small" data-action="answer" data-index="${index}" data-answer="${esc(o)}">${esc(o)}</button>`).join("")}</div><span class="question-hint">Or reply in the message box.</span>`
      : `<span class="question-hint answered">${ico("check", 11)}Answered${e.answer ? ": " + esc(e.answer) : ""}</span>`
  }</article>`;
}
function resolveQuestion(agent, answer) {
  const index = openQuestion(agent);
  if (index < 0) return false;
  agent.events[index].answered = true;
  agent.events[index].answer = answer;
  return true;
}
function answerQuestion(agent, index, answer) {
  const q = agent.events[index];
  if (!q || q.kind !== "question" || q.answered) return false;
  q.answered = true;
  q.answer = answer;
  event(agent, answer, "user");
  event(
    agent,
    `Understood: ${answer}. I’ll carry on from there and let you know if anything else needs a decision.`,
  );
  if (agent.status === "waiting") {
    agent.status = "running";
    const term = agent.terminals.find((t) => t.id === "agent");
    if (term) term.status = "running";
  }
  agent.progress = "Continuing after your answer";
  meterSpend(agent, 0.04);
  return true;
}
function projectFor(id) {
  return state.projects.find((p) => p.id === id);
}
function attentionItems(projectId) {
  const items = [];
  for (const a of ownAgents(projectId)) {
    const qi = openQuestion(a);
    if (qi >= 0 || a.status === "waiting")
      items.push({
        kind: "question",
        agent: a,
        project: projectFor(a.project),
        title: `${a.name} needs your answer`,
        detail: qi >= 0 ? a.events[qi].text : a.progress,
        href: agentHref(a),
        action: "Answer",
      });
    if (a.status === "paused" && a.pauseReason === "limit")
      items.push({
        kind: "limit",
        agent: a,
        project: projectFor(a.project),
        title: `${a.name} reached its spending limit`,
        detail: `${money(usageOf(a).total)} used. Raise the limit or leave it paused; app processes keep running.`,
        href: agentHref(a),
        action: "Open",
      });
  }
  for (const s of state.sharedChanges) {
    if (s.status !== "review" || s.author === state.viewer) continue;
    if (!canAccessProject(s.project) || (projectId && s.project !== projectId)) continue;
    const task = state.tasks.find((t) => t.id === s.task);
    if (!task) continue;
    items.push({
      kind: "review",
      project: projectFor(s.project),
      title: `Review ${task.id} · ${task.title}`,
      detail: `${s.changes.length} ${s.changes.length === 1 ? "file" : "files"} from ${MVP_USERS[s.author]?.name || s.author}`,
      href: href("project", { project: s.project, task: task.id }),
      action: "Review",
    });
  }
  if (typeof auAttention === "function") items.push(...auAttention(projectId));
  return items;
}
function attentionIcon(kind) {
  return ico(kind === "review" ? "branch" : kind === "limit" ? "alert" : kind === "automation" ? "clock" : "chat", 13);
}
function attentionChips(project) {
  if (!project) return "";
  const items = attentionItems(project.id);
  if (!items.length) return "";
  const labels = { question: "Needs your answer", limit: "Limit reached", review: "Review waiting" };
  return `<div class="attention-chips" aria-label="Needs your attention">${items
    .slice(0, 2)
    .map(
      (item) =>
        `<a class="attention-chip ${item.kind} ${item.tone || ""}" href="${item.href}" title="${esc(item.title)}">${attentionIcon(item.kind)}<span>${labels[item.kind] || item.chip}</span></a>`,
    )
    .join("")}${items.length > 2 ? `<span class="attention-more">+${items.length - 2}</span>` : ""}</div>`;
}
function needsYouSection() {
  const items = attentionItems();
  if (!items.length) return "";
  return `<div class="section-heading"><h2>Needs you</h2><span class="meta">${items.length} ${items.length === 1 ? "item" : "items"}</span></div><section class="needs-list" aria-label="Needs your attention">${items
    .map(
      (item) =>
        `<div class="needs-row spotlight ${item.kind} ${item.tone || ""}"><span class="needs-icon" aria-hidden="true">${attentionIcon(item.kind)}</span><div><strong>${esc(item.title)}</strong><p>${esc(item.project?.name || "")} · ${esc(item.detail)}</p></div><a class="button" href="${item.href}">${item.action}<span class="sr-only">: ${esc(item.title)}</span> ${ico("arrowR", 13)}</a></div>`,
    )
    .join("")}</section>`;
}
function agentSummary(agents) {
  const parts = [];
  const count = (label, fn) => {
    const n = agents.filter(fn).length;
    if (n) parts.push(`${n} ${label}`);
  };
  const waiting = agents.filter((a) => a.status === "waiting" || openQuestion(a) >= 0).length;
  if (waiting) parts.push(`${waiting} ${waiting === 1 ? "needs" : "need"} your answer`);
  count("at limit", (a) => a.status === "paused" && a.pauseReason === "limit");
  count("working", (a) => ["running", "starting"].includes(a.status));
  count("paused", (a) => a.status === "paused" && a.pauseReason !== "limit");
  count("stopped", (a) => a.status === "stopped");
  return parts;
}
function lifecycleButton(agent) {
  if (agent.status === "stopped")
    return `<button class="button primary" data-action="start-workspace" data-id="${agent.id}">${ico("play", 13)}Start workspace</button>`;
  if (agent.status === "starting")
    return `<button class="button ghost" disabled>${ico("clock", 13)}Starting…</button>`;
  if (agent.status === "paused" && agent.pauseReason === "limit")
    return `<button class="button" data-action="usage">${ico("alert", 13)}Raise limit</button>`;
  return `<button class="button ghost" data-action="pause" data-id="${agent.id}" aria-label="${agent.status === "paused" ? "Resume agent" : "Pause agent"}">${ico(agent.status === "paused" ? "play" : "pause", 13)}<span>${agent.status === "paused" ? "Resume agent" : "Pause agent"}</span></button>`;
}
function stopWorkspace(agent) {
  agent.status = "stopped";
  agent.pauseReason = undefined;
  agent.progress = "Stopped · files and app data retained";
  for (const t of agent.terminals) {
    if (t.nativeTarget) continue;
    t.status = "stopped";
    t.lines.push("Workspace stopped. Files and app data retained.");
  }
  event(
    agent,
    "Workspace stopped. No workspace compute is running; files, working changes and app data are retained." + (state.previewShares.some((s) => s.agent === agent.id && s.mode === "pinned" && s.active && s.expiresAt > Date.now()) ? " Kept tester versions continue on separate simulated hosting until revoked or expired." : ""),
    "system",
  );
}
function startWorkspace(agent) {
  agent.status = "starting";
  agent.pauseReason = undefined;
  agent.progress = "Restoring your workspace";
  for (const t of agent.terminals) {
    if (t.nativeTarget) continue;
    t.status = "starting";
    t.lines.push("Restoring workspace…");
  }
  state.operations.push({ kind: "start", id: agent.id, due: Date.now() + 1800 });
}
function discardChanges(agent) {
  const count = changedFiles(agent).length;
  for (const repo of agent.repos)
    agent.files[repo] = clone(
      state.repositories.find((r) => r.id === repo)?.files || {},
    );
  event(
    agent,
    `Discarded ${count} working ${count === 1 ? "change" : "changes"}. Files now match project main.`,
    "system",
  );
}
function deleteWorkspace(agent) {
  state.agents = state.agents.filter((a) => a.id !== agent.id);
  for (const a of state.agents)
    a.collaborators = a.collaborators.filter((id) => id !== agent.id);
  state.handoffs = (state.handoffs || []).filter(
    (h) => h.from !== agent.id && h.to !== agent.id,
  );
  for (const s of state.previewShares) if (s.agent === agent.id) s.active = false;
  state.operations = state.operations.filter((o) => o.id !== agent.id);
}
function workspaceMenu(agent) {
  const changes = changedFiles(agent).length;
  const stopped = agent.status === "stopped";
  const u = usageOf(agent);
  const pinnedCount = state.previewShares.filter((s) => s.agent === agent.id && s.mode === "pinned" && s.active && s.expiresAt > Date.now()).length;
  openDialog(
    "Workspace",
    `<div class="lifecycle-list">
      <div class="lifecycle-row mobile-only"><div><strong>Share changes for review</strong><p>Publish selected files as a snapshot on a project task.</p></div><button class="button" data-action="share-changes" data-id="${agent.id}" ${changes ? "" : "disabled"}>Share…</button></div>
      <div class="lifecycle-row"><div><strong>Usage</strong><p>${money(u.total)} of ${money(u.limit)} limit · ${esc(agent.model)}</p></div><button class="button" data-action="usage">Details</button></div>
      <div class="lifecycle-row"><div><strong>${stopped ? "Start workspace" : "Stop workspace"}</strong><p>${stopped ? "Restores compute for the agent and its app processes. Files, changes and app data are already retained." : "Stops the agent and every app process. Files, working changes and app data stay retained. No workspace compute cost while stopped."}</p></div>${stopped ? `<button class="button primary" data-action="start-workspace" data-id="${agent.id}">Start</button>` : `<button class="button" data-action="stop-workspace" data-id="${agent.id}" ${agent.status === "starting" ? "disabled" : ""}>Stop</button>`}</div>
      <div class="lifecycle-row"><div><strong>Discard working changes</strong><p>Resets ${changes} changed ${changes === 1 ? "file" : "files"} to project main. Snapshots already shared on tasks are unaffected.</p></div><button class="button" data-action="discard-changes" ${changes ? "" : "disabled"}>Discard…</button></div>
      <div class="lifecycle-row"><div><strong>Delete workspace</strong><p>Removes this workspace, its terminals, unshared changes and app data, and revokes its app links. Shared and merged snapshots stay on their tasks.</p></div><button class="button danger" data-action="delete-workspace">Delete…</button></div>
    </div>${pinnedCount ? `<div class="notice">${pinnedCount} kept tester version${pinnedCount === 1 ? "" : "s"} continue on separate hosting when this workspace stops. Revoke those links in Share app to end their simulated cost.</div>` : ""}<p class="meta">Pausing the agent is separate: it stops new model calls and nothing else.</p>`,
    `<button class="button primary" data-action="close">Done</button>`,
  );
}
function discardDialog(agent) {
  const changes = changedFiles(agent);
  if (!changes.length) return;
  openDialog(
    "Discard working changes?",
    `<p>${changes.length} changed ${changes.length === 1 ? "file" : "files"} will be reset to project main. A checkpoint preserves this attempt so you can restore it later. Snapshots you already shared stay on their tasks.</p><ul class="plain-list">${changes.map((c) => `<li>${ico("file", 12)}<span>${esc(c.repo)} / ${esc(c.file)}</span></li>`).join("")}</ul>`,
    `<button class="button" data-action="close" autofocus>Keep changes</button><button class="button danger" data-action="confirm-discard">Discard ${changes.length} ${changes.length === 1 ? "file" : "files"}</button>`,
  );
}
function deleteDialog(agent) {
  const links = state.previewShares.filter(
    (s) => s.agent === agent.id && s.active,
  ).length;
  openDialog(
    `Delete ${agent.name}?`,
    `<p><strong>${esc(agent.name)}</strong> and its terminals, unshared changes and app data will be removed.${links ? ` ${links} active app ${links === 1 ? "link" : "links"} will stop working.` : ""} Snapshots already shared or merged stay on their tasks. This cannot be undone.</p>`,
    `<button class="button" data-action="close" autofocus>Keep workspace</button><button class="button danger" data-action="confirm-delete">Delete workspace</button>`,
  );
}
function trackSeen(agent) {
  ui.awayMarker ||= {};
  ui.awayCount ||= {};
  if (!(agent.id in ui.awayMarker)) {
    const seen = agent.seen?.[state.viewer];
    const away = typeof seen === "number" && seen < agent.events.length;
    ui.awayMarker[agent.id] = away ? seen : null;
    ui.awayCount[agent.id] = away ? agent.events.length - seen : 0;
  }
  agent.seen ||= {};
  if (agent.seen[state.viewer] !== agent.events.length) {
    agent.seen[state.viewer] = agent.events.length;
    save();
  }
}
function awayDivider(agent, index) {
  if (ui.awayMarker?.[agent.id] !== index) return "";
  const count = ui.awayCount[agent.id];
  return `<div class="away-divider" role="separator" aria-label="Since you were away"><span>${ico("clock", 11)}Since you were away · ${count} ${count === 1 ? "update" : "updates"}</span></div>`;
}
function scrollConversation() {
  const feed = document.getElementById("activity-feed");
  if (!feed) return;
  const divider = feed.querySelector(".away-divider");
  if (divider)
    feed.scrollTo(
      0,
      Math.max(0, feed.scrollTop + divider.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12),
    );
  else feed.scrollTo(0, feed.scrollHeight);
}
function handleLifecycleAction(el) {
  const agent = currentAgent();
  if (!agent) return false;
  const action = el.dataset.action;
  if (action === "usage") {
    usageDialog(agent);
    return true;
  }
  if (action === "workspace-menu") {
    workspaceMenu(agent);
    return true;
  }
  if (action === "stop-workspace") {
    if (agent.status === "stopped" || agent.status === "starting") return true;
    stopWorkspace(agent);
    save();
    closeDialog();
    rerender();
    notify("Workspace stopped. Files and app data are retained; no compute is running.");
    return true;
  }
  if (action === "start-workspace") {
    if (agent.status !== "stopped") return true;
    startWorkspace(agent);
    save();
    closeDialog();
    rerender();
    notify("Restoring your workspace…");
    return true;
  }
  if (action === "discard-changes") {
    discardDialog(agent);
    return true;
  }
  if (action === "confirm-discard") {
    discardChanges(agent);
    ui.file = null;
    save();
    closeDialog();
    rerender();
    notify("Working changes discarded. Files match project main.");
    return true;
  }
  if (action === "delete-workspace") {
    deleteDialog(agent);
    return true;
  }
  if (action === "confirm-delete") {
    const project = agent.project;
    deleteWorkspace(agent);
    save();
    closeDialog();
    location.href = href("agents", { project });
    return true;
  }
  if (action === "answer") {
    if (!answerQuestion(agent, Number(el.dataset.index), el.dataset.answer)) return true;
    save();
    rerender();
    scrollConversation();
    document.getElementById("agent-message")?.focus();
    notify("Answer sent. The agent is continuing.");
    return true;
  }
  if (action === "preview-device") {
    ui.previewDevice = el.dataset.device;
    rerender();
    return true;
  }
  return false;
}
function handleLifecycleForm(form, data) {
  const agent = currentAgent();
  if (!agent) return false;
  if (form.id === "limit-form") {
    const limit = Number(data.get("limit"));
    if (!limit) return true;
    const result = applyLimit(agent, limit);
    save();
    closeDialog();
    rerender();
    notify(
      result === "paused"
        ? `Limit set to ${money(limit)}. Usage already exceeds it, so the agent is paused.`
        : result === "resumed"
          ? `Limit raised to ${money(limit)}. Agent resumed.`
          : `Spending limit set to ${money(limit)}.`,
    );
    return true;
  }
  return false;
}
