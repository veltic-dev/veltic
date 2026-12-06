/* Workspace interactions are local demo fixtures. No remote calls. */
const LAYOUT_KEY = "veltic.mvp.layouts.v1";
const DEFAULT_LAYOUT = {
  progressWidth: 320,
  terminalHeight: 250,
  collapsed: false,
  expanded: false,
};
function defaultLayout(agent = currentAgent()) {
  return {
    ...DEFAULT_LAYOUT,
    terminalHeight: agent?.mobileTargets?.length ? 160 : 250,
  };
}
function workspaceLayout(agent) {
  const key = `${state.viewer}:${agent.id}`;
  if (ui.layoutKey !== key) {
    let saved;
    try {
      saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) || "{}")[key];
    } catch {}
    ui.layout = { ...defaultLayout(agent), ...saved };
    ui.layout.progressWidth = clamp(
      Number(ui.layout.progressWidth) || 320,
      240,
      480,
    );
    ui.layout.terminalHeight = clamp(
      Number(ui.layout.terminalHeight) || 250,
      140,
      520,
    );
    ui.expanded = Boolean(ui.layout.expanded);
    ui.layoutKey = key;
  }
  return ui.layout;
}
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
function persistLayout() {
  let all = {};
  try {
    all = JSON.parse(localStorage.getItem(LAYOUT_KEY) || "{}");
  } catch {}
  if (!ui.layoutKey) return;
  all[ui.layoutKey] = { ...ui.layout, expanded: ui.expanded };
  localStorage.setItem(LAYOUT_KEY, JSON.stringify(all));
}
function layoutStyle(layout) {
  return `--progress-width:${layout.progressWidth}px;--terminal-height:${layout.terminalHeight}px`;
}
function paneDivider(axis, value) {
  const vertical = axis === "progress";
  return `<div class="pane-divider ${vertical ? "vertical" : "horizontal"}" role="separator" tabindex="0" aria-label="${vertical ? "Resize conversation pane" : "Resize terminal pane"}" aria-orientation="${vertical ? "vertical" : "horizontal"}" aria-valuemin="${vertical ? 240 : 140}" aria-valuemax="${vertical ? 480 : 520}" aria-valuenow="${value}" data-resize="${axis}" title="Drag to resize. Arrow keys adjust. Double-click to reset."></div>`;
}
function applyLayout() {
  const grid = document.getElementById("workspace-grid");
  if (!grid) return;
  grid.style.cssText = layoutStyle(ui.layout);
  grid.classList.toggle("progress-collapsed", ui.layout.collapsed);
  const workbench = document.getElementById("workbench");
  workbench.classList.toggle("terminal-expanded", ui.expanded);
  const toggle = document.querySelector('[data-action="toggle-progress"]');
  toggle?.setAttribute(
    "aria-label",
    ui.layout.collapsed ? "Show conversation" : "Hide conversation",
  );
  toggle?.setAttribute(
    "title",
    ui.layout.collapsed ? "Show conversation" : "Hide conversation",
  );
  toggle?.setAttribute("aria-expanded", String(!ui.layout.collapsed));
  const expand = document.querySelector('[data-action="expand-terminal"]');
  expand?.setAttribute(
    "aria-label",
    ui.expanded ? "Restore layout" : "Expand terminal",
  );
  for (const separator of document.querySelectorAll("[data-resize]"))
    separator.setAttribute(
      "aria-valuenow",
      Math.round(
        ui.layout[
          separator.dataset.resize === "progress"
            ? "progressWidth"
            : "terminalHeight"
        ],
      ),
    );
}
function updateLayout(patch) {
  Object.assign(ui.layout, patch);
  if ("expanded" in patch) ui.expanded = patch.expanded;
  persistLayout();
  applyLayout();
}
function linkedAgents(agent) {
  return ownAgents(agent.project).filter(
    (a) => a.id !== agent.id && agent.collaborators.includes(a.id),
  );
}
function responsibility(agent) {
  if (agent.responsibility) return agent.responsibility;
  if (agent.id === "email-signin") return "Frontend and integration";
  if (agent.id === "auth-api") return "Authentication API";
  return agent.name;
}
function agentHandoffs(agent) {
  return (state.handoffs || []).filter(
    (h) =>
      h.owner === state.viewer &&
      h.project === agent.project &&
      (h.from === agent.id || h.to === agent.id) &&
      ownAgents(agent.project).some((a) => a.id === h.from) &&
      ownAgents(agent.project).some((a) => a.id === h.to),
  );
}
function disclosureOpen(key) {
  return ui.disclosures?.has(key) ? "open" : "";
}
function cooperation(agent) {
  const peers = linkedAgents(agent);
  const label =
    peers.length === 1
      ? `Working with ${peers[0].name}`
      : peers.length
        ? `Working with ${peers.length} agents`
        : "Working independently";
  return `<details class="collaboration-disclosure" data-disclosure="collaborators" ${disclosureOpen("collaborators")}><summary>${ico("users", 13)}<span>${esc(label)}</span>${ico("chevronD", 12)}</summary><section class="collaboration-content" aria-label="Connected agents">
    ${peers.map((peer) => `<div class="collaborator-row"><div><a href="${agentHref(peer)}" aria-label="Open ${esc(peer.name)} workspace">${esc(peer.name)} ${ico("arrowR", 11)}</a><p>${esc(peer.model)}</p><small>${esc(responsibility(peer))} · ${esc(statusLabel[peer.status])}</small></div><button class="icon-button" data-action="handoff" data-peer="${peer.id}" aria-label="Send handoff to ${esc(peer.name)}" title="Send handoff">${ico("branch", 13)}</button></div>`).join("") || '<p class="collaboration-note">Connect another of your agents when you want to divide the work.</p>'}
    <button class="text-button" data-action="connect-agent" aria-label="Manage agent connections">${peers.length ? "Manage connections" : "Connect an agent"}</button></section></details>`;
}
function handoffPeer(agent, handoff) {
  return ownAgents(agent.project).find(
    (a) => a.id === (handoff.from === agent.id ? handoff.to : handoff.from),
  );
}
function handoffForEvent(agent, e, handoffs) {
  if (e.handoffId) return handoffs.find((h) => h.id === e.handoffId);
  if (e.kind !== "handoff") return undefined;
  // Keep conversations created by the previous mockup, without duplicate receipts.
  return handoffs.find((h) => {
    const peer = handoffPeer(agent, h);
    return [
      `Handoff sent to ${peer.name}: ${h.summary}`,
      `Handoff received from ${peer.name}: ${h.summary}`,
      `Accepted handoff: ${h.summary}`,
      `${peer.name} accepted your handoff.`,
    ].includes(e.text);
  });
}
function handoffEntry(agent, h, time = "") {
  const peer = handoffPeer(agent, h);
  const title = `Handoff ${h.from === agent.id ? "to" : "from"} ${peer.name}`;
  const label = {
    pending: h.to === agent.id ? "Review" : "Pending",
    accepted: "Accepted",
    cancelled: "Cancelled",
  }[h.status];
  const key = `handoff:${h.id}`;
  return `<details class="chat-event handoff-event" data-handoff="${esc(h.id)}" data-disclosure="${esc(key)}" ${disclosureOpen(key)}><summary>${ico("branch", 13)}<span>${esc(title)}</span><span class="handoff-state" data-status="${esc(h.status)}">${label}</span>${ico("chevronD", 11)}</summary><div class="chat-event-detail"><p>${esc(h.summary)}</p><p class="event-scope">${h.repos.length ? h.repos.map(esc).join(" + ") : "Task context only"}</p>${h.patches?.length ? `<p class="event-scope">${h.patches.length} selected file${h.patches.length === 1 ? "" : "s"} · frozen when sent</p>` : ""}${h.to === agent.id && h.status === "pending" ? `<button class="button small" data-action="${h.patches?.length ? "review-handoff-patch" : "accept-handoff"}" data-handoff="${esc(h.id)}">${h.patches?.length ? "Review selected changes" : "Accept handoff"}</button>` : ""}<a class="handoff-link" href="${agentHref(peer)}">Open ${esc(peer.name)} ${ico("arrowR", 11)}</a></div></details>`;
}
function eventIcon(e) {
  if (e.kind === "check") return "check";
  if (e.kind === "handoff") return "branch";
  if (/paused|limit/i.test(e.text)) return "pause";
  if (/stopped|interrupted/i.test(e.text)) return "stop";
  if (/ready|restored|resumed|started/i.test(e.text)) return "play";
  if (/native|runner/i.test(e.text)) return "phone";
  if (/snapshot|shared|merged/i.test(e.text)) return "branch";
  if (/queued|instruction/i.test(e.text)) return "clock";
  return "info";
}
function compactEvent(agent, e, index) {
  const key = `event:${index}`;
  const first = e.text.split(/(?<=[.!?])\s+/)[0];
  const title = first.length > 95 ? first.slice(0, 92) + "…" : first;
  const peer = ownAgents(agent.project).find((a) => a.id === e.agent);
  return `<details class="chat-event ${e.kind === "check" ? "check-event" : ""}" data-disclosure="${key}" ${disclosureOpen(key)}><summary>${ico(eventIcon(e), 13)}<span>${esc(title)}</span>${ico("chevronD", 11)}</summary><div class="chat-event-detail"><p>${esc(e.text)}</p>${peer ? `<a class="handoff-link" href="${agentHref(peer)}">Open ${esc(peer.name)} ${ico("arrowR", 11)}</a>` : ""}<time>${esc(e.time)}</time></div></details>`;
}
/* New agent output arrives like live work: a short think, then streamed text.
   Only entries added while the page is open are revealed; history renders at once. */
const REVEAL_THINK = 700;
function revealDisabled() {
  return (
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    document.documentElement.classList.contains("st-reduce-motion")
  );
}
function revealPlan(agent) {
  ui.feedSeen ||= {};
  ui.reveals ||= {};
  const seen = ui.feedSeen[agent.id];
  const count = agent.events.length;
  if (seen === undefined || count <= seen || revealDisabled()) {
    ui.feedSeen[agent.id] = count;
    return ui.reveals[agent.id];
  }
  const now = Date.now();
  const plan =
    ui.reveals[agent.id]?.end > now
      ? ui.reveals[agent.id]
      : { items: {}, end: now, animated: new Set() };
  let cursor = Math.max(now, plan.end);
  if (agent.events[seen]?.kind === "user") {
    // A new message from you settles anything still being revealed.
    for (const item of Object.values(plan.items))
      for (const key of ["start", "stream", "end"]) item[key] = Math.min(item[key], now);
    cursor = now;
  }
  let afterUser = false;
  for (let i = seen; i < count; i++) {
    const e = agent.events[i];
    if (e.kind === "user") {
      plan.items[i] = { start: cursor, stream: cursor, end: cursor };
      afterUser = true;
      continue;
    }
    if (!e.kind || e.kind === "agent" || e.kind === "question") {
      const stream = cursor + (afterUser ? REVEAL_THINK : 320);
      const length = e.kind === "question" ? 0 : Math.min(1500, Math.max(360, e.text.length * 12));
      plan.items[i] = { start: cursor, stream, end: stream + length, thinking: true };
      cursor = stream + length + 140;
    } else {
      plan.items[i] = { start: cursor + 120, stream: cursor + 120, end: cursor + 120 };
      cursor += 260;
    }
    afterUser = false;
  }
  plan.end = cursor;
  ui.reveals[agent.id] = plan;
  ui.feedSeen[agent.id] = count;
  startRevealLoop();
  return plan;
}
function revealBusy(agent) {
  return ui.reveals?.[agent.id]?.end > Date.now();
}
function revealText(e, item, now) {
  const share = Math.min(1, (now - item.stream) / Math.max(1, item.end - item.stream));
  const cut = Math.round(e.text.length * share);
  const space = e.text.lastIndexOf(" ", cut);
  return e.text.slice(0, share >= 1 ? e.text.length : space > 0 ? space : cut);
}
function revealPhase(plan, now) {
  return Object.values(plan.items)
    .map((item) => (now < item.start ? 0 : now < item.stream ? 1 : now < item.end ? 2 : 3))
    .join("");
}
function startRevealLoop() {
  if (ui.revealLoop) return;
  let lastPhase = "";
  const step = () => {
    const agent = currentAgent();
    const plan = agent && ui.reveals?.[agent.id];
    const feed = document.getElementById("activity-feed");
    if (!agent || !plan || !feed) {
      ui.revealLoop = null;
      return;
    }
    const now = Date.now();
    const pinned = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 96;
    const phase = revealPhase(plan, now);
    if (phase !== lastPhase) {
      lastPhase = phase;
      feed.innerHTML = conversation(agent);
    } else
      for (const el of feed.querySelectorAll("[data-stream]"))
        el.textContent = revealText(
          agent.events[el.dataset.stream],
          plan.items[el.dataset.stream],
          now,
        );
    if (pinned) feed.scrollTop = feed.scrollHeight;
    if (now >= plan.end) {
      ui.revealLoop = null;
      delete ui.reveals[agent.id];
      rerender();
      if (pinned) document.getElementById("activity-feed")?.scrollTo(0, 1e6);
      return;
    }
    ui.revealLoop = requestAnimationFrame(step);
  };
  ui.revealLoop = requestAnimationFrame(step);
}
function thinkingEntry(agent) {
  return `<article class="chat-message from-agent is-thinking" aria-label="${esc(agent.name)} is thinking"><div class="chat-message-heading"><strong>${esc(agent.name)}</strong></div><div class="chat-thinking" aria-hidden="true"><span class="shimmer">Thinking</span><span class="thinking-dots"><i></i><i></i><i></i></span></div></article>`;
}
function conversation(agent) {
  const handoffs = agentHandoffs(agent);
  const displayed = new Set();
  const plan = revealPlan(agent);
  const now = Date.now();
  let waiting = false;
  const entries = agent.events.map((e, index) => {
    const item = plan?.items[index];
    if (item && (waiting || now < item.start)) return "";
    if (item && now < item.stream) {
      waiting = true;
      return item.thinking ? thinkingEntry(agent) : "";
    }
    const fresh = item && !plan.animated.has(index);
    if (fresh) plan.animated.add(index);
    const entry = conversationEntry(agent, e, index, handoffs, displayed, item && now < item.end ? item : null, now);
    return fresh ? entry.replace(/^(<[a-z]+ class=")/, "$1is-new ") : entry;
  });
  const loose = handoffs.filter((h) => !displayed.has(h.id));
  const forYou = loose.filter((h) => h.status === "pending" && h.to === agent.id);
  entries.unshift(...loose.filter((h) => !forYou.includes(h)).map((h) => handoffEntry(agent, h)));
  if (forYou.length)
    entries.push(`<section class="chat-waiting" aria-label="Waiting for you"><span class="chat-waiting-label">Waiting for you</span>${forYou.map((h) => handoffEntry(agent, h)).join("")}</section>`);
  return (
    entries.join("") ||
    `<p class="conversation-empty">Message ${esc(agent.name)} to get started.</p>`
  );
}
function conversationEntry(agent, e, index, handoffs, displayed, streaming, now) {
  const divider = awayDivider(agent, index);
  const handoff = handoffForEvent(agent, e, handoffs);
  if (handoff) {
    if (displayed.has(handoff.id)) return divider;
    displayed.add(handoff.id);
    return divider + handoffEntry(agent, handoff, e.time);
  }
  const view = window.MVP_EVENT_VIEWS?.[e.kind];
  if (view) return divider + view(agent, e, index);
  if (e.kind === "question") return divider + questionEntry(agent, e, index);
  if (e.kind === "check" || e.kind === "handoff" || e.kind === "system")
    return divider + compactEvent(agent, e, index);
  const fromUser = e.kind === "user";
  const text = streaming ? revealText(e, streaming, now) : e.text;
  return `${divider}<article class="chat-message ${fromUser ? "from-user" : "from-agent"}${streaming ? " streaming" : ""}" aria-label="${fromUser ? "Message from you" : "Message from " + esc(agent.name)}"><div class="chat-message-heading"><strong>${fromUser ? "You" : esc(agent.name)}</strong><time>${esc(e.time)}</time></div><p${streaming ? ` data-stream="${index}"` : ""}>${esc(text)}</p></article>`;
}
function connectDialog(agent) {
  const peers = linkedAgents(agent);
  const available = ownAgents(agent.project).filter(
    (a) => a.id !== agent.id && !peers.some((p) => p.id === a.id),
  );
  openDialog(
    "Connect your agents",
    `<p>Divide the work between agents you own in this project. Each agent keeps its own worktrees and terminals.</p>
    ${peers.length ? `<div class="connection-list">${peers.map((a) => `<div class="connection-row"><div><strong>${esc(a.name)}</strong><small>${esc(responsibility(a))} · ${esc(a.model)}</small></div><button class="button small" data-action="disconnect-agent" data-peer="${a.id}">Disconnect</button></div>`).join("")}</div>` : ""}
    <form id="connect-form">${field("Agent", `<select name="peer" required ${available.length ? "" : "disabled"}>${available.map((a) => `<option value="${a.id}">${esc(a.name)} · ${esc(a.model)}</option>`).join("") || "<option>No other agents in this project</option>"}</select>`)}${field("Their responsibility", '<input name="responsibility" maxlength="70" required placeholder="e.g. Build the billing API">')}<p class="meta">Connection adds a collaborator. Send a handoff to share specific instructions and repository scope.</p></form>`,
    `<button class="button" data-action="close">Done</button><button class="button primary" form="connect-form" type="submit" ${available.length ? "" : "disabled"}>Connect agent</button>`,
  );
}
function handoffDialog(agent, peerId) {
  const peer = linkedAgents(agent).find((a) => a.id === peerId);
  if (!peer) return;
  const shared = agent.repos.filter((id) => peer.repos.includes(id));
  openDialog(
    `Handoff to ${peer.name}`,
    `<form id="handoff-form" data-peer="${peer.id}"><p>${esc(peer.model)} · ${esc(responsibility(peer))}</p>${field("What should they do?", '<textarea name="summary" maxlength="600" required placeholder="Describe the work or decision you want to hand over."></textarea>')}<fieldset class="handoff-scope"><legend>Repository scope</legend>${shared.map((id) => `<label class="check-option"><input type="checkbox" name="repos" value="${esc(id)}" checked><span>${esc(id)}</span></label>`).join("") || "<p>No shared repositories. Use a task-context handoff.</p>"}</fieldset>${handoffPatchOptions(agent, shared)}<p class="meta">Sends this note and repository scope. Optionally select changes below; the recipient reviews them before applying. Conversation and terminal history stay private.</p></form>`,
    `<button class="button" data-action="close">Cancel</button><button class="button primary" form="handoff-form" type="submit">Send handoff</button>`,
  );
}
function appServices(agent) {
  const web = frontendTerm(agent);
  if (!web) return [];
  return [
    web,
    ...agent.terminals.filter((t) => t.service === "api" || t.port === 4000),
  ];
}
function activeAppShare(agent, service) {
  return state.previewShares.find(
    (s) =>
      s.agent === agent.id &&
      s.owner === state.viewer &&
      s.service === service &&
      s.active &&
      s.expiresAt > Date.now(),
  );
}
function shareAppDialog(agent) {
  const web = frontendTerm(agent);
  if (!web) return;
  const services = appServices(agent);
  const share = activeAppShare(agent, web.id);
  const sourceReady = agent.status !== "starting" && services.every((t) => t.status === "running");
  const pinned = share?.mode === "pinned";
  const ready = pinned || sourceReady;
  const revision = pinned ? share.snapshot.revision : sharingPreviewProduct(agent)?.revision ?? 1;
  const link = share ? new URL(href("preview", { share: share.id }), location.href).href : "";
  openDialog(
    "Share app",
    `<div class="share-app-intro"><span class="app-share-mark">${ico("globe", 21)}</span><div><h3>${esc(state.repositories.find((r) => r.id === web.repo)?.name || web.repo)}</h3><p>${pinned ? `Tester version · revision ${revision}` : "Live preview · updates as you work"}</p></div><span class="share-ready">${statePill(ready ? "running" : "stopped", ready ? "Ready" : "Offline")}</span></div>
    <div class="share-services" aria-label="Included app services">${(pinned ? share.snapshot.services : services).map((t) => `<span>${statePill(t.status, `${t.name} :${t.port}`)}</span>`).join("")}</div>
    ${share
      ? `<div class="share-link-details"><span>${ico(share.audience === "public" ? "globe" : "users", 14)} ${share.audience === "public" ? "Anyone with the link" : "Project members only"}</span><span>Expires ${new Date(share.expiresAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span></div>${field("App link", `<div class="copy-link"><input id="app-link" value="${esc(link)}" readonly aria-label="App link"><button type="button" class="button" data-action="copy-app-link">${ico("copy", 14)}Copy link</button></div>`)}<div class="share-open-actions"><a class="button" href="${esc(link)}" target="_blank" rel="noopener">Open app ${ico("external", 13)}</a>${share.audience === "public" ? `<a class="button ghost" href="${esc(link + "&guest=1")}" target="_blank" rel="noopener">Try as a tester ${ico("arrowR", 13)}</a>` : ""}</div>${pinned ? `<div class="notice">This version stays available when your workspace stops. It has its own demo data.<br>Tester hosting estimate: $0.02/hour until revoked or expired. Simulated, no billing.</div><button class="button small" data-action="update-pinned-preview" data-share="${share.id}" ${sourceReady ? "" : "disabled"}>Update tester version…</button>` : `<button class="text-button" data-action="pin-existing-preview" data-share="${share.id}" ${sourceReady ? "" : "disabled"}>Keep this version for testers…</button>`}`
      : `<form id="app-share-form"><div class="field-pair">${field("Who can open it?", '<select name="audience"><option value="project">Project members</option><option value="public">Anyone with the link</option></select>')}${field("Link expires", '<select name="expiry"><option value="24">After 24 hours</option><option value="168" selected>After 7 days</option><option value="720">After 30 days</option></select>')}</div>${field("What will testers see?", '<select name="mode"><option value="live">Follow my live changes</option><option value="pinned">Keep this version for testers</option></select>')}<p class="meta">A kept version has independent demo data and keeps running when your workspace stops. Estimated tester hosting: $0.02/hour, simulated.</p></form>`}
    ${!ready ? '<div class="notice">Start the stopped app services in Terminals before sharing. Existing live links show the app as offline.</div>' : ""}
    ${previewReports(agent)}
    <p class="share-boundary">${ico("lock", 13)}App access only. Your code, agents and terminals stay private.</p><p class="share-demo">Local demo: this link works in this browser’s saved state. Public hosting is not connected.</p>`,
    share
      ? `<button class="button ghost danger" data-action="revoke-preview" data-share="${share.id}">Revoke link</button><button class="button primary" data-action="close">Done</button>`
      : `<button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="app-share-form" ${ready ? "" : "disabled"}>${ico("link", 14)}Create app link</button>`,
  );
}

function handleWorkspaceAction(el) {
  const agent = currentAgent();
  if (!agent) return false;
  const action = el.dataset.action;
  if (action === "toggle-progress") {
    updateLayout({ collapsed: !ui.layout.collapsed });
    return true;
  }
  if (action === "reset-layout") {
    updateLayout(defaultLayout());
    notify("Workspace layout reset.");
    return true;
  }
  if (action === "connect-agent") {
    connectDialog(agent);
    return true;
  }
  if (action === "disconnect-agent") {
    const peer = linkedAgents(agent).find((a) => a.id === el.dataset.peer);
    if (!peer) return true;
    agent.collaborators = agent.collaborators.filter((id) => id !== peer.id);
    peer.collaborators = peer.collaborators.filter((id) => id !== agent.id);
    for (const handoff of state.handoffs || [])
      if (
        handoff.status === "pending" &&
        [handoff.from, handoff.to].includes(agent.id) &&
        [handoff.from, handoff.to].includes(peer.id)
      )
        handoff.status = "cancelled";
    save();
    rerender();
    connectDialog(agent);
    return true;
  }
  if (action === "handoff") {
    handoffDialog(agent, el.dataset.peer);
    return true;
  }
  if (handleSharingAction(agent, el)) return true;
  if (action === "accept-handoff") {
    const h = agentHandoffs(agent).find(
      (h) =>
        h.id === el.dataset.handoff &&
        h.to === agent.id &&
        h.status === "pending",
    );
    if (!h || h.patches?.length || !linkedAgents(agent).some((a) => a.id === h.from)) return true;
    h.status = "accepted";
    event(agent, `Accepted handoff: ${h.summary}`, "handoff", {
      handoffId: h.id,
    });
    agent.progress = `Working on the handoff from ${handoffPeer(agent, h).name}`;
    const sender = ownAgents(agent.project).find((a) => a.id === h.from);
    event(sender, `${agent.name} accepted your handoff.`, "handoff", {
      handoffId: h.id,
    });
    save();
    rerender();
    notify("Handoff accepted. Your working files are unchanged.");
    return true;
  }
  if (action === "copy-app-link") {
    const input = document.getElementById("app-link");
    if (navigator.clipboard?.writeText)
      navigator.clipboard
        .writeText(input.value)
        .then(() => {
          el.innerHTML = `${ico("check", 14)}Copied`;
          el.setAttribute("aria-label", "Copy link");
          notify("App link copied.");
          setTimeout(() => {
            if (el.isConnected) el.innerHTML = `${ico("copy", 14)}Copy link`;
          }, 2000);
        })
        .catch(() => {
          input.select();
          notify("Select and copy the app link.");
        });
    else {
      input.select();
      notify("Select and copy the app link.");
    }
    return true;
  }
  return false;
}
function handleWorkspaceForm(form, data) {
  const agent = currentAgent();
  if (!agent) return false;
  const value = (name) => String(data.get(name) || "").trim();
  if (handleSharingForm(agent, form, data)) return true;
  if (form.id === "connect-form") {
    const peer = ownAgents(agent.project).find(
      (a) => a.id === value("peer") && a.id !== agent.id,
    );
    if (!peer || !value("responsibility")) return true;
    if (!agent.collaborators.includes(peer.id))
      agent.collaborators.push(peer.id);
    if (!peer.collaborators.includes(agent.id))
      peer.collaborators.push(agent.id);
    peer.responsibility = value("responsibility");
    save();
    closeDialog();
    rerender();
    notify(`${peer.name} connected. Send a handoff when you’re ready.`);
    return true;
  }
  if (form.id === "handoff-form") {
    const peer = linkedAgents(agent).find((a) => a.id === form.dataset.peer);
    if (!peer || !value("summary")) return true;
    const repos = data
      .getAll("repos")
      .filter((id) => agent.repos.includes(id) && peer.repos.includes(id));
    const h = {
      id: uid("handoff"),
      owner: state.viewer,
      project: agent.project,
      from: agent.id,
      to: peer.id,
      repos,
      summary: value("summary"),
      status: "pending",
      patches: changedFiles(agent).filter((c) => repos.includes(c.repo) && data.getAll("patches").includes(`${c.repo}:${c.file}`)).map((c) => ({ ...c, baseSha: agent.baseSha?.[c.repo] || state.repositories.find((r) => r.id === c.repo)?.sha })),
    };
    (state.handoffs ||= []).push(h);
    event(agent, `Handoff sent to ${peer.name}: ${h.summary}`, "handoff", {
      handoffId: h.id,
    });
    event(
      peer,
      `Handoff received from ${agent.name}: ${h.summary}`,
      "handoff",
      { handoffId: h.id },
    );
    save();
    closeDialog();
    rerender();
    notify(`Handoff sent to ${peer.name}.`);
    return true;
  }
  if (form.id === "app-share-form") {
    const services = appServices(agent);
    const web = frontendTerm(agent);
    const audience = value("audience");
    const hours = Number(value("expiry"));
    if (
      !web ||
      !services.every((t) => t.status === "running") ||
      agent.status === "starting"
    )
      return true;
    if (
      !["project", "public"].includes(audience) ||
      ![24, 168, 720].includes(hours)
    )
      return true;
    if (!activeAppShare(agent, web.id))
      state.previewShares.push({
        id: uid("preview"),
        agent: agent.id,
        service: web.id,
        services: services.map((t) => t.id),
        project: agent.project,
        owner: state.viewer,
        audience,
        mode: value("mode") === "pinned" ? "pinned" : "live",
        ...(value("mode") === "pinned" ? { snapshot: pinnedAppSnapshot(agent, services) } : {}),
        expiresAt: Date.now() + hours * 60 * 60 * 1000,
        active: true,
      });
    save();
    shareAppDialog(agent);
    return true;
  }
  return false;
}
let resizing = null;
document.addEventListener("pointerdown", (e) => {
  const handle = e.target.closest("[data-resize]");
  if (!handle || e.button !== 0 || innerWidth <= 760) return;
  e.preventDefault();
  handle.setPointerCapture(e.pointerId);
  resizing = {
    handle,
    id: e.pointerId,
    axis: handle.dataset.resize,
    startX: e.clientX,
    startY: e.clientY,
    initial:
      handle.dataset.resize === "progress"
        ? ui.layout.progressWidth
        : ui.layout.terminalHeight,
  };
  document.body.classList.add("resizing");
});
document.addEventListener("pointermove", (e) => {
  if (!resizing || resizing.id !== e.pointerId) return;
  const horizontal = resizing.axis === "progress";
  const grid = document
    .getElementById("workspace-grid")
    .getBoundingClientRect();
  const max = horizontal
    ? Math.min(480, grid.width - 350)
    : Math.min(520, grid.height - 170);
  ui.layout[horizontal ? "progressWidth" : "terminalHeight"] = clamp(
    resizing.initial +
      (horizontal ? e.clientX - resizing.startX : resizing.startY - e.clientY),
    horizontal ? 240 : 140,
    Math.max(horizontal ? 240 : 140, max),
  );
  applyLayout();
});
function finishResize() {
  if (!resizing) return;
  resizing = null;
  document.body.classList.remove("resizing");
  persistLayout();
}
document.addEventListener("pointerup", finishResize);
document.addEventListener("pointercancel", finishResize);
window.addEventListener("blur", finishResize);
document.addEventListener("dblclick", (e) => {
  const handle = e.target.closest("[data-resize]");
  if (handle)
    updateLayout(
      handle.dataset.resize === "progress"
        ? { progressWidth: 320 }
        : { terminalHeight: defaultLayout().terminalHeight },
    );
});
document.addEventListener("keydown", (e) => {
  const handle = e.target.closest("[data-resize]");
  if (!handle) return;
  const vertical = handle.dataset.resize === "progress";
  if (
    ![
      ...(vertical ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]),
      "Home",
      "End",
    ].includes(e.key)
  )
    return;
  e.preventDefault();
  const prop = vertical ? "progressWidth" : "terminalHeight";
  const min = vertical ? 240 : 140,
    max = vertical ? 480 : 520;
  const value =
    e.key === "Home"
      ? defaultLayout()[prop]
      : e.key === "End"
        ? max
        : ui.layout[prop] +
          (["ArrowRight", "ArrowUp"].includes(e.key) ? 20 : -20);
  updateLayout({ [prop]: clamp(value, min, max) });
});

document.addEventListener(
  "toggle",
  (e) => {
    const details = e.target;
    if (
      !details.isConnected ||
      !details.matches("details[data-disclosure]") ||
      typeof ui === "undefined"
    )
      return;
    if (details.open) ui.disclosures.add(details.dataset.disclosure);
    else ui.disclosures.delete(details.dataset.disclosure);
  },
  true,
);

function sharingPreviewProduct(agent) {
  const product = agent.product;
  return product && ["plan", "building"].includes(product.phase) ? product.previewBefore || null : product;
}
function pinnedAppSnapshot(agent, services = appServices(agent)) {
  const product = sharingPreviewProduct(agent);
  return {
    revision: product?.revision ?? 1,
    createdAt: Date.now(),
    product: product ? { scenario: product.scenario, phase: product.phase, revision: product.revision, choice: product.choice } : null,
    services: services.map((t) => ({ id: t.id, name: t.name, port: t.port, service: t.service, status: "running" })),
    appData: clone(agent.appData || { records: [], filters: {} }),
    template: state.repositories.find((r) => r.id === frontendTerm(agent)?.repo)?.envTemplate,
  };
}
function previewReports(agent) {
  const reports = (state.previewReports || []).filter((r) => r.agent === agent.id && r.owner === state.viewer && r.project === agent.project);
  return `<details class="preview-reports"><summary>Preview feedback${reports.length ? ` · ${reports.length}` : ""}</summary>${reports.length ? reports.map((r) => `<article class="preview-report"><strong>${r.author === "tester" ? "Tester feedback" : "Your feedback"} · revision ${esc(r.revision)}</strong><p>${esc(r.body)}</p><small>${esc(r.target || "Whole screen")}${r.screenshot ? ` · Screenshot: ${esc(r.screenshot.name)}` : ""}</small>${r.screenshot?.data?.startsWith("data:image/") ? `<details><summary>View screenshot</summary><img class="feedback-screenshot" src="${esc(r.screenshot.data)}" alt="${esc(r.screenshot.name)}"></details>` : ""}<div class="share-open-actions">${r.task ? `<a class="button small" href="${href("project", { project: agent.project, task: r.task })}">Open ${esc(r.task)}</a>` : `<button class="button small" data-action="feedback-task" data-report="${esc(r.id)}">Create shared task</button>`}${r.sent ? '<span class="meta">Sent to agent</span>' : `<button class="button small" data-action="feedback-agent" data-report="${esc(r.id)}">Send to ${esc(agent.name)}</button>`}</div></article>`).join("") : '<p class="meta">Testers can select an element or attach a screenshot from the app preview. Reports arrive here with the version they saw.</p>'}</details>`;
}
function sendPreviewFeedback(agent, report) {
  if (report.sent) return;
  const message = `Preview feedback (revision ${report.revision}, ${report.target || "whole screen"}): ${report.body}`;
  event(agent, message, "user");
  if (!agent.product && typeof wfStart === "function") wfStart(agent, undefined, report.body);
  else {
    if (agent.product) (agent.product.feedback ||= []).push({ id: report.id, body: report.body, revision: report.revision });
    event(agent, "I have the feedback and the version you viewed. I’ll include it in the next change.");
  }
  report.sent = true;
  save();
  const feed = currentAgent()?.id === agent.id && document.getElementById("activity-feed");
  if (feed) { feed.innerHTML = conversation(agent); scrollConversation(); }
}
function handoffPatchOptions(agent, shared) {
  const changes = changedFiles(agent).filter((c) => shared.includes(c.repo));
  if (!changes.length) return "";
  return `<details class="handoff-patches"><summary>Include selected changes (optional)</summary><p class="meta">A frozen copy of only these files. Nothing is applied automatically.</p>${changes.map((c) => `<label class="check-option"><input type="checkbox" name="patches" value="${esc(`${c.repo}:${c.file}`)}"><span>${esc(c.repo)} / ${esc(c.file)} ${statsLabel(c.base, c.content)}</span></label>`).join("")}</details>`;
}
function pendingPatchHandoff(agent, id) {
  return agentHandoffs(agent).find((h) => h.id === id && h.to === agent.id && h.status === "pending" && h.patches?.length && linkedAgents(agent).some((a) => a.id === h.from) && h.patches.every((p) => h.repos.includes(p.repo) && agent.repos.includes(p.repo)));
}
function reviewHandoffPatch(agent, h) {
  const current = h.patches.map((p) => agent.files[p.repo]?.[p.file] || "");
  const heads = h.patches.map((p) => state.repositories.find((r) => r.id === p.repo)?.sha);
  const conflicts = h.patches.map((p, i) => (current[i] !== p.base && current[i] !== p.content) || heads[i] !== p.baseSha);
  ui.handoffReview = { id: h.id, current, heads };
  openDialog("Review handoff changes", `<p>${esc(h.summary)}</p><p class="meta">${h.patches.length} selected file${h.patches.length === 1 ? "" : "s"} from ${esc(handoffPeer(agent, h).name)}. Your other files stay as they are.</p><form id="handoff-patch-form" data-handoff="${esc(h.id)}">${h.patches.map((p, i) => `<section class="handoff-patch-file"><strong>${esc(p.repo)} / ${esc(p.file)}</strong><p class="meta">Sent from base ${esc(p.baseSha)}${conflicts[i] ? ' · Overlap or base revision changed' : ' · Ready to apply'}</p>${renderDiff(current[i], p.content, `Incoming ${p.file}`)}${conflicts[i] ? field(`Resolve ${p.file}`, `<select name="resolve-${i}" required><option value="">Choose how to resolve this file</option><option value="keep">Keep my current version</option><option value="incoming">Use incoming version</option></select>`) : `<input type="hidden" name="resolve-${i}" value="incoming">`}</section>`).join("")}</form>${conflicts.some(Boolean) ? '<div class="notice">Your work is preserved until you choose a resolution. Using an incoming version replaces that selected file only.</div>' : ""}`, '<button class="button" data-action="close">Cancel</button><button class="button primary" form="handoff-patch-form" type="submit">Apply selected changes</button>');
}
function handleSharingForm(agent, form, data) {
  if (form.id !== "handoff-patch-form") return false;
  const h = pendingPatchHandoff(agent, form.dataset.handoff);
  if (!h || ui.handoffReview?.id !== h.id) return true;
  const changed = h.patches.some((p, i) => (agent.files[p.repo]?.[p.file] || "") !== ui.handoffReview.current[i] || state.repositories.find((r) => r.id === p.repo)?.sha !== ui.handoffReview.heads[i]);
  if (changed) {
    reviewHandoffPatch(agent, h);
    notify("Files changed while you reviewed. Check the updated comparison.");
    return true;
  }
  if (h.patches.some((p, i) => !["keep", "incoming"].includes(data.get(`resolve-${i}`)))) return true;
  if (typeof wfCheckpoint === "function") wfCheckpoint(agent, "Before accepting handoff");
  let applied = 0;
  h.patches.forEach((p, i) => {
    if (data.get(`resolve-${i}`) === "incoming") {
      (agent.files[p.repo] ||= {})[p.file] = p.content;
      applied++;
    }
  });
  h.status = "accepted";
  h.applied = applied;
  event(agent, `Accepted handoff: ${h.summary}`, "handoff", { handoffId: h.id });
  event(handoffPeer(agent, h), `${agent.name} accepted your handoff.`, "handoff", { handoffId: h.id });
  agent.progress = `Applied ${applied} selected file${applied === 1 ? "" : "s"} from ${handoffPeer(agent, h).name}`;
  save();
  closeDialog();
  rerender();
  notify(`${applied} file${applied === 1 ? "" : "s"} applied. Other working files preserved.`);
  return true;
}
function handleSharingAction(agent, el) {
  const action = el.dataset.action;
  if (action === "review-handoff-patch") {
    const h = pendingPatchHandoff(agent, el.dataset.handoff);
    if (h) reviewHandoffPatch(agent, h);
    return true;
  }
  if (["pin-existing-preview", "update-pinned-preview", "confirm-pinned-preview"].includes(action)) {
    const share = state.previewShares.find((s) => s.id === el.dataset.share && s.agent === agent.id && s.owner === state.viewer && s.active && s.expiresAt > Date.now());
    if (!share || agent.status === "starting" || !appServices(agent).every((t) => t.status === "running")) return true;
    if (action !== "confirm-pinned-preview") {
      openDialog(share.mode === "pinned" ? "Update tester version" : "Keep this version for testers", `<p>Publish revision ${sharingPreviewProduct(agent)?.revision ?? 1} to this app link. Testers keep seeing it while you continue editing or stop your workspace.</p><p>${share.mode === "pinned" ? "Updating replaces the previous tester version and resets its demo data to a copy of your current app data." : "Tester data starts as a separate copy of your current app data."} Your workspace data stays unchanged.</p><div class="notice">Estimated separate hosting: $0.02/hour until revoked or expired. Local simulation, no hosting or billing connected.</div>`, `<button class="button" data-action="share-preview">Cancel</button><button class="button primary" data-action="confirm-pinned-preview" data-share="${share.id}">Publish tester version</button>`);
      return true;
    }
    share.mode = "pinned";
    share.snapshot = pinnedAppSnapshot(agent);
    save();
    shareAppDialog(agent);
    notify("Tester version published. Later edits stay in your workspace.");
    return true;
  }
  if (!["feedback-task", "feedback-agent"].includes(action)) return false;
  const report = (state.previewReports || []).find((r) => r.id === el.dataset.report && r.agent === agent.id && r.owner === state.viewer && r.project === agent.project);
  if (!report) return true;
  if (action === "feedback-agent") sendPreviewFeedback(agent, report);
  else if (!report.task) {
    const project = projects().find((p) => p.id === agent.project);
    report.task = nextTaskId(project);
    state.tasks.push({ id: report.task, project: agent.project, title: report.body.slice(0, 100), description: `Preview feedback, revision ${report.revision}.\n${report.target || "Whole screen"}\n\n${report.body}${report.screenshot ? `\nScreenshot: ${report.screenshot.name}` : ""}`, repos: [frontendTerm(agent).repo], status: "todo", assignee: state.viewer, priority: "normal", ...(report.screenshot ? { attachments: [clone(report.screenshot)] } : {}) });
    save();
  }
  shareAppDialog(agent);
  notify(action === "feedback-task" ? "Feedback added to the shared board." : "Feedback sent to your agent.");
  return true;
}
window.addEventListener("message", (message) => {
  if (message.origin !== location.origin || message.data?.type !== "mvp-preview-feedback") return;
  const frame = document.querySelector(".preview-frame");
  if (!frame || frame.contentWindow !== message.source) return;
  state = readState();
  const agent = currentAgent();
  const report = agent && (state.previewReports || []).find((r) => r.id === message.data.id && r.owner === state.viewer && r.agent === agent.id && r.project === agent.project);
  if (!report) return;
  if (message.data.destination === "agent" && report.author === state.viewer) sendPreviewFeedback(agent, report);
  notify(message.data.destination === "agent" ? "Feedback sent to your agent." : "Feedback saved in Share app.");
});
