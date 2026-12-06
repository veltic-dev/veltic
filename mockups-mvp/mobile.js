/* Native device UI concept. Does not compile or execute Swift or Kotlin. */
function upgradeDemo(saved) {
  if (typeof mdRenameModels === "function") mdRenameModels(saved);
  for (const target of saved.infrastructure?.targets || []) if (target.id === "managed" && target.name === "Veltic managed") target.name = "Veltic Cloud";
  for (const agent of saved.agents.filter((a) => a.mobileTargets?.length))
    for (const t of agent.terminals)
      if (!t.nativeTarget && /^(ios|android)-build$/.test(t.id))
        t.nativeTarget = t.id.split("-")[0];
  const revision = Number(saved.demoRevision) || 0;
  if (revision >= 4) return saved;
  if (revision < 3) upgradeToRevision3(saved, revision);
  /* Revision 4: Pawel's own Claude Code subscription runs the CSV agent. */
  saved.aiConnections ||= {};
  saved.aiConnections.pawel ||= {};
  saved.aiConnections.pawel.claude ||= clone(MVP_SEED.aiConnections.pawel.claude);
  const csv = saved.agents.find((a) => a.id === "csv-import");
  if (csv && !csv.aiAccess) {
    csv.aiAccess = { source: "claude", session: 1 };
    csv.usage = { ...csv.usage, model: 0 };
  }
  saved.demoRevision = 4;
  return saved;
}
function upgradeToRevision3(saved, revision) {
  if (revision < 2) {
    for (const project of MVP_PROJECTS.filter((p) =>
      ["aldera", "bugnest"].includes(p.id),
    ))
      if (!saved.projects.some((p) => p.id === project.id))
        saved.projects.push(clone(project));
    for (const key of ["repositories", "tasks", "agents"])
      for (const item of MVP_SEED[key].filter(
        (x) =>
          ["aldera", "bugnest"].includes(x.project) ||
          (x.project === "kava" && x.id !== "kava-web" && x.id !== "KAV-1"),
      ))
        if (!saved[key].some((x) => x.id === item.id))
          saved[key].push(clone(item));
  }
  /* Revision 3: usage limits, answerable questions and a seeded review. */
  for (const agent of saved.agents) {
    const seed = MVP_SEED.agents.find((a) => a.id === agent.id);
    if (!agent.usage) agent.usage = clone(seed?.usage || { model: 0.3, compute: 0.1, limit: 10 });
    if (
      agent.id === "csv-import" &&
      !agent.events.some((e) => e.kind === "question")
    )
      agent.events = clone(seed.events);
  }
  saved.sharedChanges ||= [];
  for (const share of MVP_SEED.sharedChanges)
    if (
      !saved.sharedChanges.some((s) => s.id === share.id) &&
      saved.tasks.find((t) => t.id === share.task)?.status === "review"
    )
      saved.sharedChanges.push(clone(share));
}
const NATIVE_ARTICLES = [
  {
    id: "one",
    title: "A little room to think",
    source: "Field Notes",
    minutes: 6,
    text: "The best ideas often arrive in the space between things. A quiet walk, an unhurried morning, a few pages saved for later.\n\nThis sample reading screen demonstrates navigation and typography. Its layout is rendered in HTML inside Veltic.",
  },
  {
    id: "two",
    title: "The shape of a good day",
    source: "Everyday",
    minutes: 4,
    text: "Small routines make a day feel like your own. Pick one thing to notice, one thing to finish, and one thing to leave for tomorrow.\n\nThis is sample content for the mobile preview concept.",
  },
  {
    id: "three",
    title: "Build fewer, better things",
    source: "Studio Journal",
    minutes: 8,
    text: "A thoughtful product makes room for the work. Start with one useful interaction, make it clear, then build outward.\n\nThis screen is a design concept, not the output of a native build.",
  },
];
function nativeToolbar(agent) {
  const options = [
    ...agent.mobileTargets,
    ...(frontendTerm(agent) ? ["web"] : []),
  ];
  const target = options.includes(ui.nativeTarget)
    ? ui.nativeTarget
    : options[0];
  const labels = {
    ios: "iOS · SwiftUI",
    android: "Android · Kotlin Compose",
    web: "Web app",
  };
  return `<div class="native-toolbar"><label><span class="sr-only">App target</span><select id="native-target" aria-label="App target">${options.map((t) => `<option value="${t}" ${target === t ? "selected" : ""}>${labels[t]}</option>`).join("")}</select></label><span class="native-mode">${target === "web" ? "Demo preview" : "Interactive concept"}</span>${target === "web" ? "" : `<button class="icon-button" data-native="reset" aria-label="Restart app preview">${ico("refresh", 14)}</button>`}</div>`;
}
function nativePreview(agent) {
  const target = agent.mobileTargets.includes(ui.nativeTarget)
    ? ui.nativeTarget
    : agent.mobileTargets[0];
  ui.nativeTarget = target;
  const article = NATIVE_ARTICLES.find((a) => a.id === ui.nativeArticle);
  const saved = ui.nativeSaved || [];
  const articles =
    ui.nativeTab === "saved"
      ? NATIVE_ARTICLES.filter((a) => saved.includes(a.id))
      : NATIVE_ARTICLES;
  return `${nativeToolbar(agent)}
    <div class="native-stage"><section class="device ${target}" aria-label="${target === "ios" ? "iOS" : "Android"} app concept"><div class="device-status"><span>9:41</span><span class="device-camera"></span><span>▰</span></div><div class="device-app">
      ${
        article
          ? `<button class="device-back" data-native="back">‹ Library</button><div class="device-article"><span>${esc(article.source)} · ${article.minutes} min</span><h2>${esc(article.title)}</h2>${article.text
              .split("\n\n")
              .map((p) => `<p>${esc(p)}</p>`)
              .join(
                "",
              )}<button class="device-save" data-native="save" data-article="${article.id}">${saved.includes(article.id) ? "Saved to your list" : "Save for later"}</button></div>`
          : `<div class="device-intro"><span>Kava</span><h2>${ui.nativeTab === "saved" ? "Saved for later" : "Your library"}</h2><p>A little space for a good read.</p></div><div class="device-articles">${articles.map((a, i) => `<button class="device-article-row" data-native="article" data-article="${a.id}"><span class="book-cover cover-${i}" aria-hidden="true">${["a", "d", "b"][i]}</span><span><strong>${esc(a.title)}</strong><small>${esc(a.source)} · ${a.minutes} min</small></span><span>›</span></button>`).join("") || '<p class="device-empty">Open an article and save it for later.</p>'}</div>`
      }
    </div><nav class="device-nav" aria-label="Sample app navigation"><button data-native="library" aria-pressed="${ui.nativeTab !== "saved"}">${ico("book", 16)}Library</button><button data-native="saved" aria-pressed="${ui.nativeTab === "saved"}">${ico("bookmark", 16)}Saved${saved.length ? " · " + saved.length : ""}</button></nav><div class="device-home"></div></section></div>
    <div class="native-disclaimer">${ico("info", 13)}<span>UI concept only. Swift / Kotlin execution and device streaming are not connected.</span></div>`;
}
document.addEventListener("change", (e) => {
  if (e.target.id === "native-target") {
    ui.nativeTarget = e.target.value;
    ui.nativeArticle = null;
    document.getElementById("inspection-body").innerHTML =
      inspection(currentAgent());
    document.getElementById("native-target").focus();
  }
});
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-native]");
  if (!el || !currentAgent()?.mobileTargets) return;
  const action = el.dataset.native;
  const previousArticle = ui.nativeArticle;
  if (action === "article") ui.nativeArticle = el.dataset.article;
  if (action === "back") ui.nativeArticle = null;
  if (action === "library" || action === "saved") {
    ui.nativeTab = action;
    ui.nativeArticle = null;
  }
  if (action === "save") {
    ui.nativeSaved ||= [];
    if (!ui.nativeSaved.includes(el.dataset.article))
      ui.nativeSaved.push(el.dataset.article);
  }
  if (action === "reset") {
    ui.nativeArticle = null;
    ui.nativeTab = "library";
    ui.nativeSaved = [];
  }
  document.getElementById("inspection-body").innerHTML =
    inspection(currentAgent());
  const focus =
    action === "article"
      ? document.querySelector(".device-article h2")
      : action === "back"
        ? document.querySelector(
            `[data-native="article"][data-article="${previousArticle}"]`,
          )
        : document.querySelector(`[data-native="${action}"]`);
  if (focus) {
    if (focus.tagName === "H2") focus.tabIndex = -1;
    focus.focus({ preventScroll: true });
  }
});
