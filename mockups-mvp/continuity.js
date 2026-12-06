/* Private continuity helpers. Browser-local summaries never run or verify work. */
function cnOwn(agent) {
  return agent && agent.owner === state.viewer && canAccessProject(agent.project);
}
function cnKey(agent) {
  return `${state.viewer}:${agent.id}`;
}
function cnRead(agent) {
  state.continuityRead ||= {};
  return state.continuityRead[cnKey(agent)] ||= {
    count: Math.min(agent.events.length, Math.max(0, Number(agent.seen?.[state.viewer]) || 0)),
    at: null,
  };
}
function cnNotes(agent) {
  if (!cnOwn(agent)) return [];
  return state.continuityNotes?.[`${state.viewer}:${agent.project}`] || [];
}
function cnTime(value) {
  return new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
function cnButton(label, action, attrs = "", primary = false) {
  return `<button type="button" class="button ${primary ? "primary" : "small"}" data-action="cn-${action}" ${attrs}>${label}</button>`;
}
function cnReview(agent) {
  return [...state.sharedChanges].reverse().find((share) =>
    share.project === agent.project && share.author === state.viewer && share.status !== "superseded" &&
    (share.agentId === agent.id || !share.agentId && agent.task && share.task === agent.task && share.changes.every((c) => agent.repos.includes(c.repo))),
  );
}
function cnCheckSummary(agent) {
  const share = cnReview(agent);
  if (!share) return "No review snapshot from this workspace. Conversation check messages are not verification of your current files.";
  if (!share.candidate || !share.checkRuns?.length) return "A snapshot is shared, but no candidate-bound check results are recorded.";
  if ((typeof rvCandidate === "function" && rvCandidate(share.changes) !== share.candidate) || share.checkRuns.some((check) => check.candidate !== share.candidate))
    return `Checks are outdated for snapshot ${share.candidate}. Run them again in the review.`;
  const failed = share.checkRuns.filter((check) => check.status === "failed").length;
  const pending = share.checkRuns.filter((check) => !["passed", "failed"].includes(check.status)).length;
  if (failed || pending) return `Snapshot ${share.candidate}: ${failed} failed, ${pending} pending checks. Inspect this exact snapshot in the review.`;
  return `${share.checkRuns.length} simulated checks passed on snapshot ${share.candidate}. Later working edits are not covered by that result.`;
}
function cnNext(agent) {
  if (agent.connectionLost) return { title: "Reconnect to current progress", detail: "This view may be behind. Reconnect before deciding what to do next.", action: "reconnect", label: "Reconnect workspace" };
  if (typeof ifAgentReady === "function" && !ifAgentReady(agent)) return { title: "Reconnect the execution target", detail: "The machine running this workspace is unavailable. Saved state does not mean its services are running.", action: "infrastructure", label: "Inspect execution target" };
  if (typeof prAvailable === "function" && !prAvailable(agent)) return { title: "Review AI access", detail: "New model work is blocked by the selected source. Review its connection or allowance; app services have separate state.", action: "providers", label: "Review AI source" };
  if (agent.recovery) return { title: agent.recovery === "pending" ? "Worker recovery is pending" : "Restore the interrupted worker", detail: "Files and app data are retained. Pending work is not a completed result.", action: agent.recovery === "pending" ? "terminals" : "restore-worker", label: agent.recovery === "pending" ? "Inspect recovery" : "Restore worker" };
  if (agent.status === "stopped") return { title: "Start the workspace when you are ready", detail: "Files and app data are retained. Starting restores compute and app services.", action: "start", label: "Start workspace" };
  if (agent.status === "starting") return { title: "Workspace startup is pending", detail: "Wait for service readiness before trying the app.", action: "terminals", label: "Inspect startup" };
  if (agent.status === "paused" && agent.pauseReason === "limit") return { title: "Review the spending limit", detail: "Model work is paused. App processes can still be running and incurring compute costs.", action: "usage", label: "Review spending limit" };
  const question = agent.events[openQuestion(agent)];
  if (question) return { title: "Your answer is needed", detail: question.text, action: "conversation", label: "Answer in conversation" };
  if (agent.status === "paused") return { title: "Review the work before resuming", detail: "The agent is paused. Its app processes have their own state.", action: "conversation", label: "Open conversation" };
  if (agent.product?.phase === "failed") return { title: "Inspect the failed check", detail: "The scripted app changed, but a check found an issue that still needs correction.", action: "checks", label: "Inspect check output" };
  if (agent.product?.phase === "building") return { title: "Work is still in progress", detail: "The pending build has not produced a completed result.", action: "conversation", label: "Follow progress" };
  const share = cnReview(agent);
  if (share && share.status !== "merged") return { title: "Continue the shared review", detail: "Inspect its snapshot, check results and any requests for changes before merging.", action: "review", label: "Open task review" };
  if (changedFiles(agent).length) return { title: "Inspect your working changes", detail: "Your files are still private. Try the app and review the diff before sharing.", action: "changes", label: "Inspect changes" };
  return { title: "Choose the next small change", detail: agent.product?.phase === "plan" ? "An approach is waiting in the conversation. Review it before building." : "Your saved conversation and project notes can help you pick up the thread.", action: "conversation", label: "Open conversation" };
}
function cnCatchUp(agent) {
  if (!cnOwn(agent)) return;
  const read = cnRead(agent);
  const updates = agent.events.slice(read.count);
  const next = cnNext(agent);
  const changes = changedFiles(agent);
  const services = agent.terminals.filter((t) => t.service || t.port);
  ui.cnViewed = { key: cnKey(agent), count: agent.events.length };
  openDialog("Catch up", `<div class="cn-content" data-cn-content="catchup"><p class="cn-scope">${ico("lock", 13)} ${esc(agent.name)} · only you</p>
    <section class="cn-next" aria-label="Suggested next action"><h3>${esc(next.title)}</h3><p>${esc(next.detail)}</p>${cnButton(next.label, next.action, "", true)}</section>
    <dl class="cn-summary"><div><dt>Current work</dt><dd>${esc(agent.progress || statusLabel[agent.status] || agent.status)}</dd></div><div><dt>Working files</dt><dd>${changes.length} changed ${changes.length === 1 ? "file" : "files"} across ${agent.repos.length} ${agent.repos.length === 1 ? "repository" : "repositories"}. ${agent.instructionQueue?.length || 0} instructions queued.</dd></div><div><dt>App services</dt><dd>${services.length ? services.map((t) => `${esc(t.name)}: ${esc(statusLabel[t.status] || t.status)}`).join(" · ") : "No app service is configured."}</dd></div><div><dt>Review checks</dt><dd>${esc(cnCheckSummary(agent))}</dd></div></dl>
    <details class="cn-updates" ${updates.length ? "open" : ""}><summary>${updates.length ? `${updates.length} ${updates.length === 1 ? "update" : "updates"} since ${read.at ? "your last catch-up" : "your last recorded visit"}` : "No unread updates"}</summary>${updates.length ? `<ol aria-label="Updates since last catch-up">${updates.slice(-6).map((entry) => `<li><span>${esc(entry.kind === "user" ? "You" : entry.kind === "agent" ? agent.name : entry.kind === "question" ? "Question" : entry.kind === "check" ? "Check message" : "Workspace")}</span><p>${esc(entry.text)}</p></li>`).join("")}</ol>${updates.length > 6 ? `<p class="meta">Showing the latest 6 of ${updates.length}. The full record stays in your conversation.</p>` : ""}` : '<p class="meta">Your latest workspace state is shown above. New events will appear here.</p>'}</details>
    <div class="cn-related"><span>${cnNotes(agent).length} private project notes</span>${cnButton("Open pinned context", "notes")}</div>
    <p class="meta">${read.at ? `Last reviewed ${esc(cnTime(read.at))}. ` : ""}This summary reads saved demo state. Opening it does not run checks or resume work.</p></div>`,
    `<button class="button" data-action="close">Close</button>${cnButton("Mark updates reviewed", "mark", updates.length ? "" : "disabled")}${cnButton("Resume work checklist", "resume")}`);
}
function cnChecklist(agent) {
  if (!cnOwn(agent)) return;
  const services = agent.terminals.filter((t) => t.service || t.port);
  const setup = agent.repos.find((id) => {
    const config = state.environments?.[`${state.viewer}:${id}`];
    return config?.enabled && config.stage !== "ready";
  });
  const ready = services.length && services.every((t) => t.status === "running") && !["stopped", "starting", "failed"].includes(agent.status) && !agent.connectionLost && !agent.recovery && (typeof ifAgentReady !== "function" || ifAgentReady(agent));
  const web = frontendTerm(agent);
  const cost = typeof envCost === "function" ? envCost(agent) : null;
  const rows = [
    ["Remember the decisions", `${cnNotes(agent).filter((note) => note.include).length} pinned notes will be captured in the next approach. Existing work keeps its original context.`, "Open pinned context", "notes"],
    ["Get the app ready", setup ? "Repository setup needs attention. Inspect configuration before retrying." : agent.mobileTargets?.length && !web ? "Native previews are interactive concepts. Build runners are not connected; backend processes have separate status." : ready ? "Declared app processes are running. Inspect the app or service output to check its behavior." : "The app is not ready. Inspect startup, stopped services or missing configuration.", setup || !services.length ? "Configure app" : ready && web ? "Open live preview" : "Inspect services", setup || !services.length ? "setup" : ready && web ? "preview" : "terminals"],
    ["Review the exact code", cnCheckSummary(agent), cnReview(agent) ? "Open task review" : "Inspect changes", cnReview(agent) ? "review" : "changes"],
    ["Keep a recovery point", agent.checkpoints?.length ? `${agent.checkpoints.length} ${agent.checkpoints.length === 1 ? "checkpoint" : "checkpoints"} saved. Restoring code leaves app data alone unless explicitly selected.` : "No checkpoint saved yet. Save one before trying a change you may want to undo.", "Open recovery", "recovery"],
    ["Understand ongoing costs", cost?.external ? "No Veltic runner charge; external compute and local storage costs are not measured here. Managed tester versions and service storage remain separate." : cost ? `Illustrative compute ${money(cost.hourly)}/hour and retained storage ${money(cost.storage)}/month. Model use and external provider billing are separate; no live invoice is available here.` : "Review model usage and any compute or storage costs before leaving work running.", "Review idle policy", "cost"],
    ["Keep a copy of published code", "Export a selected published repository revision. Unshared working files and app data are not included.", "Export published code", "export"],
  ];
  openDialog("Resume work", `<div class="cn-content" data-cn-content="resume"><p class="cn-scope">${esc(agent.name)} · an optional checklist for returning to work</p><div class="cn-checklist" aria-label="Resume work checklist">${rows.map(([title, detail, label, action]) => `<section class="cn-checklist-row"><div><h3>${title}</h3><p>${esc(detail)}</p></div><div class="cn-check-actions">${cnButton(label, action, action === "setup" && setup ? `data-repo="${esc(setup)}"` : "")}${action === "cost" && typeof prOpen === "function" ? cnButton("AI access &amp; billing", "providers") : ""}</div></section>`).join("")}</div><p class="meta">Readiness comes from the saved demo state. A running process or a checklist item does not prove the app works.</p></div>`, `${cnButton("Back to catch up", "catchup")}<button class="button primary" data-action="close">Return to workspace</button>`);
}
function cnNotesDialog(agent, editId) {
  if (!cnOwn(agent)) return;
  const notes = cnNotes(agent);
  const edit = notes.find((note) => note.id === editId);
  openDialog("Pinned context", `<div class="cn-content" data-cn-content="notes"><p class="cn-scope">${ico("lock", 13)} Your notes for ${esc(projectFor(agent.project)?.name)}. Shared across your own agents in this project.</p>
    <section class="cn-notes" aria-label="Private project notes">${notes.map((note) => `<article class="cn-note"><h3>${esc(note.title)}</h3><p>${esc(note.body)}</p><small>${esc(note.source || "My note")} · updated ${esc(cnTime(note.updatedAt))} · ${note.include ? "For future instructions" : "Reference only"}</small><div class="cn-note-actions">${cnButton("Edit note", "edit-note", `data-note="${note.id}" aria-label="Edit note ${esc(note.title)}"`)}${cnButton("Remove note", "remove-note", `data-note="${note.id}" aria-label="Remove note ${esc(note.title)}"`)}</div></article>`).join("") || '<p class="meta">Pin a decision or a useful constraint so you do not need to repeat it when you return.</p>'}</section>
    <form id="cn-note-form" data-note="${edit?.id || ""}"><h3>${edit ? "Edit pinned note" : "Pin a decision or note"}</h3>${field("Note title", `<input name="title" value="${esc(edit?.title || "")}" required maxlength="80" placeholder="Keep imports reversible">`)}${field("Decision or context", `<textarea name="body" rows="3" required maxlength="1200" placeholder="What did you decide, and why?">${esc(edit?.body || "")}</textarea>`)}${field("Source (optional)", `<input name="source" value="${esc(edit?.source || (agent.task ? "Task " + agent.task : "My note"))}" maxlength="160" placeholder="Task, conversation or document">`)}<label class="check-option"><input type="checkbox" name="include" ${!edit || edit.include ? "checked" : ""}><span>Include in future instructions<small>Captured when your next scripted approach starts. Current work keeps its original context.</small></span></label></form><p class="meta">Private notes are not shared project instructions. Teammates cannot see them in tasks, reviews or previews.</p></div>`, `${cnButton("Back to catch up", "catchup")}<button class="button primary" form="cn-note-form" type="submit">${edit ? "Save note" : "Pin note"}</button>`);
}
function cnInit() {
  for (const agent of ownAgents()) cnRead(agent);
  if (typeof wfStart !== "function") return;
  const start = wfStart;
  wfStart = (agent, ...args) => {
    const result = start(agent, ...args);
    if (result && cnOwn(agent)) agent.product.context.pinnedNotes = cnNotes(agent).filter((note) => note.include).map((note) => ({ title: note.title, body: note.body, source: note.source, updatedAt: note.updatedAt }));
    return result;
  };
}
function cnDialog(title) {
  dialog.classList.toggle("cn-dialog", !!dialog.querySelector("[data-cn-content]"));
  const agent = currentAgent();
  if (!cnOwn(agent)) return;
  if (title === "Workspace") dialog.querySelector(".lifecycle-list")?.insertAdjacentHTML("afterbegin", `<div class="lifecycle-row"><div><strong>Pick up your work</strong><p>Recent changes, saved decisions and one useful next action.</p></div>${cnButton("Catch up", "catchup")}</div>`);
  const settings = dialog.querySelector('#st-form[data-scope="agent"][data-section="general"] fieldset');
  if (settings) settings.insertAdjacentHTML("beforeend", `<div class="st-row"><div><strong>Continuity</strong><p>Catch up on this workspace and keep private project decisions.</p></div>${cnButton("Catch up", "catchup")}</div>`);
  if (title === "Context used") {
    const notes = agent.product?.context?.pinnedNotes || [];
    dialog.querySelector(".dialog-body")?.insertAdjacentHTML("beforeend", `<section class="cn-captured"><h3>Private project notes captured</h3>${notes.length ? notes.map((note) => `<div><strong>${esc(note.title)}</strong><p>${esc(note.body)}</p><small>${esc(note.source || "My note")} · ${esc(cnTime(note.updatedAt))}</small></div>`).join("") : '<p class="meta">No pinned notes were captured for this approach.</p>'}</section>`);
  }
}
function cnAction(el) {
  if (!el.dataset.action?.startsWith("cn-")) return false;
  const agent = currentAgent();
  if (!cnOwn(agent)) return true;
  const action = el.dataset.action.slice(3);
  if (action === "catchup") cnCatchUp(agent);
  if (action === "resume") cnChecklist(agent);
  if (action === "notes" || action === "edit-note") cnNotesDialog(agent, el.dataset.note);
  if (action === "remove-note") {
    const notes = cnNotes(agent);
    const note = notes.find((n) => n.id === el.dataset.note);
    if (note) notes.splice(notes.indexOf(note), 1);
    save(); cnNotesDialog(agent); notify("Private note removed. Context already captured for existing work is unchanged.");
  }
  if (action === "mark") {
    if (ui.cnViewed?.key !== cnKey(agent)) return true;
    Object.assign(cnRead(agent), { count: Math.min(ui.cnViewed.count, agent.events.length), at: new Date().toISOString() });
    save(); cnCatchUp(agent); notify("Updates marked reviewed.");
  }
  if (["conversation", "changes", "preview", "terminals"].includes(action)) {
    closeDialog();
    ui.mobilePanel = action === "conversation" ? "activity" : action === "terminals" ? "terminal" : action;
    if (["changes", "preview"].includes(action)) ui.inspection = action;
    if (action === "terminals") ui.terminal = agent.terminals.find((t) => t.service && t.status !== "running")?.id || agent.terminals[0]?.id;
    rerender();
    if (action === "conversation") { scrollConversation(); document.getElementById("agent-message")?.focus(); }
  }
  if (action === "setup") envSetupDialog(agent.repos.includes(el.dataset.repo) ? el.dataset.repo : agent.repos[0]);
  if (action === "review") {
    const share = cnReview(agent);
    if (share) taskDialog(share.task);
  }
  if (action === "checks") wfChecks(agent);
  if (action === "usage") usageDialog(agent);
  if (action === "recovery") wfHistory(agent);
  if (action === "cost") envPolicyDialog(agent.id);
  if (action === "providers" && typeof prOpen === "function") prOpen(agent.id);
  if (action === "infrastructure" && typeof ifOpen === "function") ifOpen(agent.project, agent.id);
  if (action === "export") envExportDialog(agent.project, agent.repos[0]);
  if (["start", "reconnect", "restore-worker"].includes(action)) {
    closeDialog();
    const forwarded = document.createElement("button");
    forwarded.dataset.action = { start: "start-workspace", reconnect: "wf-reconnect", "restore-worker": "wf-recover" }[action];
    forwarded.dataset.id = agent.id;
    if (!featureHook("action", forwarded)) handleLifecycleAction(forwarded);
  }
  return true;
}
function cnSubmit(form, data) {
  if (form.id !== "cn-note-form") return false;
  const agent = currentAgent();
  if (!cnOwn(agent)) return true;
  const title = String(data.get("title") || "").trim().slice(0, 80);
  const body = String(data.get("body") || "").trim().slice(0, 1200);
  if (!title || !body) return true;
  state.continuityNotes ||= {};
  const notes = state.continuityNotes[`${state.viewer}:${agent.project}`] ||= [];
  const existing = notes.find((note) => note.id === form.dataset.note);
  if (form.dataset.note && !existing) return true;
  if (!existing && notes.length >= 20) { notify("Keep up to 20 private notes per project. Edit or remove a note first."); return true; }
  const values = { title, body, source: String(data.get("source") || "").trim().slice(0, 160), include: data.has("include"), updatedAt: new Date().toISOString() };
  if (existing) Object.assign(existing, values);
  else notes.push({ id: uid("note"), createdAt: values.updatedAt, ...values });
  save(); cnNotesDialog(agent); notify("Private note saved for this project.");
  return true;
}
(window.MVP_FEATURES ||= []).push({ init: cnInit, dialog: cnDialog, action: cnAction, submit: cnSubmit });
