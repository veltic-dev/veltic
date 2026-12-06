/* Native iPhone concepts for the companion: lock screen, Live Activity, widgets and controls.
   Drawn in HTML from the same demo state. Nothing here runs on iOS or sends a push. */
function cpnDark() {
  const accent = document.documentElement.dataset.accent;
  return `data-theme="dark"${accent ? ` data-accent="${esc(accent)}"` : ""}`;
}
function cpnQuestionAgent() {
  return ownAgents().find((a) => openQuestion(a) >= 0);
}
function cpnLiveAgent() {
  return ownAgents().find((a) => a.status === "running") || ownAgents().find((a) => a.status === "starting");
}
function cpnNotification() {
  const agent = cpnQuestionAgent();
  if (!agent) return `<div class="cpn-notification is-empty"><p>No decisions waiting. Try <strong>Demo scenarios → Needs your answer</strong> from Companion options.</p></div>`;
  const index = openQuestion(agent), question = agent.events[index];
  const hidden = cpPreferences().privatePreview && !ui.cpUnlocked;
  const ready = !cpOffline() && wfReady(agent);
  const head = `<div class="cpn-app"><img src="favicon.svg" alt=""><span>Veltic</span><time>now</time></div>`;
  if (hidden) return `<article class="cpn-notification" aria-label="Notification">${head}<strong>Veltic needs your attention</strong><p>Details stay hidden on the lock screen.</p><button class="cpn-unlock" data-action="cpn-unlock">${cpFaceGlyph(16)}Unlock to answer</button></article>`;
  return `<article class="cpn-notification is-expanded" aria-label="Notification">${head}<strong>${esc(agent.name)} needs your answer</strong><p>${esc(question.text)}</p><div class="cpn-actions" role="group" aria-label="Notification actions">${(question.options || []).map((answer) => `<button data-action="cp-answer" data-source="notification" data-agent="${esc(agent.id)}" data-index="${index}" data-question="${esc(question.text)}" data-answer="${esc(answer)}" ${ready ? "" : "disabled"}>${esc(answer)}</button>`).join("")}</div><form class="cpn-reply" id="cp-reply-form" data-owner="${esc(state.viewer)}" data-agent="${esc(agent.id)}" data-question-index="${index}" data-question-text="${esc(question.text)}"><label class="sr-only" for="cp-reply-text">Reply to ${esc(agent.name)}</label><input id="cp-reply-text" name="message" maxlength="600" autocomplete="off" placeholder="Reply…" ${ready ? "" : "disabled"}><button type="submit" aria-label="Send reply" ${ready ? "" : "disabled"}>${ico("arrowR", 15)}</button></form></article>`;
}
function cpnLiveActivity(agent) {
  if (!agent) return `<div class="cpn-activity is-empty"><p>No agent is working right now.</p></div>`;
  const u = usageOf(agent);
  return `<article class="cpn-activity" aria-label="Live Activity"><div class="cpn-activity-head"><span class="cpn-spark">${ico("sparkles", 15)}</span><span><strong>${esc(agent.name)}</strong><small>${esc(projectFor(agent.project)?.name)} · ${esc(statusLabel[agent.status] || agent.status)}</small></span><span class="cpn-spend">${money(u.total)}</span></div><p>${esc(agent.progress)}</p><span class="cpn-meter ${agent.status === "running" ? "is-live" : ""}" aria-hidden="true"><span></span></span><div class="cpn-activity-foot"><span>${changedFiles(agent).length} changes · limit ${money(u.limit)}</span><span class="cpn-activity-actions"><button data-action="cp-pause" data-agent="${esc(agent.id)}" ${cpOffline() || agent.status !== "running" ? "disabled" : ""}>${ico("pause", 13)}Pause</button><a href="${cpHref({ view: "agents", id: agent.id })}">Open</a></span></div></article>`;
}
function cpnIsland(agent) {
  const working = ownAgents().filter((a) => a.status === "running").length;
  const needs = attentionItems().length;
  const open = Boolean(ui.cpIsland);
  return `<button class="cpn-island ${open ? "is-open" : ""}" data-action="cpn-island" aria-expanded="${open}" aria-label="Dynamic Island: ${working} working, ${needs} need you">${open && agent ? `<span class="cpn-island-wide"><span class="cpn-spark">${ico("sparkles", 13)}</span><span><strong>${esc(agent.name)}</strong><small>${esc(agent.progress)}</small></span><span>${money(usageOf(agent).total)}</span></span>` : `<span class="cpn-spark">${ico("sparkles", 12)}${working}</span><span class="cpn-island-gap"></span><span class="cpn-needs ${needs ? "" : "is-clear"}">${needs}</span>`}</button>`;
}
function cpnAccessories() {
  const needs = attentionItems().length;
  const spend = ownAgents().reduce((sum, a) => sum + usageOf(a).total, 0);
  const limits = ownAgents().reduce((sum, a) => sum + usageOf(a).limit, 0);
  return `<div class="cpn-accessories" aria-label="Lock Screen widgets"><a href="${cpHref({ view: undefined })}"><span>${ico("inbox", 13)}${needs} need you</span><small>Veltic</small></a><a href="${cpHref({ view: "agents" })}"><span>${ico("dollar", 13)}${money(spend)}</span><small>of ${money(limits)} limits</small><i style="--used:${Math.min(100, spend / Math.max(limits, 0.01) * 100)}%"></i></a></div>`;
}
function cpnWidgets() {
  const items = attentionItems();
  const working = ownAgents().filter((a) => a.status === "running");
  const spend = ownAgents().reduce((sum, a) => sum + usageOf(a).total, 0);
  const limits = ownAgents().reduce((sum, a) => sum + usageOf(a).limit, 0);
  return `<div class="cpn-widgets"><a class="cpn-widget small" href="${cpHref({ view: undefined })}"><span class="cpn-widget-label">${ico("inbox", 13)}Needs you</span><strong class="cpn-big">${items.length}</strong><small>${esc(items[0]?.agent?.name || items[0]?.title || "All clear")}</small></a><a class="cpn-widget small" href="${cpHref({ view: "agents" })}"><span class="cpn-widget-label">${ico("dollar", 13)}Spend</span><strong class="cpn-big">${money(spend)}</strong><small>of ${money(limits)} in limits</small></a><a class="cpn-widget medium" href="${cpHref({ view: "agents" })}"><span class="cpn-widget-label">${ico("sparkles", 13)}Working now · ${working.length}</span>${working.slice(0, 3).map((a) => `<span class="cpn-widget-row"><span class="dot running"></span><strong>${esc(a.name)}</strong><small>${esc(a.progress)}</small></span>`).join("") || "<small>Nothing running</small>"}</a></div>`;
}
function cpnControls() {
  const quiet = cpPreferences().quiet;
  return `<div class="cpn-controls"><button class="cpn-control" data-action="cp-pause-all" ${cpOffline() ? "disabled" : ""}><span class="cpn-control-icon">${ico("pause", 18)}</span><span>Pause my agents</span></button><button class="cpn-control ${quiet ? "is-on" : ""}" data-action="cpn-quiet" aria-pressed="${quiet}" ${cpOffline() ? "disabled" : ""}><span class="cpn-control-icon">${ico("bell", 18)}</span><span>Quiet hours</span></button></div>`;
}
function cpnDeviceView() {
  const live = cpnLiveAgent();
  return `${cpLarge("On your iPhone", "What a native Veltic app adds on top of this companion.", { eyebrow: "Native app concept" })}<p class="cpn-label">${ico("info", 13)}Drawn in HTML from your demo state. No push, widget, Live Activity or native binary is running.</p>
    <section class="cpn-section" aria-label="Lock screen"><h2 class="cp-group-title">Lock screen</h2><div class="cpn-lock" ${cpnDark()}>${cpnIsland(live)}<div class="cpn-time"><span>${new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</span><strong>${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</strong></div>${cpnAccessories()}${cpnNotification()}${cpnLiveActivity(live)}</div><p class="cp-help"><strong>Answer from the notification.</strong> Quick answers and replies use the same checks as the app: if the question changed, nothing is sent and the app opens to the latest. iOS ends a Live Activity after 8 hours, so long runs start a fresh one. ${cpPreferences().privatePreview ? "Lock-screen details stay hidden until you unlock, as set in You." : "Details show on the lock screen. Turn on “Hide details” in You to keep them private."}</p></section>
    <section class="cpn-section" aria-label="Home Screen widgets"><h2 class="cp-group-title">Home Screen widgets</h2><div class="cpn-home" ${cpnDark()}>${cpnWidgets()}</div><p class="cp-help">Widgets refresh on a schedule set by iOS, so they show the time they last updated. Tapping one opens the companion there.</p></section>
    <section class="cpn-section" aria-label="Control Center"><h2 class="cp-group-title">Control Center</h2><div class="cpn-center" ${cpnDark()}>${cpnControls()}</div><p class="cp-help">Pausing stops model work only. App processes keep running; stopping compute stays in each workspace.</p></section>
    <section class="cpn-section" aria-label="Siri and Shortcuts"><h2 class="cp-group-title">Siri and Shortcuts</h2><div class="cp-group cpn-phrases">${["What needs me in Veltic?", "What did my agents do overnight?", live && `How is ${live.name} going?`].filter(Boolean).map((q) => `<button class="cp-list-row" data-action="ask" data-q="${esc(q.replace(" in Veltic", ""))}">${ico("chat", 17)}<span class="cp-list-copy"><strong>“${esc(q)}”</strong><small>Try it here with Ask Veltic</small></span>${ico("chevronR", 15)}</button>`).join("")}</div><p class="cp-help">Actions that change work, such as pausing, still ask before they run.</p></section>
    <p class="cp-help cpn-android">${ico("phone", 13)} On Android 16, Live Updates show a run you chose to follow; notification actions, widgets and Quick Settings tiles cover the rest.</p>`;
}
function cpnGetApp() {
  return `<section class="cpn-getapp" aria-label="Get the app"><div class="cpn-getapp-head"><strong>Get the app</strong><span class="cpn-step">Concept · no build yet</span></div><ol><li><span class="cpn-step now">Today</span><p>Add this page to your Home Screen. iOS sends web notifications only to Home Screen apps, and can't put answer buttons on them.</p></li><li><span class="cpn-step">Native app</span><p>Expo (React Native) build, installed through TestFlight internal testing: no App Store review, builds last 90 days.</p></li><li><span class="cpn-step">Android</span><p>Install the APK directly.</p></li></ol></section>`;
}
function cpnAction(el) {
  const action = el.dataset.action;
  if (!action?.startsWith("cpn-")) return false;
  if (action === "cpn-island") { ui.cpIsland = !ui.cpIsland; cpRender(); app.querySelector(".cpn-island")?.focus(); }
  if (action === "cpn-unlock") cpFaceId({ kind: "unlock" }, "Unlock to see what needs you.");
  if (action === "cpn-quiet") {
    if (cpOffline()) return notify("Reconnect to save changes. Nothing was sent."), true;
    if (!cpFresh()) return true;
    const p = cpPreferences();
    p.quiet = !p.quiet;
    cpHaptic(); cpCommit(p.quiet ? `Quiet hours on, ${p.from}–${p.until}. Decisions still wait in Needs you.` : "Quiet hours off.");
  }
  return true;
}
(window.MVP_FEATURES ||= []).unshift({ action: cpnAction });
