/* Shared discussion and immutable review fixtures. All operations remain local demos. */
function rvCandidate(changes) {
  const text = JSON.stringify(changes.map(({ repo, file, content, baseSha }) => [repo, file, content, baseSha]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return `s${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
function rvWorkspaceChecks(agent) {
  return typeof workflowCheck === "function" ? workflowCheck(agent) : [
    { name: "Typecheck", status: "passed", output: "pnpm typecheck\nNo type errors in the selected candidate." },
    { name: "Unit tests", status: "passed", output: "pnpm test\nSelected candidate tests passed (demo)." },
    { name: "Browser flow", status: agent.product?.phase === "failed" ? "failed" : "passed", output: agent.product?.phase === "failed" ? "Expected an accessible validation message. None was shown." : "The scripted browser flow passed (demo)." },
  ];
}
function rvPrepare(share) {
  share.candidate ||= rvCandidate(share.changes);
  share.comments ||= [];
  share.version ||= 1;
  share.mergeResults ||= {};
  share.checkRuns ||= [
    { name: "Typecheck", status: "passed", output: "pnpm typecheck\nNo type errors (recorded demo result).", candidate: share.candidate },
    { name: "Browser flow", status: share.checks?.failed ? "failed" : share.checks ? "passed" : "pending", output: share.checks ? "Recorded scripted checks for these published files. No live runner is connected." : "Run the checks for this candidate before merging.", candidate: share.candidate },
  ];
  return share;
}
function rvShare(id) {
  const share = state.sharedChanges.find((s) => s.id === id && canAccessProject(s.project));
  return share && rvPrepare(share);
}
function rvTask(id) {
  return state.tasks.find((t) => t.id === id && canAccessProject(t.project));
}
function rvAttachment(attachment) {
  if (!/^data:(?:image\/(?:png|jpeg|webp)|text\/plain|application\/pdf);base64,/.test(attachment.data || "")) return "";
  return `<div class="rv-attachment-row"><a class="rv-attachment" href="${esc(attachment.data)}" download="${esc(attachment.name)}">${ico("file", 13)}${esc(attachment.name)}</a>${attachment.data.startsWith("data:image/") ? `<details class="rv-disclosure"><summary>View screenshot</summary><img class="rv-task-image" src="${esc(attachment.data)}" alt="${esc(attachment.name)}"></details>` : ""}</div>`;
}
function rvOwnSource(share) {
  if (share.author !== state.viewer || !canAccessProject(share.project)) return undefined;
  return ownAgents(share.project).find((a) => a.id === share.agentId) || ownAgents(share.project).find((a) => a.task === share.task && share.changes.every((c) => a.repos.includes(c.repo)));
}
function rvCaptureBases(agent) {
  agent.rvBases ||= {};
  for (const id of agent.repos) {
    const repo = state.repositories.find((r) => r.id === id);
    if (!repo) continue;
    const sha = agent.baseSha?.[id] || repo.sha;
    const original = sha === repo.sha ? repo : MVP_SEED.repositories.find((r) => r.id === id && r.sha === sha);
    if (original && !agent.rvBases[id]?.[sha]) (agent.rvBases[id] ||= {})[sha] = clone(original.files);
  }
}
function rvBaseFiles(agent, id) {
  return agent.rvBases?.[id]?.[agent.baseSha?.[id]];
}
function rvBlocked(share) {
  if (share.status === "superseded") return "A newer snapshot replaces this version.";
  if (share.status === "merged") return "";
  if (share.changes.some((c) => !share.mergeResults[c.repo]?.merged && state.repositories.find((r) => r.id === c.repo)?.sha !== c.baseSha)) return "Project main changed since this snapshot. Update in a private workspace and publish a new version.";
  if (share.comments.some((c) => c.request && !c.resolved)) return share.comments.filter((c) => c.request && !c.resolved).every((c) => c.addressed) ? "The revised snapshot is awaiting reviewer confirmation. Resolve the addressed threads before merging." : "Changes requested. Address the open review threads and publish a revised snapshot.";
  if (rvCandidate(share.changes) !== share.candidate || share.checkRuns.some((c) => c.candidate !== share.candidate)) return "Checks are outdated. Run checks for this candidate.";
  if (!share.checkRuns.length || share.checkRuns.some((c) => c.status !== "passed")) return "Required checks must pass for this candidate before merge.";
  return "";
}
/* Publishes the snapshot into each repository's main. Callers check rvBlocked first. */
function rvMerge(share) {
  const repos = [...new Set(share.changes.map((c) => c.repo))];
  let mergedNow = 0;
  for (const id of repos) {
    if (share.mergeResults[id]?.merged) continue;
    if (share.interruptMerge && mergedNow > 0) { share.mergeResults[id] = { merged: false, error: "Connection interrupted before this repository was updated." }; continue; }
    const repo = state.repositories.find((r) => r.id === id);
    for (const change of share.changes.filter((c) => c.repo === id)) repo.files[change.file] = change.content;
    repo.sha = rvCandidate(share.changes.filter((c) => c.repo === id)).slice(1, 8);
    share.mergeResults[id] = { merged: true, sha: repo.sha };
    if (repo.github) { repo.ahead = (repo.ahead || 0) + 1; repo.sync = "ahead"; }
    if (share.reconcileRepo === id) delete repo.rvRemote;
    mergedNow++;
  }
  share.interruptMerge = false;
  const complete = repos.every((id) => share.mergeResults[id]?.merged);
  share.status = complete ? "merged" : "review";
  const task = rvTask(share.task);
  if (task) task.status = complete ? "done" : "review";
  return complete;
}
function rvReviewSection(share) {
  rvPrepare(share);
  const author = MVP_USERS[share.author]?.name || share.author;
  const blocked = rvBlocked(share);
  const stale = share.changes.some((c) => !share.mergeResults[c.repo]?.merged && state.repositories.find((r) => r.id === c.repo)?.sha !== c.baseSha);
  const archived = share.status === "superseded";
  const merged = share.status === "merged";
  const partial = Object.values(share.mergeResults).some((r) => r.merged) && !merged;
  const label = merged ? "Merged into main" : archived ? "Replaced by a newer snapshot" : partial ? "Partially merged" : stale ? "Base moved" : share.comments.some((c) => c.request && !c.resolved) ? "Changes requested" : blocked ? "Checks need attention" : "Ready to merge";
  const source = rvOwnSource(share);
  const repos = [...new Set(share.changes.map((c) => c.repo))];
  const checksPass = share.checkRuns.filter((c) => c.status === "passed").length;
  const feedback = `rv-feedback-${share.id}`;
  const body = `<section class="shared-change" aria-label="Snapshot from ${esc(author)}"><div class="shared-change-head"><div><h3>Snapshot from ${esc(author)}</h3><p class="meta">Version ${share.version} · ${share.changes.length} files · <span class="mono">${esc(share.candidate)}</span></p></div>${statePill(merged ? "done" : blocked || partial ? "waiting" : "running", label)}</div><p class="meta">Based on ${repos.map((id) => `<span class="mono">${esc(id)} @ ${esc(share.changes.find((c) => c.repo === id).baseSha)}</span>`).join(", ")}</p>
    <details class="rv-disclosure"><summary class="check-line ${checksPass === share.checkRuns.length ? "" : "failed"}">${ico(checksPass === share.checkRuns.length ? "checkCircle" : "alert", 13)}${checksPass} of ${share.checkRuns.length} checks passed · ${esc(share.candidate)}</summary><p class="meta">Results belong to the selected snapshot content and its base. These are scripted demo checks.</p>${share.checkRuns.map((c, i) => `<details class="rv-check"><summary>${esc(c.name)} · ${esc(c.status)}${c.candidate !== share.candidate ? " · outdated" : ""}</summary><pre>${esc(c.output)}</pre>${source && !merged && !archived ? `<label class="check-option"><input type="checkbox" name="checks" value="${i}" form="${feedback}"><span>Include ${esc(c.name)} in agent feedback</span></label>` : ""}</details>`).join("")}${!merged && !archived ? `<button class="button small" data-action="rv-run-checks" data-share="${share.id}">Run candidate checks</button>` : ""}</details>
    ${share.changes.map((c) => `<details class="review-file"><summary>${ico("file", 12)}<span>${esc(c.repo + " / " + c.file)}</span>${statsLabel(c.base, c.content)}</summary>${renderDiff(c.base, c.content, `${c.file} changes`)}</details>`).join("")}
    ${partial || merged && repos.length > 1 ? `<div class="rv-merge-results" aria-label="Merge results">${repos.map((id) => `<p>${esc(id)} · ${share.mergeResults[id]?.merged ? `Merged at <span class="mono">${esc(share.mergeResults[id].sha)}</span>` : "Not merged. Retry is available."}</p>`).join("")}</div>` : ""}
    ${!archived ? `<details class="rv-disclosure" ${share.comments.length ? "open" : ""}><summary>Review discussion${share.comments.length ? ` (${share.comments.length})` : ""}</summary>${share.comments.map((c) => `<div class="rv-comment"><p class="meta">${esc(MVP_USERS[c.author]?.name || c.author)}${c.file ? ` · ${esc(c.file)}` : ""} · ${c.resolved ? "Resolved" : c.request ? "Changes requested" : "Comment"}</p><p>${esc(c.text)}</p>${c.response ? `<p class="meta">Author: ${esc(c.response)}</p>` : ""}${source && !merged && !c.resolved ? `<label class="check-option"><input type="checkbox" name="comments" value="${c.id}" form="${feedback}"><span>Send this thread to my agent</span></label>` : ""}${c.resolved || c.author !== state.viewer ? "" : `<button class="button small ghost" data-action="rv-resolve-thread" data-share="${share.id}" data-comment="${c.id}">Resolve thread</button>`}</div>`).join("") || '<p class="meta">Discuss the published files with your team.</p>'}${!merged ? `<form id="rv-comment-${share.id}" data-rv="review-comment" data-share="${share.id}">${field("Review comment", '<textarea name="comment" required maxlength="2000" placeholder="What should change, or what looks good?"></textarea>')}<div class="field-pair">${field("About", `<select name="file"><option value="">Whole snapshot</option>${share.changes.map((c) => `<option>${esc(c.repo + " / " + c.file)}</option>`).join("")}</select>`)}${field("Review outcome", '<select name="outcome"><option value="comment">Comment</option><option value="request">Request changes</option></select>')}</div><button class="button small" type="submit">Post review</button></form>${source ? `<form id="${feedback}" data-rv="feedback" data-share="${share.id}" class="rv-feedback"><p class="meta">Only selected threads and check output will be sent to ${esc(source.name)}.</p><button class="button small" type="submit">Send selected feedback to my agent</button></form>` : ""}` : ""}</details>` : ""}
    ${blocked && !archived ? `<div class="notice warn">${ico("alert", 13)}<span>${esc(blocked)}</span></div>` : ""}
    ${stale && !archived && !merged && share.author === state.viewer ? `<button class="button" data-action="rv-reconcile" data-share="${share.id}">Update in my workspace</button>` : ""}
    ${!source && !stale && !merged && !archived && share.author === state.viewer ? `<button class="button" data-action="rv-prepare-author" data-share="${share.id}">Prepare review workspace</button>` : ""}
    ${!merged && !archived ? `<button class="button primary" data-action="merge" data-share="${share.id}" ${blocked ? "disabled" : ""}>${ico("check", 13)}${partial ? "Retry remaining repositories" : `Merge ${share.changes.length} ${share.changes.length === 1 ? "file" : "files"} into main`}</button>${repos.length > 1 && !partial ? `<details class="rv-disclosure rv-demo"><summary>Try a merge interruption</summary><p class="meta">Pause the next merge after its first repository. Retry completes only the remaining repositories.</p><button class="button small" data-action="rv-interrupt-merge" data-share="${share.id}">${share.interruptMerge ? "Interruption armed" : "Interrupt next merge"}</button></details>` : ""}` : ""}</section>`;
  return archived ? `<details class="rv-disclosure"><summary>Previous snapshot · version ${share.version} · ${esc(share.candidate)}</summary>${body}</details>` : body;
}
function rvTaskDialog(id) {
  const task = rvTask(id);
  if (!task) return;
  const agents = ownAgents(task.project).filter((a) => a.task === id);
  const shares = state.sharedChanges.filter((s) => s.task === id && s.project === task.project);
  const blockers = state.tasks.filter((t) => (task.blockedBy || []).includes(t.id) && t.project === task.project);
  // A waiting snapshot is the reason to open this task: show it, its checks and merge first.
  const reviewFirst = shares.some((s) => s.status === "review");
  const reviews = shares.sort((a, b) => (a.status === "superseded") - (b.status === "superseded")).map(rvReviewSection).join("");
  openDialog(task.id,
    `${reviewFirst ? `${reviews}<h3 class="rv-task-heading">Task details</h3>` : ""}<form id="task-form" data-id="${esc(task.id)}">${field("Task", `<input name="title" value="${esc(task.title)}" required maxlength="100" ${reviewFirst ? "" : "autofocus"}>`)}${field("Description", `<textarea name="description">${esc(task.description)}</textarea>`)}<div class="field-pair">${field("Status", `<select name="status">${columns.map((c) => `<option value="${c.id}" ${c.id === task.status ? "selected" : ""}>${c.name}</option>`).join("")}</select>`)}${field("Assigned to", `<select name="assignee">${state.projects.find((p) => p.id === task.project).members.map((m) => `<option value="${m}" ${m === task.assignee ? "selected" : ""}>${esc(MVP_USERS[m]?.name || m)}</option>`).join("")}</select>`)}</div><details class="rv-disclosure"><summary>Scope and priority · ${task.repos.length} ${task.repos.length === 1 ? "repository" : "repositories"}${task.priority === "high" ? " · High" : ""}</summary>${field("Priority", `<select name="priority"><option value="normal" ${task.priority !== "high" ? "selected" : ""}>Normal</option><option value="high" ${task.priority === "high" ? "selected" : ""}>High</option></select>`)}<div class="field"><span>Repositories</span>${repoOptions(task.project, task.repos)}</div>${field("Blocked by", `<select name="blockedBy"><option value="">No dependency</option>${state.tasks.filter((t) => t.project === task.project && t.id !== task.id).map((t) => `<option value="${esc(t.id)}" ${(task.blockedBy || []).includes(t.id) ? "selected" : ""}>${esc(t.id + " · " + t.title)}</option>`).join("")}</select>`)}</details></form>
    ${blockers.map((t) => `<div class="notice ${t.status === "done" ? "" : "warn"}"><span>${t.status === "done" ? "Dependency completed" : "Blocked by"}: <button class="rv-text-button" data-action="task" data-id="${esc(t.id)}">${esc(t.id + " · " + t.title)}</button></span></div>`).join("")}
    ${task.externalId ? `<p class="meta">${esc(task.externalSource || "Demo issue tracker")} · ${esc(task.externalId)}</p>` : ""}
    ${(task.attachments || []).map(rvAttachment).join("")}
    ${agents.length ? `<div class="notice">${ico("lock", 13)}<span>Your private workspace${agents.length > 1 ? "s" : ""}: ${agents.map((a) => `<a href="${agentHref(a)}">${esc(a.name)}</a>`).join(", ")}</span></div>` : ""}
    <details class="rv-disclosure" ${(task.comments || []).length ? "open" : ""}><summary>Task discussion${task.comments?.length ? ` (${task.comments.length})` : ""}</summary>${(task.comments || []).map((c) => `<div class="rv-comment"><p class="meta">${esc(MVP_USERS[c.author]?.name || c.author)} · ${esc(c.time || "Now")}</p><p>${esc(c.text)}</p>${c.attachment ? `<a class="rv-attachment" href="${esc(c.attachment.data)}" download="${esc(c.attachment.name)}">${ico("file", 13)}${esc(c.attachment.name)}</a>` : ""}</div>`).join("")}<form id="rv-task-comment" data-rv="task-comment" data-task="${esc(task.id)}">${field("Task comment", '<textarea name="comment" maxlength="2000" placeholder="Add context or ask a teammate"></textarea>')}${field("Attachment (optional)", '<input type="file" name="attachment" accept="image/png,image/jpeg,image/webp,text/plain,application/pdf">')}<p class="meta">Shared with project members. Up to 2 MB per attachment.</p><button class="button small" type="submit">Post comment</button></form></details>
    ${reviewFirst ? "" : reviews}<p class="meta">Project members share this task and published snapshots. Private workspaces remain owner-only.</p>`,
    `${agents.length ? `<a class="button ghost" href="${agentHref(agents[0])}">${ico("terminal", 13)}Open your workspace</a>` : `<button class="button ghost" data-action="new-agent" data-project="${task.project}" data-task="${task.id}">Start my agent</button>`}<button class="button ${reviewFirst ? "" : "primary"}" type="submit" form="task-form">Save task</button>`);
}
function rvMembersDialog(projectId) {
  const p = projects().find((p) => p.id === projectId);
  if (!p) return;
  openDialog(`${p.name} members`, `<div class="member-list">${p.members.map((m) => `<div class="check-option">${avatar(m)}<span>${esc(MVP_USERS[m]?.name || m)}<small>${esc(MVP_USERS[m]?.email)} · ${m === state.viewer ? "You" : "Project member"}</small></span>${m !== state.viewer ? `<button class="button small ghost" data-action="rv-remove-member" data-project="${p.id}" data-member="${m}">Remove</button>` : ""}</div>`).join("")}${(p.invites || []).map((email) => `<div class="check-option invited"><span class="avatar pending" aria-hidden="true">?</span><span>${esc(email)}<small>Invited · not yet accepted</small></span><button class="button small ghost" data-action="revoke-invite" data-project="${p.id}" data-email="${esc(email)}">Revoke</button></div>`).join("")}</div><form id="invite-form" data-project="${p.id}" class="invite-form">${field("Invite by email", '<input name="email" type="email" required placeholder="teammate@company.com" autocomplete="off">')}</form><p class="meta">Try sarah@example.com or pawel@example.com, then switch demo account to accept on the project launcher.</p><div class="notice">${ico("users", 13)}<span>Members share tasks, repository main and published snapshots. Removing a member revokes their project and workspace access.</span></div>`, '<button class="button" data-action="close">Done</button><button class="button primary" type="submit" form="invite-form">Send invite</button>');
}
function rvNewPrivateAgent(project, repoIds, task, name) {
  const id = uid("reconcile");
  const agent = { id, project, owner: state.viewer, name, model: "GPT-6 Astra", repos: repoIds, task, status: "running", branch: `${state.viewer}/${id}`, collaborators: [], progress: "Review the proposed reconciliation", updated: "Just now", usage: { model: 0, compute: 0, limit: 10 }, events: [{ kind: "system", time: "Now", text: "Private reconciliation workspace created from the current published repositories." }], files: Object.fromEntries(repoIds.map((id) => [id, clone(state.repositories.find((r) => r.id === id).files)])), baseSha: Object.fromEntries(repoIds.map((id) => [id, state.repositories.find((r) => r.id === id).sha])), terminals: [{ id: "agent", name: "Agent", repo: repoIds[0], command: "agent run", status: "running", lines: ["Private reconciliation workspace ready (demo)."] }], shares: [], changesShared: false };
  state.agents.push(agent);
  if (typeof stDefaults === "function") {
    const defaults = stDefaults(project); agent.model = defaults.model; agent.usage.limit = defaults.limit; stCreated(agent); if (typeof ifCapture === "function") ifCapture(agent); if (typeof prCreated === "function") prCreated(agent);
  }
  rvCaptureBases(agent);
  return agent;
}
function rvReconcileDialog(shareId, repoId) {
  const share = shareId ? rvShare(shareId) : null;
  const repo = repoId ? state.repositories.find((r) => r.id === repoId && canAccessProject(r.project)) : null;
  if (share && (share.author !== state.viewer || ["merged", "superseded"].includes(share.status))) return;
  if (!share && (!repo || repo.sync !== "conflict")) return;
  let source = share ? rvOwnSource(share) : ownAgents(repo.project).find((a) => a.repos.includes(repo.id));
  if (!source) source = rvNewPrivateAgent(share?.project || repo.project, share ? [...new Set(share.changes.map((c) => c.repo))] : [repo.id], share?.task || null, share ? "Update review" : `Reconcile ${repo.name}`);
  if (share) share.agentId = source.id;
  rvCaptureBases(source);
  const changes = share ? share.changes.filter((c) => !share.mergeResults[c.repo]?.merged) : [{ repo: repo.id, file: "README.md", content: repo.rvRemote?.content || `${repo.files["README.md"] || ""}\n## Setup\nUse Node 22 and pnpm for local development.\n`, base: repo.files["README.md"] || "", baseSha: repo.sha }];
  const selection = changes.map((c) => ({ repo: c.repo, file: c.file }));
  const repoIds = [...new Set(changes.map((c) => c.repo))];
  for (const id of repoIds) {
    const main = state.repositories.find((r) => r.id === id).files;
    const base = rvBaseFiles(source, id);
    const working = source.files[id] || {};
    for (const file of new Set([...Object.keys(main), ...Object.keys(working), ...Object.keys(base || {})])) {
      if (selection.some((c) => c.repo === id && c.file === file) || working[file] === main[file]) continue;
      if (base && (working[file] === base[file] || main[file] === base[file])) continue;
      changes.push({ repo: id, file, content: working[file], base: main[file], baseSha: source.baseSha[id], private: true, unknownBase: !base });
    }
  }
  const pending = { shareId: share?.id, repoId: repo?.id, changes, selection, expected: Object.fromEntries(repoIds.map((id) => [id, state.repositories.find((r) => r.id === id).sha])) };
  source.rvReconcile = pending;
  save();
  openDialog("Reconcile in your workspace", `<p>${esc(source.name)} · private to ${esc(user().name)}. Choose each file's resolution before publishing a new snapshot.</p><form id="rv-reconcile-form" data-rv="reconcile" data-agent="${source.id}">${changes.map((c, i) => { const current = state.repositories.find((r) => r.id === c.repo); return `<div class="rv-conflict"><h3>${esc(c.repo + " / " + c.file)}</h3><p class="meta">${esc(current.sha)} · ${c.private ? "Your unshared work also changed this file" : share ? "Project main and your snapshot" : "Veltic main and incoming GitHub change"}</p><details class="review-file"><summary>Inspect both versions</summary>${renderDiff(current.files[c.file] || "", c.content, `Conflict in ${c.file}`)}</details>${field("Resolution", `<select name="resolution-${i}" required>${c.unknownBase ? '<option value="" selected disabled>Choose a resolution</option>' : ""}<option value="incoming">${c.private ? "Keep my private changes" : share ? "Use my selected changes" : "Use incoming GitHub change"}</option><option value="main">Keep project main</option><option value="edit">Use my edited resolution below</option></select>`)}<details class="rv-disclosure"><summary>Edit resolved content</summary>${field("Resolved file contents", `<textarea class="mono" name="content-${i}" rows="8">${esc(c.content)}</textarea>`)}</details></div>`; }).join("")}<p class="meta">A checkpoint preserves this attempt. Unrelated private changes stay private; unchanged files follow the latest main. Publish the selected resolution for review before merging.</p></form>`, '<button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="rv-reconcile-form">Apply resolution privately</button>');
}
function rvPublish(agent, task, selected) {
  const previous = agent.rvReplaces && rvShare(agent.rvReplaces);
  const predecessor = previous?.status === "review" && previous.task === task.id && previous.author === state.viewer ? previous : null;
  const candidate = rvCandidate(selected);
  const share = { id: uid("review"), project: agent.project, task: task.id, author: state.viewer, agentId: agent.id, status: "review", time: "Now", candidate, version: predecessor ? predecessor.version + 1 : 1, changes: clone(selected), comments: predecessor ? clone(predecessor.comments).map((c) => ({ ...c, addressed: c.addressed || (agent.rvAddressed || []).includes(c.id), response: (agent.rvAddressed || []).includes(c.id) ? "Updated in this snapshot; please review the revised diff and resolve this thread if addressed." : c.response })) : [], mergeResults: {}, checkRuns: rvWorkspaceChecks(agent).map((c) => ({ ...c, candidate })), reconcileRepo: agent.rvReconcileRepo || undefined };
  if (predecessor) { predecessor.status = "superseded"; predecessor.replacedBy = share.id; }
  state.sharedChanges.push(share);
  task.status = "review";
  agent.changesShared = true;
  delete agent.rvReplaces;
  delete agent.rvAddressed;
  delete agent.rvReconcileRepo;
  delete agent.rvShareSelection;
  event(agent, `Shared snapshot ${candidate} on ${task.id}. Only selected files and review replies are project-visible.`, "system");
  return share;
}
function rvFeedbackReady(agent, share) {
  agent.rvReplaces = share.id;
  agent.rvShareSelection = share.changes.map((c) => ({ repo: c.repo, file: c.file }));
  agent.rvAddressed = agent.rvFeedback.comments;
  delete agent.rvFeedback;
  delete agent.rvManualFeedback;
  event(agent, "Prepared a review correction privately. Inspect Changes, then share the revised snapshot. The reviewer still confirms whether their feedback is addressed.", "agent");
  save(); closeDialog(); rerender(); notify("Private changes updated. Inspect the diff and share a revised snapshot.");
}
function rvRender() {
  if (route === "index") {
    const invitations = state.projects.filter((p) => !p.members.includes(state.viewer) && (p.invites || []).includes(user().email));
    const heading = app.querySelector(".page-heading");
    if (invitations.length && heading) heading.insertAdjacentHTML("afterend", `<section class="rv-invitations" aria-label="Project invitations">${invitations.map((p) => `<div class="notice"><span>You're invited to <strong>${esc(p.name)}</strong></span><button class="button small" data-action="rv-accept-invite" data-project="${p.id}">Accept invitation</button><button class="button small ghost" data-action="rv-decline-invite" data-project="${p.id}">Decline</button></div>`).join("")}</section>`);
  }
  const agent = currentAgent();
  if (agent?.rvFeedback && !app.querySelector("[data-rv-feedback-notice]")) {
    const feed = document.getElementById("activity-feed");
    feed?.insertAdjacentHTML("beforeend", `<div class="notice rv-workspace-notice" data-rv-feedback-notice><span>Review feedback is ready in this workspace.</span><button class="button small" data-action="rv-apply-feedback" data-share="${esc(agent.rvFeedback.shareId)}">Apply review feedback</button></div>`);
  }
  if (agent?.rvReplaces && !agent.rvFeedback && !app.querySelector("[data-rv-revision-notice]")) document.getElementById("activity-feed")?.insertAdjacentHTML("beforeend", `<div class="notice rv-workspace-notice" data-rv-revision-notice><span>Your private revision is ready to inspect.</span><button class="button small" data-action="share-changes">Share revised snapshot</button></div>`);
}
function rvDialogHook() {
  const shareForm = dialog.querySelector("#share-form");
  const source = shareForm && ownAgents().find((a) => a.id === shareForm.dataset.agent);
  if (source?.rvShareSelection) {
    const changes = changedFiles(source);
    for (const input of shareForm.querySelectorAll('input[name="changes"]')) {
      const change = changes[Number(input.value)];
      input.checked = source.rvShareSelection.some((c) => c.repo === change?.repo && c.file === change?.file);
    }
  }
  const github = dialog.querySelector("#github-form");
  if (!github) return;
  const repo = state.repositories.find((r) => r.id === github.dataset.repo && canAccessProject(r.project));
  if (!repo || dialog.querySelector("[data-rv-github]")) return;
  github.insertAdjacentHTML("afterend", repo.sync === "conflict" ? `<div data-rv-github><button class="button" data-action="rv-github-reconcile" data-repo="${repo.id}">Reconcile in my workspace</button></div>` : repo.github && repo.sync !== "syncing" ? `<details class="rv-disclosure rv-demo" data-rv-github><summary>Try a diverged GitHub branch</summary><p class="meta">A teammate changed the README on GitHub while Veltic main also moved.</p><button class="button small" data-action="rv-github-diverge" data-repo="${repo.id}">Simulate incoming changes</button></details>` : "");
}
function rvAction(el) {
  const action = el.dataset.action;
  if (action !== "merge" && !action.startsWith("rv-")) return false;
  const share = el.dataset.share ? rvShare(el.dataset.share) : null;
  if (action === "merge") {
    if (!share || share.status === "merged") return true;
    const blocked = rvBlocked(share);
    if (blocked) { notify(blocked); return true; }
    const complete = rvMerge(share);
    save(); rerender(); taskDialog(share.task);
    notify(complete ? "Selected changes merged into project main. Agent workspaces remain private." : "One repository merged. The remaining repositories are unchanged; retry to finish.");
    return true;
  }
  if (action === "rv-run-checks" && share && !["merged", "superseded"].includes(share.status)) {
    const match = share.candidate === rvCandidate(share.changes);
    if (!match) { notify("Snapshot content changed unexpectedly. Publish a new immutable snapshot."); return true; }
    share.checkRuns = share.checkRuns.map((c) => ({ ...c, candidate: share.candidate, status: c.status === "failed" ? "failed" : "passed", output: c.status === "failed" ? c.output : `${c.name}: passed on ${share.candidate} (scripted demo).` }));
    save(); taskDialog(share.task); notify("Candidate checks rerun. Failing code needs a revised snapshot.");
  }
  if (action === "rv-interrupt-merge" && share && share.status === "review") { share.interruptMerge = true; save(); taskDialog(share.task); notify("The next merge will pause after the first repository (demo)."); }
  if (action === "rv-resolve-thread" && share) {
    const comment = share.comments.find((c) => c.id === el.dataset.comment);
    if (comment && comment.author === state.viewer) { comment.resolved = true; save(); taskDialog(share.task); }
    else notify("The reviewer can resolve their thread, or the author can address it in a revised snapshot.");
  }
  if (action === "rv-reconcile" && share) rvReconcileDialog(share.id);
  if (action === "rv-prepare-author" && share && share.author === state.viewer && !["merged", "superseded"].includes(share.status)) {
    const agent = rvOwnSource(share) || rvNewPrivateAgent(share.project, [...new Set(share.changes.map((c) => c.repo))], share.task, "Revise shared changes");
    for (const c of share.changes) { agent.files[c.repo][c.file] = c.content; agent.baseSha[c.repo] = c.baseSha; }
    share.agentId = agent.id;
    save(); taskDialog(share.task); notify("Your private review workspace is ready. Select the feedback to send.");
  }
  if (action === "rv-github-reconcile") rvReconcileDialog(null, el.dataset.repo);
  if (action === "rv-github-diverge") {
    const repo = state.repositories.find((r) => r.id === el.dataset.repo && canAccessProject(r.project));
    if (repo?.github) { repo.sync = "conflict"; repo.rvRemote = { sha: "remote73", content: `${repo.files["README.md"] || ""}\n## Setup\nUse Node 22 and pnpm for local development.\n` }; save(); rerender(); syncDialog(repo.id); }
  }
  if (["rv-apply-feedback", "rv-apply-feedback-confirm"].includes(action)) {
    const agent = currentAgent();
    if (!agent || !share || agent.rvFeedback?.shareId !== share.id || share.author !== state.viewer) return true;
    if (["paused", "stopped", "starting", "failed"].includes(agent.status)) { notify("Start or resume this workspace before applying feedback. Your selected feedback is retained."); return true; }
    const working = share.changes.map((c) => ({ ...c, content: agent.files[c.repo]?.[c.file] || "" }));
    const worktree = rvCandidate(working);
    const divergent = working.filter((c, i) => c.content !== share.changes[i].content);
    if (divergent.length && (action !== "rv-apply-feedback-confirm" || el.dataset.worktree !== worktree)) {
      openDialog("Preserve your newer work", `<p>Your worktree has changed since the reviewed snapshot. Applying this demo correction starts from the reviewed files below. A checkpoint preserves your current attempt.</p><ul>${divergent.map((c) => `<li>${esc(c.repo + " / " + c.file)}</li>`).join("")}</ul>`, `<button class="button" data-action="close">Keep working</button><button class="button primary" data-action="rv-apply-feedback-confirm" data-share="${share.id}" data-worktree="${worktree}">Save checkpoint and apply feedback</button>`);
      return true;
    }
    if (typeof wfCheckpoint === "function") wfCheckpoint(agent, "Before applying review feedback");
    closeDialog();
    for (const c of share.changes) (agent.files[c.repo] ||= {})[c.file] = c.content;
    if (typeof wfFix === "function" && agent.product) wfFix(agent);
    else {
      const c = share.changes.find((c) => /dashboard/.test(c.file)) || share.changes.find((c) => /auth|login/.test(c.file)) || share.changes[0];
      let content = agent.files[c.repo][c.file];
      if (content.includes("return saved ? JSON.parse(saved)") && !content.includes("try {")) content = content.replace("return saved ? JSON.parse(saved) : { period: '7d', event: 'all' };", "try {\n      return saved ? JSON.parse(saved) : { period: '7d', event: 'all' };\n    } catch {\n      return { period: '7d', event: 'all' };\n    }");
      else if (content.includes("requestSignInLink(email)")) content = content.replace("requestSignInLink(email)", "requestSignInLink(email.trim())");
      else if (content.includes("const { email } = request.body;")) content = content.replace("const { email } = request.body;", "const email = String(request.body.email || '').trim();\n    if (!email.includes('@')) return reply.code(400).send({ error: 'Enter a valid email' });");
      agent.files[c.repo][c.file] = content;
    }
    if (share.changes.every((c) => agent.files[c.repo]?.[c.file] === c.content)) {
      const target = share.changes[0];
      agent.rvManualFeedback = { shareId: share.id, repo: target.repo, file: target.file, original: target.content };
      save();
      openDialog("Edit the review correction", `<p>This snapshot has no further scripted correction. Enter a specific change to ${esc(target.file)}; the existing published version stays unchanged.</p><form id="rv-manual-feedback" data-rv="manual-feedback" data-agent="${agent.id}">${field("Revised file contents", `<textarea class="mono" name="content" rows="12" required>${esc(target.content)}</textarea>`)}</form>`, '<button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="rv-manual-feedback">Save private correction</button>');
      return true;
    }
    rvFeedbackReady(agent, share);
  }
  if (action === "rv-remove-member") {
    const project = projects().find((p) => p.id === el.dataset.project);
    const member = el.dataset.member;
    if (project?.members.includes(member) && member !== state.viewer) openDialog("Remove project member", `<p>Remove ${esc(MVP_USERS[member]?.name)} from ${esc(project.name)}? Their project, repository, preview and workspace access is revoked. Existing published snapshots stay on shared tasks.</p>`, `<button class="button" data-action="close">Cancel</button><button class="button danger" data-action="rv-confirm-remove" data-project="${project.id}" data-member="${member}">Remove member</button>`);
  }
  if (action === "rv-confirm-remove") {
    const project = projects().find((p) => p.id === el.dataset.project);
    const member = el.dataset.member;
    if (project?.members.includes(member) && member !== state.viewer) { project.members = project.members.filter((m) => m !== member); for (const grant of state.previewShares || []) { const agent = state.agents.find((a) => a.id === grant.agent); if (agent?.project === project.id && agent.owner === member) grant.active = false; } save(); rerender(); membersDialog(project.id); notify("Member removed. Shared snapshots are retained."); }
  }
  if (["rv-accept-invite", "rv-decline-invite"].includes(action)) {
    const project = state.projects.find((p) => p.id === el.dataset.project && (p.invites || []).includes(user().email));
    if (project) { project.invites = project.invites.filter((email) => email !== user().email); if (action === "rv-accept-invite" && !project.members.includes(state.viewer)) project.members.push(state.viewer); save(); rerender(); notify(action === "rv-accept-invite" ? `Joined ${project.name}. Your teammates' workspaces remain private.` : "Invitation declined."); }
  }
  return true;
}
function rvSubmit(form, data) {
  const value = (name) => String(data.get(name) || "").trim();
  if (form.id === "task-form") {
    const task = rvTask(form.dataset.id);
    if (!task) return true;
    const repos = data.getAll("repos").filter((id) => projectRepos(task.project).some((r) => r.id === id));
    const dependency = state.tasks.find((t) => t.id === value("blockedBy") && t.project === task.project && t.id !== task.id);
    let cursor = dependency;
    const seen = new Set([task.id]);
    while (cursor) { if (seen.has(cursor.id)) { notify("That dependency would create a cycle. Choose another task."); return true; } seen.add(cursor.id); cursor = state.tasks.find((t) => (cursor.blockedBy || []).includes(t.id)); }
    const project = projects().find((p) => p.id === task.project);
    if (!value("title") || !columns.some((c) => c.id === value("status")) || !project.members.includes(value("assignee"))) return true;
    Object.assign(task, { title: value("title"), description: value("description"), status: value("status"), assignee: value("assignee"), priority: value("priority") === "high" ? "high" : "normal", repos, blockedBy: dependency ? [dependency.id] : [] });
    save(); closeDialog(); rerender(); notify("Shared task updated."); return true;
  }
  if (form.id === "share-form") {
    const agent = currentAgent();
    const task = agent && state.tasks.find((t) => t.id === value("task") && t.project === agent.project);
    if (!agent || !task) return true;
    const changes = changedFiles(agent);
    const selected = [...new Set(data.getAll("changes"))].map((i) => changes[Number(i)]).filter(Boolean).map((c) => ({ ...c, baseSha: agent.baseSha[c.repo] }));
    if (!selected.length) { notify("Choose at least one file to share."); return true; }
    rvPublish(agent, task, selected);
    save(); closeDialog(); rerender(); notify(`Changes shared on ${task.id} for project review.`); return true;
  }
  if (!form.dataset.rv) return false;
  if (form.dataset.rv === "manual-feedback") {
    const agent = ownAgents().find((a) => a.id === form.dataset.agent);
    const pending = agent?.rvManualFeedback;
    const share = pending && rvShare(pending.shareId);
    if (!agent || !pending || !share || share.author !== state.viewer || agent.rvFeedback?.shareId !== share.id) return true;
    if (["paused", "stopped", "starting", "failed"].includes(agent.status)) { notify("Start or resume this workspace before saving the correction."); return true; }
    if (agent.files[pending.repo]?.[pending.file] !== pending.original) { notify("This file changed while editing. Reopen the correction to keep the newer work."); return true; }
    const content = String(data.get("content") || "");
    if (!content.trim() || content === pending.original) { notify("Make a change to the file before saving a correction."); return true; }
    if (typeof wfCheckpoint === "function") wfCheckpoint(agent, "Before manual review correction");
    agent.files[pending.repo][pending.file] = content;
    rvFeedbackReady(agent, share);
  }
  if (form.dataset.rv === "task-comment") {
    const task = rvTask(form.dataset.task);
    const file = data.get("attachment");
    if (!task || !value("comment") && !(file instanceof File && file.size)) return true;
    const comment = { id: uid("comment"), author: state.viewer, text: value("comment"), time: "Now" };
    const post = () => { if (!canAccessProject(task.project) || state.viewer !== comment.author) return; (task.comments ||= []).push(comment); try { save(); } catch { task.comments = task.comments.filter((c) => c.id !== comment.id); notify("Demo storage is full. Remove the attachment and try again."); return; } taskDialog(task.id); notify("Comment shared with project members."); };
    if (file instanceof File && file.size) {
      if (file.size > 2 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp", "text/plain", "application/pdf"].includes(file.type)) { notify("Choose a PNG, JPEG, WebP, text or PDF file up to 2 MB."); return true; }
      const reader = new FileReader();
      reader.onload = () => { comment.attachment = { name: file.name, data: reader.result }; post(); };
      reader.onerror = () => notify("Attachment could not be read. Please try again.");
      reader.readAsDataURL(file);
    } else post();
  }
  if (form.dataset.rv === "review-comment") {
    const share = rvShare(form.dataset.share);
    if (!share || ["merged", "superseded"].includes(share.status) || !value("comment")) return true;
    share.comments.push({ id: uid("thread"), author: state.viewer, text: value("comment"), file: value("file"), request: value("outcome") === "request", resolved: false });
    save(); taskDialog(share.task); notify(value("outcome") === "request" ? "Changes requested on this snapshot." : "Review comment posted.");
  }
  if (form.dataset.rv === "feedback") {
    const share = rvShare(form.dataset.share);
    const agent = share && rvOwnSource(share);
    if (!agent || !share || ["merged", "superseded"].includes(share.status)) return true;
    const comments = data.getAll("comments").filter((id) => share.comments.some((c) => c.id === id && !c.resolved));
    const checks = data.getAll("checks").map(Number).filter((i) => share.checkRuns[i]);
    if (!comments.length && !checks.length) { notify("Select review threads or check output first."); return true; }
    agent.rvFeedback = { shareId: share.id, comments, checks };
    const lines = [...comments.map((id) => share.comments.find((c) => c.id === id).text), ...checks.map((i) => `${share.checkRuns[i].name}: ${share.checkRuns[i].output}`)];
    event(agent, `Selected feedback from snapshot ${share.candidate}:\n${lines.join("\n")}`, "user");
    save(); openDialog("Feedback sent to your agent", `<p>${esc(agent.name)} received ${comments.length} review threads and ${checks.length} check results. Its private conversation remains visible only to you.</p>`, `<button class="button" data-action="close">Close</button><a class="button primary" href="${agentHref(agent)}">Open agent feedback</a>`);
  }
  if (form.dataset.rv === "reconcile") {
    const agent = ownAgents().find((a) => a.id === form.dataset.agent);
    const pending = agent?.rvReconcile;
    if (!pending) return true;
    if (Object.entries(pending.expected).some(([id, sha]) => state.repositories.find((r) => r.id === id)?.sha !== sha)) { notify("Project main changed again. Reopen reconciliation to inspect the latest versions."); return true; }
    const share = pending.shareId ? rvShare(pending.shareId) : null;
    if (pending.shareId && (!share || share.author !== state.viewer)) return true;
    if (pending.changes.some((c, i) => !["main", "incoming", "edit"].includes(value(`resolution-${i}`)))) { notify("Choose a resolution for each conflicting file."); return true; }
    if (typeof wfCheckpoint === "function") wfCheckpoint(agent, "Before reconciling published changes");
    for (const id of Object.keys(pending.expected)) {
      const repo = state.repositories.find((r) => r.id === id);
      const base = rvBaseFiles(agent, id);
      const working = agent.files[id] || {};
      const rebased = clone(repo.files);
      for (const file of new Set([...Object.keys(working), ...Object.keys(base || {})])) {
        if (base && working[file] === base[file]) continue;
        if (working[file] === undefined) delete rebased[file];
        else rebased[file] = working[file];
      }
      agent.files[id] = rebased;
      (agent.rvBases[id] ||= {})[repo.sha] = clone(repo.files);
      agent.baseSha[id] = repo.sha;
    }
    pending.changes.forEach((c, i) => {
      const repo = state.repositories.find((r) => r.id === c.repo);
      const content = value(`resolution-${i}`) === "main" ? repo.files[c.file] : value(`resolution-${i}`) === "edit" ? String(data.get(`content-${i}`) || "") : c.content;
      if (content === undefined) delete agent.files[c.repo][c.file];
      else agent.files[c.repo][c.file] = content;
    });
    agent.rvShareSelection = pending.selection;
    if (share) { agent.rvReplaces = share.id; agent.task = share.task; }
    if (pending.repoId) {
      agent.rvReconcileRepo = pending.repoId;
      if (!agent.task) { const task = { id: uid("SYNC").toUpperCase(), project: agent.project, title: `Reconcile ${pending.repoId} with GitHub`, description: "Review the incoming changes in Veltic before synchronizing published main.", repos: [pending.repoId], status: "doing", assignee: state.viewer, priority: "normal" }; state.tasks.push(task); agent.task = task.id; }
    }
    delete agent.rvReconcile;
    event(agent, "Applied the chosen reconciliation to this private worktree. Inspect Changes and share a new snapshot; published main has not changed.", "system");
    save(); closeDialog(); location.href = agentHref(agent);
  }
  return true;
}
(window.MVP_FEATURES ||= []).push({ init() { for (const share of state.sharedChanges) rvPrepare(share); for (const agent of state.agents) rvCaptureBases(agent); taskDialog = rvTaskDialog; reviewSection = rvReviewSection; membersDialog = rvMembersDialog; }, agentCreated: rvCaptureBases, render: rvRender, dialog: rvDialogHook, action: rvAction, submit: rvSubmit });
