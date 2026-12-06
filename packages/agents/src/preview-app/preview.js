"use strict";
/* The sample app inside a workspace preview or behind an app link (mockups-mvp/preview.js).
   It runs on the workspace's own preview origin and reads what to show with the preview
   ticket cookie or the link's token, so a revoked or expired link stops working on its
   next check. Writes go to the workspace's app data, or to a kept tester version's own
   copy. Nothing here is a real deployment. */
const root = document.getElementById("preview-root");
const shareMatch = location.pathname.match(/^\/preview-app\/s\/([\w-]+)/);
const workspaceMatch = location.pathname.match(/^\/preview-app\/w\/([\w-]+)/);
/* On the workspace's own preview origin the owner lands at / and the workspace id is the
   host's first label (<id>.preview.localhost). */
const hostMatch = location.hostname.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\./i);
const search = new URLSearchParams(location.search);
const scope = {
  ...(shareMatch ? { s: shareMatch[1] } : {}),
  ...(workspaceMatch ? { w: workspaceMatch[1] } : hostMatch ? { w: hostMatch[1] } : {}),
  ...(search.get("service") ? { service: search.get("service") } : {}),
  ...(search.get("guest") === "1" ? { guest: "1" } : {}),
};
const previewEscape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
let submitted = false;
let current = null;
let currentAvailability = "";
let selecting = false;
let selectedTarget = "Whole screen";
let selectedScreenshot = null;

async function load() {
  try {
    const res = await fetch(`/preview-app/api/state?${new URLSearchParams(scope)}`, { credentials: "same-origin" });
    if (!res.ok) return { error: "Preview unavailable", detail: "Open this preview from a Veltic workspace." };
    return await res.json();
  } catch {
    return { error: "Preview unavailable", detail: "Open this preview from a Veltic workspace." };
  }
}
async function post(path, body) {
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...scope, ...body }),
  });
  if (!res.ok) throw new Error("Preview unavailable");
  return res.json();
}
function availability(result) {
  return (
    result.error ||
    `ready:${result.owner}:${result.apiReady}:${JSON.stringify(result.product && [result.product.scenario, result.product.phase, result.product.revision, result.product.choice])}:${result.version}`
  );
}
async function writeAppData(change) {
  try {
    const appData = await post("/preview-app/api/data", change);
    if (current && !current.error) current.appData = appData;
    return true;
  } catch {
    await refreshAccess(true);
    return false;
  }
}
function loginView(result) {
  const product = result.product;
  if (submitted)
    return '<section class="login"><span class="check">✓</span><h1>Check your inbox.</h1><p>Your sign-in flow is ready to test.</p><div class="note">Demo only. No email was sent.</div><button id="back">Try another email</button></section>';
  const password = product?.choice === "password";
  return `<section class="login"><h1 data-preview-target="Sign-in heading">Welcome back.</h1><p>Sign in to your ${previewEscape(result.project.name)} workspace.</p><form id="signin" ${product ? "novalidate" : ""}><label for="email">Email address</label><input id="email" data-preview-target="Email address field" name="email" type="email" placeholder="you@company.com" required autocomplete="email">${password ? '<label for="password">Password</label><input id="password" name="password" type="password" required minlength="8" autocomplete="current-password" placeholder="At least 8 characters" data-preview-target="Password field">' : ""}<button data-preview-target="Sign-in button">${password ? "Sign in" : "Continue with email →"}</button><p id="message" role="status"></p></form>${product ? '<button type="button" id="github-signin" class="secondary-signin" data-preview-target="GitHub sign-in button">Continue with GitHub</button>' : ""}<p class="note">${password ? "Use any demo email and a password of 8+ characters." : "A simple sign-in link. No password to remember."}<br>Demo only. No email will be sent.</p></section>`;
}
function csvView(result) {
  const records = result.appData?.records || [];
  return `<section class="sample-workflow"><h1 data-preview-target="Import heading">Import customers</h1><p>Add customers from a CSV file. ${result.product?.choice === "ignore" ? "Extra columns will be skipped." : "Only name and email columns are accepted."}</p><form id="csv-import"><details class="csv-upload"><summary>Upload a CSV file</summary><label for="csv-file">CSV file</label><input type="file" id="csv-file" accept=".csv,text/csv"></details><label for="csv">CSV contents</label><textarea id="csv" name="csv" data-preview-target="CSV input" rows="5" required>name,email\nAlex Rivera,alex@example.com</textarea><div class="sample-actions"><button type="button" id="csv-extra">Try extra columns</button><button type="button" id="csv-valid">Use valid sample</button></div><button data-preview-target="Import preview button">Preview rows</button><p id="message" role="status"></p></form><div id="csv-review"></div><div class="sample-records" data-preview-target="Imported customer list"><h2>Customers <span>${records.length}</span></h2>${
    records.length
      ? `<ul>${records
          .slice(-8)
          .map((r) => `<li><strong>${previewEscape(r.name)}</strong><span>${previewEscape(r.email)}</span></li>`)
          .join("")}</ul>`
      : "<p>No customers imported yet.</p>"
  }</div></section>`;
}
function filterView(result) {
  return `<section class="sample-workflow"><h1 data-preview-target="Dashboard heading">Dashboard</h1><p>See how people use your product.</p><div class="sample-filters" data-preview-target="Dashboard filters"><label for="period-filter">Date range<select id="period-filter" aria-label="Date range"><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="today">Today</option></select></label><label for="event-filter">Event<select id="event-filter" aria-label="Event"><option value="all">All events</option><option value="signup">Sign-ups</option><option value="purchase">Purchases</option></select></label><button id="clear-filters">Reset filters</button></div><ul id="event-list" class="sample-issues" data-preview-target="Filtered events"></ul><p id="filter-count" role="status"></p><p class="note">${result.product?.choice === "persistent" ? "Your filter selection is saved with this app." : "Your filter selection stays in this browser tab."}</p></section>`;
}
/* The general feature script: a list that loads from the API, with its empty state. */
function featureView(result) {
  const title = result.feature?.title || "items";
  const failed = result.product.phase === "failed";
  const notes = result.appData?.notes || [];
  return `<section class="sample-workflow"><h1 data-preview-target="Feature heading">${previewEscape(result.feature?.heading || "Your feature")}</h1><p>${result.product.choice === "flag" ? "Behind a feature flag, on for you." : "On for everyone."} ${failed ? "" : "Loads from the API with a loading state first."}</p>${failed ? `<p class="note" data-preview-target="Empty state" role="status">No ${previewEscape(title)} yet.</p>` : ""}<form id="starter-note"><label for="note">Add one</label><input id="note" maxlength="120" required placeholder="A name" data-preview-target="Feature input"><button data-preview-target="Save button">Save</button><p id="message" role="status"></p></form><ul class="sample-issues">${notes.map((n) => `<li>${previewEscape(n)}</li>`).join("")}</ul><p class="note">Simulated app data survives workspace restarts.</p></section>`;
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
  const result = current;
  if (!result) {
    root.innerHTML = "";
    return;
  }
  currentAvailability = availability(result);
  if (result.error) {
    root.innerHTML = `<div class="denied"><h1>${previewEscape(result.error)}</h1><p>${previewEscape(result.detail || "Open this preview from a Veltic workspace.")}</p></div>`;
    document.getElementById("preview-feedback").hidden = true;
    return;
  }
  const { product } = result;
  document.getElementById("preview-feedback").hidden = false;
  document.getElementById("feedback-destination").hidden = !result.owner;
  document.getElementById("preview-version").textContent =
    `${result.pinned ? "Tester version" : "Live preview"} · r${result.revision}`;
  const brand = product?.scenario === "csv" ? `${result.project.name} customers` : result.project.name;
  document.getElementById("preview-brand").textContent = brand;
  const mark = document.querySelector("header .mark");
  mark.textContent = result.project.icon || result.project.mark || brand[0];
  mark.classList.toggle("emoji", Boolean(result.project.icon));
  document.title = `${result.project.name} · App preview`;
  root.innerHTML =
    product?.scenario === "csv"
      ? csvView(result)
      : product?.scenario === "filters"
        ? filterView(result)
        : product?.scenario === "feature"
          ? featureView(result)
          : loginView(result);
  document.getElementById("signin")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const message = document.getElementById("message");
    if (!current.apiReady) {
      message.textContent = "The API is offline. Start its process in the API terminal.";
      return;
    }
    const email = document.getElementById("email").value;
    const password = document.getElementById("password")?.value;
    const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    if (!validEmail || (password !== undefined && password.length < 8)) {
      message.textContent =
        current.product?.phase === "failed"
          ? "Something went wrong. Try again."
          : !validEmail
            ? "Enter a valid email address."
            : "Use a password with at least 8 characters.";
      return;
    }
    if (current.product?.choice === "password") {
      root.innerHTML =
        '<section class="login"><span class="check">✓</span><h1>You’re signed in.</h1><p>Welcome to your demo workspace.</p><button id="back">Sign out</button></section>';
      document.getElementById("back").onclick = () => {
        submitted = false;
        renderPreview();
      };
    } else {
      submitted = true;
      renderPreview();
    }
  });
  document.getElementById("github-signin")?.addEventListener("click", () => {
    if (!current.apiReady) {
      document.getElementById("message").textContent = "The API is offline. Start its process in the API terminal.";
      return;
    }
    root.innerHTML =
      '<section class="login"><span class="check">✓</span><h1>You’re signed in.</h1><p>Demo GitHub sign-in completed. No external account was connected.</p><button id="back">Sign out</button></section>';
    document.getElementById("back").onclick = () => {
      submitted = false;
      renderPreview();
    };
  });
  document.getElementById("starter-note")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!current.apiReady) {
      document.getElementById("message").textContent = "The API is offline. Start its process in the API terminal.";
      return;
    }
    const note = document.getElementById("note").value.trim();
    if (note && (await writeAppData({ note }))) {
      renderPreview();
      document.getElementById("message").textContent = "Saved.";
    }
  });
  document.getElementById("back")?.addEventListener("click", () => {
    submitted = false;
    renderPreview();
  });
  if (product?.scenario === "csv") bindCsv();
  if (product?.scenario === "filters") bindFilters(result);
}
function bindCsv() {
  let pending = [];
  document.getElementById("csv-file").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 100000) {
      document.getElementById("message").textContent = "Try a sample CSV under 100 KB in this demo.";
      return;
    }
    document.getElementById("csv").value = await file.text();
    pending = [];
    document.getElementById("csv-review").innerHTML = "";
    document.getElementById("message").textContent = `${file.name} loaded. Preview its rows before saving.`;
  };
  document.getElementById("csv-extra").onclick = () => {
    document.getElementById("csv").value = "name,email,team\nSam Chen,sam@example.com,Design";
    document.getElementById("csv-review").innerHTML = "";
  };
  document.getElementById("csv-valid").onclick = () => {
    document.getElementById("csv").value = "name,email\nAlex Rivera,alex@example.com";
    document.getElementById("csv-review").innerHTML = "";
  };
  document.getElementById("csv").oninput = () => {
    pending = [];
    document.getElementById("csv-review").innerHTML = "";
  };
  document.getElementById("csv-import").onsubmit = (e) => {
    e.preventDefault();
    const message = document.getElementById("message");
    const review = document.getElementById("csv-review");
    review.innerHTML = "";
    pending = [];
    if (!current.apiReady) {
      message.textContent = "The API is offline. Start its process in the API terminal.";
      return;
    }
    const lines = document.getElementById("csv").value.trim().split(/\r?\n/);
    const headers = lines
      .shift()
      .split(",")
      .map((h) => h.trim().toLowerCase());
    const unknown = headers.filter((h) => !["name", "email"].includes(h));
    if (!headers.includes("name") || !headers.includes("email")) {
      message.textContent = "Include the name and email columns.";
      return;
    }
    const rejectsUnknown = (current.product.choice === "reject") !== (current.product.phase === "failed");
    if (unknown.length && rejectsUnknown) {
      message.textContent = `Unknown columns: ${unknown.join(", ")}. Remove them and retry.`;
      return;
    }
    const records = lines.filter(Boolean).map((line) => {
      const values = line.split(",");
      return { name: values[headers.indexOf("name")]?.trim(), email: values[headers.indexOf("email")]?.trim() };
    });
    const valid = (r) => r.name && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email || "");
    pending = records.filter(valid);
    if (!records.length) {
      message.textContent = "Add at least one customer row.";
      return;
    }
    message.textContent = `${pending.length} of ${records.length} rows ready.${unknown.length ? ` Skipped columns: ${unknown.join(", ")}.` : ""}`;
    review.innerHTML = `<h2>Preview rows</h2><div class="csv-table-wrap"><table><thead><tr><th>Name</th><th>Email</th><th>Result</th></tr></thead><tbody>${records.map((r) => `<tr><td>${previewEscape(r.name)}</td><td>${previewEscape(r.email)}</td><td>${valid(r) ? "Ready" : "Fix name or email"}</td></tr>`).join("")}</tbody></table></div><p>${records.length - pending.length ? "Invalid rows will be skipped. Correct the CSV above to include them." : "Check these records before adding them."}</p><button id="save-csv" ${pending.length ? "" : "disabled"} data-preview-target="Save valid rows button">Save valid rows</button>`;
    document.getElementById("save-csv").onclick = async () => {
      if (!current.apiReady) {
        message.textContent = "The API is offline. Start its process in the API terminal.";
        return;
      }
      const count = pending.length;
      if (!count || !(await writeAppData({ records: pending }))) return;
      pending = [];
      renderPreview();
      document.getElementById("message").textContent =
        `${count} customer${count === 1 ? "" : "s"} imported.${unknown.length ? ` Skipped ${unknown.join(", ")}.` : ""}`;
    };
  };
}
function bindFilters(result) {
  const storeKey = `veltic.preview.filters:${scope.s || scope.w}`;
  let remembered = {};
  if (result.product.choice === "persistent") remembered = result.appData?.filters || {};
  else {
    try {
      remembered = JSON.parse(sessionStorage.getItem(storeKey) || "{}");
    } catch {}
  }
  document.getElementById("period-filter").value = remembered.period || "7d";
  document.getElementById("event-filter").value = remembered.event || "all";
  const events = [
    { title: "Account created", type: "signup", days: 0 },
    { title: "Pro plan purchased", type: "purchase", days: 0 },
    { title: "Account created", type: "signup", days: 3 },
    { title: "Team plan purchased", type: "purchase", days: 12 },
  ];
  function update(persist = true) {
    const filters = {
      period: document.getElementById("period-filter").value,
      event: document.getElementById("event-filter").value,
    };
    const days = filters.period === "today" ? 0 : filters.period === "30d" ? 30 : 7;
    const visible = events.filter((i) => i.days <= days && (filters.event === "all" || i.type === filters.event));
    document.getElementById("event-list").innerHTML = visible
      .map((i) => `<li><strong>${i.title}</strong><span>${i.days ? `${i.days} days ago` : "Today"}</span></li>`)
      .join("");
    document.getElementById("filter-count").textContent = `${visible.length} events in this range`;
    if (persist) {
      if (result.product.choice === "persistent") writeAppData({ filters });
      else sessionStorage.setItem(storeKey, JSON.stringify(filters));
    }
  }
  for (const id of ["period-filter", "event-filter"]) document.getElementById(id).onchange = () => update();
  document.getElementById("clear-filters").onclick = () => {
    document.getElementById("period-filter").value = "7d";
    document.getElementById("event-filter").value = "all";
    update(result.product.phase !== "failed");
  };
  update(false);
}

async function refreshAccess(force = false) {
  const result = await load();
  if (!force && current && availability(result) === currentAvailability) {
    current = { ...result };
    return;
  }
  const restore = keepTyped();
  submitted = false;
  current = result;
  renderPreview();
  restore();
}
document.getElementById("select-element").onclick = () => {
  selecting = !selecting;
  document.body.classList.toggle("selecting-element", selecting);
  document.getElementById("select-element").setAttribute("aria-pressed", String(selecting));
  document.getElementById("feedback-result").textContent = selecting ? "Select an element in the app below." : "";
};
root.addEventListener(
  "click",
  (e) => {
    if (!selecting) return;
    const target = e.target.closest("[data-preview-target]");
    if (!target) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    selectedTarget = target.dataset.previewTarget;
    document.getElementById("feedback-target").textContent = selectedTarget;
    document.getElementById("select-element").click();
    document.getElementById("feedback-body").focus();
  },
  true,
);
document.getElementById("feedback-screenshot").onchange = async (e) => {
  const file = e.target.files[0];
  selectedScreenshot = null;
  if (!file) return;
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 512000) {
    document.getElementById("feedback-result").textContent = "Choose a PNG, JPEG or WebP under 500 KB.";
    e.target.value = "";
    return;
  }
  const data = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
  selectedScreenshot = { name: file.name, data, type: file.type };
  document.getElementById("feedback-result").textContent = `Attached ${file.name}.`;
};
document.getElementById("feedback-form").onsubmit = async (e) => {
  e.preventDefault();
  const body = document.getElementById("feedback-body").value.trim();
  if (!body || !current || current.error) return;
  const destination = current.owner ? document.getElementById("feedback-send-to").value : "report";
  let result;
  try {
    result = await post("/preview-app/api/feedback", {
      body,
      target: selectedTarget,
      destination,
      ...(selectedScreenshot ? { screenshot: selectedScreenshot } : {}),
    });
  } catch {
    document.getElementById("feedback-result").textContent = "Feedback couldn’t be sent. Try again.";
    return;
  }
  /* The parent app is on another origin now; it checks this origin before acting, and
     the payload carries nothing sensitive (an id and a destination). */
  if (window.parent !== window)
    window.parent.postMessage({ type: "mvp-preview-feedback", id: result.id, destination }, "*");
  document.getElementById("feedback-body").value = "";
  document.getElementById("feedback-screenshot").value = "";
  selectedScreenshot = null;
  document.getElementById("feedback-result").textContent =
    destination === "agent"
      ? "Feedback sent to your agent."
      : `Feedback sent for revision ${current.revision}. The owner can turn it into a task.`;
};
refreshAccess(true);
setInterval(refreshAccess, 1000);
