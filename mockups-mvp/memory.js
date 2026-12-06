/* Memory: layered agent instructions that improve over time.
   Organization → Project → Repository AGENTS.md → Personal (everywhere, then per project) → Agent.
   More specific layers win, except Required organization rules, which always apply. Hard limits
   such as credentials, network access and protected branches are enforced by the workspace,
   never by these words. Suggestions learn only from the owner's own messages and reviews, and
   nothing changes until the owner accepts one. Live AI, when available, checks conflicts and
   notices preferences (Jev) and words rules (DeepSeek); the scripted rules stay as fallback. */
const MEM_BUDGET = 1500;
const MEM_HARNESSES = {
  claude: { name: "Claude Code", compiled: "Written to the workspace’s managed CLAUDE.md. Claude Code reads it with each repository’s AGENTS.md." },
  codex: { name: "Codex", compiled: "Written to ~/.codex/AGENTS.md inside the workspace. Codex reads it before each repository’s AGENTS.md." },
  agents: { name: "Other CLIs", compiled: "Written to a managed AGENTS.md above your repositories. Copilot CLI, Cursor CLI, Grok Build, Antigravity CLI, Vibe CLI and Kiro CLI read it with each repository’s AGENTS.md." },
  api: { name: "API model", compiled: "Sent as the system prompt, in this order, for Veltic AI and your API keys." },
};
const MEM_TOPICS = [
  { npm: /\bnpm\b/, pnpm: /\bpnpm\b/, yarn: /\byarn\b/, bun: /\bbun\b/ },
  { tabs: /\btabs?\b/, spaces: /\bspaces?\b/ },
  { jest: /\bjest\b/, vitest: /\bvitest\b/ },
  { conventional: /conventional commits?|\bfeat:/, plain: /without (a )?prefix|no prefix/ },
  { single: /single quotes?/, double: /double quotes?/ },
];
const MEM_SECRET = /\b(sk-[A-Za-z0-9_-]{16,}|sk_live_[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,})|-----BEGIN [A-Z ]*PRIVATE KEY|\b(password|passwd|secret|token|api[_ -]?key)\s*[:=]\s*\S{6,}/i;
const MEM_HIDDEN = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
const MEM_PREFERENCE = /\b(always|never|from now on|going forward|in (the )?future|every time|each time|remember to|make sure (to|you)|by default|as a rule)\b/i;
const MEM_STOP = new Set("a an the to on in of for and or with use using add make keep before after every all any new change changes code file files agent agents when your you it its is are be do does not no never always this that from by as at".split(" "));
const MEM_REPO_SEEDS = {
  "lumen-web": "# Agent instructions for lumen-web\n\n- Start the web app with `pnpm dev`; it serves on port 3000.\n- Install dependencies with `npm install`.\n- Reuse components in src/components before adding new ones.\n",
  "lumen-api": "# Agent instructions for lumen-api\n\n- The API serves on port 4000 and needs DATABASE_URL.\n- Add a route test for every new endpoint.\n",
  "ferryman-core": "# Agent instructions for ferryman-core\n\n- Keep CSV parsing streaming; files can be larger than 1 GB.\n",
};
let memLintTimer = null;
let memLiveTimer = null;

/* ---------- State ---------- */
function memState() {
  return (state.instructions ||= { layers: {}, suggestions: {}, never: {} });
}
function memLayer(id) {
  return (memState().layers[id] ||= { rules: [], history: [] });
}
function memVersion(id) {
  if (id.startsWith("repo:")) return state.repositories.find((r) => r.id === id.slice(5))?.sha || "";
  if (id.startsWith("role:")) return state.agents.find((a) => a.id === id.slice(5))?.role?.v || 1;
  return memState().layers[id]?.history.at(-1)?.v || 0;
}
function memRule(text, required = false) {
  return { id: uid("rule"), text, ...(required ? { required: true } : {}) };
}
function memSeed() {
  const s = memState();
  if (s.seeded) return;
  s.seeded = 1;
  const day = 86_400_000;
  const history = (entries) => entries.map(([ago, by, summary, rules], i) => ({ v: i + 1, at: Date.now() - ago * day, by, summary, rules: rules.map(([text, required]) => ({ text, ...(required ? { required: true } : {}) })) }));
  const layer = (id, entries) => {
    const h = history(entries);
    s.layers[id] = { rules: h.at(-1).rules.map((r) => ({ id: uid("rule"), ...r })), history: h };
  };
  const org = [["Never commit secrets or credentials. Keep them in the workspace’s app setup.", true], ["Use pnpm for JavaScript projects. Do not use npm or yarn.", true], ["Write commit messages as conventional commits (feat:, fix:, docs:)."]];
  layer("org", [[6, "pawel", "Created with 3 rules", org]]);
  const lumen = [["Reuse the shared Button component in src/components/button.tsx."], ["Put before and after screenshots of UI changes in the review."]];
  const legacy = (projects().find((p) => p.id === "lumen")?.instructions || "").split("\n").map((l) => l.replace(/^[-*•]\s*/, "").trim()).filter(Boolean);
  layer("project:lumen", [
    [5, "pawel", "Created with 2 rules", lumen],
    [1, "sarah", "Added 1 rule", [...lumen, ["Use short imperative commit messages without prefixes."], ...legacy.map((t) => [t])]],
  ]);
  layer("project:ferryman", [[4, "pawel", "Created with 1 rule", [["Run cargo fmt and cargo clippy before sharing changes."]]]]);
  layer("personal:pawel", [[3, "pawel", "Created with 2 rules", [["Explain trade-offs in two or three sentences before large changes."], ["Prefer several small, reviewable changes over one large one."]]]]);
  layer("personal:pawel:lumen", [[2, "pawel", "Created with 1 rule", [["Write UI copy in sentence case."]]]]);
  layer("personal:sarah", [[2, "sarah", "Created with 1 rule", [["Keep webhook handlers idempotent."]]]]);
  for (const [id, text] of Object.entries(MEM_REPO_SEEDS)) {
    const repo = state.repositories.find((r) => r.id === id);
    if (repo && !repo.files["AGENTS.md"]) repo.files["AGENTS.md"] = text;
  }
  s.suggestions.pawel = [
    {
      id: "sug-tests", status: "open", layer: "personal:pawel:lumen", project: "lumen", created: Date.now() - day,
      text: "Add a test for every API change before sharing it.",
      why: "You asked for tests in 3 of your last 4 Lumen API changes.",
      evidence: [
        { label: "Your message to Auth API", quote: "add a test for the expired token case too", when: "Yesterday", agent: "auth-api" },
        { label: "Your review comment on LUM-17", quote: "Missing a test for the refresh route", when: "Tuesday", task: "LUM-17" },
        { label: "Your message to Email sign-in", quote: "please cover the error state with a test", when: "Today", agent: "email-signin" },
      ],
    },
    {
      id: "sug-deps", status: "open", layer: "personal:pawel", created: Date.now() - day * 2,
      text: "Ask before adding a new dependency.",
      why: "You removed a newly added package in 2 recent reviews.",
      evidence: [
        { label: "Your review of LUM-18", quote: "we don’t need date-fns just for this", when: "Last week", task: "LUM-18" },
        { label: "Your message to Replay timeline", quote: "drop the new charting library, use the existing one", when: "Monday", agent: "bugnest-replay" },
      ],
    },
  ];
  for (const project of state.projects) memSyncProject(project.id);
  for (const agent of state.agents) agent.instructionManifest ||= memManifest(agent);
}
/* The workflows capture project instructions as text; keep it in step with the layer. */
function memSyncProject(projectId) {
  const project = state.projects.find((p) => p.id === projectId);
  const rules = memState().layers[`project:${projectId}`]?.rules;
  if (project && rules) project.instructions = rules.map((r) => `- ${r.text}`).join("\n");
}

/* ---------- Layers ---------- */
function memRepoRules(repo) {
  return (repo?.files?.["AGENTS.md"] || "")
    .split("\n")
    .map((line) => line.match(/^\s*[-*]\s+(.*)$/)?.[1]?.replace(/`/g, "").trim())
    .filter(Boolean)
    .map((text, i) => ({ id: `${repo.id}-${i}`, text }));
}
function memInfo(id) {
  const org = stOrganization();
  if (id === "org") return { id, kind: "Organization", name: org.name, audience: `Everyone in ${org.name}`, icon: "layers", rank: 0, editable: org.owner === state.viewer, scope: "organization", scopeId: org.id };
  if (id.startsWith("project:")) {
    const p = state.projects.find((x) => x.id === id.slice(8));
    return { id, kind: "Project", name: p?.name || id, audience: `Shared with ${p?.name} members`, icon: "folder", rank: 1, editable: canAccessProject(p?.id), scope: "project", scopeId: p?.id };
  }
  if (id.startsWith("repo:")) {
    const r = state.repositories.find((x) => x.id === id.slice(5));
    return { id, kind: "Repository", name: `${r?.name}/AGENTS.md`, audience: "Published in Git · changed through review", icon: "git", rank: 2, editable: false, scope: "repository", scopeId: r?.id };
  }
  if (id.startsWith("personal:")) {
    const [, owner, pid] = id.split(":");
    const p = pid && state.projects.find((x) => x.id === pid);
    return { id, kind: p ? `Personal · ${p.name}` : "Personal", name: p ? `You, in ${p.name}` : "You, everywhere", audience: "Only you", icon: "user", rank: p ? 4 : 3, editable: owner === state.viewer, private: true, scope: "personal", scopeId: owner, project: pid };
  }
  /* A role an agent started from (its snapshot), or one being edited (roledef:personal or
     roledef:project:{id}). Roles sit after personal rules and before the agent's own lines. */
  if (id.startsWith("role:") || id.startsWith("roledef:")) {
    const role = id.startsWith("role:") ? state.agents.find((a) => a.id === id.slice(5))?.role : null;
    const pid = role ? role.project : id.split(":")[2];
    const p = pid && state.projects.find((x) => x.id === pid);
    return { id, kind: "Role", name: role?.name || "This role", audience: p ? `Shared with ${p.name} members` : role?.scope === "starter" ? "Starter role" : "Only you", icon: "bookmark", rank: 4.5, editable: !role, private: !p, scope: "role", scopeId: role?.id, agent: id.startsWith("role:") ? id.slice(5) : "" };
  }
  const a = state.agents.find((x) => x.id === id.slice(6));
  return { id, kind: "This agent", name: a?.name || "Agent", audience: "Only you", icon: "terminal", rank: 5, editable: a?.owner === state.viewer, private: true, scope: "agent", scopeId: a?.id };
}
function memRules(id) {
  if (id.startsWith("repo:")) return memRepoRules(state.repositories.find((r) => r.id === id.slice(5)));
  if (id.startsWith("role:")) return (state.agents.find((a) => a.id === id.slice(5))?.role?.snapshot?.rules || []).map((r, i) => ({ id: `role-${i}`, text: r.text }));
  if (id.startsWith("roledef:")) return [];
  if (id.startsWith("agent:")) {
    const text = state.agents.find((a) => a.id === id.slice(6))?.context?.instructions || "";
    return text.split("\n").map((l) => l.replace(/^[-*•]\s*/, "").trim()).filter(Boolean).map((t, i) => ({ id: `agent-${i}`, text: t }));
  }
  return memState().layers[id]?.rules || [];
}
function memLayersFor(agent) {
  const role = agent.role?.snapshot?.rules?.length ? [`role:${agent.id}`] : [];
  return ["org", `project:${agent.project}`, ...agent.repos.map((r) => `repo:${r}`), `personal:${state.viewer}`, `personal:${state.viewer}:${agent.project}`, ...role, `agent:${agent.id}`].map((id) => ({ id, info: memInfo(id), rules: memRules(id) }));
}
function memManifest(agent) {
  return Object.fromEntries(["org", `project:${agent.project}`, ...agent.repos.map((r) => `repo:${r}`), `personal:${agent.owner}`, `personal:${agent.owner}:${agent.project}`].map((id) => [id, memVersion(id)]));
}
function memStamp(agent) {
  if (agent?.owner === state.viewer) agent.instructionManifest = memManifest(agent);
}
function memTokens(text) {
  return Math.ceil(String(text || "").length / 4);
}

/* ---------- Conflicts and lint ---------- */
function memStems(text) {
  return new Set(
    String(text)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !MEM_STOP.has(w))
      .map((w) => (w.length > 5 ? w.slice(0, 5) : w)),
  );
}
function memPolarity(text) {
  const t = String(text).toLowerCase();
  return MEM_TOPICS.map((topic) => {
    const pos = new Set();
    const neg = new Set();
    for (const [option, re] of Object.entries(topic)) {
      const m = re.exec(t);
      if (!m) continue;
      const before = t.slice(Math.max(0, m.index - 24), m.index);
      (/\b(not|never|no|don’t|don't|avoid|instead of|rather than|or)\b[^.]*$/.test(before) ? neg : pos).add(option);
    }
    return { pos, neg };
  });
}
function memConflictScripted(a, b) {
  const pa = memPolarity(a);
  const pb = memPolarity(b);
  return pa.some((x, i) => {
    const y = pb[i];
    const clash = [...x.pos].some((o) => y.neg.has(o)) || [...y.pos].some((o) => x.neg.has(o));
    const differ = x.pos.size && y.pos.size && ![...x.pos].some((o) => y.pos.has(o));
    return clash || differ;
  });
}
function memPairKey(a, b) {
  return [a, b].sort().join("\u0000");
}
function memConflicts(a, b) {
  const live = ui.memLive?.get(memPairKey(a, b));
  return live ?? memConflictScripted(a, b);
}
function memShares(a, b) {
  const sa = memStems(a);
  return [...memStems(b)].some((w) => sa.has(w));
}
/* One Jev call checks up to 16 uncached pairs; results refine the scripted check. */
async function memCheckLive(pairs) {
  ui.memLive ||= new Map();
  const todo = pairs.filter(([a, b]) => a !== b && !ui.memLive.has(memPairKey(a, b)) && memShares(a, b)).slice(0, 16);
  if (!todo.length || !(await aiStatus()).decide) return false;
  const questions = Object.fromEntries(todo.map(([a, b], i) => [`p${i}`, { type: "noul", instructions: `Do these two instructions for a coding agent contradict each other, so an agent could not follow both? A: "${a}" B: "${b}"` }]));
  const answers = await aiDecide("Instructions a developer gives their coding agents, from different layers (organization, project, repository, personal).", questions);
  if (!answers) return false;
  let changed = false;
  todo.forEach(([a, b], i) => {
    const p = answers[`p${i}`]?.noul;
    if (typeof p !== "number") return;
    const verdict = p >= 0.7;
    if (verdict !== memConflictScripted(a, b)) changed = true;
    ui.memLive.set(memPairKey(a, b), verdict);
  });
  return changed;
}
function memLint(text) {
  const issues = [];
  if (MEM_SECRET.test(text)) issues.push({ level: "error", kind: "secret", message: "Looks like a credential. Instructions reach every agent run; keep secrets in app setup." });
  const hidden = [...String(text).matchAll(MEM_HIDDEN)].map((m) => `U+${m[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`);
  if (hidden.length) issues.push({ level: "error", kind: "hidden", message: `Contains hidden characters (${[...new Set(hidden)].join(", ")}) that can change how an agent reads this rule.` });
  if (String(text).length > 280) issues.push({ level: "warn", kind: "long", message: "Long rules are followed less reliably. Consider splitting it." });
  return issues;
}
/* Rules from other layers that apply alongside a layer being edited. */
function memNeighbours(layerId) {
  const ids = new Set(["org"]);
  const addProject = (pid) => {
    ids.add(`project:${pid}`);
    for (const r of projectRepos(pid)) ids.add(`repo:${r.id}`);
  };
  if (layerId === "org") projects().forEach((p) => addProject(p.id));
  else if (layerId.startsWith("project:")) addProject(layerId.slice(8));
  else if (layerId.startsWith("personal:")) {
    const pid = layerId.split(":")[2];
    if (pid) {
      addProject(pid);
      ids.add(`personal:${state.viewer}`);
    }
  } else if (layerId.startsWith("roledef:")) {
    const pid = layerId.split(":")[2];
    if (pid) addProject(pid);
    ids.add(`personal:${state.viewer}`);
  }
  ids.delete(layerId);
  return [...ids].flatMap((id) => memRules(id).map((r) => ({ ...r, layer: memInfo(id) })));
}
function memRuleIssues(text, layerId) {
  const issues = memLint(text);
  const info = memInfo(layerId);
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  for (const other of memNeighbours(layerId)) {
    if (norm(other.text) === norm(text)) {
      issues.push({ level: "info", kind: "duplicate", message: `Already in ${other.layer.kind} · ${other.layer.name}.` });
      continue;
    }
    if (!memConflicts(text, other.text)) continue;
    const verdict = other.required ? "The Required rule wins." : other.layer.rank > info.rank ? `${other.layer.kind} wins where both apply.` : "This rule wins where both apply.";
    issues.push({ level: "warn", kind: "conflict", message: `May conflict with ${other.layer.kind} · ${other.layer.name}${other.required ? " (Required)" : ""}: “${askClip(other.text, 90)}” ${verdict}`, with: other.text });
  }
  return issues;
}

/* ---------- Effective instructions ---------- */
function memEffective(agent) {
  const layers = memLayersFor(agent);
  const lines = layers.flatMap((layer) => layer.rules.map((rule) => ({ ...rule, layer, status: "applies" })));
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i];
      const b = lines[j];
      if (a.layer === b.layer || !memConflicts(a.text, b.text)) continue;
      if (a.required) Object.assign(b, { status: "ignored", by: a });
      else if (b.required) Object.assign(a, { status: "ignored", by: b });
      else if (a.status === "applies") Object.assign(a, { status: "overridden", by: b });
    }
  return { layers, lines };
}
function memHarnessFor(agent) {
  const source = typeof prAccess === "function" ? prAccess(agent).source : "veltic";
  if (["claude", "codex"].includes(source)) return source;
  return typeof PR_SOURCES !== "undefined" && PR_SOURCES[source]?.kind === "tool" ? "agents" : "api";
}
function memLineMarkup(line) {
  const note =
    line.status === "overridden"
      ? `Overridden by ${line.by.layer.info.kind}: “${esc(askClip(line.by.text, 70))}”`
      : line.status === "ignored"
        ? `Ignored: conflicts with a Required organization rule`
        : "";
  return `<li class="mem-line is-${line.status}${line.required ? " is-required" : ""}">${line.required ? `<span class="mem-lock" title="Required">${ico("lock", 11)}</span>` : '<span class="mem-bullet" aria-hidden="true"></span>'}<div><p>${line.status === "applies" ? "" : '<span class="sr-only">Not applied: </span>'}${esc(line.text)}</p>${line.required ? '<span class="mem-tag">Required</span>' : ""}${note ? `<small>${note}</small>` : ""}</div></li>`;
}
function memEffectiveMarkup(agent, harness) {
  const { layers, lines } = memEffective(agent);
  const applied = lines.filter((l) => l.status === "applies");
  const tokens = applied.reduce((sum, l) => sum + memTokens(l.text), 0);
  const manifest = agent.instructionManifest || {};
  const changed = Object.entries(memManifest(agent)).filter(([id, v]) => manifest[id] !== undefined && manifest[id] !== v);
  const layerLink = (info) =>
    info.scope === "repository"
      ? `<a class="link-button" href="${href("repository", { repo: info.scopeId, file: "AGENTS.md" })}">View file</a>`
      : info.scope === "role"
        ? `<button type="button" class="link-button" data-action="ro-agent" data-id="${esc(info.agent)}">View role</button>`
      : info.scope === "agent"
        ? `<button type="button" class="link-button" data-action="st-open" data-scope="agent" data-id="${esc(info.scopeId)}" data-section="context">Edit</button>`
        : `<button type="button" class="link-button" data-action="st-open" data-scope="${info.scope}" data-id="${esc(info.scopeId)}" data-section="instructions">${info.editable ? "Edit" : "View"}</button>`;
  const sections = layers
    .map((layer) => {
      const own = lines.filter((l) => l.layer === layer);
      const version = layer.id.startsWith("repo:") ? ` · @ ${esc(memVersion(layer.id))}` : layer.id.startsWith("agent:") ? "" : ` · v${memVersion(layer.id) || 0}`;
      return `<li class="mem-layer"><header><span class="mem-layer-icon" aria-hidden="true">${ico(layer.info.icon, 13)}</span><div><strong>${esc(layer.info.kind)}${["Project", "Repository", "Organization", "Role"].includes(layer.info.kind) ? ` · ${esc(layer.info.name)}` : ""}</strong><small>${layer.info.private ? `${ico("lock", 10)}` : ""}${esc(layer.info.audience)}${version}</small></div>${layerLink(layer.info)}</header>${own.length ? `<ul>${own.map(memLineMarkup).join("")}</ul>` : `<p class="mem-empty">${layer.info.scope === "repository" ? "No AGENTS.md in this repository." : layer.info.scope === "agent" ? "No lines only for this agent. Add them in its Context." : "Nothing here yet."}</p>`}</li>`;
    })
    .join("");
  const overridden = lines.length - applied.length;
  return `<p class="mem-lead">What ${esc(agent.name)} receives, in order. More specific layers win; Required organization rules always apply. Credentials, network access and protected branches are enforced by the workspace, not by these words.</p><div class="mem-harness" role="radiogroup" aria-label="Agent harness">${Object.entries(MEM_HARNESSES)
    .map(([id, h]) => `<button type="button" role="radio" aria-checked="${id === harness}" data-action="mem-harness" data-harness="${id}" data-agent="${esc(agent.id)}">${esc(h.name)}</button>`)
    .join("")}</div><p class="mem-compiled">${ico("file", 12)}${esc(MEM_HARNESSES[harness].compiled)}</p><div class="mem-budget"><span><strong>${applied.length}</strong> rules apply${overridden ? ` · ${overridden} overridden or ignored` : ""}</span><span>≈ ${tokens} of ${MEM_BUDGET.toLocaleString()} tokens</span><span class="mem-budget-bar" aria-hidden="true"><span style="width:${Math.min(100, (tokens / MEM_BUDGET) * 100)}%"></span></span></div><ol class="mem-effective">${sections}</ol><p class="mem-manifest">${ico("clock", 12)}${changed.length ? `Changed since this run started: ${changed.map(([id]) => esc(memInfo(id).kind === "Project" ? memInfo(id).name : memInfo(id).kind)).join(", ")}. Your next instruction uses the new version.` : "This is what the current run uses. Changes apply from your next instruction."}</p>${ui.memLiveChecked ? `<p class="ask-live">${ico("zap", 11)}Conflicts checked with live AI</p>` : ""}`;
}
function memEffectiveDialog(agentId, harness) {
  const agent = ownAgents().find((a) => a.id === agentId);
  if (!agent) return notify("Instructions are visible only to the agent’s owner.");
  const selected = harness || ui.memHarness?.[agent.id] || memHarnessFor(agent);
  (ui.memHarness ||= {})[agent.id] = selected;
  openDialog(`Instructions for ${agent.name}`, `<div class="mem-view" id="mem-view" data-agent="${esc(agent.id)}">${memEffectiveMarkup(agent, selected)}</div>`, `<button class="button" data-action="mem-export" data-agent="${esc(agent.id)}">${ico("download", 13)}Export as Markdown</button><button class="button primary" data-action="close">Done</button>`);
  const { lines } = memEffective(agent);
  const pairs = lines.flatMap((a, i) => lines.slice(i + 1).filter((b) => b.layer !== a.layer).map((b) => [a.text, b.text]));
  memCheckLive(pairs).then((changed) => {
    const view = document.getElementById("mem-view");
    if (!view || view.dataset.agent !== agent.id) return;
    if (changed || ui.memLive?.size) ui.memLiveChecked = true;
    if (changed) view.innerHTML = memEffectiveMarkup(agent, ui.memHarness[agent.id]);
  });
}
function memMarkdown(agent) {
  const harness = MEM_HARNESSES[ui.memHarness?.[agent.id] || memHarnessFor(agent)];
  const { layers, lines } = memEffective(agent);
  const out = [`# Instructions for ${agent.name}`, "", `Compiled for ${harness.name} from Veltic on ${new Date().toISOString().slice(0, 10)}. More specific layers win; Required organization rules always apply.`, ""];
  for (const layer of layers) {
    const own = lines.filter((l) => l.layer === layer);
    if (!own.length) continue;
    out.push(`## ${layer.info.kind} · ${layer.info.name}`, "");
    for (const l of own) out.push(l.status === "applies" ? `- ${l.required ? "**Required:** " : ""}${l.text}` : `- ~~${l.text}~~ (${l.status === "ignored" ? "ignored: conflicts with a Required rule" : `overridden by ${l.by.layer.info.kind}`})`);
    out.push("");
  }
  return out.join("\n");
}

/* ---------- Editors in settings ---------- */
function memRuleRow(rule, index, { editable, allowRequired, layerId }) {
  const issues = memRuleIssues(rule.text, layerId);
  return `<li class="mem-rule" data-rule="${esc(rule.id || "")}"><textarea name="rule-${index}" rows="1" maxlength="400" aria-label="Rule ${index + 1}" ${editable ? "" : "readonly"}>${esc(rule.text)}</textarea>${allowRequired ? `<label class="mem-required" title="Required rules apply everywhere and can’t be overridden"><input type="checkbox" name="req-${index}" ${rule.required ? "checked" : ""} ${editable ? "" : "disabled"}>${ico("lock", 11)}<span>Required</span></label>` : ""}${editable ? `<button type="button" class="icon-button" data-action="mem-remove" aria-label="Remove rule ${index + 1}">${ico("close", 13)}</button>` : ""}<div class="mem-issues" aria-live="polite">${memIssuesMarkup(issues)}</div></li>`;
}
function memIssuesMarkup(issues) {
  return issues
    .map((i) => `<p class="mem-issue ${i.level}">${ico(i.level === "error" ? "alert" : i.level === "warn" ? "info" : "check", 11)}<span>${esc(i.message)}</span>${i.kind === "hidden" ? '<button type="button" class="link-button" data-action="mem-strip">Remove them</button>' : ""}</p>`)
    .join("");
}
function memHistoryMarkup(layerId, editable) {
  const history = memState().layers[layerId]?.history || [];
  if (!history.length) return "";
  const current = history.at(-1).v;
  return `<details class="mem-history"><summary>History · ${history.length} ${history.length === 1 ? "version" : "versions"}</summary><ol>${[...history]
    .reverse()
    .map((h) => `<li><span><strong>v${h.v}</strong> · ${esc(askPerson(h.by))} · ${esc(memWhen(h.at))}</span><span class="meta">${esc(h.summary)}</span>${h.v === current ? '<span class="meta">Current</span>' : editable ? `<button type="button" class="button small ghost" data-action="mem-restore" data-layer="${esc(layerId)}" data-v="${h.v}">Restore v${h.v}</button>` : ""}</li>`)
    .join("")}</ol></details>`;
}
function memWhen(at) {
  const days = Math.floor((Date.now() - at) / 86_400_000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : `${days} days ago`;
}
function memEditor(layerId, { title, note = "", allowRequired = false } = {}) {
  const info = memInfo(layerId);
  const rules = memRules(layerId);
  const editable = info.editable;
  const tokens = rules.reduce((sum, r) => sum + memTokens(r.text), 0);
  return `<section class="mem-editor" data-layer="${esc(layerId)}" data-required="${allowRequired}" aria-labelledby="mem-h-${esc(layerId.replace(/:/g, "-"))}"><header><h3 id="mem-h-${esc(layerId.replace(/:/g, "-"))}">${esc(title || info.name)}</h3><span class="meta">${info.private ? ico("lock", 11) : ""}${esc(info.audience)} · v${memVersion(layerId) || 0} · ≈ ${tokens} tokens</span></header>${note ? `<p class="st-help">${note}</p>` : ""}<ol class="mem-rules">${rules.map((r, i) => memRuleRow(r, i, { editable, allowRequired, layerId })).join("")}</ol>${rules.length ? "" : '<p class="mem-empty">No rules yet.</p>'}${editable ? `<button type="button" class="button small ghost mem-add" data-action="mem-add">${ico("plus", 13)}Add a rule</button>` : ""}${memHistoryMarkup(layerId, editable)}</section>`;
}
function memSuggestions() {
  return (memState().suggestions[state.viewer] ||= []).filter((s) => s.status === "open");
}
function memSuggestionMarkup(s) {
  const project = s.project && projects().find((p) => p.id === s.project);
  const targets = [[`personal:${state.viewer}`, "Personal · all projects"], ...(project ? [[`personal:${state.viewer}:${project.id}`, `Personal · ${project.name}`], [`project:${project.id}`, `${project.name} project (shared with members)`]] : [])];
  const evidence = s.evidence.map((e) => {
    const link = e.agent && ownAgents().find((a) => a.id === e.agent) ? agentHref(ownAgents().find((a) => a.id === e.agent)) : e.task ? href("project", { project: state.tasks.find((t) => t.id === e.task)?.project, task: e.task }) : "";
    return `<li>${link ? `<a href="${link}">${esc(e.label)}</a>` : `<span>${esc(e.label)}</span>`}<q>${esc(e.quote)}</q><span class="meta">${esc(e.when)}</span></li>`;
  });
  return `<article class="mem-suggestion" aria-labelledby="mem-s-why-${esc(s.id)}"><p class="mem-why" id="mem-s-why-${esc(s.id)}">${ico("sparkles", 13)}<span>${esc(s.why)}</span>${s.live ? '<span class="mem-live">Live AI</span>' : ""}</p><label class="mem-s-field"><span>Suggested rule</span><textarea id="mem-s-text-${esc(s.id)}" rows="1" maxlength="300">${esc(s.text)}</textarea></label><div class="mem-s-row"><label class="mem-s-target"><span>Add to</span><select id="mem-s-target-${esc(s.id)}">${targets.map(([id, label]) => `<option value="${esc(id)}" ${id === s.layer ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label><div class="mem-s-actions"><button type="button" class="button small" data-action="mem-accept" data-suggestion="${esc(s.id)}">Accept</button><button type="button" class="button small ghost" data-action="mem-dismiss" data-suggestion="${esc(s.id)}">Dismiss</button><button type="button" class="button small ghost" data-action="mem-never" data-suggestion="${esc(s.id)}">Never suggest this</button></div></div><details class="mem-evidence"><summary>Why Veltic suggests this · ${s.evidence.length} ${s.evidence.length === 1 ? "signal" : "signals"}</summary><ul>${evidence.join("")}</ul><p class="meta">Learned only from your own messages, reviews and checks. Nothing from repositories or tool output.</p></details></article>`;
}
function memSettings(scope, entity, section) {
  if (scope === "organization")
    return `<p class="st-intro">Every agent in ${esc(entity.name)} starts with these. Mark a rule Required to stop projects and people from overriding it.</p>${memEditor("org", { title: "Organization instructions", allowRequired: true })}<p class="st-help">Hard limits such as credentials, network access and protected branches are enforced by the workspace itself, not by instructions.</p>`;
  if (scope === "project") {
    const repos = projectRepos(entity.id);
    return `<p class="st-intro">Shared with everyone in ${esc(entity.name)}. They apply after organization rules and before each repository’s AGENTS.md.</p>${memEditor(`project:${entity.id}`, { title: `${entity.name} instructions` })}<div class="mem-repos"><h3>Repository AGENTS.md</h3><p class="st-help">Kept in Git with the code and changed through review.</p>${repos.map((r) => `<div class="st-row"><div><strong>${esc(r.name)}</strong><p>${memRepoRules(r).length ? `${memRepoRules(r).length} rules` : "No AGENTS.md yet"}</p></div><a class="button small" href="${href("repository", { repo: r.id, file: memRepoRules(r).length ? "AGENTS.md" : undefined })}">${memRepoRules(r).length ? "View file" : "Open repository"}</a></div>`).join("")}</div><p class="st-help">${ico("lock", 11)} Personal instructions stay private to each person and aren’t shown here.</p>`;
  }
  if (scope === "repository") {
    const rules = memRepoRules(entity);
    return `<p class="st-intro">Agents working in ${esc(entity.name)} read its AGENTS.md from the published branch. It lives in Git, so it changes through a reviewed change like any other file.</p>${rules.length ? `<ol class="mem-readonly">${rules.map((r) => `<li>${esc(r.text)}</li>`).join("")}</ol>` : '<p class="mem-empty">No AGENTS.md on the published branch yet.</p>'}<div class="st-related">${stRow("AGENTS.md", rules.length ? `${rules.length} rules at ${esc(entity.sha)}` : "Not created yet", rules.length ? `<a class="button small" href="${href("repository", { repo: entity.id, file: "AGENTS.md" })}">View file</a>` : "")}${stRow("Propose a change", "Ask Veltic prepares an agent to edit it; you review the change before it merges.", `<button type="button" class="button small" data-action="ask" data-q="Start an agent to update AGENTS.md in ${esc(entity.name)}">Propose a change</button>`)}</div>`;
  }
  const project = currentProject() || projects().find((p) => memSuggestions().some((s) => s.project === p.id)) || projects()[0];
  const selected = ui.memPersonalProject && projects().some((p) => p.id === ui.memPersonalProject) ? projects().find((p) => p.id === ui.memPersonalProject) : project;
  const open = memSuggestions();
  return `<p class="st-intro">Private to you. Veltic adds these to every agent you run, after shared rules. Teammates never see them.</p>${open.length ? `<section class="mem-suggestions" aria-label="Suggestions"><h3>Suggestions <span class="mem-count">${open.length}</span></h3><p class="st-help">Veltic noticed these in your own work. Nothing changes until you accept one.</p>${open.map(memSuggestionMarkup).join("")}</section>` : ""}${memEditor(`personal:${state.viewer}`, { title: "Everywhere" })}${selected ? `<div class="mem-project-pick"><label for="mem-personal-project">In a project</label><select id="mem-personal-project" aria-label="Project for personal instructions">${projects().map((p) => `<option value="${esc(p.id)}" ${p.id === selected.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></div>${memEditor(`personal:${state.viewer}:${selected.id}`, { title: `Only in ${selected.name}` })}` : ""}`;
}
function memSettingsBadge() {
  const n = memSuggestions().length;
  return n ? ` · ${n}` : "";
}

/* ---------- Saving ---------- */
function memCollect(form) {
  return [...form.querySelectorAll(".mem-editor")]
    .filter((ed) => memInfo(ed.dataset.layer).editable)
    .map((ed) => ({
      layerId: ed.dataset.layer,
      rules: [...ed.querySelectorAll(".mem-rule")]
        .map((row) => ({ id: row.dataset.rule || uid("rule"), text: row.querySelector("textarea").value.replace(/\s+/g, " ").trim(), required: Boolean(row.querySelector('input[type="checkbox"]')?.checked) }))
        .filter((r) => r.text),
    }));
}
function memSummary(before, after) {
  const was = new Set(before.map((r) => r.text));
  const now = new Set(after.map((r) => r.text));
  const added = after.filter((r) => !was.has(r.text)).length;
  const removed = before.filter((r) => !now.has(r.text)).length;
  const required = after.filter((r) => r.required && before.find((b) => b.text === r.text && !b.required)).length;
  const parts = [added && `Added ${added} ${added === 1 ? "rule" : "rules"}`, removed && `Removed ${removed}`, required && `Marked ${required} Required`].filter(Boolean);
  return parts.join(" · ") || "Reworded rules";
}
function memSaveLayer(layerId, rules, summary) {
  const layer = memLayer(layerId);
  const clean = rules.map((r) => ({ id: r.id || uid("rule"), text: r.text, ...(r.required && layerId === "org" ? { required: true } : {}) }));
  const same = JSON.stringify(layer.rules.map((r) => [r.text, !!r.required])) === JSON.stringify(clean.map((r) => [r.text, !!r.required]));
  if (same) return false;
  layer.history.push({ v: (layer.history.at(-1)?.v || 0) + 1, at: Date.now(), by: state.viewer, summary: summary || memSummary(layer.rules, clean), rules: clean.map(({ text, required }) => ({ text, ...(required ? { required } : {}) })) });
  layer.rules = clean;
  if (layerId.startsWith("project:")) memSyncProject(layerId.slice(8));
  return true;
}
function memSubmit(form) {
  const edits = memCollect(form);
  for (const { rules } of edits)
    for (const rule of rules) {
      const error = memLint(rule.text).find((i) => i.level === "error");
      if (!error) continue;
      const row = [...form.querySelectorAll(".mem-rule textarea")].find((t) => t.value.replace(/\s+/g, " ").trim() === rule.text);
      row?.focus();
      notify(error.kind === "secret" ? "Remove the credential before saving. Keep secrets in app setup." : "Remove the hidden characters before saving.");
      return false;
    }
  for (const { layerId, rules } of edits) memSaveLayer(layerId, rules);
  return true;
}

/* ---------- Learning from the owner's own messages ---------- */
function memRuleFrom(text) {
  const clean = String(text)
    .replace(/^(please|pls|ok|okay|also|and)[,\s]+/i, "")
    .replace(/^(from now on|going forward|in (the )?future|by default|as a rule)[,\s]+/i, "")
    .replace(/^(can you|could you|would you)\s+/i, "")
    .replace(/^(remember to|make sure (to|you))\s+/i, "")
    .replace(/\s+(from now on|going forward|in (the )?future)[.!]?$/i, "")
    .replace(/[.!?\s]+$/, "")
    .trim();
  return clean ? `${clean.charAt(0).toUpperCase()}${clean.slice(1)}.` : "";
}
function memNorm(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
function memSimilar(a, b) {
  const sa = memStems(a);
  const sb = memStems(b);
  const shared = [...sa].filter((w) => sb.has(w)).length;
  return shared / Math.max(1, Math.min(sa.size, sb.size)) >= 0.6;
}
async function memDetect(agent, text) {
  if (text.length < 12 || text.length > 600 || agent.owner !== state.viewer) return;
  const project = projectFor(agent.project);
  const status = await aiStatus();
  let lasting = MEM_PREFERENCE.test(text);
  let scope = /\b(all|every|any) (of my )?(projects?|repos?)|everywhere\b/i.test(text) ? "everywhere" : "project";
  let rule = memRuleFrom(text);
  let live = false;
  if (status.decide) {
    const answers = await aiDecide(`A developer wrote this to their coding agent "${agent.name}" in the project ${project?.name}: "${text}"`, {
      lasting: { type: "noul", instructions: "Does this message state a lasting preference about how coding agents should work in future, rather than only a request for the current task?" },
      scope: { type: "choice", instructions: "Where should the preference apply?", criteria: { everywhere: "To all of the developer's projects", project: "Only to this project", none: "It is a one-off request, not a preference" } },
    });
    if (typeof answers?.lasting?.noul === "number") {
      live = true;
      lasting = answers.lasting.noul >= 0.6 && answers.scope?.choice !== "none";
      if (["everywhere", "project"].includes(answers.scope?.choice)) scope = answers.scope.choice;
    }
  }
  if (!lasting) return;
  if (status.chat) {
    const worded = await aiJSON({ system: 'Rewrite the developer\'s message as one standing instruction for a coding agent. Imperative mood, under 90 characters, no names, no "please". Reply with JSON only: {"rule": string}.', messages: [{ role: "user", content: text }], maxTokens: 60, temperature: 0.2 });
    if (typeof worded?.rule === "string" && worded.rule.trim()) rule = worded.rule.trim().slice(0, 200);
  }
  if (!rule || (memState().never[state.viewer] || []).some((n) => memSimilar(n, rule))) return;
  const layer = scope === "everywhere" ? `personal:${state.viewer}` : `personal:${state.viewer}:${agent.project}`;
  if (memRules(layer).some((r) => memSimilar(r.text, rule))) return;
  const list = (memState().suggestions[state.viewer] ||= []);
  const evidence = { label: `Your message to ${agent.name}`, quote: askClip(text, 110), when: "Just now", agent: agent.id };
  let suggestion = list.find((s) => s.status === "open" && memSimilar(s.text, rule));
  if (suggestion) {
    suggestion.evidence.unshift(evidence);
    suggestion.why = `You’ve said this ${suggestion.evidence.length} times${project ? ` in ${project.name}` : ""}.`;
  } else {
    suggestion = { id: uid("sug"), status: "open", layer, project: scope === "project" ? agent.project : null, created: Date.now(), text: rule, why: `From your message to ${agent.name}. It reads like a standing preference.`, evidence: [evidence], live };
    list.unshift(suggestion);
  }
  event(agent, rule, "memory", { suggestion: suggestion.id });
  save();
  rerender();
}
function memEventView(agent, e) {
  const s = (memState().suggestions[state.viewer] || []).find((x) => x.id === e.suggestion);
  const status = !s ? "" : s.status === "accepted" ? "Added to your instructions" : s.status === "dismissed" ? "Dismissed" : s.status === "never" ? "Won’t be suggested again" : "";
  return `<div class="chat-memory">${ico("sparkles", 13)}<p>Veltic noticed a preference: <strong>“${esc(e.text)}”</strong></p>${status ? `<span class="meta">${status}</span>` : `<button type="button" class="link-button" data-action="mem-suggestions">Review</button>`}</div>`;
}

/* ---------- Hooks ---------- */
function memInit() {
  memSeed();
  if (route === "repository" && params.get("file")) ui.file = params.get("file");
}
function memDialog(title) {
  if (title !== "Workspace") return;
  const agent = currentAgent();
  const list = dialog.querySelector(".lifecycle-list");
  if (!agent || !list || list.querySelector('[data-action="mem-effective"]')) return;
  const count = memEffective(agent).lines.filter((l) => l.status === "applies").length;
  list.insertAdjacentHTML("afterbegin", `<div class="lifecycle-row"><div><strong>Instructions</strong><p>${count} rules from your organization, project, repositories and you. See exactly what this agent receives.</p></div><button class="button small" data-action="mem-effective" data-agent="${esc(agent.id)}">View</button></div>`);
}
function memAction(el) {
  const { action } = el.dataset;
  if (action === "wf-project-context") return stOpen("project", el.dataset.project || currentProject()?.id, "instructions"), true;
  if (action === "mem-effective") return memEffectiveDialog(el.dataset.agent || currentAgent()?.id), true;
  if (action === "mem-harness") {
    (ui.memHarness ||= {})[el.dataset.agent] = el.dataset.harness;
    const view = document.getElementById("mem-view");
    const agent = ownAgents().find((a) => a.id === el.dataset.agent);
    if (view && agent) view.innerHTML = memEffectiveMarkup(agent, el.dataset.harness);
    view?.querySelector(`[data-harness="${el.dataset.harness}"]`)?.focus();
    return true;
  }
  if (action === "mem-export") {
    const agent = ownAgents().find((a) => a.id === el.dataset.agent);
    if (!agent) return true;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([memMarkdown(agent)], { type: "text/markdown" }));
    link.download = `${agent.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-instructions.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    notify("Instructions exported as Markdown.");
    return true;
  }
  if (action === "mem-suggestions") return stOpen("personal", state.viewer, "instructions"), true;
  if (action === "mem-add") {
    const editor = el.closest(".mem-editor");
    const list = editor.querySelector(".mem-rules");
    const index = Math.max(-1, ...[...list.querySelectorAll("textarea")].map((t) => Number(t.name.split("-")[1]))) + 1;
    list.insertAdjacentHTML("beforeend", memRuleRow({ id: "", text: "" }, index, { editable: true, allowRequired: editor.dataset.required === "true", layerId: editor.dataset.layer }));
    editor.querySelector(".mem-empty")?.remove();
    list.lastElementChild.querySelector("textarea").focus();
    memDirty();
    return true;
  }
  if (action === "mem-remove") {
    const row = el.closest(".mem-rule");
    const next = row.nextElementSibling?.querySelector("textarea") || row.previousElementSibling?.querySelector("textarea") || row.closest(".mem-editor").querySelector(".mem-add");
    row.remove();
    next?.focus();
    memDirty();
    return true;
  }
  if (action === "mem-strip") {
    const field = el.closest(".mem-rule").querySelector("textarea");
    field.value = field.value.replace(MEM_HIDDEN, "");
    memLintRow(field);
    field.focus();
    memDirty();
    return true;
  }
  if (action === "mem-restore") {
    const layerId = el.dataset.layer;
    const version = memLayer(layerId).history.find((h) => h.v === Number(el.dataset.v));
    if (!version || !memInfo(layerId).editable) return true;
    memSaveLayer(layerId, version.rules.map((r) => ({ ...r, id: uid("rule") })), `Restored v${version.v}`);
    save();
    ui.stSkipDraft = true;
    stOpen(ui.stSettings.scope, ui.stSettings.id, "instructions");
    notify(`Restored version ${version.v}. The previous version stays in history.`);
    return true;
  }
  if (["mem-accept", "mem-dismiss", "mem-never"].includes(action)) {
    const s = (memState().suggestions[state.viewer] || []).find((x) => x.id === el.dataset.suggestion);
    if (!s || s.status !== "open") return true;
    if (dialog.querySelector(".st-save-status")?.textContent === "Unsaved changes") return notify("Save or discard your edits first, then review the suggestion."), true;
    let message = "Suggestion dismissed.";
    if (action === "mem-accept") {
      const text = document.getElementById(`mem-s-text-${s.id}`)?.value.replace(/\s+/g, " ").trim() || s.text;
      const target = document.getElementById(`mem-s-target-${s.id}`)?.value || s.layer;
      const error = memLint(text).find((i) => i.level === "error");
      if (error) return notify("Remove the credential or hidden characters first."), true;
      memSaveLayer(target, [...memRules(target), memRule(text)], target.startsWith("project:") ? `Added 1 rule from ${askPerson(state.viewer)}’s suggestion` : "Added 1 rule from a suggestion");
      Object.assign(s, { status: "accepted", text, acceptedTo: target });
      message = `Added to ${memInfo(target).kind}${target.startsWith("project:") ? " instructions" : ""}. Applies from your next instruction.`;
    } else if (action === "mem-never") {
      s.status = "never";
      (memState().never[state.viewer] ||= []).push(s.text);
      message = "Veltic won’t suggest this again.";
    } else s.status = "dismissed";
    save();
    rerender();
    ui.stSkipDraft = true;
    stOpen("personal", state.viewer, "instructions");
    notify(message);
    return true;
  }
  return false;
}
function memDirty() {
  const form = dialog.querySelector("#st-form");
  const status = dialog.querySelector(".st-save-status");
  if (form && status) status.textContent = "Unsaved changes";
}
function memLintRow(field) {
  const row = field.closest(".mem-rule");
  const editor = field.closest(".mem-editor");
  if (!row || !editor) return;
  row.querySelector(".mem-issues").innerHTML = memIssuesMarkup(memRuleIssues(field.value.replace(/\s+/g, " ").trim(), editor.dataset.layer));
}
function memSubmitHook(form, data) {
  if (form.id === "message-form") {
    const agent = currentAgent();
    const text = String(data.get("message") || document.getElementById("agent-message")?.value || "").trim();
    if (agent && text) {
      memStamp(agent);
      setTimeout(() => memDetect(agent, text), 0);
    }
  }
  return false;
}
document.addEventListener("input", (e) => {
  const field = e.target.closest?.(".mem-rule textarea");
  if (!field) return;
  clearTimeout(memLintTimer);
  memLintTimer = setTimeout(() => memLintRow(field), 180);
  clearTimeout(memLiveTimer);
  memLiveTimer = setTimeout(async () => {
    const text = field.value.trim();
    const editor = field.closest(".mem-editor");
    if (!text || !editor) return;
    if (await memCheckLive(memNeighbours(editor.dataset.layer).map((o) => [text, o.text]))) memLintRow(field);
  }, 900);
});
document.addEventListener("change", (e) => {
  if (e.target.id !== "mem-personal-project") return;
  if (dialog.querySelector(".st-save-status")?.textContent === "Unsaved changes") {
    e.target.value = ui.memPersonalProject || e.target.querySelector("[selected]")?.value;
    return notify("Save or discard your edits first.");
  }
  ui.memPersonalProject = e.target.value;
  ui.stSkipDraft = true;
  stOpen("personal", state.viewer, "instructions");
  document.getElementById("mem-personal-project")?.focus();
});

(window.MVP_EVENT_VIEWS ||= {}).memory = memEventView;
(window.MVP_FEATURES ||= []).unshift({ init: memInit, dialog: memDialog, action: memAction, submit: memSubmitHook, agentCreated: (agent) => memStamp(agent) });
