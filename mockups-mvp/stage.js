/* Explore → Build: an Explore project (static mockups, notes and DECISIONS.md) becomes an
   app project in three steps: pick a stack, tick the screens in scope, review the brief.
   Converting creates the app repository with docs/brief.md, pins the explore repository at
   its current revision as a read-only reference, turns each screen into a task linked to its
   exact mockup version and each open question into a Decision task, and later flags mockups
   that changed after conversion. Only published files are used; private agent
   conversations never carry over. With live AI, DeepSeek drafts the brief. */
const SG_STACKS = {
  fullstack: { name: "Full-stack web app", copy: "React and Vite, a Node API and Postgres. The supported template.", suffix: "app", profile: "starter", stack: "React · Node · Postgres", recommended: true },
  frontend: { name: "Frontend only", copy: "React and Vite with no API or database yet. Add them later.", suffix: "web", profile: "static", stack: "React · TypeScript" },
  native: { name: "iOS and Android", copy: "Not converted automatically yet. Start a native project and point it at these mockups.", disabled: true },
};
const SG_CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;

/* ---------- Reading the explore repository ---------- */
function sgHash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0").slice(0, 7);
}
function sgExploreRepo(project) {
  const repos = projectRepos(project.id);
  return repos.find((r) => r.id === project.explore?.repo) || repos.find((r) => r.envTemplate === "mockup") || null;
}
function sgTitle(file, html) {
  const title = html.match(/<title>([^<]*)<\/title>/i)?.[1]?.split(/\s[·|–—-]\s/)[0].trim();
  const h1 = html.match(/<h1[^>]*>([^<]*)<\/h1>/i)?.[1]?.trim();
  const name = file === "mockups/index.html" ? "Home" : title || h1 || file.replace(/^mockups\/|\.html$/g, "").replace(/-/g, " ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}
function sgScreens(files) {
  return Object.entries(files || {})
    .filter(([file, html]) => /^mockups\/[^/]+\.html$/.test(file) && String(html).trim())
    .sort(([a], [b]) => (a === "mockups/index.html" ? -1 : b === "mockups/index.html" ? 1 : a.localeCompare(b)))
    .map(([file, html]) => ({ file, html, title: sgTitle(file, html), hash: sgHash(html) }));
}
function sgQuestions(repo) {
  const text = repo?.files?.["DECISIONS.md"] || "";
  const section = text.split(/^##\s+Open questions\s*$/im)[1] || "";
  return section.split(/^##\s/m)[0].split("\n").map((l) => l.match(/^\s*[-*]\s+(.*)$/)?.[1]?.trim()).filter(Boolean);
}
function sgDecisions(repo) {
  return (repo?.files?.["DECISIONS.md"] || "")
    .split("\n")
    .map((l) => l.match(/^\|\s*(\d{4}-\d{2}-\d{2})\s*\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|/))
    .filter(Boolean)
    .map(([, date, decision, why]) => ({ date, decision, why }));
}
/* Mockups and notes your own agents drafted but haven't published to main. */
function sgUnpublished(project, repo) {
  if (!repo) return [];
  return ownAgents(project.id)
    .filter((a) => a.repos.includes(repo.id))
    .flatMap((agent) =>
      Object.entries(agent.files[repo.id] || {})
        .filter(([file, content]) => /^(mockups\/|notes\/|DECISIONS\.md)/.test(file) && String(content).trim() && repo.files[file] !== content)
        .map(([file, content]) => ({ agent, file, content })),
    );
}
function sgThumb(html, label) {
  const doc = /<head[^>]*>/i.test(html) ? String(html).replace(/<head[^>]*>/i, (tag) => tag + SG_CSP) : SG_CSP + html;
  return `<div class="sg-thumb" aria-hidden="true"><iframe sandbox="" tabindex="-1" loading="lazy" title="${esc(label)}" srcdoc="${esc(doc)}"></iframe></div>`;
}

/* ---------- The wizard ---------- */
function sgOpen(projectId) {
  const project = projects().find((p) => p.id === (projectId || currentProject()?.id));
  if (!project || project.stage !== "explore") return notify("Only projects in the Explore stage can start building.");
  const repo = sgExploreRepo(project);
  if (!repo) return notify("This project has no explore repository to build from.");
  ui.sg = { project: project.id, step: 1, stack: "fullstack", screens: null, questions: null, brief: "", briefFor: "", live: false };
  sgRender();
}
function sgRender() {
  const sg = ui.sg;
  const project = projects().find((p) => p.id === sg?.project);
  if (!project) return closeDialog();
  const repo = sgExploreRepo(project);
  const screens = sgScreens(repo.files);
  sg.screens ??= screens.map((s) => s.file);
  const questions = sgQuestions(repo);
  sg.questions ??= questions.map((_, i) => i);
  const steps = ["Stack", "Screens", "Brief"];
  const header = `<ol class="sg-progress" aria-label="Steps">${steps.map((label, i) => `<li ${i + 1 === sg.step ? 'aria-current="step"' : ""} class="${i + 1 < sg.step ? "is-done" : ""}"><span>${i + 1 < sg.step ? ico("check", 11) : i + 1}</span>${label}</li>`).join("")}</ol>`;
  let body = "";
  let footer = "";
  if (sg.step === 1) {
    body = `<p class="sg-lead">${esc(project.name)} is in the Explore stage: mockups, notes and decisions in <strong>${esc(repo.name)}</strong>. Pick what to build. The explore repository stays as a read-only reference, pinned at its current revision.</p><fieldset class="sg-stacks"><legend>Stack</legend>${Object.entries(SG_STACKS)
      .map(([id, s]) => `<label class="sg-option ${sg.stack === id ? "is-selected" : ""} ${s.disabled ? "is-disabled" : ""}"><input type="radio" name="sg-stack" value="${id}" ${sg.stack === id ? "checked" : ""} ${s.disabled ? "disabled" : ""}><span><strong>${esc(s.name)}${s.recommended ? '<span class="np-tag">Recommended</span>' : ""}</strong><small>${esc(s.copy)}</small>${s.stack ? `<small class="sg-stack-line">${esc(s.stack)} · creates ${esc(`${npSlug(project.name)}-${s.suffix}`)}</small>` : ""}</span></label>`)
      .join("")}</fieldset>`;
    footer = `<button class="button" data-action="close">Cancel</button><button class="button primary" data-action="sg-next">Choose screens</button>`;
  }
  if (sg.step === 2) {
    const unpublished = sgUnpublished(project, repo);
    const mockups = unpublished.filter((u) => u.file.startsWith("mockups/"));
    body = `${unpublished.length ? `<section class="sg-publish" aria-label="Unpublished work"><div><strong>${mockups.length ? `${mockups.length} ${mockups.length === 1 ? "mockup is" : "mockups are"} still in your workspace` : "Notes are still in your workspace"}</strong><p>${unpublished.length} ${unpublished.length === 1 ? "file" : "files"} from ${esc([...new Set(unpublished.map((u) => u.agent.name))].join(", "))} haven’t been published to main. The build references exact published versions, so publish them first. ${project.members.length > 1 ? `Publishing makes them visible to ${esc(memberNames(project).replace(/^Shared with /, ""))}.` : "You’re the only member."}</p></div><button type="button" class="button" data-action="sg-publish">${ico("upload", 13)}Publish ${unpublished.length} ${unpublished.length === 1 ? "file" : "files"}</button></section>` : ""}${screens.length ? `<fieldset class="sg-screens"><legend>Screens in scope <span class="meta">${sg.screens.length} of ${screens.length}</span></legend><div class="sg-screen-grid">${screens
      .map((s) => `<label class="sg-screen ${sg.screens.includes(s.file) ? "is-selected" : ""}">${sgThumb(s.html, s.title)}<span class="sg-screen-copy"><input type="checkbox" name="sg-screen" value="${esc(s.file)}" ${sg.screens.includes(s.file) ? "checked" : ""}><span><strong>${esc(s.title)}</strong><small>${esc(s.file.replace(/^mockups\//, ""))} @ ${s.hash}</small></span></span></label>`)
      .join("")}</div></fieldset>` : `<div class="sg-empty">${ico("file", 18)}<p>No published mockups yet.${unpublished.length ? " Publish your workspace’s mockups above to choose screens." : " Ask your Explore agent to mock up a screen first."}</p></div>`}${questions.length ? `<fieldset class="sg-questions"><legend>Open questions become Decision tasks</legend>${questions.map((q, i) => `<label class="check-option"><input type="checkbox" name="sg-question" value="${i}" ${sg.questions.includes(i) ? "checked" : ""}><span>${esc(q)}</span></label>`).join("")}</fieldset>` : ""}<p class="meta sg-private">${ico("lock", 11)}Conversations with your Explore agents stay private. Only published files and DECISIONS.md are used.</p>`;
    footer = `<button class="button" data-action="sg-back">Back</button><button class="button primary" data-action="sg-next" ${sg.screens.length && screens.length ? "" : "disabled"}>Review the brief</button>`;
  }
  if (sg.step === 3) {
    const chosen = screens.filter((s) => sg.screens.includes(s.file));
    const stack = SG_STACKS[sg.stack];
    const key = JSON.stringify([sg.stack, sg.screens, sg.questions, repo.sha]);
    if (sg.briefFor !== key) {
      sg.brief = sgBrief(project, repo, sg.stack, chosen, sg.questions.map((i) => questions[i]).filter(Boolean));
      sg.briefFor = key;
      sg.live = false;
      sgLiveBrief(key);
    }
    body = `<p class="sg-lead">Veltic writes this to <code>docs/brief.md</code> in the new repository. Every screen points at an exact mockup version. Edit anything before you start.</p><label class="sg-brief"><span class="sr-only">Build brief</span><textarea id="sg-brief" spellcheck="true" aria-label="Build brief">${esc(sg.brief)}</textarea></label><p class="ask-live sg-live" id="sg-live" ${sg.live ? "" : "hidden"}>${ico("zap", 11)}Drafted with live AI</p><ul class="sg-summary"><li>${ico("git", 13)}Creates <strong>${esc(`${npSlug(project.name)}-${stack.suffix}`)}</strong> · ${esc(stack.stack)}</li><li>${ico("board", 13)}Adds <strong>${chosen.length} screen ${chosen.length === 1 ? "task" : "tasks"}</strong>${sg.questions.length ? ` and <strong>${sg.questions.length} Decision ${sg.questions.length === 1 ? "task" : "tasks"}</strong>` : ""} to the board</li><li>${ico("bookmark", 13)}Pins <strong>${esc(repo.name)}</strong> at ${esc(repo.sha)} as the reference</li></ul>`;
    footer = `<button class="button" data-action="sg-back">Back</button><button class="button primary" data-action="sg-convert">${ico("rocket", 13)}Start building</button>`;
  }
  openDialog(`Start building ${project.name}`, `<div class="sg-wizard" id="sg-wizard">${header}${body}</div>`, footer);
  if (sg.step === 3) document.getElementById("sg-brief")?.focus({ preventScroll: true });
}
function sgBrief(project, repo, stackId, screens, questions) {
  const stack = SG_STACKS[stackId];
  const decisions = sgDecisions(repo);
  const all = sgScreens(repo.files);
  const left = all.filter((s) => !screens.some((c) => c.file === s.file));
  const lines = [
    `# ${project.name}: build brief`,
    "",
    `Converted from ${repo.name} @ ${repo.sha} on ${new Date().toISOString().slice(0, 10)}.`,
    "",
    "## Goal",
    "",
    project.brief || project.description || "Build the product explored in the mockups.",
    "",
    "## Stack",
    "",
    `${stack.name}: ${stack.stack}. Repository ${npSlug(project.name)}-${stack.suffix}.`,
    "",
    "## Screens in scope",
    "",
    ...screens.map((s, i) => `${i + 1}. ${s.title}: match ${repo.name}/${s.file} @ ${s.hash}.`),
    "",
  ];
  if (decisions.length) lines.push("## Decisions so far", "", ...decisions.map((d) => `- ${d.date}: ${d.decision}${d.why ? `. ${d.why}.` : ""}`), "");
  if (questions.length) lines.push("## Open questions", "", ...questions.map((q) => `- ${q} (a Decision task on the board)`), "");
  lines.push("## Out of scope", "", ...(left.length ? left.map((s) => `- ${s.title} (${s.file})`) : ["- Anything not in the screens above."]), "- Mockup sample data; real data comes from the API.", "");
  return lines.join("\n");
}
async function sgLiveBrief(key) {
  const sg = ui.sg;
  if (!(await aiStatus()).chat || ui.sg !== sg || sg.briefFor !== key) return;
  const project = projects().find((p) => p.id === sg.project);
  const repo = sgExploreRepo(project);
  const screens = sgScreens(repo.files).filter((s) => sg.screens.includes(s.file));
  const questions = sg.questions.map((i) => sgQuestions(repo)[i]).filter(Boolean);
  const text = (html) => html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 900);
  const field = document.getElementById("sg-brief");
  if (!field) return;
  const scripted = field.value;
  let touched = false;
  field.addEventListener("input", () => (touched = true), { once: true });
  const live = await aiStream({
    system: `You write concise build briefs for a coding agent turning static mockups into a working app. Write Markdown with exactly these sections: "# ${project.name}: build brief", a one-line provenance "Converted from ${repo.name} @ ${repo.sha}.", "## Goal" (2 or 3 sentences), "## Stack", "## Screens in scope" (a numbered list; for each screen say what it must do, then end the item with the exact reference given, like "match ${repo.name}/mockups/index.html @ abc1234"), "## Decisions so far", "## Open questions", "## Out of scope". Be specific and plain. No emoji. Under 350 words. Never invent references.`,
    messages: [{ role: "user", content: `Brief: ${project.brief || project.description}\nStack: ${SG_STACKS[sg.stack].name} (${SG_STACKS[sg.stack].stack})\nScreens:\n${screens.map((s) => `- ${s.title}: reference "${repo.name}/${s.file} @ ${s.hash}". Content: ${text(s.html)}`).join("\n")}\nDecisions: ${sgDecisions(repo).map((d) => `${d.date} ${d.decision} (${d.why})`).join("; ") || "none"}\nOpen questions: ${questions.join("; ") || "none"}` }],
    maxTokens: 1200,
    temperature: 0.4,
    onDelta: (_, full) => {
      if (touched || ui.sg !== sg || sg.briefFor !== key) return;
      const now = document.getElementById("sg-brief");
      if (now) now.value = full;
    },
  });
  if (touched || ui.sg !== sg || sg.briefFor !== key) return;
  const missing = screens.some((s) => !live?.includes(s.hash));
  sg.brief = live && !missing ? live.trim() : scripted;
  sg.live = Boolean(live && !missing);
  const now = document.getElementById("sg-brief");
  if (now) now.value = sg.brief;
  document.getElementById("sg-live")?.toggleAttribute("hidden", !sg.live);
}
function sgRead() {
  const sg = ui.sg;
  const root = document.getElementById("sg-wizard");
  if (!sg || !root) return;
  const stack = root.querySelector('input[name="sg-stack"]:checked');
  if (stack) sg.stack = stack.value;
  if (root.querySelector('input[name="sg-screen"]')) sg.screens = [...root.querySelectorAll('input[name="sg-screen"]:checked')].map((i) => i.value);
  if (root.querySelector('input[name="sg-question"]')) sg.questions = [...root.querySelectorAll('input[name="sg-question"]:checked')].map((i) => Number(i.value));
  const brief = root.querySelector("#sg-brief");
  if (brief) sg.brief = brief.value;
}
function sgPublish() {
  const project = projects().find((p) => p.id === ui.sg?.project);
  const repo = project && sgExploreRepo(project);
  const pending = project ? sgUnpublished(project, repo) : [];
  if (!pending.length) return;
  for (const { file, content } of pending) repo.files[file] = content;
  repo.sha = Math.random().toString(16).slice(2, 9);
  for (const agent of new Set(pending.map((p) => p.agent)))
    event(agent, `Published ${pending.filter((p) => p.agent === agent).length} files to ${repo.name} main at ${repo.sha} so the project can build from them.`, "system");
  ui.sg.screens = null;
  save();
  sgRender();
  notify(`Published to ${repo.name} main at ${repo.sha}.`);
}
function sgConvert() {
  sgRead();
  const sg = ui.sg;
  const project = projects().find((p) => p.id === sg?.project);
  if (!project || project.stage !== "explore") return;
  const explore = sgExploreRepo(project);
  const stack = SG_STACKS[sg.stack];
  const screens = sgScreens(explore.files).filter((s) => sg.screens.includes(s.file));
  if (!screens.length || stack.disabled) return notify("Choose at least one screen.");
  const brief = String(sg.brief || "").trim() || sgBrief(project, explore, sg.stack, screens, []);
  const name = `${npSlug(project.name)}-${stack.suffix}`;
  const id = npUniqueId(name, (x) => state.repositories.some((r) => r.id === x));
  const repo = {
    id,
    project: project.id,
    name,
    branch: "main",
    sha: Math.random().toString(16).slice(2, 9),
    github: null,
    sync: "none",
    ahead: 0,
    stack: stack.stack,
    description: `${stack.name} built from ${explore.name}`,
    envTemplate: stack.profile,
    files: {
      ...envStarterFiles(name, stack.profile),
      "AGENTS.md": `# Agent instructions for ${name}\n\n- Build the screens listed in docs/brief.md; each one names the exact mockup version to match.\n- The mockups live in ${explore.name} @ ${explore.sha}. Treat them as reference, not as code to copy.\n- Record new decisions in ${explore.name}/DECISIONS.md through a reviewed change.\n`,
      "docs/brief.md": brief.endsWith("\n") ? brief : `${brief}\n`,
    },
  };
  state.repositories.push(repo);
  project.stage = "build";
  project.explore = { repo: explore.id, sha: explore.sha, at: Date.now(), stack: sg.stack, app: repo.id, screens: Object.fromEntries(screens.map((s) => [s.file, { hash: s.hash, title: s.title, html: s.html }])) };
  const created = [];
  for (const s of screens) {
    const task = { id: nextTaskId(project), project: project.id, title: `Build the ${s.title} screen`, description: `Match ${explore.name}/${s.file} @ ${s.hash}. See docs/brief.md in ${name}.`, repos: [repo.id], status: "todo", assignee: state.viewer, priority: "normal", mockup: { repo: explore.id, file: s.file, hash: s.hash, title: s.title } };
    state.tasks.push(task);
    created.push(task.id);
  }
  const questions = sgQuestions(explore);
  for (const i of sg.questions) {
    if (!questions[i]) continue;
    const task = { id: nextTaskId(project), project: project.id, title: `Decide: ${questions[i].replace(/\?$/, "")}?`, description: `Open question from ${explore.name}/DECISIONS.md. Record the answer there when it’s decided.`, repos: [explore.id], status: "todo", assignee: state.viewer, priority: "normal", decision: true };
    state.tasks.push(task);
    created.push(task.id);
  }
  ui.sg = null;
  save();
  closeDialog();
  if (route === "project" && currentProject()?.id === project.id) {
    rerender();
    staggerEntrance();
  } else location.href = href("project", { project: project.id });
  notify(`${project.name} is in the Build stage: ${name} and ${created.length} tasks are ready.`);
}

/* ---------- After conversion ---------- */
function sgMockupState(task) {
  if (!task?.mockup) return null;
  const project = state.projects.find((p) => p.id === task.project);
  const repo = state.repositories.find((r) => r.id === task.mockup.repo);
  const current = repo?.files?.[task.mockup.file];
  const pinned = project?.explore?.screens?.[task.mockup.file];
  return { repo, current, pinned, changed: current === undefined ? "removed" : sgHash(current) !== task.mockup.hash ? "changed" : "" };
}
function sgStageChip(project) {
  if (project.stage === "explore")
    return `<span class="stage-chip">${ico("compass", 11)}Explore stage</span><button type="button" class="stage-action" data-action="sg-open" data-project="${esc(project.id)}">${ico("rocket", 12)}Start building</button>`;
  if (project.stage === "build" && project.explore) {
    const repo = state.repositories.find((r) => r.id === project.explore.repo);
    return `<a class="stage-chip build" href="${href("repository", { repo: project.explore.repo })}" title="Built from these mockups">${ico("bookmark", 11)}Built from ${esc(repo?.name || "mockups")} @ ${esc(project.explore.sha)}</a>`;
  }
  return "";
}
function sgRender_() {
  const project = currentProject();
  if (project?.stage === "explore" && route === "project" && !document.querySelector(".sg-phone-stage"))
    document.querySelector(".project-tabs")?.insertAdjacentHTML("afterend", `<div class="sg-phone-stage"><span>${ico("compass", 12)}Explore stage · mockups only</span><button type="button" class="stage-action" data-action="sg-open" data-project="${esc(project.id)}">${ico("rocket", 12)}Start building</button></div>`);
  for (const card of document.querySelectorAll(".task-card[data-task]")) {
    const task = state.tasks.find((t) => t.id === card.dataset.task);
    if (!task || card.querySelector(".sg-card-chip")) continue;
    const row = card.querySelector(".task-card-repos");
    if (task.decision) row?.insertAdjacentHTML("beforeend", `<span class="sg-card-chip decision">${ico("flag", 10)}Decision</span>`);
    const m = sgMockupState(task);
    if (m) row?.insertAdjacentHTML("beforeend", `<span class="sg-card-chip mockup ${m.changed ? "changed" : ""}" title="${m.changed ? "The mockup changed after conversion" : `Pinned to ${task.mockup.file} @ ${task.mockup.hash}`}">${ico(m.changed ? "alert" : "eye", 10)}${m.changed === "changed" ? "Mockup changed" : m.changed === "removed" ? "Mockup removed" : "Mockup"}</span>`);
  }
  const repo = currentRepo();
  if (route === "repository" && repo) {
    const project = state.projects.find((p) => p.explore?.repo === repo.id);
    if (project && !document.querySelector(".sg-reference")) document.querySelector(".repository-header")?.insertAdjacentHTML("beforeend", `<p class="sg-reference">${ico("bookmark", 12)}Reference for ${esc(project.name)}’s build, pinned at ${esc(project.explore.sha)}${repo.sha !== project.explore.sha ? ` · main has moved to ${esc(repo.sha)}` : ""}.</p>`);
  }
}
function sgDialog(title) {
  const form = dialog.querySelector('#st-form[data-scope="project"][data-section="general"]');
  const settingsProject = form && projects().find((p) => p.id === form.dataset.id);
  if (settingsProject?.stage && !dialog.querySelector(".sg-settings-row")) {
    const row = settingsProject.stage === "explore"
      ? stRow("Stage", "Explore: mockups, notes and decisions only. Start building when the idea settles.", `<button type="button" class="button small" data-action="sg-open" data-project="${esc(settingsProject.id)}">${ico("rocket", 12)}Start building</button>`)
      : settingsProject.explore
        ? stRow("Stage", `Build, from ${esc(state.repositories.find((r) => r.id === settingsProject.explore.repo)?.name || "mockups")} @ ${esc(settingsProject.explore.sha)}.`, "")
        : "";
    if (row) dialog.querySelector(".st-related")?.insertAdjacentHTML("afterbegin", row.replace('class="st-row"', 'class="st-row sg-settings-row"'));
  }
  const task = state.tasks.find((t) => t.id === title && canAccessProject(t.project));
  const m = sgMockupState(task);
  const body = dialog.querySelector(".dialog-body");
  if (!task || !body || body.querySelector(".sg-task-mockup")) return;
  if (task.decision) body.querySelector("#task-form")?.insertAdjacentHTML("afterend", `<div class="notice sg-decision">${ico("flag", 13)}<span>A Decision task from DECISIONS.md. Record the answer there through a reviewed change, then mark this done.</span></div>`);
  if (!m) return;
  const pinned = m.pinned?.html;
  body.querySelector("#task-form")?.insertAdjacentHTML(
    "afterend",
    `<section class="sg-task-mockup" aria-label="Mockup"><header><strong>${ico("eye", 13)}Mockup</strong><span class="meta">${esc(m.repo?.name || "")}/${esc(task.mockup.file)} @ ${esc(task.mockup.hash)}</span></header>${m.changed ? `<p class="sg-changed" role="status">${ico("alert", 12)}${m.changed === "removed" ? "This mockup was removed from the explore repository after conversion." : "This mockup changed after conversion. Check whether the task still matches."}</p>` : ""}<div class="sg-compare ${m.changed === "changed" ? "two" : ""}">${pinned ? `<figure>${sgThumb(pinned, "Converted version")}<figcaption>${m.changed ? "Converted version" : "Pinned version"}</figcaption></figure>` : ""}${m.changed === "changed" ? `<figure>${sgThumb(m.current, "Current version")}<figcaption>Now in main · ${esc(sgHash(m.current))}</figcaption></figure>` : ""}</div></section>`,
  );
}
function sgAction(el) {
  const { action } = el.dataset;
  if (action === "sg-open") return sgOpen(el.dataset.project), true;
  if (!action.startsWith("sg-") || !ui.sg) return false;
  sgRead();
  if (action === "sg-next") {
    if (ui.sg.step === 2 && !ui.sg.screens.length) return notify("Choose at least one screen."), true;
    ui.sg.step += 1;
    sgRender();
  }
  if (action === "sg-back") {
    ui.sg.step -= 1;
    sgRender();
  }
  if (action === "sg-publish") sgPublish();
  if (action === "sg-convert") sgConvert();
  return true;
}
document.addEventListener("change", (e) => {
  const input = e.target.closest?.("#sg-wizard input");
  if (!input || !ui.sg) return;
  sgRead();
  if (input.name === "sg-stack") for (const option of document.querySelectorAll(".sg-option")) option.classList.toggle("is-selected", option.querySelector("input").checked);
  if (input.name === "sg-screen") {
    input.closest(".sg-screen")?.classList.toggle("is-selected", input.checked);
    const legend = document.querySelector(".sg-screens legend .meta");
    if (legend) legend.textContent = `${ui.sg.screens.length} of ${document.querySelectorAll('input[name="sg-screen"]').length}`;
    const next = dialog.querySelector('[data-action="sg-next"]');
    if (next) next.disabled = !ui.sg.screens.length;
  }
});

(window.MVP_FEATURES ||= []).push({ render: sgRender_, dialog: sgDialog, action: sgAction });
