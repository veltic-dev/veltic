/* New project: one prompt-first screen with presets, then a guided first run that lands in
   a working agent workspace. Scripted by default; with the local AI server running, Jev
   suggests the preset and icon, and DeepSeek names the project, drafts tasks and (for
   Explore) the first mockup. Nothing here provisions real compute or Git. */
const NP_PRESETS = {
  explore: {
    name: "Explore",
    icon: "compass",
    blurb: "Mockups and notes. No database.",
    detail: "A repository with mockups/, dated notes/ and DECISIONS.md. Static HTML only, so there’s nothing to deploy. Convert it into a full app when the idea settles.",
    agent: "First mockups",
    stack: "HTML · Notes",
    placeholder: "Sketch the screens for an idea you’re still shaping…",
    starters: ["Mockups for a habit tracker with streaks and reminders", "A pricing page and onboarding for a note-taking app", "An admin dashboard for a small online shop"],
  },
  fullstack: {
    name: "Full-stack app",
    icon: "layers",
    blurb: "React, Node API and Postgres.",
    detail: "The supported React and Vite frontend, Node API and Postgres template, with health checks, typecheck, lint and tests. A private database and its URL are created for you.",
    agent: "First version",
    stack: "React · Fastify · Postgres",
    recommended: true,
    placeholder: "Describe the app you want running first…",
    starters: ["A booking page for a yoga studio with a weekly schedule", "An internal tool to sort customer feedback by theme", "A reading list with tags and a weekly digest email"],
  },
  repo: {
    name: "Bring a repository",
    icon: "git",
    blurb: "Import from GitHub.",
    detail: "Copies the default branch into Veltic-hosted Git. The agent proposes setup, verifies the app boots and commits the setup as a reviewed change. GitHub sync stays optional.",
    agent: "Get it running",
    stack: "React · Fastify · Postgres",
    placeholder: "What should the agent do first? Optional.",
    starters: ["Get it running and fix the failing build", "Add Stripe checkout to the existing app", "Upgrade dependencies and keep the tests green"],
  },
  custom: {
    name: "Custom",
    icon: "sliders",
    blurb: "An empty repository, your rules.",
    detail: "An empty repository with your brief in AGENTS.md. Tell the agent what to do; save the commands that work as setup when you find them.",
    agent: "First steps",
    stack: "Other",
    placeholder: "Describe the project, or leave it for the agent’s first message…",
    starters: ["A Python command-line tool with tests", "A browser extension that saves highlights", "A small static site for a local bakery"],
  },
};
const NP_ORDER = ["explore", "fullstack", "repo", "custom"];
const NP_STOP = new Set("a an the and or for with to of in on my our your their app application tool page site website project build make create simple small new that which where who can let lets i we want need like just it is are be".split(" "));
const NP_ICON_WORDS = [
  [/yoga|wellness|meditat|calm/, "🧘"], [/shop|store|checkout|commerce|cart|stripe/, "🛒"], [/read|book|article|library|note/, "📚"],
  [/analytic|dashboard|metric|report|chart/, "📊"], [/travel|trip|flight/, "✈️"],
  [/food|recipe|restaurant|bakery|cook/, "🍳"], [/music|audio|podcast/, "🎧"], [/chat|message|feedback|support/, "💬"],
  [/game|play/, "🎮"], [/health|clinic|doctor|patient/, "🩺"], [/learn|course|school|student/, "🎓"], [/habit|streak|garden|grow/, "🌱"],
  [/calendar|schedule|booking|event/, "📅"], [/secur|auth|password/, "🔒"], [/ship|deliver|inventory|warehouse/, "📦"],
  [/home|house|rent/, "🏠"], [/space|satellite|orbit/, "🛰️"], [/test|experiment|lab/, "🧪"], [/idea|explore/, "💡"],
  [/design|mockup|sketch|brand/, "🎨"],
];
let npAnalysis = null;

function npState() {
  return (ui.np ||= { preset: "fullstack", touched: {}, identity: { icon: "", color: npNextColor(), image: "" }, suggested: {} });
}
function npNextColor() {
  const used = new Set(state.projects.map((p) => p.color));
  return Object.keys(ID_COLORS).find((c) => !used.has(c)) || Object.keys(ID_COLORS)[state.projects.length % 8];
}
function npGithub(text) {
  const match = String(text || "").match(/(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[/?#\s]|$)/i) || String(text || "").trim().match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  return match ? `${match[1]}/${match[2]}` : "";
}
function npTitle(words) {
  return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
}
/* Scripted guesses apply instantly as you type; live AI refines them a moment later. */
function npGuessName(prompt, remote) {
  if (remote) return npTitle(remote.split("/")[1].split(/[-_.]+/).filter(Boolean)).slice(0, 40);
  const text = prompt.replace(/https?:\/\/\S+/g, "").trim();
  const named = text.match(/\b(?:called|named)\s+["“]?([A-Z][\w-]*(?:\s+[A-Z][\w-]*)?)/);
  if (named) return named[1];
  const forWhom = text.match(/\bfor (?:a |an |the |my |our )?([a-z][\w-]*(?: [a-z][\w-]*)?)/i);
  const source = forWhom && !NP_STOP.has(forWhom[1].split(" ")[0].toLowerCase()) ? forWhom[1] : text;
  const words = source.toLowerCase().split(/[^a-z0-9-]+/).filter((w) => w.length > 2 && !NP_STOP.has(w)).slice(0, 2);
  return words.length ? npTitle(words).slice(0, 40) : "";
}
function npGuessPreset(prompt) {
  if (npGithub(prompt)) return "repo";
  if (/\b(mock ?ups?|wireframes?|sketch|prototype|explore|theory|concept|idea|screens?|figma)\b/i.test(prompt)) return "explore";
  if (/\b(cli|command[- ]line|script|library|extension|python|rust|go|static site)\b/i.test(prompt)) return "custom";
  return "fullstack";
}
function npGuessIcon(prompt) {
  const lower = prompt.toLowerCase();
  return NP_ICON_WORDS.find(([pattern]) => pattern.test(lower))?.[1] || "";
}
function npFeatures(prompt) {
  const text = prompt.replace(/https?:\/\/\S+/g, "").replace(/[.!?]+$/, "");
  const parts = text.split(/,|;|\band\b|\bwith\b|\bplus\b|\bthat\b|\bwhere\b/i).map((p) => p.trim().replace(/^(an?|the|some|build|make|create|mockups? for|mock ?up|design|sketch)\s+/i, "").replace(/^(an?|the)\s+/i, ""));
  return [...new Set(parts.filter((p) => p.split(/\s+/).length >= 1 && p.length >= 4 && p.length <= 60))].slice(0, 3);
}
function npShortDescription(prompt) {
  const first = prompt.replace(/https?:\/\/\S+/g, "").split(/(?<=[.!?])\s/)[0].trim();
  const text = first.length > 90 ? first.slice(0, 87).replace(/\s+\S*$/, "") + "…" : first;
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}
function npSlug(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "project";
}
function npUniqueId(base, taken) {
  let id = base;
  for (let n = 2; taken(id); n++) id = `${base}-${n}`;
  return id;
}

/* Summary choices: where it runs, the first agent's model, the limit. Members, secrets and
   repositories are not asked here. */
function npSourceName(id) {
  return typeof prSpec === "function" ? prSpec(id).name : "Veltic AI";
}
function npDefaults() {
  const np = npState();
  const target = np.target || (typeof ifDefault === "function" ? ifDefault(null) : "managed");
  const limit = np.limit || (typeof stDefaults === "function" ? stDefaults(null).limit : 10);
  if (np.choice) return { ...np.choice, target, limit };
  if (typeof prDefaultChoice !== "function") return { source: "veltic", model: "", target, limit };
  /* A connected subscription beats metered AI unless the developer chose a default. */
  const plan = state.aiDefaults?.[state.viewer] ? "" : prSourceIds("tool").filter(prHosted).find((id) => prConnection(id).status === "connected" && PR_SOURCES[id].models.some((m) => mdAllowed(id, m)));
  const choice = plan ? { source: plan, model: prModelFor(plan, stDefaults(null).model) } : prDefaultChoice(null);
  return { ...choice, target, limit };
}
function npTargetName(id) {
  return (typeof ifTarget === "function" && ifTarget(id)?.name) || "Veltic Cloud";
}
function npSummaryMarkup() {
  const { source, model, target, limit } = npDefaults();
  const connected = source === "veltic" || typeof prConnection !== "function" || prConnection(source).status === "connected";
  const choice = source ? `${model} · ${npSourceName(source)}` : "Choose a model";
  return `<span>${ico("cpu", 13)}${esc(npTargetName(target))}</span><span>${ico("sparkles", 13)}${esc(choice)}${source && !connected ? ' <em class="np-warn">not connected</em>' : ""}</span><span>${ico("dollar", 13)}${money(limit)} limit</span><span>${ico("lock", 13)}Private</span>`;
}
function npAdvancedMarkup() {
  const { source, model, target, limit } = npDefaults();
  const targets = typeof ifTargets === "function" ? ifTargets() : [{ id: "managed", name: "Veltic Cloud", status: "online" }];
  const picker = typeof mpField === "function" ? `<div class="np-advanced-model">${mpField({ source, model, label: "Model for the first agent" })}</div>` : `<input type="hidden" name="aiSource" value="veltic"><input type="hidden" name="model" value="${esc(model)}">`;
  return `${picker}<div class="np-advanced-grid">${field("Runs on", `<select name="target" id="np-target">${targets.map((t) => `<option value="${esc(t.id)}" ${t.id === target ? "selected" : ""} ${t.status === "online" ? "" : "disabled"}>${esc(t.name)}${t.status === "online" ? "" : " · offline"}</option>`).join("")}</select>`)}${field("Spending limit", `<select name="limit" id="np-limit">${LIMIT_OPTIONS.map((v) => `<option value="${v}" ${v === Number(limit) ? "selected" : ""}>${money(v)}</option>`).join("")}</select>`)}</div><p class="meta np-advanced-note" id="np-advanced-note">${esc(npAdvancedNote(source, target))}</p>`;
}
function npAdvancedNote(source, target) {
  if (!source) return "Choose a model for the first agent. Nothing switches to paid AI on its own.";
  const name = npSourceName(source);
  const connected = typeof prConnection !== "function" || source === "veltic" || prConnection(source).status === "connected";
  if (typeof prHosted === "function" && !prHosted(source) && (typeof ifTarget !== "function" || ifTarget(target)?.kind === "managed"))
    return `${name} runs on compute you control. The workspace still starts here; the agent waits until you choose one of your machines or another model.`;
  if (!connected) return `${name} isn’t connected. The workspace still starts; the agent waits until you connect it. Nothing switches to paid AI.`;
  if (source === "veltic") return "Veltic AI counts toward the spending limit. Workspace compute is metered separately.";
  return "Your provider bills model use. The limit covers Veltic compute for this workspace.";
}

function npPresetCard(id) {
  const p = NP_PRESETS[id];
  const np = npState();
  const tag = np.suggested.preset === id && (np.suggested.presetLive || !p.recommended)
    ? `<span class="np-tag suggested">${ico("sparkles", 11)}Suggested</span>`
    : p.recommended
      ? '<span class="np-tag">Recommended</span>'
      : "";
  return `<label class="np-preset ${id === np.preset ? "selected" : ""}" data-flip="np-${id}"><input type="radio" name="preset" value="${id}" ${id === np.preset ? "checked" : ""}><span class="np-preset-icon ${id}" aria-hidden="true">${ico(p.icon, 16)}</span><span class="np-preset-copy"><strong>${esc(p.name)}</strong><small>${esc(p.blurb)}</small></span>${tag}</label>`;
}
function npStarters(preset) {
  return NP_PRESETS[preset].starters.map((s) => `<button type="button" class="np-starter" data-action="np-starter" data-starter="${esc(s)}">${esc(s)}</button>`).join("");
}
function npBody() {
  const np = npState();
  const p = NP_PRESETS[np.preset];
  return `<form id="np-form" class="np" novalidate>
    <div class="np-hero">
      <label class="np-question" for="np-prompt">What do you want to build?</label>
      <div class="np-prompt-box">
        <textarea id="np-prompt" name="prompt" rows="3" maxlength="1500" placeholder="${esc(p.placeholder)}" autofocus aria-describedby="np-analysis"></textarea>
        <div class="np-prompt-foot"><span class="np-analysis" id="np-analysis" aria-live="polite"></span><span class="np-submit-hint" aria-hidden="true"><kbd>${typeof CMDK_MAC !== "undefined" && CMDK_MAC ? "⌘" : "Ctrl"}</kbd><kbd>Enter</kbd> to create</span></div>
      </div>
      <div class="np-starters" id="np-starters" aria-label="Starter ideas">${npStarters(np.preset)}</div>
    </div>
    <fieldset class="np-presets"><legend class="np-legend">Start as</legend><div class="np-preset-grid" id="np-presets">${NP_ORDER.map(npPresetCard).join("")}</div><p class="np-preset-detail" id="np-detail">${esc(p.detail)}</p></fieldset>
    <div class="np-repo" id="np-repo" ${np.preset === "repo" ? "" : "hidden"}>${field("GitHub repository", '<input name="remote" id="np-remote" autocomplete="off" spellcheck="false" placeholder="owner/repository or a github.com link" maxlength="200">')}<p class="meta">Public or connected private repository. Demo only: nothing is fetched from GitHub.</p></div>
    <div class="np-identity">
      <button type="button" class="np-glyph id-trigger" data-action="np-identity" aria-haspopup="dialog" aria-expanded="false" aria-label="Project icon and colour">${npGlyph()}<span class="id-trigger-edit" aria-hidden="true">${ico("edit", 10)}</span></button>
      <label class="field np-name-field"><span class="np-name-head"><span id="np-name-label">Project name</span><span class="np-suggested" id="np-name-hint" hidden>${ico("sparkles", 11)}Suggested</span></span><input name="name" id="np-name" required maxlength="40" autocomplete="off" aria-labelledby="np-name-label" placeholder="Name it, or let Veltic suggest one"></label>
    </div>
    <div class="np-summary"><div class="np-summary-items" id="np-summary">${npSummaryMarkup()}</div><button type="button" class="np-change" data-action="np-change" aria-expanded="false" aria-controls="np-advanced">Change</button></div>
    <div class="np-advanced" id="np-advanced" hidden>${npAdvancedMarkup()}</div>
  </form>`;
}
function npGlyph() {
  const np = npState();
  const name = document.getElementById("np-name")?.value || "";
  const entity = { ...np.identity, name, mark: idMonogram(name || "N") };
  return `<span class="project-glyph large ${idGlyphClass(entity)}" aria-hidden="true">${idGlyphInner(entity)}</span>`;
}
function npRefreshGlyph() {
  const trigger = document.querySelector(".np-glyph .project-glyph");
  if (trigger) trigger.outerHTML = npGlyph();
}
function newProjectDialog() {
  const menu = document.getElementById("project-menu");
  if (menu?.matches(":popover-open")) menu.hidePopover();
  ui.np = null;
  npAnalysis?.abort();
  openDialog(
    "New project",
    npBody(),
    `<span class="np-foot-note">${ico("lock", 12)}Only you, until you invite people</span><button class="button" data-action="close">Cancel</button><button class="button primary" type="submit" form="np-form" id="np-submit">Create project</button>`,
  );
  aiStatus().then((s) => {
    if (s.live && document.getElementById("np-form")) document.getElementById("np-form").dataset.live = "true";
  });
}
function npSetPreset(id, { fromUser = false, animate = true } = {}) {
  const np = npState();
  if (!NP_PRESETS[id]) return;
  if (fromUser) np.touched.preset = true;
  if (np.preset === id && !fromUser) return npRenderPresets(false);
  np.preset = id;
  const form = document.getElementById("np-form");
  if (!form) return;
  npRenderPresets(animate);
  document.getElementById("np-detail").textContent = NP_PRESETS[id].detail;
  document.getElementById("np-starters").innerHTML = npStarters(id);
  document.getElementById("np-prompt").placeholder = NP_PRESETS[id].placeholder;
  document.getElementById("np-repo").hidden = id !== "repo";
}
function npRenderPresets(animate) {
  const rects = animate ? flipRects((k) => k.startsWith("np-")) : null;
  const grid = document.getElementById("np-presets");
  const focused = document.activeElement?.closest?.(".np-preset")?.querySelector("input")?.value;
  grid.innerHTML = NP_ORDER.map(npPresetCard).join("");
  if (focused) grid.querySelector(`input[value="${focused}"]`)?.focus({ preventScroll: true });
  if (rects) playFlip(rects);
}
function npApplySuggestions({ name, preset, icon, color, live }) {
  const np = npState();
  const nameInput = document.getElementById("np-name");
  if (!nameInput) return;
  if (name && !np.touched.name) {
    nameInput.value = name;
    document.getElementById("np-name-hint").hidden = false;
  }
  if (preset && NP_PRESETS[preset]) {
    np.suggested.preset = preset;
    np.suggested.presetLive = live;
    if (!np.touched.preset) npSetPreset(preset);
    else npRenderPresets(false);
  }
  if (!np.touched.identity) {
    if (icon !== undefined) np.identity.icon = icon;
    if (color && ID_COLORS[color]) np.identity.color = color;
  }
  npRefreshGlyph();
}
function npPromptChanged() {
  const input = document.getElementById("np-prompt");
  const prompt = input.value;
  const remote = npGithub(prompt);
  if (remote) {
    const remoteInput = document.getElementById("np-remote");
    if (remoteInput && !remoteInput.value) remoteInput.value = remote;
    if (!npState().touched.preset || npState().preset === "repo") npSetPreset("repo");
  }
  const trimmed = prompt.trim();
  document.getElementById("np-starters").hidden = !!trimmed;
  if (!trimmed) {
    document.getElementById("np-analysis").textContent = "";
    return;
  }
  npApplySuggestions({
    name: npGuessName(trimmed, remote || document.getElementById("np-remote")?.value.trim()),
    preset: remote ? "repo" : npGuessPreset(trimmed),
    icon: npGuessIcon(trimmed),
  });
  clearTimeout(npState().timer);
  if (trimmed.length >= 12) npState().timer = setTimeout(() => npAnalyse(trimmed), 650);
}
/* One cheap Jev call picks the preset and icon; a short DeepSeek call names the project. */
async function npAnalyse(prompt) {
  if (!(await aiStatus()).live) return;
  npAnalysis?.abort();
  const controller = new AbortController();
  npAnalysis = controller;
  const status = document.getElementById("np-analysis");
  if (status) status.innerHTML = `<span class="shimmer">Reading your idea</span>`;
  const iconCriteria = Object.fromEntries(ID_ICONS.map((icon) => [icon, `An icon ${icon} fits the product`]));
  const [decision, naming] = await Promise.all([
    aiDecide(
      prompt,
      {
        preset: {
          type: "choice",
          instructions: "Which way should a new software project start for this request?",
          criteria: {
            explore: "Only exploring an idea: mockups, wireframes, screens, notes or research, no working backend yet",
            fullstack: "A working web app with a frontend, an API and a database",
            repo: "Work on an existing codebase or a GitHub repository",
            custom: "Something that is not a web app: a CLI, library, script, extension or unusual stack",
          },
        },
        icon: { type: "choice", instructions: "Which emoji best represents this product?", criteria: iconCriteria },
      },
      { signal: controller.signal },
    ),
    aiJSON({
      system: "You name software projects. Reply with JSON only: {\"name\": string, \"description\": string}. The name is 1 to 2 words, memorable, no generic words like App or Project, max 24 characters. The description is one plain sentence under 80 characters saying what it is.",
      messages: [{ role: "user", content: prompt }],
      maxTokens: 120,
      temperature: 0.7,
      signal: controller.signal,
    }),
  ]);
  if (controller.signal.aborted || npAnalysis !== controller || !document.getElementById("np-form")) return;
  const np = npState();
  const name = typeof naming?.name === "string" ? naming.name.replace(/["“”]/g, "").trim().slice(0, 40) : "";
  if (typeof naming?.description === "string") np.suggested.description = naming.description.trim().slice(0, 100);
  const preset = decision?.preset?.choice;
  const icon = decision?.icon?.choice;
  npApplySuggestions({
    name: name || undefined,
    preset: preset && (decision.preset.confidence ?? 1) >= 0.3 ? preset : undefined,
    icon: ID_ICONS.includes(icon) ? icon : undefined,
    live: true,
  });
  if (status) status.innerHTML = name || preset ? `${ico("sparkles", 11)}Suggestions from your idea` : "";
}

function npValues(form) {
  const data = new FormData(form);
  const np = npState();
  const value = (key) => String(data.get(key) || "").trim();
  const defaults = npDefaults();
  return {
    preset: NP_PRESETS[np.preset] ? np.preset : "fullstack",
    prompt: value("prompt"),
    name: value("name"),
    remote: npGithub(value("remote")) || npGithub(value("prompt")),
    ...npChoice(value("aiSource"), value("model"), defaults),
    target: value("target") || defaults.target,
    limit: LIMIT_OPTIONS.includes(Number(value("limit"))) ? Number(value("limit")) : defaults.limit,
    identity: { ...np.identity },
  };
}
/* The picker's value when it names a model that source offers, else the defaults. */
function npChoice(source, model, defaults) {
  if (typeof prKnown !== "function") return { source: source || defaults.source, model: model || defaults.model };
  return prKnown(source) && PR_SOURCES[source].models.includes(model) ? { source, model } : { source: defaults.source, model: defaults.model };
}
function npValidate(form, values) {
  const prompt = form.elements.prompt;
  const name = form.elements.name;
  const remote = form.elements.remote;
  prompt.setCustomValidity(values.preset !== "repo" && values.prompt.length < 3 ? "Describe what you want to build, in a sentence or two." : "");
  remote.setCustomValidity(values.preset === "repo" && !values.remote ? "Enter a GitHub repository as owner/repository or a github.com link." : "");
  if (!values.name) {
    const guess = npGuessName(values.prompt, values.remote);
    if (guess) name.value = values.name = guess;
  }
  name.setCustomValidity(values.name ? "" : "Give the project a name.");
  for (const input of [prompt, remote, name]) if (!input.checkValidity()) {
    input.reportValidity();
    input.focus();
    return false;
  }
  const allowed = typeof mdAllowed !== "function" || mdAllowed(values.source, values.model);
  if (!values.source || !allowed) {
    npShowAdvanced(form);
    form.querySelector(".mp-trigger")?.focus();
    notify(values.source ? `${stOrganization().name} doesn’t allow ${values.model}. Choose another model for the first agent.` : "Choose a model for the first agent.");
    return false;
  }
  return true;
}

function npReadme(project, preset, prompt) {
  return `# ${project.name}\n\n${prompt || project.description || "A Veltic project."}\n`;
}
function npAgentsMd(project, preset, prompt) {
  const rules = {
    explore: "- Static HTML and CSS only in mockups/. No database, backend or deploy.\n- Label every screen as a mockup; never imply it works.\n- Cite sources for research in notes/.\n- Record each decision and open question in DECISIONS.md.",
    fullstack: "- React and Vite in src/, the Node API in src/server.ts, Postgres through DATABASE_URL.\n- Keep web, API and database health checks passing.\n- Run typecheck, lint and tests before sharing changes.",
    repo: "- Follow the conventions already in this repository.\n- Propose setup changes as a reviewed change; never edit CI secrets.\n- Keep the existing tests green.",
    custom: "- Ask before choosing a stack or adding dependencies.\n- Save commands that work as setup.",
  };
  return `# ${project.name} · agent instructions\n\n## Brief\n\n${prompt || "No brief yet. Ask the developer what to build first."}\n\n## Rules\n\n${rules[preset]}\n`;
}
function npRepository(project, values) {
  const { preset, prompt, remote } = values;
  const name = preset === "repo" ? remote.split("/")[1] : npSlug(project.name);
  const id = npUniqueId(name, (x) => state.repositories.some((r) => r.id === x));
  const base = { id, project: project.id, name, branch: "main", sha: Math.random().toString(16).slice(2, 9), github: null, sync: "none", ahead: 0 };
  const today = new Date().toISOString().slice(0, 10);
  if (preset === "explore")
    return { ...base, stack: NP_PRESETS.explore.stack, description: "Mockups, notes and decisions", envTemplate: "mockup", files: {
      "README.md": npReadme(project, preset, prompt),
      "AGENTS.md": npAgentsMd(project, preset, prompt),
      "DECISIONS.md": `# Decisions\n\n| Date | Decision | Why |\n| --- | --- | --- |\n| ${today} | Start as mockups | Explore the idea before choosing a stack |\n\n## Open questions\n\n- Who is the first user?\n- What should the first version leave out?\n`,
      [`notes/${today}-brief.md`]: `# Brief\n\n${prompt}\n`,
      "mockups/index.html": "",
    } };
  if (preset === "fullstack")
    return { ...base, stack: NP_PRESETS.fullstack.stack, description: "App, API and database", envTemplate: "starter", files: { ...envStarterFiles(name, "starter"), "README.md": npReadme(project, preset, prompt), "AGENTS.md": npAgentsMd(project, preset, prompt) } };
  if (preset === "repo")
    return { ...base, stack: NP_PRESETS.repo.stack, description: `Imported from ${remote}`, envTemplate: "imported", github: remote, sync: "synced", files: {
      "README.md": `# ${name}\n\nImported from github.com/${remote} (demo). Veltic hosts this copy; sync back to GitHub is optional.\n`,
      "package.json": JSON.stringify({ name, private: true, scripts: { dev: "vite --host 0.0.0.0", api: "tsx watch server/index.ts", test: "vitest" } }, null, 2),
      ".env.example": "DATABASE_URL=\nSESSION_SECRET=\n",
      "src/app.tsx": "export default function App() {\n  return <main><h1>Welcome back</h1></main>;\n}\n",
      "server/index.ts": "import Fastify from 'fastify';\nconst app = Fastify();\napp.get('/health', async () => ({ status: 'ok' }));\nawait app.listen({ port: 4000 });\n",
    } };
  return { ...base, stack: NP_PRESETS.custom.stack, description: "Project repository", files: { "README.md": npReadme(project, preset, prompt), "AGENTS.md": npAgentsMd(project, preset, prompt) } };
}
function npFormData(values, projectId) {
  const data = new FormData();
  data.set("aiSource", values.source);
  data.set("model", values.model);
  data.set("executionTarget", values.target);
  data.set("project", projectId);
  return data;
}
function npCreate(values) {
  const { preset, prompt, source, target, limit, identity } = values;
  const name = values.name.slice(0, 40);
  const project = {
    id: npUniqueId(npSlug(name), (x) => state.projects.some((p) => p.id === x)),
    name,
    description: npState().suggested.description || npShortDescription(prompt) || (preset === "repo" ? `Imported from ${values.remote}` : NP_PRESETS[preset].blurb),
    mark: idMonogram(name),
    icon: identity.image ? "" : identity.icon,
    color: identity.color,
    image: identity.image || "",
    members: [state.viewer],
    stage: preset === "explore" ? "explore" : "build",
    preset,
    brief: prompt,
    createdAt: Date.now(),
  };
  project.key = npUniqueId(project.name.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() || "PRJ", (k) => state.projects.some((p) => taskKey(p) === k));
  state.projects.push(project);
  const repo = npRepository(project, values);
  state.repositories.push(repo);
  if (preset === "fullstack" && typeof envSetProfile === "function") envSetProfile(repo.id, "starter");
  const title = preset === "repo" ? prompt || `Get ${repo.name} running in Veltic` : npShortDescription(prompt) || "First steps";
  const task = { id: nextTaskId(project), project: project.id, title: title.length > 90 ? title.slice(0, 87) + "…" : title, description: prompt, repos: [repo.id], status: "doing", assignee: state.viewer, priority: "normal" };
  state.tasks.push(task);
  const orgModel = typeof stDefaults === "function" ? stDefaults(project.id).model : "";
  const agent = createAgent({
    project: project.id,
    name: NP_PRESETS[preset].agent,
    prompt: prompt || (preset === "repo" ? `Import ${values.remote}, get it running and tell me what you find.` : ""),
    model: values.model || (typeof prModelFor === "function" ? prModelFor(source, orgModel) : orgModel),
    limit,
    repos: [repo.id],
    task,
    data: npFormData(values, project.id),
  });
  if (preset === "explore")
    agent.terminals.push({ id: `web-${repo.id}`, name: "Mockups", repo: repo.id, service: "web", port: 3000, command: "static preview · mockups/", status: "starting", lines: ["Waiting for workspace…"] });
  if (preset === "repo" && typeof envConfiguration === "function")
    Object.assign(envConfiguration(repo.id), { profile: "imported", stage: "configured", enabled: true, secret: false, database: false, buildFixed: false, web: "pnpm dev", api: "pnpm api" });
  if (preset === "repo" && !agent.terminals.some((t) => t.service === "api"))
    agent.terminals.push({ id: `api-${repo.id}`, name: "API", repo: repo.id, service: "api", port: 4000, command: "pnpm api", status: "starting", lines: ["Waiting for workspace…"] });
  agent.progress = "Setting up your project";
  agent.setup = {
    preset,
    t0: Date.now(),
    source,
    target: npTargetName(target),
    repo: repo.id,
    remote: values.remote || "",
    steps: {},
    tasks: npScriptedTasks(project, preset, prompt),
    tasksSource: "scripted",
  };
  state.operations.push({ kind: "start", id: agent.id, due: Date.now() + 2400 });
  save();
  location.href = agentHref(agent);
}

/* The first run. Steps advance on a timeline, wait for real conditions (workspace ready,
   your answer, the live mockup) and write their results into the chat. */
const NP_STEPS = {
  explore: [["repo", "Repository", 700], ["workspace", "Workspace"], ["brief", "Reading your brief", 1500], ["mockup", "First mockup", 1800]],
  fullstack: [["repo", "Repository", 700], ["workspace", "Workspace"], ["database", "Database", 900], ["brief", "Reading your brief", 1400], ["preview", "Preview healthy", 1100]],
  repo: [["import", "Import from GitHub", 900], ["workspace", "Workspace"], ["detect", "Detect setup", 1100], ["secret", "Database connection"], ["preview", "Preview healthy", 1100]],
  custom: [["repo", "Repository", 700], ["workspace", "Workspace"], ["brief", "Reading your brief", 1300]],
};
const npLive = {};
function npStepDetail(agent, id, status) {
  const s = agent.setup;
  const repo = state.repositories.find((r) => r.id === s.repo);
  const source = npSourceName(s.source);
  const details = {
    repo: s.preset === "explore" ? `${repo?.name} · mockups/, notes/ and DECISIONS.md` : s.preset === "fullstack" ? `${repo?.name} · React, Node API and Postgres template` : `${repo?.name} · README and AGENTS.md from your brief`,
    import: `github.com/${s.remote} → Veltic-hosted Git`,
    workspace: `Private workspace on ${s.target}`,
    database: status === "done" ? "Postgres ready · DATABASE_URL stored as a workspace secret" : "Creating a private Postgres database",
    brief: `${source} is reading your brief and AGENTS.md`,
    detect: status === "done" ? "Found pnpm dev for the web app and pnpm api for the API" : "Looking for package scripts and services",
    secret: status === "done" ? (s.databaseChoice === "later" ? "API waits for DATABASE_URL · web app runs" : "Managed Postgres created · DATABASE_URL set") : status === "attention" ? "DATABASE_URL is missing. The API needs Postgres." : "Checking configuration",
    mockup: status === "done" ? "mockups/index.html · static preview" : npLive[agent.id]?.bytes ? `Drafting mockups/index.html · ${(npLive[agent.id].bytes / 1024).toFixed(1)} KB` : "Drafting mockups/index.html",
    preview: status === "done" ? (s.preset === "repo" && s.databaseChoice === "later" ? "Web :3000 responds · API waiting for its database" : "Web :3000 and API :4000 respond") : "Waiting for the app to respond",
  };
  return details[id] || "";
}
function npStepStatus(agent, id) {
  return agent.setup.steps[id]?.done ? "done" : agent.setup.steps[id]?.started ? (npStepBlocked(agent, id) || "active") : "pending";
}
function npStepBlocked(agent, id) {
  if (id === "secret" && !agent.setup.databaseChoice) return "attention";
  if (id === "brief" && agent.status === "paused" && agent.pauseReason !== "user") return "attention";
  return "";
}
function npStepComplete(agent, id, duration, elapsed) {
  const s = agent.setup;
  if (id === "workspace") return agent.status !== "starting" && !agent.aiStartPending;
  if (id === "secret") {
    const answered = agent.events.find((e) => e.setupStep === "secret" && e.answered);
    if (answered && !s.databaseChoice) s.databaseChoice = /later|own|myself|skip/i.test(answered.answer || "") ? "later" : "managed";
    return !!s.databaseChoice;
  }
  if (id === "brief" && !["running", "waiting"].includes(agent.status)) return false;
  if (id === "mockup") {
    if (s.mockupReady) return true;
    const live = npLive[agent.id];
    if (live && live.state !== "failed" && elapsed < 90_000) return false;
    if (elapsed < duration) return false;
    npWriteMockup(agent, npMockupHtml(agent), "scripted");
    return true;
  }
  return elapsed >= duration;
}
function npStepStarted(agent, id) {
  const s = agent.setup;
  const project = projectFor(agent.project);
  const features = npFeatures(project?.brief || "");
  if (id === "brief") {
    const plan = {
      explore: `I’ll turn your brief into a clickable mockup of the main screen${features[0] ? `, starting with ${features[0]}` : ""}, and keep open questions in DECISIONS.md.`,
      fullstack: `The starter is booting with a private database. Next I’ll shape the first screen around ${features[0] || "your brief"}.`,
      custom: "I’ve put your brief into AGENTS.md so every session starts from it.",
    }[s.preset];
    if (plan) event(agent, plan);
    if (s.preset === "explore") npStartLiveMockup(agent);
  }
  if (id === "secret") {
    agent.events.push({ kind: "question", text: `${state.repositories.find((r) => r.id === s.repo)?.name} needs a Postgres database and DATABASE_URL isn’t set. Should I create a managed Postgres for this workspace, or will you add your own connection string later?`, options: ["Create a managed Postgres", "I’ll add my own later"], time: "Now", setupStep: "secret" });
    agent.status = "waiting";
    const term = agent.terminals.find((t) => t.id === "agent");
    if (term) term.status = "waiting";
  }
}
function npStepDone(agent, id) {
  const s = agent.setup;
  if (id === "database" && typeof envConfiguration === "function") Object.assign(envConfiguration(s.repo), { stage: "ready", database: true });
  if (id === "detect") event(agent, "Setup detected: pnpm dev serves the web app on :3000 and pnpm api serves the API on :4000.", "system");
  if (id === "secret") {
    const later = s.databaseChoice === "later";
    const config = typeof envConfiguration === "function" ? envConfiguration(s.repo) : null;
    if (config) Object.assign(config, { secret: true, database: !later, buildFixed: true, stage: later ? "configured" : "ready" });
    const api = agent.terminals.find((t) => t.service === "api");
    if (api && later) {
      api.status = "failed";
      api.lines.push("Error: DATABASE_URL is not set. Add it in Workspace → Environment.");
    }
    if (!later) agent.appData ||= { records: [], filters: {} };
    event(agent, later ? "The API waits for DATABASE_URL; the web app runs without it." : "Managed Postgres created for this workspace. DATABASE_URL is stored as a workspace secret, never in the repository.", "system");
  }
  if (id === "preview" && s.preset === "repo") {
    const files = agent.files[s.repo];
    if (files) {
      const manifest = JSON.parse(files["package.json"] || "{}");
      manifest.scripts = { ...manifest.scripts, build: "vite build" };
      files["package.json"] = JSON.stringify(manifest, null, 2);
      files["AGENTS.md"] = `# ${state.repositories.find((r) => r.id === s.repo)?.name} · agent instructions\n\n## Setup\n\n- Web: pnpm dev (port 3000)\n- API: pnpm api (port 4000), needs DATABASE_URL\n- Build: pnpm build\n`;
    }
  }
}
function npFinish(agent) {
  const s = agent.setup;
  const project = projectFor(agent.project);
  const features = npFeatures(project?.brief || "");
  const seconds = Math.max(1, Math.round((Date.now() - s.t0) / 1000));
  const message = {
    explore: `Your first mockup is in Preview${features.length ? `. It sketches ${npList(features)}` : ""}. It’s static HTML, labelled as a mockup. Tell me what to change, or pick next steps below.`,
    fullstack: `${project?.name} is running: web on :3000, the API on :4000 and a private Postgres. Pick tasks below for the board, or tell me where to start.`,
    repo: `${state.repositories.find((r) => r.id === s.repo)?.name} runs in Preview. I added the missing build script and wrote the setup into AGENTS.md; both stay in your workspace until you share them for review.`,
    custom: "The repository is ready. Tell me what to build first, or start from one of the tasks below.",
  }[s.preset];
  event(agent, message);
  agent.events.push({ kind: "suggestions", tasks: s.tasks, selected: s.tasks.map((_, i) => i), time: "Now" });
  agent.events.push({ kind: "next", time: "Now" });
  s.done = true;
  s.seconds = seconds;
  agent.progress = "Ready for your next instruction";
  meterSpend(agent, 0.06);
  if (agent.id === currentAgent()?.id) notify(`${project?.name} is ready. Set up in ${seconds}s.`, { tone: "done" });
}
function npList(items) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
function npAdvance(agent) {
  const s = agent.setup;
  if (!s || s.done || agent.owner !== state.viewer) return false;
  const now = Date.now();
  let changed = false;
  for (const [id, , duration = 0] of NP_STEPS[s.preset]) {
    const step = (s.steps[id] ||= {});
    if (step.done) continue;
    if (!step.started) {
      step.started = now;
      npStepStarted(agent, id);
      changed = true;
    }
    if (!npStepComplete(agent, id, duration, now - step.started)) break;
    step.done = now;
    npStepDone(agent, id);
    changed = true;
    break;
  }
  const current = NP_STEPS[s.preset].find(([id]) => !s.steps[id]?.done);
  if (current) {
    const progress = `Setting up · ${current[1]}`;
    if (agent.progress !== progress && ["running", "starting", "waiting"].includes(agent.status) && !npStepBlocked(agent, current[0])) {
      agent.progress = progress;
      changed = true;
    }
  } else if (!s.done) {
    npFinish(agent);
    changed = true;
  }
  return changed;
}
function npTick() {
  let changed = false;
  for (const agent of ownAgents()) if (agent.setup && !agent.setup.done) changed = npAdvance(agent) || changed;
  const agent = currentAgent();
  if (changed) {
    save();
    const steps = document.getElementById("setup-steps");
    if (agent?.setup && steps && !agent.setup.done && ui.inspection === "preview") steps.outerHTML = npStepsMarkup(agent);
    else rerender();
    const feed = document.getElementById("activity-feed");
    if (feed && agent) {
      const count = agent.events.length;
      if (feed.dataset.count !== String(count)) {
        feed.dataset.count = count;
        feed.innerHTML = conversation(agent);
        feed.scrollTo(0, feed.scrollHeight);
      }
    }
    const status = document.querySelector(".conversation-status span:last-child");
    if (status && agent) status.textContent = agent.progress;
  } else if (agent?.setup && !agent.setup.done) {
    const timer = document.getElementById("setup-timer");
    if (timer) timer.textContent = npElapsed(agent);
    const live = document.querySelector('[data-setup-step="mockup"] small');
    if (live && npLive[agent.id]?.bytes) live.textContent = npStepDetail(agent, "mockup", "active");
  }
}
function npElapsed(agent) {
  const seconds = Math.floor((Date.now() - agent.setup.t0) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
function npStepsMarkup(agent) {
  const s = agent.setup;
  return `<ol class="setup-steps" id="setup-steps" aria-label="Project setup">${NP_STEPS[s.preset]
    .map(([id, label]) => {
      const status = npStepStatus(agent, id);
      const step = s.steps[id] || {};
      const took = step.done && step.started ? `${((step.done - step.started) / 1000).toFixed(1)}s` : "";
      const mark = status === "done" ? ico("check", 12) : status === "attention" ? ico("alert", 12) : status === "active" ? '<span class="boot-spinner" aria-hidden="true"></span>' : "";
      const fix =
        status === "attention" && id === "secret"
          ? `<div class="setup-fix"><button type="button" class="button small" data-action="np-secret" data-choice="managed" data-id="${agent.id}">${ico("database", 12)}Create a managed Postgres</button><button type="button" class="button small ghost" data-action="np-secret" data-choice="later" data-id="${agent.id}">I’ll add it later</button></div>`
          : status === "attention" && id === "brief"
            ? `<div class="setup-fix"><button type="button" class="button small" data-action="pr-open" data-id="${agent.id}">${ico("key", 12)}Fix AI access</button><span class="meta">${esc(npSourceName(s.source))} isn’t connected. Nothing switches to paid AI.</span></div>`
            : "";
      const fresh = status === "done" && step.done && Date.now() - step.done < 400 ? " fresh" : "";
      return `<li class="${status}${fresh}" data-setup-step="${id}"><span class="setup-mark">${mark}</span><div><strong>${esc(label)}</strong><small>${esc(npStepDetail(agent, id, status))}</small>${fix}</div><time>${took}</time></li>`;
    })
    .join("")}</ol>`;
}
function setupPanel(agent) {
  const s = agent.setup;
  if (!s || s.done || agent.owner !== state.viewer) return "";
  const project = projectFor(agent.project);
  return `<div class="setup-panel"><div class="setup-head">${glyph(project, "large")}<div><h2>Setting up ${esc(project.name)}</h2><p>${esc(NP_PRESETS[s.preset].name)} · ${esc(s.target)} · ${esc(npSourceName(s.source))}</p></div><span class="setup-timer" id="setup-timer" aria-label="Elapsed time">${npElapsed(agent)}</span></div>${npStepsMarkup(agent)}<div class="setup-skeleton" aria-hidden="true"><span class="setup-skeleton-bar"><i></i><i></i><i></i></span><span class="setup-skeleton-body"><b></b><b></b><b></b><b></b></span></div><p class="setup-foot">${s.preset === "custom" ? "No app to preview yet. Message the agent while it finishes setting up." : "Your preview appears here as soon as it responds. You can message the agent meanwhile."}</p></div>`;
}

/* Drafts: scripted tasks at creation, replaced by live ones when the AI server answers. */
function npScriptedTasks(project, preset, prompt) {
  const [first, second] = npFeatures(prompt);
  const lists = {
    explore: [[`Mock up ${first || "the main screen"}`, "Static HTML in mockups/, labelled as a mockup"], [second ? `Sketch ${second}` : "Sketch the empty and error states", "Show what a first-time user sees"], ["Compare two layouts for the home screen", "Keep both in mockups/ and note the trade-offs"], ["Write the open questions into DECISIONS.md", "Who it’s for, what’s out of scope"]],
    fullstack: [[`Build ${first || "the first screen"}`, "End to end: page, API route and table"], ["Add sign-in", "Email link or GitHub, sessions in Postgres"], [second ? `Add ${second}` : "Add seed data for the demo", "Realistic sample records in the database"], ["Add a smoke test for the main flow", "Runs in the workspace checks"]],
    repo: [["Fix the failing checks", "Get lint, typecheck and tests green in Veltic"], ["Document setup in AGENTS.md", "Commands, ports and required secrets"], ["Add an API health check", "So the preview can tell when the API is down"], ["Review outdated dependencies", "List the risky upgrades before changing anything"]],
    custom: [["Describe the first milestone", "What working looks like for version one"], ["Add a README with how to run it", "Commands a teammate can copy"], ["Set up tests", "One passing test to build on"], ["Save the working commands as setup", "So new workspaces start ready"]],
  };
  return lists[preset].map(([title, detail]) => ({ title: title.length > 70 ? title.slice(0, 67) + "…" : title[0].toUpperCase() + title.slice(1), detail }));
}
async function npLiveTasks(agent) {
  const s = agent.setup;
  if (npLive[`${agent.id}:tasks`] || s.tasksSource === "live") return;
  npLive[`${agent.id}:tasks`] = true;
  const project = projectFor(agent.project);
  const result = await aiJSON({
    system: `You plan the first tasks of a new software project in Veltic. Reply with JSON only: {"tasks": [{"title": string, "detail": string}]}. Give exactly 4 tasks, most useful first. Titles are imperative, under 60 characters, no numbering. Details are under 70 characters. The project starts as: ${NP_PRESETS[s.preset].name}. ${s.preset === "explore" ? "Explore projects are static HTML mockups and notes only: no backend, database or deploy." : ""}`,
    messages: [{ role: "user", content: `Project: ${project?.name}\nBrief: ${project?.brief || "(none)"}` }],
    maxTokens: 500,
    temperature: 0.5,
  });
  const tasks = Array.isArray(result?.tasks) ? result.tasks.filter((t) => typeof t?.title === "string").slice(0, 5).map((t) => ({ title: t.title.slice(0, 70), detail: String(t.detail || "").slice(0, 90) })) : [];
  if (tasks.length < 2) return;
  const fresh = ownAgents().find((a) => a.id === agent.id);
  if (!fresh?.setup) return;
  fresh.setup.tasks = tasks;
  fresh.setup.tasksSource = "live";
  const card = fresh.events.find((e) => e.kind === "suggestions" && !e.added);
  if (card) {
    card.tasks = tasks;
    card.selected = tasks.map((_, i) => i);
  }
  save();
  if (card) rerender();
}
function npWriteMockup(agent, html, source) {
  const files = agent.files[agent.setup.repo];
  if (!files) return;
  files["mockups/index.html"] = html;
  agent.setup.mockupReady = true;
  agent.setup.mockupSource = source;
  if (source === "scripted") for (const [file, page] of npExtraScreens(agent)) files[file] = page;
  else npLiveScreens(agent, html);
}
/* Two more screens from the brief's features, so a project has screens to choose from
   when it moves from Explore to Build. */
function npScreenFeatures(project) {
  const features = npFeatures(project?.brief || "");
  const extra = features.slice(1, 3);
  for (const fallback of ["Your list", "Settings"]) if (extra.length < 2 && !extra.includes(fallback)) extra.push(fallback);
  return extra;
}
function npExtraScreens(agent) {
  const project = projectFor(agent.project);
  const screens = npScreenFeatures(project);
  return screens.map((feature) => [`mockups/${npSlug(feature)}.html`, npScreenHtml(project, feature, screens)]);
}
async function npLiveScreens(agent, indexHtml) {
  const project = projectFor(agent.project);
  const style = indexHtml.match(/<style[\s\S]*?<\/style>/i)?.[0].slice(0, 6000) || "";
  for (const feature of npScreenFeatures(project)) {
    const html = await aiChat({
      system: "You are a senior product designer adding one more screen to an existing HTML mockup. Write one self-contained HTML file for the screen named by the user. Reuse the given <style> block exactly and the same slim top banner saying 'Mockup · not a working app' and the same navigation. No <script>, no external fonts, images or links. Realistic sample content. Under 160 lines. Output only the HTML document, starting with <!doctype html>.",
      messages: [{ role: "user", content: `Product: ${project?.name}\nBrief: ${project?.brief}\nScreen to design: ${feature}\nExisting style:\n${style}` }],
      maxTokens: 6000,
      temperature: 0.5,
    });
    const fresh = ownAgents().find((a) => a.id === agent.id);
    const files = fresh?.files?.[fresh.setup?.repo];
    if (!files) return;
    const file = `mockups/${npSlug(feature)}.html`;
    files[file] = npCleanHtml(html) || npScreenHtml(project, feature, npScreenFeatures(project));
    event(fresh, `Added ${file}, a mockup of ${feature.toLowerCase()}.`);
    save();
    rerender();
  }
}
function npScreenHtml(project, feature, screens) {
  const tint = ID_COLORS[idColor(project?.color)].solid;
  const title = feature.charAt(0).toUpperCase() + feature.slice(1);
  const nav = ["Overview", ...screens.map((s) => s.charAt(0).toUpperCase() + s.slice(1))].map((s) => `<a href="#"${s === title ? ' class="current"' : ""}>${esc(s)}</a>`).join("");
  const rows = [["This week", "4 entries"], ["Last week", "7 entries"], ["Earlier this month", "12 entries"], ["Archived", "3 entries"]].map(([a, b]) => `<li><strong>${a}</strong><span>${b}</span><button type="button">View</button></li>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · ${esc(project?.name || "")} mockup</title><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:#1f2328;background:#fbfaf8}
.banner{background:#1f2328;color:#f4f2ee;font-size:12px;text-align:center;padding:6px 12px;letter-spacing:.02em}
nav{display:flex;align-items:center;gap:22px;padding:18px clamp(20px,5vw,56px);border-bottom:1px solid #ece9e3}.logo{display:flex;align-items:center;gap:10px;font-weight:650;margin-right:8px}.logo i{display:grid;place-items:center;width:28px;height:28px;border-radius:8px;background:${tint};color:#fff;font-style:normal;font-size:14px}
nav a{color:#5c6167;text-decoration:none;font-size:14px}nav a.current{color:#1f2328;font-weight:600;box-shadow:inset 0 -2px ${tint};padding-bottom:4px}
header{padding:clamp(32px,6vw,64px) clamp(20px,5vw,56px) 24px}header p.kicker{color:${tint};font-weight:600;font-size:13px;margin:0 0 8px;text-transform:uppercase;letter-spacing:.08em}h1{font-size:clamp(28px,4vw,40px);line-height:1.1;letter-spacing:-.02em;margin:0 0 10px}header p{color:#5c6167;margin:0;max-width:560px}
main{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:20px;padding:12px clamp(20px,5vw,56px) 56px}@media(max-width:760px){main{grid-template-columns:1fr}}
.panel{background:#fff;border:1px solid #ece9e3;border-radius:14px}.panel h2{font-size:15px;margin:0;padding:16px 20px;border-bottom:1px solid #f0ede8}
ul{list-style:none;margin:0;padding:0}li{display:flex;align-items:center;gap:12px;padding:14px 20px;border-bottom:1px solid #f4f1ec}li:last-child{border:0}li strong{flex:1;font-weight:560}li span{color:#80858b;font-size:13px}li button{font:inherit;font-size:13px;border:1px solid #d9d5ce;background:#fff;border-radius:8px;padding:6px 12px}
.detail{padding:20px}.detail .big{font-size:40px;font-weight:700;letter-spacing:-.02em;color:${tint};margin:4px 0}.detail p{color:#6b7076;margin:0 0 16px}.detail a{display:inline-block;background:${tint};color:#fff;text-decoration:none;padding:10px 16px;border-radius:10px;font-weight:600}
</style></head><body><div class="banner">Mockup · not a working app</div><nav><span class="logo"><i>${esc(project?.icon || idMonogram(project?.name || "?"))}</i>${esc(project?.name || "")}</span>${nav}</nav><header><p class="kicker">Screen</p><h1>${esc(title)}</h1><p>How ${esc(feature.toLowerCase())} works for a first-time visitor. Sample content for review.</p></header><main><section class="panel"><h2>${esc(title)}</h2><ul>${rows}</ul></section><section class="panel detail"><h2>At a glance</h2><div class="detail"><div class="big">12</div><p>Sample figure for this screen. Real numbers come later.</p><a href="#">Primary action</a></div></section></main></body></html>`;
}
async function npStartLiveMockup(agent) {
  if (npLive[agent.id]) return;
  npLive[agent.id] = { state: "probing", bytes: 0 };
  const status = await aiStatus();
  if (!status.chat) {
    delete npLive[agent.id];
    return;
  }
  npLive[agent.id].state = "drafting";
  const project = projectFor(agent.project);
  const html = await aiStream({
    system:
      "You are a senior product designer. Write one self-contained HTML file that mocks up the main screen of the product described. Rules: inline <style> only; no <script>, no external fonts, images or links; use a clean light theme with a modern sans-serif stack, generous spacing and realistic sample content; make it responsive from 360px to 1200px; include a slim banner at the very top that says 'Mockup · not a working app'. Keep it under 200 lines. Output only the HTML document, starting with <!doctype html>.",
    messages: [{ role: "user", content: `Product name: ${project?.name}\nBrief: ${project?.brief}` }],
    maxTokens: 7000,
    temperature: 0.6,
    onDelta: (_, text) => {
      if (npLive[agent.id]) npLive[agent.id].bytes = text.length;
    },
  });
  const clean = npCleanHtml(html);
  const fresh = ownAgents().find((a) => a.id === agent.id);
  if (!fresh?.setup) return;
  if (clean) {
    npWriteMockup(fresh, clean, "live");
    npLive[agent.id].state = "done";
  } else npLive[agent.id].state = "failed";
  save();
}
function npCleanHtml(text) {
  if (!text) return "";
  const html = text.replace(/^```(?:html)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
  if (!/<html|<body|<main|<div/i.test(html) || html.length < 400) return "";
  return html.replace(/<script[\s\S]*?<\/script>/gi, "");
}
function npMockupHtml(agent) {
  const project = projectFor(agent.project) || { name: "Your project", brief: "" };
  const features = npFeatures(project.brief || "");
  const tint = ID_COLORS[idColor(project.color)].solid;
  const cards = (features.length ? features : ["The main workflow", "A clear first screen", "Settings that stay out of the way"])
    .map((f, i) => `<article><span>${["01", "02", "03"][i]}</span><h3>${esc(f[0].toUpperCase() + f.slice(1))}</h3><p>What a first-time visitor sees and does here. Sample copy for review.</p></article>`)
    .join("");
  const rows = ["Morning session", "Weekly review", "New arrivals", "Saved for later"]
    .map((r, i) => `<li><strong>${r}</strong><span>${["Today · 9:00", "Friday", "12 items", "3 items"][i]}</span><button type="button">Open</button></li>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(project.name)} · mockup</title><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:#1f2328;background:#fbfaf8}
.banner{background:#1f2328;color:#f4f2ee;font-size:12px;text-align:center;padding:6px 12px;letter-spacing:.02em}
nav{display:flex;align-items:center;gap:24px;padding:18px clamp(20px,5vw,56px);border-bottom:1px solid #ece9e3}
.logo{display:flex;align-items:center;gap:10px;font-weight:650}.logo i{display:grid;place-items:center;width:28px;height:28px;border-radius:8px;background:${tint};color:#fff;font-style:normal;font-size:14px}
nav a{color:#5c6167;text-decoration:none;font-size:14px}nav .spacer{flex:1}nav .cta{background:#1f2328;color:#fff;padding:8px 14px;border-radius:8px}
header{padding:clamp(40px,8vw,88px) clamp(20px,5vw,56px) 40px;max-width:980px}
header p.kicker{color:${tint};font-weight:600;font-size:13px;margin:0 0 10px;text-transform:uppercase;letter-spacing:.08em}
h1{font-size:clamp(32px,5vw,52px);line-height:1.08;letter-spacing:-.02em;margin:0 0 16px}header p{color:#5c6167;font-size:18px;max-width:620px;margin:0 0 28px}
.actions{display:flex;gap:12px;flex-wrap:wrap}.actions a{padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:600}.primary{background:${tint};color:#fff}.secondary{border:1px solid #d9d5ce;color:#1f2328}
section{padding:24px clamp(20px,5vw,56px) 56px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
article{background:#fff;border:1px solid #ece9e3;border-radius:14px;padding:22px}article span{font-size:12px;color:${tint};font-weight:700}article h3{margin:8px 0 6px;font-size:17px}article p{margin:0;color:#6b7076;font-size:14px}
.panel{background:#fff;border:1px solid #ece9e3;border-radius:14px;max-width:980px}.panel h2{font-size:15px;margin:0;padding:16px 20px;border-bottom:1px solid #f0ede8}
ul{list-style:none;margin:0;padding:0}li{display:flex;align-items:center;gap:12px;padding:14px 20px;border-bottom:1px solid #f4f1ec}li:last-child{border:0}li strong{flex:1;font-weight:560}li span{color:#80858b;font-size:13px}li button{font:inherit;font-size:13px;border:1px solid #d9d5ce;background:#fff;border-radius:8px;padding:6px 12px}
footer{color:#9a9ea3;font-size:12px;padding:0 clamp(20px,5vw,56px) 40px}
</style></head><body><div class="banner">Mockup · not a working app</div><nav><span class="logo"><i>${esc(project.icon || idMonogram(project.name))}</i>${esc(project.name)}</span><a href="#">Overview</a><a href="#">Explore</a><span class="spacer"></span><a class="cta" href="#">Get started</a></nav><header><p class="kicker">First mockup</p><h1>${esc(project.name)}</h1><p>${esc(npShortDescription(project.brief || "") || "A first look at the idea.")}</p><div class="actions"><a class="primary" href="#">Get started</a><a class="secondary" href="#">See how it works</a></div></header><section><div class="grid">${cards}</div></section><section><div class="panel"><h2>Your list</h2><ul>${rows}</ul></div></section><footer>Static HTML in mockups/index.html · sample content only</footer></body></html>`;
}

/* Chat cards: suggested tasks and the non-blocking next steps. */
function npSuggestionsView(agent, e, index) {
  const project = projectFor(agent.project);
  if (e.dismissed) return "";
  if (e.added)
    return `<section class="chat-card chat-suggestions done" aria-label="Tasks added"><p>${ico("checkCircle", 14)}<span>Added ${npList(e.added.map((id) => `<span class="mono">${esc(id)}</span>`))} to the ${esc(project?.name || "")} board.</span><a href="${href("project", { project: agent.project })}">Open board ${ico("arrowR", 12)}</a></p></section>`;
  const selected = new Set(e.selected || []);
  return `<section class="chat-card chat-suggestions" aria-label="Suggested tasks"><header><strong>${ico("sparkles", 13)}Suggested tasks</strong><small>From your brief. Add the ones you want to the shared board.</small></header><ul>${e.tasks
    .map((t, i) => `<li><label class="np-task"><input type="checkbox" data-np-task="${index}:${i}" ${selected.has(i) ? "checked" : ""}><span><strong>${esc(t.title)}</strong>${t.detail ? `<small>${esc(t.detail)}</small>` : ""}</span></label></li>`)
    .join("")}</ul><footer><button type="button" class="button small" data-action="np-add-tasks" data-index="${index}" ${selected.size ? "" : "disabled"}>${ico("plus", 12)}Add ${selected.size} to board</button><button type="button" class="button small ghost" data-action="np-dismiss-tasks" data-index="${index}">Not now</button></footer></section>`;
}
function npNextView(agent) {
  const s = agent.setup || {};
  const repo = state.repositories.find((r) => r.id === (s.repo || agent.repos[0]));
  const web = typeof frontendTerm === "function" && frontendTerm(agent);
  const actions = [
    web ? `<button type="button" data-action="share-preview">${ico("external", 13)}<span>Share the ${s.preset === "explore" ? "mockup" : "app"}</span></button>` : "",
    `<button type="button" data-action="members" data-project="${agent.project}">${ico("users", 13)}<span>Invite someone</span></button>`,
    repo && !repo.github ? `<button type="button" data-action="sync-settings" data-repo="${repo.id}">${ico("git", 13)}<span>Connect GitHub</span></button>` : "",
    repo && s.preset !== "explore" && s.preset !== "custom" ? `<button type="button" data-action="env-setup" data-repo="${repo.id}">${ico("key", 13)}<span>${s.databaseChoice === "later" ? "Add DATABASE_URL" : "Add a secret"}</span></button>` : "",
  ].join("");
  return `<section class="chat-card chat-next" aria-label="Next steps"><header><strong>Next, when you’re ready</strong><small>${s.seconds ? `Set up in ${s.seconds}s · ` : ""}${money(usageOf(agent).total)} spent so far</small></header><div class="chat-next-actions">${actions}</div></section>`;
}
(window.MVP_EVENT_VIEWS ||= {}).suggestions = npSuggestionsView;
window.MVP_EVENT_VIEWS.next = (agent) => npNextView(agent);

function npAction(el) {
  const { action } = el.dataset;
  if (action === "np-starter") {
    const prompt = document.getElementById("np-prompt");
    prompt.value = el.dataset.starter;
    prompt.focus();
    npPromptChanged();
    return true;
  }
  if (action === "np-change") {
    const panel = document.getElementById("np-advanced");
    panel.hidden = !panel.hidden;
    el.setAttribute("aria-expanded", String(!panel.hidden));
    el.textContent = panel.hidden ? "Change" : "Done";
    if (!panel.hidden) panel.querySelector(".mp-trigger, select")?.focus();
    return true;
  }
  if (action === "np-identity") {
    const np = npState();
    const name = document.getElementById("np-name").value;
    idOpenPicker(el, { ...np.identity, name }, (next) => {
      np.identity = { icon: next.icon, color: next.color, image: next.image };
      np.touched.identity = true;
      npRefreshGlyph();
    });
    return true;
  }
  if (action === "np-secret") {
    const agent = ownAgents().find((a) => a.id === el.dataset.id);
    if (!agent?.setup || agent.setup.databaseChoice) return true;
    const index = agent.events.findIndex((e) => e.setupStep === "secret" && !e.answered);
    const answer = el.dataset.choice === "managed" ? "Create a managed Postgres" : "I’ll add my own later";
    if (index >= 0 && typeof answerQuestion === "function") answerQuestion(agent, index, answer);
    agent.setup.databaseChoice = el.dataset.choice;
    save();
    rerender();
    return true;
  }
  if (action === "np-add-tasks" || action === "np-dismiss-tasks") {
    const agent = currentAgent();
    const e = agent?.events[Number(el.dataset.index)];
    const project = projects().find((p) => p.id === agent?.project);
    if (!e || e.kind !== "suggestions" || !project) return true;
    if (action === "np-dismiss-tasks") {
      e.dismissed = true;
      save();
      rerender();
      return true;
    }
    e.added = [];
    for (const i of e.selected || []) {
      const t = e.tasks[i];
      if (!t) continue;
      const task = { id: nextTaskId(project), project: project.id, title: t.title, description: t.detail || "", repos: [...agent.repos], status: "todo", assignee: state.viewer, priority: "normal" };
      state.tasks.push(task);
      e.added.push(task.id);
    }
    save();
    rerender();
    notify(`${e.added.length} ${e.added.length === 1 ? "task" : "tasks"} added to the shared board.`);
    return true;
  }
  return false;
}
function npSubmit(form) {
  if (form.id !== "np-form") return false;
  const values = npValues(form);
  if (!npValidate(form, values)) return true;
  npAnalysis?.abort();
  npCreate(values);
  return true;
}
function npInput(e) {
  const form = e.target.closest?.("#np-form");
  if (!form) return;
  if (e.target.id === "np-prompt") npPromptChanged();
  if (e.target.id === "np-name") {
    npState().touched.name = true;
    document.getElementById("np-name-hint").hidden = true;
    npRefreshGlyph();
  }
  if (e.target.id === "np-remote" && !npState().touched.name) {
    const remote = npGithub(e.target.value);
    if (remote) npApplySuggestions({ name: npGuessName("", remote) });
  }
  e.target.setCustomValidity?.("");
}
function npChange(e) {
  const form = e.target.closest?.("#np-form");
  if (!form) {
    const task = e.target.closest?.("[data-np-task]");
    if (task) {
      const [index, i] = task.dataset.npTask.split(":").map(Number);
      const event = currentAgent()?.events[index];
      if (!event) return;
      const selected = new Set(event.selected || []);
      task.checked ? selected.add(i) : selected.delete(i);
      event.selected = [...selected].sort();
      save();
      const button = task.closest(".chat-suggestions")?.querySelector('[data-action="np-add-tasks"]');
      if (button) {
        button.disabled = !selected.size;
        button.lastChild.textContent = `Add ${selected.size} to board`;
      }
    }
    return;
  }
  if (e.target.name === "preset") npSetPreset(e.target.value, { fromUser: true });
  if (["np-target", "np-limit"].includes(e.target.id)) {
    const np = npState();
    np.target = form.elements.target.value;
    np.limit = Number(form.elements.limit.value);
    npRefreshSummary();
  }
}
function npRefreshSummary() {
  const { source, target } = npDefaults();
  document.getElementById("np-summary").innerHTML = npSummaryMarkup();
  document.getElementById("np-advanced-note").textContent = npAdvancedNote(source, target);
}
function npShowAdvanced(form) {
  const button = form.querySelector('[data-action="np-change"]');
  if (button?.getAttribute("aria-expanded") === "false") button.click();
}
function npKeydown(e) {
  if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || !e.target.closest?.("#np-form")) return;
  e.preventDefault();
  document.getElementById("np-form").requestSubmit();
}
function npDialog(title) {
  dialog.classList.toggle("np-dialog", title === "New project");
}
function npInit() {
  document.addEventListener("input", npInput);
  document.addEventListener("change", npChange);
  document.addEventListener("mp-change", (e) => {
    if (e.target.id !== "np-form") return;
    npState().choice = { source: e.target.elements.aiSource.value, model: e.target.elements.model.value };
    npRefreshSummary();
  });
  document.addEventListener("keydown", npKeydown);
  setInterval(npTick, 250);
  const agent = currentAgent();
  if (agent?.setup && !agent.setup.done) aiStatus().then((s) => s.chat && npLiveTasks(agent));
}
(window.MVP_FEATURES ||= []).push({ init: npInit, action: npAction, submit: npSubmit, dialog: npDialog });
