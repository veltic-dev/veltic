"use strict";
const root = document.getElementById("preview-root");
const query = new URLSearchParams(location.search);
const previewEscape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
let submitted = false;
let currentAvailability = "";
let selecting = false;
let selectedTarget = "Whole screen";
let selectedScreenshot = null;
/* Embedded previews opened from file:// (or with partitioned storage) cannot read the
   app's localStorage, so the parent workspace shares the demo state by message. */
const bridgeOrigin = location.protocol === "file:" ? "*" : location.origin;
const embedded = window.parent !== window;
let bridgedState = null;
function readStore() {
  return bridgedState ?? localStorage.getItem(MVP_KEY);
}
function writeStore(json) {
  if (bridgedState === null) return localStorage.setItem(MVP_KEY, json);
  bridgedState = json;
  window.parent.postMessage({ type: "mvp-preview-write", state: json }, bridgeOrigin);
}
const bridgeRequestedAt = Date.now();
function awaitingBridge() {
  return embedded && bridgedState === null && Date.now() - bridgeRequestedAt < 1500;
}
if (embedded && (location.protocol === "file:" || !localStorage.getItem(MVP_KEY)))
  window.parent.postMessage({ type: "mvp-preview-state-request" }, bridgeOrigin);
window.addEventListener("message", (e) => {
  if (e.source !== window.parent || e.data?.type !== "mvp-preview-state" || typeof e.data.state !== "string") return;
  bridgedState = e.data.state;
  refreshAccess();
});
function access() {
  let state;
  try { state = JSON.parse(readStore()); } catch {}
  if (!state && awaitingBridge()) return { error: "", pending: true };
  if (!state) return { error: "Preview unavailable" };
  const viewer = query.get("guest") === "1" ? null : state.viewer;
  const grant = state.previewShares.find((s) => s.id === query.get("share") && s.active && s.expiresAt > Date.now() && ["project", "public"].includes(s.audience));
  const agent = state.agents.find((a) => a.id === (query.get("share") ? grant?.agent : query.get("agent")));
  const project = agent && state.projects.find((p) => p.id === agent.project);
  const member = project?.members.includes(viewer);
  const ownerStillMember = project?.members.includes(agent?.owner);
  const validGrant = grant && ownerStillMember && grant.project === agent?.project && grant.owner === agent?.owner && (grant.audience === "public" || member);
  if (!agent || !ownerStillMember || (query.has("share") ? !validGrant : !member || agent.owner !== viewer))
    return { error: "This preview is private", detail: "Ask its owner for an active app link with access for you." };
  const pinned = grant?.mode === "pinned" && grant.snapshot;
  const services = pinned ? grant.snapshot.services : agent.terminals;
  const service = services.find((t) => (grant ? t.id === grant.service : query.get("service") ? t.id === query.get("service") : t.port === 3000) && (t.service === "web" || t.port === 3000));
  if (!service || service.status !== "running" || (!pinned && agent.status === "starting"))
    return { error: "Preview is offline", detail: "The owner can restart the app. This link will work again while it remains active." };
  const apis = services.filter((t) => (t.service === "api" || t.port === 4000) && (!grant?.services || grant.services.includes(t.id)));
  const product = agent.product && ["plan", "building"].includes(agent.product.phase) ? agent.product.previewBefore || null : agent.product;
  return { state, agent, grant, apis, viewer, owner: viewer === agent.owner, product: pinned ? grant.snapshot.product : product, appData: pinned ? grant.snapshot.appData : agent.appData, template: pinned ? grant.snapshot.template : state.repositories.find((r) => r.id === service.repo)?.envTemplate, mockup: (pinned ? grant.snapshot.files : agent.files)?.[service.repo]?.["mockups/index.html"] || "", pinned: Boolean(pinned), project };
}
function availability(result) {
  if (result.pending) return "pending";
  return result.error || `ready:${result.viewer}:${result.apis.every((t) => t.status === "running")}:${JSON.stringify(result.product && [result.product.scenario, result.product.phase, result.product.revision, result.product.choice])}:${result.grant?.snapshot?.createdAt || "live"}:${result.template || ""}:${result.mockup?.length || 0}`;
}
function apiReady(result) {
  return result.apis.length > 0 && result.apis.every((t) => t.status === "running");
}
function writeAppData(update) {
  const current = access();
  if (!current.agent) return false;
  const target = current.pinned ? current.grant.snapshot : current.agent;
  target.appData ||= { records: [], filters: {} };
  update(target.appData);
  writeStore(JSON.stringify(current.state));
  return true;
}
function loginView(product) {
  if (submitted) return '<section class="login"><span class="check">✓</span><h1>Check your inbox.</h1><p>Your sign-in flow is ready to test.</p><div class="note">Demo only. No email was sent.</div><button id="back">Try another email</button></section>';
  const password = product?.choice === "password";
  return `<section class="login"><h1 data-preview-target="Sign-in heading">Welcome back.</h1><p>Sign in to your Lumen workspace.</p><form id="signin" ${product ? "novalidate" : ""}><label for="email">Email address</label><input id="email" data-preview-target="Email address field" name="email" type="email" placeholder="you@company.com" required autocomplete="email">${password ? '<label for="password">Password</label><input id="password" name="password" type="password" required minlength="8" autocomplete="current-password" placeholder="At least 8 characters" data-preview-target="Password field">' : ""}<button data-preview-target="Sign-in button">${password ? "Sign in" : "Continue with email →"}</button><p id="message" role="status"></p></form>${product ? '<button type="button" id="github-signin" class="secondary-signin" data-preview-target="GitHub sign-in button">Continue with GitHub</button>' : ""}<p class="note">${password ? "Use any demo email and a password of 8+ characters." : "A simple sign-in link. No password to remember."}<br>Demo only. No email will be sent.</p></section>`;
}
function csvView(result) {
  const records = result.appData?.records || [];
  return `<section class="sample-workflow"><h1 data-preview-target="Import heading">Import customers</h1><p>Add customers from a CSV file. ${result.product?.choice === "ignore" ? "Extra columns will be skipped." : "Only name and email columns are accepted."}</p><form id="csv-import"><details class="csv-upload"><summary>Upload a CSV file</summary><label for="csv-file">CSV file</label><input type="file" id="csv-file" accept=".csv,text/csv"></details><label for="csv">CSV contents</label><textarea id="csv" name="csv" data-preview-target="CSV input" rows="5" required>name,email\nAlex Rivera,alex@example.com</textarea><div class="sample-actions"><button type="button" id="csv-extra">Try extra columns</button><button type="button" id="csv-valid">Use valid sample</button></div><button data-preview-target="Import preview button">Preview rows</button><p id="message" role="status"></p></form><div id="csv-review"></div><div class="sample-records" data-preview-target="Imported customer list"><h2>Customers <span>${records.length}</span></h2>${records.length ? `<ul>${records.slice(-8).map((r) => `<li><strong>${previewEscape(r.name)}</strong><span>${previewEscape(r.email)}</span></li>`).join("")}</ul>` : '<p>No customers imported yet.</p>'}</div></section>`;
}
function filterView(result) {
  return `<section class="sample-workflow"><h1 data-preview-target="Dashboard heading">Dashboard</h1><p>See how people use your product.</p><div class="sample-filters" data-preview-target="Dashboard filters"><label for="period-filter">Date range<select id="period-filter" aria-label="Date range"><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="today">Today</option></select></label><label for="event-filter">Event<select id="event-filter" aria-label="Event"><option value="all">All events</option><option value="signup">Sign-ups</option><option value="purchase">Purchases</option></select></label><button id="clear-filters">Reset filters</button></div><ul id="event-list" class="sample-issues" data-preview-target="Filtered events"></ul><p id="filter-count" role="status"></p><p class="note">${result.product?.choice === "persistent" ? "Your filter selection is saved with this app." : "Your filter selection stays in this browser tab."}</p></section>`;
}
/* Explore projects preview static mockups. The HTML is shown in its own sandbox with no
   scripts and no network access, so a drafted mockup can never act like a working app. */
function mockupView(result) {
  const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">';
  const html = result.mockup || "<!doctype html><p style=\"font:14px sans-serif;color:#777;padding:24px\">The first mockup is still being drafted.</p>";
  return `<iframe class="mockup-frame" title="${previewEscape(result.project?.name || "Project")} mockup" sandbox srcdoc="${previewEscape(policy + html)}"></iframe>`;
}
function starterView(result) {
  const notes = result.appData?.notes || [];
  const named = result.project?.preset ? `${previewEscape(result.project.name)} is running.` : "Your project is running.";
  const copy = result.template === "static" ? "A React starter. Try a small change in your browser." : result.template === "imported" ? (apiReady(result) ? "Imported and running in Veltic. Add a note to try the API and database." : "The web app runs. The API waits for its database connection.") : "React, API and database are connected. Add a note to try the app.";
  return `<section class="sample-workflow"><h1 data-preview-target="Starter heading">${named}</h1><p>${copy}</p><form id="starter-note"><label for="note">A note to start with</label><input id="note" maxlength="120" required placeholder="What will you build?" data-preview-target="Starter note input"><button data-preview-target="Save note button">Save note</button><p id="message" role="status"></p></form><ul class="sample-issues">${notes.map((n) => `<li>${previewEscape(n)}</li>`).join("")}</ul><p class="note">${result.template === "static" ? "Notes are saved in this demo browser." : "Simulated app data survives workspace restarts."}</p></section>`;
}

/* A backend changing state must not clear what the visitor has typed. */
function keepTyped() {
  const fields = [...root.querySelectorAll("input[id]:not([type=file]), textarea[id]")].map((f) => [f.id, f.value]);
  const active = document.activeElement?.id;
  return () => {
    for (const [id, value] of fields) {
      const field = document.getElementById(id);
      if (field && root.contains(field)) field.value = value;
    }
    if (active && root.contains(document.getElementById(active))) document.getElementById(active).focus();
  };
}
function renderPreview() {
  const result = access();
  currentAvailability = availability(result);
  if (result.pending) {
    root.innerHTML = "";
    document.getElementById("preview-feedback").hidden = true;
    return;
  }
  if (result.error) {
    root.innerHTML = `<div class="denied"><h1>${previewEscape(result.error)}</h1><p>${previewEscape(result.detail || "Open this preview from a Veltic workspace.")}</p></div>`;
    document.getElementById("preview-feedback").hidden = true;
    return;
  }
  const { product } = result;
  document.getElementById("preview-feedback").hidden = false;
  document.getElementById("feedback-destination").hidden = !result.owner;
  document.getElementById("preview-version").textContent = `${result.pinned ? "Tester version" : "Live preview"} · r${product?.revision ?? 1}`;
  const own = result.project?.preset;
  const brand = own ? result.project.name : result.template && !product ? "Your app" : product?.scenario === "csv" ? "Lumen customers" : "Lumen";
  document.getElementById("preview-brand").textContent = brand;
  const mark = document.querySelector("header .mark");
  if (mark) {
    mark.textContent = own ? result.project.icon || result.project.mark || brand[0] : "L";
    mark.classList.toggle("emoji", !!(own && result.project.icon));
  }
  const mockup = !product && result.template === "mockup";
  document.body.classList.toggle("mockup-mode", mockup);
  if (mockup) document.getElementById("preview-version").textContent = `Static mockup · mockups/index.html`;
  document.querySelector("body > footer").textContent = mockup ? "Mockup · not a working app" : "Sample app · Veltic interactive demo";
  document.title = `${own ? brand : result.template && !product ? "Your app" : "Lumen"} · ${mockup ? "Mockup" : "App preview"}`;
  root.innerHTML = mockup ? mockupView(result) : !product && ["starter", "static", "imported"].includes(result.template) ? starterView(result) : product?.scenario === "csv" ? csvView(result) : product?.scenario === "filters" ? filterView(result) : loginView(product);
  document.getElementById("signin")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const current = access();
    if (!current.agent) return renderPreview();
    const message = document.getElementById("message");
    if (!apiReady(current)) {
      message.textContent = "The API is offline. Start its process in the API terminal.";
      return;
    }
    const email = document.getElementById("email").value;
    const password = document.getElementById("password")?.value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || (password !== undefined && password.length < 8)) {
      message.textContent = current.product?.phase === "failed" ? "Something went wrong. Try again." : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? "Enter a valid email address." : "Use a password with at least 8 characters.";
      return;
    }
    if (current.product?.choice === "password") {
      root.innerHTML = '<section class="login"><span class="check">✓</span><h1>You’re signed in.</h1><p>Welcome to your demo workspace.</p><button id="back">Sign out</button></section>';
      document.getElementById("back").onclick = () => { submitted = false; renderPreview(); };
    } else {
      submitted = true;
      renderPreview();
    }
  });
  document.getElementById("github-signin")?.addEventListener("click", () => {
    const current = access();
    if (!current.agent) return renderPreview();
    if (!apiReady(current)) { document.getElementById("message").textContent = "The API is offline. Start its process in the API terminal."; return; }
    root.innerHTML = '<section class="login"><span class="check">✓</span><h1>You’re signed in.</h1><p>Demo GitHub sign-in completed. No external account was connected.</p><button id="back">Sign out</button></section>';
    document.getElementById("back").onclick = () => { submitted = false; renderPreview(); };
  });
  document.getElementById("starter-note")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const current = access();
    if (!current.agent) return renderPreview();
    if (current.template !== "static" && !apiReady(current)) { document.getElementById("message").textContent = "The API is offline. Start its process in the API terminal."; return; }
    const note = document.getElementById("note").value.trim();
    if (note && writeAppData((data) => { (data.notes ||= []).push(note); })) { renderPreview(); document.getElementById("message").textContent = "Note saved."; }
  });
  document.getElementById("back")?.addEventListener("click", () => { submitted = false; renderPreview(); });
  if (product?.scenario === "csv") bindCsv();
  if (product?.scenario === "filters") bindFilters(result);
}
function bindCsv() {
  let pending = [];
  document.getElementById("csv-file").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 100000) { document.getElementById("message").textContent = "Try a sample CSV under 100 KB in this demo."; return; }
    document.getElementById("csv").value = await file.text();
    pending = [];
    document.getElementById("csv-review").innerHTML = "";
    document.getElementById("message").textContent = `${file.name} loaded. Preview its rows before saving.`;
  };
  document.getElementById("csv-extra").onclick = () => { document.getElementById("csv").value = "name,email,team\nSam Chen,sam@example.com,Design"; document.getElementById("csv-review").innerHTML = ""; };
  document.getElementById("csv-valid").onclick = () => { document.getElementById("csv").value = "name,email\nAlex Rivera,alex@example.com"; document.getElementById("csv-review").innerHTML = ""; };
  document.getElementById("csv").oninput = () => { pending = []; document.getElementById("csv-review").innerHTML = ""; };
  document.getElementById("csv-import").onsubmit = (e) => {
    e.preventDefault();
    const current = access();
    if (!current.agent) return renderPreview();
    const message = document.getElementById("message");
    const review = document.getElementById("csv-review");
    review.innerHTML = "";
    pending = [];
    if (!apiReady(current)) { message.textContent = "The API is offline. Start its process in the API terminal."; return; }
    const lines = document.getElementById("csv").value.trim().split(/\r?\n/);
    const headers = lines.shift().split(",").map((h) => h.trim().toLowerCase());
    const unknown = headers.filter((h) => !["name", "email"].includes(h));
    if (!headers.includes("name") || !headers.includes("email")) { message.textContent = "Include the name and email columns."; return; }
    const rejectsUnknown = (current.product.choice === "reject") !== (current.product.phase === "failed");
    if (unknown.length && rejectsUnknown) { message.textContent = `Unknown columns: ${unknown.join(", ")}. Remove them and retry.`; return; }
    const records = lines.filter(Boolean).map((line) => { const values = line.split(","); return { name: values[headers.indexOf("name")]?.trim(), email: values[headers.indexOf("email")]?.trim() }; });
    const valid = (r) => r.name && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email || "");
    pending = records.filter(valid);
    if (!records.length) { message.textContent = "Add at least one customer row."; return; }
    message.textContent = `${pending.length} of ${records.length} rows ready.${unknown.length ? ` Skipped columns: ${unknown.join(", ")}.` : ""}`;
    review.innerHTML = `<h2>Preview rows</h2><div class="csv-table-wrap"><table><thead><tr><th>Name</th><th>Email</th><th>Result</th></tr></thead><tbody>${records.map((r) => `<tr><td>${previewEscape(r.name)}</td><td>${previewEscape(r.email)}</td><td>${valid(r) ? "Ready" : "Fix name or email"}</td></tr>`).join("")}</tbody></table></div><p>${records.length - pending.length ? "Invalid rows will be skipped. Correct the CSV above to include them." : "Check these records before adding them."}</p><button id="save-csv" ${pending.length ? "" : "disabled"} data-preview-target="Save valid rows button">Save valid rows</button>`;
    document.getElementById("save-csv").onclick = () => {
      const latest = access();
      if (!latest.agent) return renderPreview();
      if (!apiReady(latest)) { message.textContent = "The API is offline. Start its process in the API terminal."; return; }
      const count = pending.length;
      if (!count || !writeAppData((data) => { (data.records ||= []).push(...pending); })) return;
      pending = [];
      renderPreview();
      document.getElementById("message").textContent = `${count} customer${count === 1 ? "" : "s"} imported.${unknown.length ? ` Skipped ${unknown.join(", ")}.` : ""}`;
    };
  };
}
function bindFilters(result) {
  const storeKey = `veltic.preview.filters:${result.grant?.id || result.agent.id}`;
  let remembered = {};
  if (result.product.choice === "persistent") remembered = result.appData?.filters || {};
  else { try { remembered = JSON.parse(sessionStorage.getItem(storeKey) || "{}"); } catch {} }
  document.getElementById("period-filter").value = remembered.period || "7d";
  document.getElementById("event-filter").value = remembered.event || "all";
  const events = [{ title: "Account created", type: "signup", days: 0 }, { title: "Pro plan purchased", type: "purchase", days: 0 }, { title: "Account created", type: "signup", days: 3 }, { title: "Team plan purchased", type: "purchase", days: 12 }];
  function update(persist = true) {
    if (!access().agent) return renderPreview();
    const filters = { period: document.getElementById("period-filter").value, event: document.getElementById("event-filter").value };
    const days = filters.period === "today" ? 0 : filters.period === "30d" ? 30 : 7;
    const visible = events.filter((i) => i.days <= days && (filters.event === "all" || i.type === filters.event));
    document.getElementById("event-list").innerHTML = visible.map((i) => `<li><strong>${i.title}</strong><span>${i.days ? `${i.days} days ago` : "Today"}</span></li>`).join("");
    document.getElementById("filter-count").textContent = `${visible.length} events in this range`;
    if (persist) {
      if (result.product.choice === "persistent") writeAppData((data) => { data.filters = filters; });
      else sessionStorage.setItem(storeKey, JSON.stringify(filters));
    }
  }
  for (const id of ["period-filter", "event-filter"]) document.getElementById(id).onchange = () => update();
  document.getElementById("clear-filters").onclick = () => { document.getElementById("period-filter").value = "7d"; document.getElementById("event-filter").value = "all"; update(result.product.phase !== "failed"); };
  update(false);
}

function refreshAccess() {
  const result = access();
  if (availability(result) === currentAvailability) return;
  const restore = keepTyped();
  submitted = false;
  renderPreview();
  restore();
}
document.getElementById("select-element").onclick = () => {
  selecting = !selecting;
  document.body.classList.toggle("selecting-element", selecting);
  document.getElementById("select-element").setAttribute("aria-pressed", String(selecting));
  document.getElementById("feedback-result").textContent = selecting ? "Select an element in the app below." : "";
};
root.addEventListener("click", (e) => {
  if (!selecting) return;
  const target = e.target.closest("[data-preview-target]");
  if (!target) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  selectedTarget = target.dataset.previewTarget;
  document.getElementById("feedback-target").textContent = selectedTarget;
  document.getElementById("select-element").click();
  document.getElementById("feedback-body").focus();
}, true);
document.getElementById("feedback-screenshot").onchange = async (e) => {
  const file = e.target.files[0];
  selectedScreenshot = null;
  if (!file) return;
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 512000) {
    document.getElementById("feedback-result").textContent = "Choose a PNG, JPEG or WebP under 500 KB.";
    e.target.value = "";
    return;
  }
  const data = await new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(file); });
  selectedScreenshot = { name: file.name, data, type: file.type };
  document.getElementById("feedback-result").textContent = `Attached ${file.name}.`;
};
document.getElementById("feedback-form").onsubmit = (e) => {
  e.preventDefault();
  const current = access();
  if (!current.agent) return renderPreview();
  const body = document.getElementById("feedback-body").value.trim();
  if (!body) return;
  const destination = current.owner ? document.getElementById("feedback-send-to").value : "report";
  const report = { id: `feedback-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, agent: current.agent.id, project: current.agent.project, owner: current.agent.owner, author: current.owner ? current.viewer : "tester", body, target: selectedTarget, revision: current.product?.revision ?? 1, share: current.grant?.id || null, createdAt: Date.now(), ...(selectedScreenshot ? { screenshot: selectedScreenshot } : {}) };
  (current.state.previewReports ||= []).push(report);
  if (destination === "agent" && window.parent === window) {
    current.agent.events.push({ kind: "user", text: `Preview feedback (revision ${report.revision}, ${report.target}): ${body}`, time: "Now" });
    if (current.agent.product) (current.agent.product.feedback ||= []).push({ id: report.id, body, revision: report.revision });
    report.sent = true;
  }
  try { writeStore(JSON.stringify(current.state)); }
  catch { document.getElementById("feedback-result").textContent = "The browser’s demo storage is full. Remove the screenshot and retry."; return; }
  window.parent.postMessage({ type: "mvp-preview-feedback", id: report.id, destination }, bridgeOrigin);
  document.getElementById("feedback-body").value = "";
  document.getElementById("feedback-screenshot").value = "";
  selectedScreenshot = null;
  document.getElementById("feedback-result").textContent = destination === "agent" ? "Feedback sent to your agent." : `Feedback sent for revision ${report.revision}. The owner can turn it into a task.`;
};
window.addEventListener("storage", (e) => { if (e.key === MVP_KEY) refreshAccess(); });
renderPreview();
setInterval(refreshAccess, 1000);
