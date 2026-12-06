"use strict";

const WF_SCENARIOS = {
  signin: {
    title: "Add email sign-in", prompt: "Add email sign-in and keep the existing GitHub option.",
    question: "How should people sign in?", options: ["Email link", "Email and password"], choices: ["email", "password"],
    steps: ["Update the sign-in form", "Connect the authentication API", "Check invalid and successful sign-ins"],
    check: "Sign-in validation", failure: "Invalid input shows a generic error. Show a useful inline email error before submitting.",
  },
  csv: {
    title: "Import customer records", prompt: "Let customers import a CSV, preview their records and fix invalid rows.",
    question: "What should happen to columns we do not recognise?", options: ["Ignore extra columns", "Reject the file"], choices: ["ignore", "reject"],
    steps: ["Add a CSV upload and preview", "Validate rows against the import policy", "Check extra columns and save valid records"],
    check: "CSV unknown columns", failure: "The importer applies the wrong unknown-column policy. The preview and validator must agree.",
  },
  filters: {
    title: "Remember dashboard filters", prompt: "Keep the selected date range and event filter when I return to the dashboard.",
    question: "How long should the dashboard remember the filters?", options: ["Across visits", "This session only"], choices: ["persistent", "session"],
    steps: ["Add the date and event filters", "Store the selected preferences", "Verify reload and reset behaviour"],
    check: "Saved filters", failure: "Reset leaves an old filter in storage. A reload restores the wrong selection.",
  },
};
function wfScenario(prompt = "") {
  if (/csv|import|customer record/i.test(prompt)) return "csv";
  if (/filter|dashboard|date range/i.test(prompt)) return "filters";
  return "signin";
}
function wfOwn(agent) {
  return agent && agent.owner === state.viewer && canAccessProject(agent.project);
}
function wfReady(agent) {
  return wfOwn(agent) && !["stopped", "starting", "paused", "failed"].includes(agent.status) && (typeof prAvailable !== "function" || prAvailable(agent)) && (typeof ifAgentReady !== "function" || ifAgentReady(agent));
}
function wfCommit(message) {
  save();
  rerender();
  if (message) notify(message);
}
function wfCheckpoint(agent, label) {
  if (!wfOwn(agent)) return;
  const checkpoint = {
    id: uid("checkpoint"), label, time: new Date().toISOString(),
    files: clone(agent.files), baseSha: clone(agent.baseSha || {}),
    product: agent.product ? clone(agent.product) : null, appData: clone(agent.appData || {}),
  };
  (agent.checkpoints ||= []).push(checkpoint);
  if (agent.checkpoints.length > 16) agent.checkpoints.shift();
  return checkpoint;
}
function wfStart(agent, scenario, prompt) {
  if (!wfOwn(agent)) return;
  scenario = WF_SCENARIOS[scenario] ? scenario : wfScenario(prompt);
  const example = WF_SCENARIOS[scenario];
  if (!wfReady(agent)) {
    (agent.instructionQueue ||= []).push({ id: uid("instruction"), text: prompt || example.prompt, mode: "plan" });
    event(agent, "Revision request queued. Start or resume the workspace before planning.", "system");
    return;
  }
  wfCheckpoint(agent, "Before " + (prompt || example.title).slice(0, 70));
  state.operations = state.operations.filter((op) => op.id !== agent.id || !op.kind.startsWith("wf-"));
  for (const question of agent.events.filter((e) => e.workflow && !e.answered)) question.answered = true;
  const previous = ["plan", "building"].includes(agent.product?.phase) ? agent.product.previewBefore : agent.product;
  const previewBefore = previous ? { scenario: previous.scenario, phase: previous.phase, revision: previous.revision, choice: previous.choice } : null;
  agent.product = {
    scenario, phase: "plan", revision: (agent.product?.revision || 0),
    choice: example.choices[0], prompt: prompt || example.prompt, steps: [...example.steps], startMode: agent.workMode || "build",
    previewBefore,
  };
  agent.context ||= { instructions: "", references: [], attachments: [] };
  agent.product.context = {
    project: projectFor(agent.project)?.instructions || "", personal: agent.context.instructions || "",
    references: [...(agent.context.references || [])], attachments: (agent.context.attachments || []).map((x) => x.name),
  };
  agent.appData ||= { records: [], filters: {} };
  event(agent, `I’ll work on “${agent.product.prompt}”. Here is a short approach you can adjust before I change the app.`, "agent");
  event(agent, example.question, "question", { workflow: true, options: example.options });
  agent.status = "waiting";
  agent.progress = "Choose an approach before building";
  const term = agent.terminals.find((t) => t.id === "agent");
  if (term) term.status = "waiting";
  return agent.product;
}
function wfCode(agent, fixed) {
  const p = agent.product;
  const frontend = agent.terminals.find(isFrontend)?.repo || agent.repos[0];
  const backend = agent.terminals.find((t) => t.service === "api" || t.port === 4000)?.repo || frontend;
  if (p.scenario === "signin") {
    agent.files[frontend]["src/pages/login.tsx"] = `import { useState } from 'react';\n\nexport function Login() {\n  const [email, setEmail] = useState('');\n${p.choice === "password" ? "  const [password, setPassword] = useState('');\n" : ""}  const [error, setError] = useState('');\n  async function submit(event) {\n    event.preventDefault();\n${fixed ? "    if (!email.includes('@')) return setError('Enter a valid email');\n" : ""}    await fetch('/api/auth/${p.choice === "password" ? "password" : "email"}', { method: 'POST', body: JSON.stringify({ email${p.choice === "password" ? ", password" : ""} }) });\n  }\n  return <form onSubmit={submit}>\n    <h1>Welcome back.</h1>\n    <input aria-label="Email address" value={email} onChange={e => setEmail(e.target.value)} />\n${p.choice === "password" ? '    <input aria-label="Password" type="password" value={password} onChange={e => setPassword(e.target.value)} />\n' : ""}    <p role="alert">{error}</p>\n    <button>Continue with ${p.choice === "password" ? "password" : "email"}</button>\n    <a href="/api/auth/github">Continue with GitHub</a>\n  </form>;\n}\n`;
    agent.files[backend]["src/routes/signin.ts"] = `export const signInMode = '${p.choice}';\nexport const validateBeforeSend = ${fixed};\nexport const tokenExpiryMinutes = 15;\n`;
  } else if (p.scenario === "csv") {
    agent.files[frontend]["src/pages/import.tsx"] = `export const importPolicy = '${p.choice}';\nexport const previewColumns = ['name', 'email'];\nexport function validateRow(row) {\n  return row.email?.includes('@') ? null : 'Enter a valid email';\n}\nexport const allowUnknownColumns = ${fixed ? p.choice === "ignore" : p.choice !== "ignore"};\nexport const previewBeforeSaving = true;\n`;
    agent.files[backend]["src/routes/import.ts"] = `export function importRecords(rows) {\n  const valid = rows.filter(row => row.email?.includes('@'));\n  return { records: valid, count: valid.length, policy: '${p.choice}' };\n}\n`;
  } else {
    agent.files[frontend]["src/pages/filters.tsx"] = `const storage = ${p.choice === "session" ? "sessionStorage" : "localStorage"};\nconst key = 'dashboard.filters';\nexport const defaultFilters = { period: '7d', event: 'all' };\nexport function saveFilters(filters) { storage.setItem(key, JSON.stringify(filters)); }\nexport function resetFilters() {\n${fixed ? "  storage.removeItem(key);\n" : ""}  return defaultFilters;\n}\n`;
  }
}
function workflowCheck(agent) {
  const product = ["plan", "building"].includes(agent.product?.phase) ? agent.product.previewBefore : agent.product;
  const example = WF_SCENARIOS[product?.scenario];
  return [
    { name: "Typecheck", status: "passed", output: "tsc --noEmit: 0 errors (simulated)." },
    { name: example?.check || "App smoke test", status: product?.phase === "failed" ? "failed" : "passed", output: product?.phase === "failed" ? example.failure : "Expected interaction and resulting app state match (simulated)." },
  ];
}
function wfApply(agent) {
  if (!wfReady(agent) || !agent.product) return;
  wfCheckpoint(agent, "Before first implementation");
  wfCode(agent, false);
  agent.product.phase = "failed";
  agent.product.revision++;
  agent.status = "running";
  agent.progress = "App updated · one check needs a correction";
  event(agent, "The first implementation is ready to try in Preview. One check found a problem; open the output or ask me to fix it.");
  event(agent, WF_SCENARIOS[agent.product.scenario].failure, "check", { checkStatus: "failed", revision: agent.product.revision });
  meterSpend(agent, 0.18);
  wfLog(agent, "Build complete. 1 check passed, 1 failed. Working files saved.");
}
function wfFix(agent) {
  if (!wfReady(agent) || !agent.product) return;
  wfCheckpoint(agent, "Before correcting " + WF_SCENARIOS[agent.product.scenario].check);
  wfCode(agent, true);
  agent.product.phase = "ready";
  agent.product.revision++;
  agent.progress = "Checks passed · ready for your review";
  event(agent, "Fixed the failing interaction and checked the updated revision. Try the app, then share selected changes for review.");
  event(agent, "2 checks passed. Typecheck and " + WF_SCENARIOS[agent.product.scenario].check + ".", "check");
  meterSpend(agent, 0.09);
  wfLog(agent, "2 checks passed at working revision " + agent.product.revision + ".");
}
function wfLog(agent, line) {
  agent.terminals.find((t) => t.id === "agent")?.lines.push(line);
  agent.terminals.find(isFrontend)?.lines.push("[vite] app updated · revision " + agent.product.revision);
}
function wfQueueBuild(agent) {
  if (!wfReady(agent) || !agent.product) return notify("Start or resume the workspace before building.");
  if (state.operations.some((op) => op.id === agent.id && op.kind === "wf-build")) return;
  for (const e of agent.events.filter((e) => e.workflow && !e.answered)) {
    e.answered = true;
    e.answer = "Use the proposed default";
  }
  agent.product.phase = "building";
  agent.status = "running";
  agent.progress = "Updating the app and running checks";
  state.operations.push({ kind: "wf-build", id: agent.id, due: Date.now() + 1500 });
  event(agent, "Starting the implementation. You can steer this work or queue another instruction.", "system");
  wfCommit();
}
function wfCard(agent) {
  const p = agent.product;
  if (!p) return "";
  const example = WF_SCENARIOS[p.scenario];
  if (!example) return "";
  const active = wfReady(agent);
  let body;
  if (p.phase === "plan") {
    body = `<p>${esc(p.prompt)}</p><ol>${p.steps.map((step) => `<li>${esc(step)}</li>`).join("")}</ol><div class="wf-actions"><button class="button small primary" data-action="wf-build" ${active ? "" : "disabled"}>Build this approach</button><button class="button small ghost" data-action="wf-edit-plan">Edit approach</button></div>`;
  } else if (p.phase === "building") {
    body = '<p role="status">Updating files, then checking the app. This operation survives a reload.</p>';
  } else {
    body = `<p>${p.phase === "failed" ? esc(example.failure) : "The changed app and its checks are ready. Your working files remain private."}</p><div class="wf-actions"><button class="button small" data-action="wf-checks">${p.phase === "failed" ? "Inspect failed check" : "View checks"}</button>${p.phase === "failed" ? `<button class="button small primary" data-action="wf-fix" ${active ? "" : "disabled"}>Fix and recheck</button>` : '<button class="button small primary" data-action="share-changes">Share for review…</button>'}</div>`;
  }
  return `<section class="wf-work" aria-label="Current approach"><div class="wf-work-head"><strong>${p.phase === "plan" ? "Proposed approach" : p.phase === "building" ? "Building" : p.phase === "failed" ? "One check needs attention" : "Ready to review"}</strong><span class="meta">${p.revision ? "revision " + p.revision : "No files changed"}</span></div>${body}${p.feedback?.length ? `<div class="wf-feedback-note"><span>${p.feedback.length} preview report${p.feedback.length === 1 ? "" : "s"} received</span><button class="button small" data-action="wf-feedback">Plan a revision</button></div>` : ""}<button class="wf-text-button" data-action="wf-context-used">Context used for this work</button></section>`;
}
function wfQueueMarkup(agent) {
  const queue = agent.instructionQueue || [];
  if (!queue.length) return "";
  return `<details class="wf-queue" data-disclosure="wf-queue" ${disclosureOpen("wf-queue")}><summary>${queue.length} instruction${queue.length === 1 ? "" : "s"} queued</summary>${queue.map((item) => `<div class="wf-queue-row"><span>${esc(item.text)}</span><button class="button small" data-action="wf-run-queued" data-instruction="${item.id}" ${wfReady(agent) ? "" : "disabled"}>Run next</button><button class="icon-button" data-action="wf-cancel-queued" data-instruction="${item.id}" aria-label="Cancel queued instruction">${ico("close", 12)}</button></div>`).join("")}</details>`;
}
function wfExamples() {
  const project = currentProject();
  openDialog("Try a workflow", `<p>Explore a complete task with scripted agent work and a changing app. Your existing work stays where it is.</p><div class="lifecycle-list">${Object.entries(WF_SCENARIOS).map(([id, s]) => `<div class="lifecycle-row"><div><strong>${esc(s.title)}</strong><p>${id === "signin" ? "Choose a sign-in method, catch a validation bug and share a correction." : id === "csv" ? "Choose an import policy, preview rows and keep saved records across restarts." : "Save preferences, test a reset and collect feedback on a stable version."}</p></div><button class="button" data-action="wf-create-example" data-scenario="${id}" ${project ? `data-project="${project.id}"` : ""}>Try ${id === "signin" ? "sign-in" : id === "csv" ? "import" : "filters"}</button></div>`).join("")}<div class="lifecycle-row"><div><strong>Bring an existing app</strong><p>Detect its services, fill in sample configuration and recover from a failed build.</p></div><button class="button" data-action="wf-bring-app" ${project ? `data-project="${project.id}"` : ""}>Try setup</button></div></div><p class="meta">Local simulation. No model, cloud service or external account is connected.</p>`, '<button class="button" data-action="close">Close</button>');
}
function wfCreateExample(scenario, projectId) {
  const p = projects().find((p) => p.id === projectId) || projects().find((p) => p.id === (scenario === "csv" ? "ferryman" : "lumen")) || projects()[0];
  if (!p) return;
  let repos = projectRepos(p.id).filter((r) => !/swift|kotlin/i.test(r.stack));
  if (!repos.length) return notify("Add a web repository before trying this workflow.");
  const example = WF_SCENARIOS[scenario];
  const id = uid("work");
  const task = { id: nextTaskId(p), project: p.id, title: example.title, description: example.prompt, repos: repos.map((r) => r.id), status: "doing", assignee: state.viewer, priority: "normal" };
  state.tasks.push(task);
  const frontend = repos.find((r) => /react|next|vite|web/i.test(r.stack)) || repos[0];
  const backend = repos.find((r) => /fastify|node|api/i.test(r.stack)) || repos[1] || repos[0];
  const a = { id, project: p.id, owner: state.viewer, name: example.title, model: "GPT-6 Astra", repos: repos.map((r) => r.id), task: task.id, status: "running", branch: state.viewer + "/" + id, collaborators: [], progress: "Ready", updated: "Just now", usage: { model: 0, compute: 0, limit: 10 }, events: [], files: Object.fromEntries(repos.map((r) => [r.id, clone(r.files)])), baseSha: Object.fromEntries(repos.map((r) => [r.id, r.sha])), terminals: [
    { id: "agent", name: "Agent", repo: frontend.id, command: "Agent output", status: "running", lines: ["Scripted workflow ready."] },
    { id: "web", name: "Web", repo: frontend.id, service: "web", port: 3000, command: "pnpm dev", status: "running", lines: ["✓ Ready on port 3000"] },
    { id: "api", name: "API", repo: backend.id, service: "api", port: 4000, command: "pnpm dev:api", status: "running", lines: ["✓ Ready on port 4000"] },
  ], shares: [], changesShared: false };
  state.agents.push(a);
  if (typeof stDefaults === "function") {
    const defaults = stDefaults(p.id); a.model = defaults.model; a.usage.limit = defaults.limit; stCreated(a); if (typeof ifCapture === "function") ifCapture(a); if (typeof prCreated === "function") prCreated(a);
  }
  a.workMode = "plan";
  event(a, example.prompt, "user");
  wfStart(a, scenario, example.prompt);
  save();
  location.href = agentHref(a);
}
function wfContext(agent) {
  const context = agent.context || { instructions: "", references: [], attachments: [] };
  openDialog("Context for " + agent.name, `<p>Private to this workspace. Selected references and attachments are included in your next instruction.</p><form id="wf-context-form">${field("Personal instructions", `<textarea name="instructions" maxlength="3000" placeholder="Preferences for this agent">${esc(context.instructions)}</textarea>`)}${field("Reference a file", `<select name="reference"><option value="">Choose a file…</option>${agent.repos.flatMap((r) => Object.keys(agent.files[r] || {}).map((file) => `<option value="${esc(r + "/" + file)}">${esc(r + " / " + file)}</option>`)).join("")}</select>`)}<div class="wf-reference-list">${(context.references || []).map((ref, i) => `<span>${esc(ref)}<button type="button" class="icon-button" data-action="wf-remove-reference" data-index="${i}" aria-label="Remove reference ${esc(ref)}">${ico("close", 12)}</button></span>`).join("")}</div>${field("Attach a screenshot or note", '<input type="file" id="wf-attachment" accept="image/png,image/jpeg,image/webp,text/plain,text/markdown,.md" aria-describedby="wf-upload-help">')}<p class="meta" id="wf-upload-help">Up to 200 KB per file, 3 attachments. Stored in this browser’s demo state.</p><div class="wf-attachments">${(context.attachments || []).map((a, i) => `<div>${a.type.startsWith("image/") ? `<img alt="${esc(a.name)}" src="${esc(a.data)}">` : ico("file", 20)}<span>${esc(a.name)}</span><button type="button" class="icon-button" data-action="wf-remove-attachment" data-index="${i}" aria-label="Remove attachment ${esc(a.name)}">${ico("close", 12)}</button></div>`).join("")}</div></form><details class="wf-details"><summary>Shared project instructions</summary><p>${esc(projectFor(agent.project)?.instructions || "No shared instructions yet.")}</p><button class="button small" data-action="wf-project-context" data-project="${agent.project}">Edit project instructions</button></details>`, '<button class="button" data-action="close">Close</button><button class="button primary" form="wf-context-form" type="submit">Save context</button>');
}
function wfProjectContext(projectId) {
  const p = projects().find((p) => p.id === projectId);
  if (!p) return;
  openDialog("Project instructions", `<p>Shared with members of ${esc(p.name)} and used by new agent instructions. Personal notes stay in each private workspace.</p><form id="wf-project-context-form" data-project="${p.id}">${field("Shared instructions", `<textarea name="instructions" rows="7" maxlength="5000" placeholder="Use our existing components. Run pnpm test. The API is in the api repository.">${esc(p.instructions || "")}</textarea>`)}</form>`, '<button class="button" data-action="close">Cancel</button><button class="button primary" form="wf-project-context-form" type="submit">Save instructions</button>');
}
function wfHistory(agent) {
  openDialog("Checkpoints and recovery", `<p>Restore working code without changing published reviews. App data is restored only if you choose it.</p><div class="lifecycle-list">${[...(agent.checkpoints || [])].reverse().map((cp) => `<div class="lifecycle-row"><div><strong>${esc(cp.label)}</strong><p>${new Date(cp.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${Object.values(cp.files).reduce((n, fs) => n + Object.keys(fs).length, 0)} files${cp.product ? " · revision " + cp.product.revision : ""}</p></div><button class="button small" data-action="wf-compare-checkpoint" data-checkpoint="${cp.id}">Compare & restore</button></div>`).join("") || '<p class="meta">No checkpoints yet. Save one before trying a change.</p>'}</div><details class="wf-details"><summary>Explore recovery</summary><p>Simulate a dropped connection or an interrupted worker. Files and app data stay retained.</p><div class="wf-actions"><button class="button small" data-action="wf-disconnect">Lose connection</button><button class="button small" data-action="wf-crash" ${["stopped", "starting"].includes(agent.status) ? "disabled" : ""}>Restart worker</button></div></details>`, '<button class="button" data-action="close">Close</button><button class="button primary" data-action="wf-save-checkpoint">Save checkpoint</button>');
}
function wfCompare(agent, id) {
  const cp = agent.checkpoints?.find((c) => c.id === id);
  if (!cp) return;
  const changes = agent.repos.flatMap((repo) => [...new Set([...Object.keys(agent.files[repo] || {}), ...Object.keys(cp.files[repo] || {})])].filter((file) => agent.files[repo]?.[file] !== cp.files[repo]?.[file]).map((file) => ({ repo, file, before: agent.files[repo]?.[file] || "", after: cp.files[repo]?.[file] || "" })));
  openDialog("Restore checkpoint", `<p><strong>${esc(cp.label)}</strong></p><p>${changes.length} files will change. Published main, shared reviews and the conversation stay intact.</p>${changes.map((c) => `<details class="review-file"><summary>${esc(c.repo + " / " + c.file)}</summary>${renderDiff(c.before, c.after, "Checkpoint comparison")}</details>`).join("")}<form id="wf-restore-form" data-checkpoint="${cp.id}"><label class="check-option"><input type="checkbox" name="keep" checked><span>Save my current attempt as another checkpoint</span></label><label class="check-option"><input type="checkbox" name="data"><span>Also restore this workspace’s app data<small>Replaces saved demo records and persistent filters. Browser-session filters and pinned tester data stay separate.</small></span></label></form>`, '<button class="button" data-action="wf-history">Back</button><button class="button primary" form="wf-restore-form" type="submit">Restore working code</button>');
}
function wfChecks(agent) {
  const checks = workflowCheck(agent);
  openDialog("Workspace checks", `<p>Simulated results for working revision ${agent.product?.revision || "current"}. A review records checks against its own selected snapshot.</p><div class="lifecycle-list">${checks.map((c) => `<details class="wf-check" open><summary>${statePill(c.status === "passed" ? "running" : "failed", c.name + " · " + c.status)}</summary><pre>${esc(c.output)}</pre></details>`).join("")}</div>`, `<button class="button" data-action="close">Close</button>${agent.product?.phase === "failed" ? `<button class="button primary" data-action="wf-fix" ${wfReady(agent) ? "" : "disabled"}>Fix and recheck</button>` : `<button class="button primary" data-action="wf-rerun-checks" ${wfReady(agent) ? "" : "disabled"}>Run checks again</button>`}`);
}
function wfInit() {
  const originalCompact = compactEvent;
  compactEvent = (agent, e, index) => e.checkStatus === "failed"
    ? `<details class="chat-event wf-failed-check" data-disclosure="event:${index}" ${disclosureOpen(`event:${index}`)}><summary>${ico("alert", 13)}<span>Check failed · revision ${e.revision}</span>${ico("chevronD", 11)}</summary><div class="chat-event-detail"><p>${esc(e.text)}</p></div></details>`
    : originalCompact(agent, e, index);
  const original = conversation;
  conversation = (agent) => {
    const entries = original(agent);
    return revealBusy(agent) ? entries : entries + wfCard(agent) + wfQueueMarkup(agent);
  };
  const originalDiscard = discardChanges;
  discardChanges = (agent) => {
    wfCheckpoint(agent, "Before discarding working changes");
    originalDiscard(agent);
    delete agent.product;
  };
  document.addEventListener("change", async (e) => {
    const agent = currentAgent();
    if (!wfOwn(agent)) return;
    if (e.target.id === "wf-mode") {
      agent.workMode = e.target.value;
      save();
    }
    if (e.target.id === "wf-timing") ui.wfTiming = e.target.value;
    if (e.target.id !== "wf-attachment") return;
    const file = e.target.files[0];
    if (!file) return;
    agent.context ||= { instructions: "", references: [], attachments: [] };
    if (file.size > 200000 || agent.context.attachments.length >= 3) return notify("Choose a file under 200 KB. Up to 3 attachments per workspace.");
    const type = file.type || (/\.md$/i.test(file.name) ? "text/markdown" : "");
    if (!["image/png", "image/jpeg", "image/webp", "text/plain", "text/markdown"].includes(type)) return notify("Choose a PNG, JPEG, WebP, text or Markdown file.");
    const reader = new FileReader();
    reader.onload = () => {
      if (!wfOwn(agent)) return;
      agent.context.instructions = document.querySelector('#wf-context-form [name="instructions"]')?.value || agent.context.instructions;
      const reference = document.querySelector('#wf-context-form [name="reference"]')?.value;
      if (reference && !agent.context.references.includes(reference)) agent.context.references.push(reference);
      agent.context.attachments.push({ name: file.name, type, data: String(reader.result) });
      save();
      if (dialog.querySelector("#wf-context-form")) wfContext(agent);
    };
    reader.readAsDataURL(file);
  });
}
function wfRender() {
  if (route === "index") {
    const heading = document.querySelector(".page-heading");
    const create = heading?.querySelector('[data-action="new-project"]');
    if (create) {
      const actions = document.createElement("div");
      actions.className = "actions wf-launcher-actions";
      actions.innerHTML = '<button class="button ghost" data-action="wf-examples">Try a workflow</button>';
      actions.append(create);
      heading.append(actions);
    }
  }
  const agent = currentAgent();
  if (!agent) return;
  const composer = document.getElementById("message-form");
  composer?.insertAdjacentHTML("afterbegin", `<div class="wf-composer-tools"><label><span class="sr-only">Agent mode</span><select id="wf-mode" name="mode" aria-label="Agent mode"><option value="build" ${!agent.workMode || agent.workMode === "build" ? "selected" : ""}>Build</option><option value="plan" ${agent.workMode === "plan" ? "selected" : ""}>Plan</option><option value="discuss" ${agent.workMode === "discuss" ? "selected" : ""}>Discuss</option></select></label><button type="button" class="wf-text-button" data-action="wf-context">${ico("file", 12)}Context${agent.context?.attachments?.length ? " · " + agent.context.attachments.length : ""}</button>${agent.product ? `<label class="wf-delivery"><span class="sr-only">Instruction timing</span><select id="wf-timing" name="timing" aria-label="Instruction timing"><option value="now" ${ui.wfTiming !== "next" ? "selected" : ""}>Steer now</option><option value="next" ${ui.wfTiming === "next" ? "selected" : ""}>Queue next</option></select></label>` : ""}</div>`);
  if (agent.connectionLost) document.querySelector(".workspace-top")?.insertAdjacentHTML("afterend", '<div class="wf-recovery" role="status"><span>Connection interrupted. Cloud work can continue; this view may be behind.</span><button class="button small" data-action="wf-reconnect">Reconnect</button></div>');
  if (agent.recovery) document.querySelector(".workspace-top")?.insertAdjacentHTML("afterend", `<div class="wf-recovery" role="status"><span>${agent.recovery === "pending" ? "Restoring worker from retained files and app data…" : "Worker interrupted. Your files, checkpoints and app data are retained."}</span>${agent.recovery === "pending" ? "" : '<button class="button small" data-action="wf-recover">Restore worker</button>'}</div>`);
}
function wfDialog(title) {
  const agent = currentAgent();
  if (title === "Workspace" && agent) {
    dialog.querySelector(".lifecycle-list")?.insertAdjacentHTML("afterbegin", `<div class="lifecycle-row"><div><strong>Context and checkpoints</strong><p>Private context for the next instruction, and restore points for code and app data.</p></div><div class="wf-actions"><button class="button small" data-action="wf-context">Context</button><button class="button small" data-action="wf-history">Checkpoints</button></div></div>`);
  }
  const form = dialog.querySelector("#new-agent-form");
  if (form) (form.querySelector(".na-work") || form).insertAdjacentHTML("beforeend", '<details class="wf-details"><summary>Interactive example (optional)</summary><p>Explore how the agent changes a sample app.</p><label class="field"><span>Example workflow</span><select name="workflow"><option value="">Start with a conversation</option><option value="signin">Email sign-in</option><option value="csv">CSV import</option><option value="filters">Dashboard filters</option></select></label></details>');
}
function wfAction(el) {
  const action = el.dataset.action;
  const agent = currentAgent();
  if (action === "wf-examples") { wfExamples(); return true; }
  if (action === "wf-create-example") { wfCreateExample(el.dataset.scenario, el.dataset.project); return true; }
  if (action === "wf-bring-app") {
    const p = projects().find((p) => p.id === el.dataset.project) || projects()[0];
    if (typeof envCreateStarter === "function") envCreateStarter(p.id);
    return true;
  }
  if (action === "wf-project-context") { wfProjectContext(el.dataset.project || agent?.project); return true; }
  if (!wfOwn(agent)) return false;
  if (action === "stop-workspace") {
    state.operations = state.operations.filter((op) => op.id !== agent.id || op.kind !== "wf-recover");
    delete agent.recovery;
    delete agent.recoveryStatus;
    return false;
  }
  if (action === "answer" && agent.events[Number(el.dataset.index)]?.workflow) {
    const q = agent.events[Number(el.dataset.index)];
    if (q.answered) return true;
    answerQuestion(agent, Number(el.dataset.index), el.dataset.answer);
    const s = WF_SCENARIOS[agent.product.scenario];
    agent.product.choice = s.choices[Math.max(0, s.options.indexOf(el.dataset.answer))];
    agent.progress = "Approach chosen · ready to build";
    if (agent.product.startMode === "build") wfQueueBuild(agent);
    wfCommit();
    scrollConversation();
    return true;
  }
  if (!action.startsWith("wf-")) return false;
  if (action === "wf-context") wfContext(agent);
  if (action === "wf-feedback") openDialog("Plan a revision", `<p>Review feedback against the app version the tester saw. Choose the next approach before changing your private work.</p><form id="wf-feedback-form">${field("Requested change", `<textarea name="prompt" rows="5" required>${esc((agent.product.feedback || []).map((f) => `Revision ${f.revision}: ${f.body}`).join("\n"))}</textarea>`)}</form><p class="meta">This scripted example explores another sign-in, import or filter revision. Inspect the changed behaviour before resolving the report.</p>`, '<button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="wf-feedback-form">Start revision plan</button>');
  if (action === "wf-context-used") {
    const c = agent.product?.context || {};
    openDialog("Context used", `<p>The context captured when this approach started:</p><div class="wf-context-read"><strong>Project instructions</strong><p>${esc(c.project || "None")}</p><strong>Personal instructions</strong><p>${esc(c.personal || "None")}</p><strong>File references</strong><p>${esc((c.references || []).join("\n") || "None")}</p><strong>Attachments</strong><p>${esc((c.attachments || []).join(", ") || "None")}</p></div>`, '<button class="button" data-action="close">Close</button>');
  }
  if (action === "wf-remove-reference" || action === "wf-remove-attachment") {
    const list = action === "wf-remove-reference" ? "references" : "attachments";
    agent.context?.[list]?.splice(Number(el.dataset.index), 1);
    save(); wfContext(agent);
  }
  if (action === "wf-build") wfQueueBuild(agent);
  if (action === "wf-edit-plan") openDialog("Edit approach", `<form id="wf-plan-form">${field("Approach", `<textarea name="steps" rows="6" required maxlength="2000">${esc(agent.product.steps.join("\n"))}</textarea>`)}<p class="meta">One step per line. Keep the scope small enough to review.</p></form>`, '<button class="button" data-action="close">Cancel</button><button class="button primary" form="wf-plan-form" type="submit">Save approach</button>');
  if (action === "wf-fix") { if (!wfReady(agent)) return true; wfFix(agent); closeDialog(); wfCommit("Correction saved. Preview and checks now use the new revision."); scrollConversation(); }
  if (action === "wf-checks") wfChecks(agent);
  if (action === "wf-rerun-checks") { if (!wfReady(agent)) return true; event(agent, `${workflowCheck(agent).filter((c) => c.status === "passed").length} checks passed for the current working revision.`, "check"); save(); wfChecks(agent); }
  if (action === "wf-history") wfHistory(agent);
  if (action === "wf-save-checkpoint") { wfCheckpoint(agent, "Saved attempt " + ((agent.checkpoints?.length || 0) + 1)); save(); wfHistory(agent); }
  if (action === "wf-compare-checkpoint") wfCompare(agent, el.dataset.checkpoint);
  if (action === "wf-cancel-queued") { agent.instructionQueue = (agent.instructionQueue || []).filter((i) => i.id !== el.dataset.instruction); wfCommit("Queued instruction cancelled."); }
  if (action === "wf-run-queued") {
    if (!wfReady(agent)) return true;
    const item = agent.instructionQueue?.find((i) => i.id === el.dataset.instruction);
    if (item) {
      agent.instructionQueue = agent.instructionQueue.filter((i) => i !== item);
      agent.workMode = item.mode || "plan";
      if (item.mode === "discuss") wfDiscuss(agent, item.text);
      else wfStart(agent, undefined, item.text);
      meterSpend(agent, 0.04);
      wfCommit(); scrollConversation();
    }
  }
  if (action === "wf-disconnect") { agent.connectionLost = true; agent.disconnectedAt = agent.events.length; closeDialog(); wfCommit(); }
  if (action === "wf-reconnect") { agent.connectionLost = false; ui.awayMarker[agent.id] = agent.disconnectedAt; ui.awayCount[agent.id] = agent.events.length - agent.disconnectedAt; wfCommit("Reconnected to saved progress."); scrollConversation(); }
  if (action === "wf-crash") {
    wfCheckpoint(agent, "Before worker restart");
    agent.recovery = "interrupted";
    agent.recoveryStatus = agent.status;
    agent.status = "failed";
    for (const t of agent.terminals) { t.beforeRecovery = t.status; if (!t.nativeTarget) t.status = "stopped"; }
    event(agent, "Worker interrupted. Files and app data were retained; the pending operation has not completed.", "system");
    closeDialog(); wfCommit();
  }
  if (action === "wf-recover" && agent.recovery === "interrupted") {
    agent.recovery = "pending";
    state.operations.push({ kind: "wf-recover", id: agent.id, due: Date.now() + 1500 });
    wfCommit();
  }
  return true;
}
function wfSubmit(form, data) {
  const agent = currentAgent();
  const value = (name) => String(data.get(name) || "").trim();
  if (form.id === "wf-project-context-form") {
    const p = projects().find((p) => p.id === form.dataset.project);
    if (p) p.instructions = value("instructions");
    closeDialog(); wfCommit("Project instructions saved."); return true;
  }
  if (!wfOwn(agent)) return false;
  if (form.id === "wf-feedback-form") {
    if (!wfReady(agent)) { notify("Start or resume the workspace to plan a revision."); return true; }
    const scenario = agent.product.scenario;
    agent.workMode = "plan";
    wfStart(agent, scenario, value("prompt"));
    closeDialog(); wfCommit(); scrollConversation(); return true;
  }
  if (form.id === "wf-context-form") {
    agent.context ||= { references: [], attachments: [] };
    agent.context.instructions = value("instructions");
    if (value("reference") && !agent.context.references.includes(value("reference"))) agent.context.references.push(value("reference"));
    closeDialog(); wfCommit("Context saved for the next instruction."); return true;
  }
  if (form.id === "wf-plan-form") {
    agent.product.steps = value("steps").split("\n").filter(Boolean).slice(0, 8);
    event(agent, "Updated the approach. I’ll follow the revised steps when you start the build.");
    closeDialog(); wfCommit(); return true;
  }
  if (form.id === "wf-restore-form") {
    const cp = agent.checkpoints?.find((c) => c.id === form.dataset.checkpoint);
    if (!cp) return true;
    if (data.has("keep")) wfCheckpoint(agent, "Attempt kept before restore");
    agent.files = clone(cp.files);
    agent.baseSha = clone(cp.baseSha);
    if (cp.product) agent.product = clone(cp.product); else delete agent.product;
    if (data.has("data")) agent.appData = clone(cp.appData);
    state.operations = state.operations.filter((op) => op.id !== agent.id || !op.kind.startsWith("wf-"));
    for (const e of agent.events.filter((e) => e.workflow && !e.answered)) { e.answered = true; e.answer = "Superseded by checkpoint restore"; }
    if (agent.product?.phase === "building") agent.product.phase = "plan";
    agent.progress = "Checkpoint restored · " + (data.has("data") ? "working code and app data" : "app data unchanged");
    if (agent.status === "waiting") agent.status = "running";
    event(agent, `Restored ${cp.label}. ${data.has("data") ? "App data restored too." : "App data is unchanged."} Published reviews are unaffected.`, "system");
    closeDialog(); wfCommit("Checkpoint restored."); return true;
  }
  if (form.id !== "message-form") return false;
  const message = value("message");
  if (!message) return true;
  const question = agent.events[openQuestion(agent)];
  if (question && !question.workflow) return false;
  event(agent, message, "user");
  const input = document.getElementById("agent-message");
  input.value = "";
  const mode = value("mode") || agent.workMode || "build";
  agent.workMode = mode;
  const queued = !wfReady(agent) || value("timing") === "next";
  if (queued) {
    (agent.instructionQueue ||= []).push({ id: uid("instruction"), text: message, mode });
    event(agent, "Instruction queued. You can run it when the agent is ready or cancel it from the queue.", "system");
  } else if (mode === "discuss") {
    wfDiscuss(agent, message);
  } else if (question?.workflow) {
    question.answered = true; question.answer = message;
    const example = WF_SCENARIOS[agent.product.scenario];
    const index = /password|reject|session/i.test(message) ? 1 : 0;
    agent.product.choice = example.choices[index];
    agent.status = "running";
    agent.progress = "Approach chosen · ready to build";
    event(agent, "I’ve updated the choice. Review the approach, then start the build.");
    if (agent.product.startMode === "build") wfQueueBuild(agent);
  } else if (agent.product?.phase === "failed" && /fix|correct|repair|recheck/i.test(message) && mode === "build") {
    wfFix(agent);
  } else {
    wfStart(agent, undefined, message);
  }
  if (!queued) meterSpend(agent, 0.04);
  wfCommit(); scrollConversation();
  document.getElementById("agent-message")?.focus();
  return true;
}
function wfTick() {
  let changed = false;
  for (const agent of ownAgents()) {
    if (agent.workflowOnStart && agent.status === "running" && wfReady(agent)) {
      const scenario = agent.workflowOnStart; delete agent.workflowOnStart;
      wfStart(agent, scenario, agent.events.find((e) => e.kind === "user")?.text);
      changed = true;
    }
  }
  for (const op of [...state.operations]) {
    if (!op.kind.startsWith("wf-") || op.due > Date.now()) continue;
    const agent = ownAgents().find((a) => a.id === op.id);
    if (!agent) { op.due = Date.now() + 2000; continue; }
    if (op.kind === "wf-build" && !wfReady(agent)) { op.due = Date.now() + 1000; continue; }
    if (op.kind === "wf-recover" && typeof ifAgentReady === "function" && !ifAgentReady(agent)) { op.due = Date.now() + 1000; continue; }
    state.operations = state.operations.filter((o) => o !== op);
    if (op.kind === "wf-build") wfApply(agent);
    if (op.kind === "wf-recover") {
      if (agent.status === "stopped") { delete agent.recovery; delete agent.recoveryStatus; changed = true; continue; }
      delete agent.recovery;
      agent.status = agent.recoveryStatus === "waiting" ? "waiting" : agent.recoveryStatus === "paused" ? "paused" : "running";
      for (const t of agent.terminals) if (!t.nativeTarget) t.status = t.beforeRecovery || "running";
      agent.progress = "Worker restored · files and app data recovered";
      if (typeof prAvailable === "function" && !prAvailable(agent)) {
        agent.status = "paused"; agent.pauseReason = prAccess(agent).fallback ? "fallback" : "provider";
        agent.progress = "Worker restored · AI access needs attention";
        const term = agent.terminals.find((t) => t.id === "agent"); if (term) term.status = "paused";
      }
      event(agent, "Worker restored from retained storage. Pending work can continue from the last saved state.", "system");
    }
    changed = true;
  }
  if (changed) { save(); if (!currentAgent()?.connectionLost) { rerender(); scrollConversation(); } }
}
function wfDiscuss(agent, message) {
  const repos = agent.repos.join(" and ");
  event(agent, `I’d start with a small first version in ${repos} and compare it with a broader change before touching files. Tell me which trade-off matters most, or switch to Plan when you want a concrete approach. No files have changed.`);
}
(window.MVP_FEATURES ||= []).push({ init: wfInit, render: wfRender, dialog: wfDialog, action: wfAction, submit: wfSubmit, tick: wfTick,
  agentCreated(agent, form, data) { if (WF_SCENARIOS[data.get("workflow")]) agent.workflowOnStart = data.get("workflow"); },
});
