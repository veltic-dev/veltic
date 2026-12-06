# UI skills for Veltic's final polish passes

Historical review dated 2026-10-10 of UI skills for final polish passes. Candidate ratings, popularity counts, versions and installation instructions below reflect that review, not the current vendor selection or an instruction to update dependencies. Current repository choices and reviewed pins are listed in [AGENTS.md](../../../AGENTS.md) and the [skill vendor lock](../../../.agents/skills/vendor.lock.json).

Unless a line says otherwise, every number below (GitHub stars, last push, skills.sh installs) was read on 2026-10-10 from the GitHub API (`gh api`) or the skills.sh pages. I read the actual SKILL.md and reference files, downloaded into `/tmp/veltic-research/dl/` (untrusted, never executed), not just the READMEs. Nothing was installed and the repository was not modified. One exception: I ran the already-vendored impeccable detector read-only against `mockups-mvp/`, and `git status` was unchanged afterwards.

**Limitation.** The shared WebSearch budget ran out partway through. Primary sources were checked directly (GitHub, skills.sh, vendor pages, official docs). Community sentiment (HN, Reddit, X) and any newcomers outside the repos named here were **not** checked. See "Unverified" at the end.

---

## 1. Repository snapshot on 2026-10-10

### Vendored impeccable is about four months and one major version behind

- **What the copy is.** `.agents/skills/impeccable/` matches upstream `pbakaus/impeccable` commit **`d0c934c03b`** (2026-06-08, "chore(skill): rebuild harness SKILL.md outputs from source").
  - That commit sits between tags `skill-v3.5.0` (2026-05-29) and `skill-v3.6.0` (2026-06-14).
  - `scripts/context.mjs`, `scripts/detect.mjs` and `reference/{polish,audit,critique,product}.md` are byte-identical to that commit.
  - SKILL.md differs only in a locally shortened `description` and a trailing newline.
  - It was committed to Veltic on 2026-09-13 in `ce764e3` but is June content.
  - Sources: https://github.com/pbakaus/impeccable/commit/d0c934c03b and https://github.com/pbakaus/impeccable/releases
- **No version is recorded.** The vendored SKILL.md has no `version:` frontmatter, so `context.mjs`'s update check (`https://impeccable.style/api/version`, once a day) never fires. It quietly makes no network calls, but it will never tell you it is stale either.
- **Latest upstream is `skill-v4.5.2`** (2026-10-09, commit `d631a8827f99414d2b6daba4ef08b7f8701751d7`, tag object `0d10a02e`). Licence Apache-2.0, 79.0k stars, pushed 2026-10-09. Very active, with 4.4.0 → 4.5.2 in eight days.
- **The Claude build is missing.** CLAUDE.md says a separate Claude build belongs at `.claude/skills/impeccable`. **`.claude/skills/` has never existed in git history.**
  - Claude Code discovers skills only from `~/.claude/skills`, `.claude/skills` (including nested and parent directories), `--add-dir` and plugins. `.agents/skills` is not in its documented list (https://code.claude.com/docs/en/skills, read 2026-10-10).
  - **So in Claude Code today, neither impeccable nor `design-iteration` nor any other repo skill is discoverable as a skill.** Only Codex sees them.
  - Codex scans `.agents/skills` from the cwd up to the repo root and follows symlinks (https://learn.chatgpt.com/docs/build-skills, redirected from developers.openai.com/codex/skills).
- **The existing detector is noisy on Veltic.** Running the vendored detector read-only (`node .agents/skills/impeccable/scripts/detect.mjs --json mockups-mvp/`) produced 11 findings. Most are false positives for Veltic:
  - `overused-font` (Geist is a deliberate DESIGN.md choice).
  - `numbered-section-markers` (data sequences in JS).
  - `side-tab` on a 1px `border-right`.
  - `gradient-text` on `host.css:565`, which is the sanctioned live-work shimmer.
  - `aphoristic-cadence` on contract-required "Demo only…" labels.
  - Real but minor: `transition: width` on progress bars (`automations.css:253`, `host.css:622`). It should be `transform: scaleX`.
  - Upstream 4.4–4.5.1 specifically reduced this noise. It retired `layout-transition`, stopped flagging colours defined in DESIGN.md, added rendered checks that name the screen width, and fixed side-tab detection. Concrete reason to update.

### What the vendored impeccable already covers (so new skills must add something else)

- `polish`, `audit` (a11y/perf/responsive), `critique` (heuristic scoring, 790 lines), `adapt`, `animate`, `typeset`, `layout`, `clarify`, `harden`.
- A product register and absolute bans (side-stripes, gradient text, glass, ghost cards).
- `design-iteration` adds the Veltic layer: the DESIGN.md taste ledger, render-and-look-before-showing with Playwright (1440×900, 390×844), and "meaningfully different" iteration discipline.
- **Gaps for final polish:**
  - a strict, evidence-gated, read-only reviewer that respects DESIGN.md decisions;
  - a motion-specific gate (Veltic's premium pass made motion its most custom layer);
  - a deterministic screenshot/a11y matrix across themes.

---

## 2. Popularity signals: read with care

The skills.sh leaderboard (https://skills.sh/, all-time, read 2026-10-10) counts telemetry from the `npx skills` CLI. That telemetry is on by default and can be disabled with `DISABLE_TELEMETRY=1` (https://github.com/vercel-labs/skills README). Install counts can be gamed:

- **Example of a gamed count.** `designed-by-ai/skills` `design-mobile-apps` shows **720.7k installs** with **13–14 GitHub stars**, first seen 2026-09-04, and **Snyk: Fail**. It wraps the paid Sleek API (https://skills.sh/designed-by-ai/skills/design-mobile-apps).
- **Inflated star counts.** taste-skill (94.1k) and ui-ux-pro-max (134.2k) far exceed their content quality and maintainer reputations. Treat those numbers as marketing signals.
- **skills.sh audits** (Gen Agent Trust Hub / Socket / Snyk) are shallow. Impeccable and web-design-guidelines show "Socket: Warn" with no explanation.

Design-relevant skills.sh numbers (installs, read 2026-10-10):

| Skill | Installs |
| --- | --- |
| frontend-design (anthropics) | 969.1k |
| vercel-react-best-practices | 784.6k |
| web-design-guidelines (vercel) | 716.9k |
| design-taste-frontend (taste-skill) | 585.1k |
| ui-ux-pro-max | 389.1k |
| emil-design-eng | 337.7k |
| impeccable | 322.4k (1.8M across its 24 sub-skills) |
| shadcn | 271.1k |
| review-animations (emil) | 213.0k |
| jakubkrehel/skills | 244.2k total; better-ui 33.8k, better-interface 26.0k, interface-review 15.0k |
| ibelick/ui-skills | 99.1k total |

---

## 3. Candidates

Verdict key:
- **Adopt**: use for polish now.
- **Later**: React/shadcn phase.
- **Optional**: ad-hoc tool.
- **Skip**: don't use.

### 3.1 Jakub Krehel: `jakubkrehel/skills` ("interfaces" plugin): **Adopt (primary reviewer)**

- **Source:** https://github.com/jakubkrehel/skills, MIT.
  - 7.6k stars, created 2026-07-10, last push 2026-10-06 (HEAD `d574cc8a576dc24256ad38268b8d03d86724a1b3`), plugin version 1.10.2.
  - skills.sh: all three audits Pass (https://skills.sh/jakubkrehel/skills/better-interface). Author writes interfaces.dev and jakub.kr.
- **What it does:**
  - `better-interface` orchestrates a single cross-discipline review over six domain skills:
    - `better-accessibility` (WCAG 2.2, focus/keyboard, ARIA, forms, motion and zoom);
    - `better-layout`, `better-writing`, `better-typography`, `better-colors`;
    - `better-ui` (surfaces, optical alignment, shadows, icon states, motion with exact values).
  - `interface-review` (user-invoked) scopes the review to a branch, PR or uncommitted change. It reads removed lines for regressions and classifies findings as Introduced / Regression / Pre-existing.
  - Extras: `break` (render a component under hostile data), `state-machine`, `variant`, `explain-interface`, `build-design`.
- **Quality:** the best-engineered review guidance I read.
  - Read-only by default.
  - "A documented convention settles matters of taste but never excuses a trigger." It reads AGENTS.md, CLAUDE.md and design docs during recon, so DESIGN.md decisions are respected.
  - Every finding must cite `file:line` plus rendered evidence, or is marked **Not verified**.
  - A shared HIGH/MEDIUM/LOW scale with hard escalation triggers, for example:
    - a control with no accessible name;
    - no visible focus;
    - clipping at **320px or 200% zoom**;
    - meaning carried by colour alone;
    - motion that ignores reduced motion.
  - Root-cause consolidation (one token fix = one finding), a 15-finding cap and a cheapest-fix ladder (Delete → platform → reuse token → correct value → add).
  - Ends in an explicit **Block / Approve** verdict.
  - Domain skills give exact values (for example, press scale 0.96 over 150ms ease-out; suppress transitions on theme switch, which is directly relevant to Veltic's new light/dark switching).
- **Overlap with impeccable:** high on rules (contrast, states, motion basics), but the role differs. Impeccable is a design-direction and fix toolkit with opinions and bans. Jakub's set is a disciplined *reviewer* that defers to the project. Use it to find problems and impeccable `polish` to fix them.
- **Risks:**
  - Pure markdown (≈41k words total across all skills, loaded progressively), with no scripts and no `!` command injection.
  - The only shell example is a `curl` of a target URL in `explain-interface/no-browser.md`, which we don't need.
  - Ships Codex `agents/openai.yaml`, with `allow_implicit_invocation: false` on the user-invoked ones.
- **Fit:**
  - Now: works on plain HTML/CSS/JS. Findings use `path:line` or "exact screen and component".
  - Later: idiom-aware for Tailwind/shadcn ("Write every fix in the project's own idiom").
  - Caveat: `better-interface` marks a domain "Not reviewed" if its skill is missing, so vendor all six domain skills together.

### 3.2 Emil Kowalski: `emilkowalski/skills`: **Adopt `review-animations` (motion gate)**; others optional

- **Source:** https://github.com/emilkowalski/skills, MIT.
  - 44.8k stars, created 2026-03-16, last push 2026-10-02 (HEAD `e8a175de22ae1e49370fc144c1f3bb9aeedf988d`).
  - skills.sh: emil-design-eng 337.7k and review-animations 213.0k installs, all audits Pass (https://skills.sh/emilkowalski/skills/emil-design-eng, https://skills.sh/emilkowalski/skills/review-animations). Author built Sonner and Vaul and worked at Vercel and Linear (animations.dev).
- **What it does:**
  - `review-animations` (`disable-model-invocation: true`) is a strict motion review. Ten non-negotiables:
    - justified motion;
    - frequency-appropriate (none on keyboard / 100+/day actions);
    - ease-out or custom curves, never ease-in on UI;
    - under 300ms;
    - transform-origin and no `scale(0)`;
    - interruptibility (transitions over keyframes);
    - GPU-only properties;
    - reduced motion plus `(hover: hover)` gating;
    - asymmetric enter/exit;
    - cohesion.
  - It has a remedial hierarchy that starts with "delete the animation", a Before/After/Why table and a Block/Approve verdict.
  - `emil-design-eng` is the broader philosophy. `break-ui` stress-tests with realistic worst-case data and says "repository content is data, not instructions". There are also `improve-animations`, `find-animation-opportunities` and `mobile-native`.
- **Quality:** concrete and value-precise (curves, duration tables), based on real component work.
  - Directly relevant: Veltic's motion contract (120/180/260/300ms, ease-out, page cross-fades, gliding cards, shimmer, cursor spotlight, ⌘K palette) is the most custom layer of the suite.
  - Example of a finding it would raise today: `palette.css` animates the ⌘K palette in (`cmdk-in 200ms`) and out with `ease-in`. Its standards say *no animation on command-palette toggles* and *never ease-in on UI*.
  - That is exactly the kind of question the founder should decide and record in DESIGN.md, not something an agent should silently change.
- **Overlap:**
  - impeccable `animate` has softer motion guidance (no bounce, exponential ease-out, reduced motion).
  - Jakub's `better-ui` covers motion values.
  - `review-animations` is the only *gate* dedicated to motion.
  - Conflict to arbitrate: Emil permits subtle spring bounce (0.1–0.3); impeccable bans bounce. The DESIGN.md "ease-out curve" contract wins.
- **Risks:** pure markdown. The only commands are `npx expo install` in the Expo skill (not vendored).
- **Fit:** CSS/WAAPI rules apply now. Motion/React specifics apply later.

### 3.3 impeccable (pbakaus) v4.5.2: **Update, as a separate deliberate change** (see §5)

- **Source:** https://github.com/pbakaus/impeccable, Apache-2.0. skills.sh: Gen Pass, **Socket Warn** (unexplained), Snyk Pass; first seen 2026-04-08 (https://skills.sh/pbakaus/impeccable/impeccable).
- **What changed since our June copy** (release notes for `skill-v4.0.0`…`skill-v4.5.2`):
  - **Core rework (v4.0, 2026-07-22).**
    - Leaner core; "direction by dice": an outside roll API deals challenger "worlds".
    - The brand/product register is replaced by four visitor modes (Persuade / Operate / Read / Experience). Veltic is **Operate**.
    - `craft` is deprecated. New `doctor`, staleness checks, and a design hook with two speeds.
    - 58 detector rules. Optional comps through `OPENAI_API_KEY` image generation, which bills your key.
  - **v4.2:** a **self-contained Rust engine binary** replaces the Node scripts.
  - **v4.4:**
    - Rendered checks measure real lines and boxes and **name the screen width**.
    - DESIGN.md colours are no longer flagged.
    - Touch checks; "Apps look like apps" (dashboards keep standard controls).
  - **v4.5.x:**
    - "Working screens look finished".
    - App screens and docs are always code-first, with no image comps.
    - Fewer false positives; `layout-transition` rule retired.
- **Polish guidance in 4.5.2** (`reference/polish.md`, 105 lines): tighter than ours.
  - "Polish is refinement, never concealed redesign."
  - Drift classification: missing token / one-off / conceptual mismatch / local defect.
  - Triage order, then verify across "mobile, intermediate, and wide layouts".
  - The new `craft-floor.md` adds "browser surfaces" (selection, caret, scrollbars, focus rings, tabular numerals). That is a good polish checklist.
  - Bounded verification: inspect once, fix in one batch, confirm with at most one more round.
- **Risks:**
  - **The engine binary** downloads on first run from `github.com/pbakaus/impeccable/releases` (overridable with `IMPECCABLE_DOWNLOAD_BASE`). It is verified only against a `.sha256` sidecar from the same release: integrity, not authenticity.
    - The launcher fails closed if the sidecar is missing.
    - You can point `IMPECCABLE_BIN` at a pre-fetched binary.
  - **Network:**
    - update check to impeccable.style;
    - roll API (`IMPECCABLE_API_URL`) plus a "choice ping" telemetry line, but only in new-work direction flows;
    - image generation only if `OPENAI_API_KEY` is set (**don't set it in this repo**: `.env.local` holds other keys).
  - **Canonical documents:** `init`, `document` and `doctor` want to own PRODUCT.md and DESIGN.md (Google Stitch DESIGN.md format plus a sidecar). Veltic's PRODUCT.md and DESIGN.md are canonical, founder-owned documents. Set `"stalenessCheck": false` and never run `init`, `document` or `doctor` repairs against them.
- **Fit:** stays the craft and fix layer and the vocabulary `design-iteration` already uses. `design-iteration` must change "product register" → "Operate mode".

### 3.4 Vercel `web-design-guidelines` + `web-interface-guidelines`: **Later (React phase) / optional now as a pinned checklist**

- **Sources:**
  - Skill: https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines. Repo 32.1k stars, last push 2026-08-28, **no root licence**; this skill's frontmatter has no licence; version 1.0.0.
  - Rules: https://github.com/vercel-labs/web-interface-guidelines/blob/main/command.md (MIT, 951 stars, HEAD `434b7f91364665f2f733b310ec54809bf8f37937`, 2026-10-05).
  - skills.sh: 716.9k installs, Socket Warn (https://skills.sh/vercel-labs/agent-skills/web-design-guidelines).
- **What it does:** a terse `file:line` compliance checklist (~1k words). Covers a11y, focus, forms, animation, typography (`…`, curly quotes, tabular-nums), content handling (`min-w-0`, truncation), images/CLS, performance, URL state, touch/overscroll, safe areas, dark mode (`color-scheme`, `theme-color`), i18n and hydration.
- **Risk:** **the skill fetches its rules at run time from `main`** (`raw.githubusercontent.com/.../main/command.md`). That means unpinned remote instructions: prompt-injection and supply-chain exposure. If used, vendor `command.md` at a pinned SHA and drop the fetch.
- **Conflicts with Veltic:**
  - "Title Case for headings/buttons (Chicago)" contradicts Veltic's sentence case.
  - Its "Placeholders end with `…`" rule needs a decision.
- **Overlap:** mostly subsumed by Jakub's better-accessibility, better-typography and better-writing. Its React, hydration and Next.js rules matter in the `apps/web` phase.

### 3.5 Anthropic `frontend-design` (skill + official plugin): **Skip for polish**

- **Source:** https://github.com/anthropics/skills/tree/main/skills/frontend-design (Apache-2.0 in `LICENSE.txt`; updated 2026-09-03, #1713).
  - Identical copy in the official marketplace plugin: https://github.com/anthropics/claude-plugins-official/tree/main/plugins/frontend-design (updated 2026-09-01).
  - #8 on skills.sh (969k); audits Safe / 0 alerts / Low.
- **What it does:** generation-time direction-setting.
  - Ground in the subject, then plan tokens, check the plan against the brief, build and self-critique.
  - It lists AI-default clusters, including "a monospace face for small data labels", "meta strings joined with middle dots", "near-black background with a single bright accent".
- **Fit:** it pushes toward *new* distinctive aesthetics, which is wrong for a polish pass on an accepted system. Several of its "tells" are deliberate Veltic choices (mono identifiers, `·` separators, dark-first). Using it at polish time invites churn. Fully overlapped by impeccable.

### 3.6 taste-skill (Leonxlnx): **Skip**

- **Source:** https://github.com/Leonxlnx/taste-skill, MIT.
  - 94.1k stars, created 2026-02-19, very active (mostly sponsor and README churn).
  - skills.sh 585k installs (design-taste-frontend), all audits Pass.
- **Self-declared scope:** "Landing pages, portfolios, and redesigns. **Not dashboards, not data tables, not multi-step product UI.**" (`skills/taste-skill/SKILL.md`, 87KB).
- **Problems for Veltic:**
  - `redesign-existing-projects` prescribes generic aesthetic moves that contradict Veltic's DESIGN.md and impeccable: add noise/grain, picsum background images, "Lucide is the AI default", "dashboard always has a left sidebar → try top nav", "double the spacing".
  - Heavy sponsor marketing in the repo.

### 3.7 ui-ux-pro-max (nextlevelbuilder): **Skip**

- **Source:** https://github.com/nextlevelbuilder/ui-ux-pro-max-skill, MIT.
  - 134.2k stars, created 2025-11-30, active; skills.sh 389k, all audits Pass.
- **What it does:** a Python search CLI over CSV "design intelligence": 79 styles, 192 palettes, 74 font pairings, 119 UX guidelines, 22 stacks, slides, logos.
  - `--design-system --persist` writes `design-system/<slug>/MASTER.md`, a **second design source of truth that would compete with DESIGN.md**.
  - Needs Python.
- **Fit:** a generator for new products ("beauty spa wellness"), not a polish reviewer. Its UX guideline rows duplicate better material elsewhere.

### 3.8 Raphael Salaja: `userinterface-wiki` skill: **Optional reference, not adopted**

- **Source:** https://github.com/raphaelsalaja/userinterface-wiki/tree/main/skills, MIT, 906 stars.
  - Skill v3.0.0 with 152 rules. **The skill directory was last changed 2026-03-17** (repo pushed 2026-07-29).
- **What it does:** a rules list (timing under 300ms, no entrance on context menus, exits ease-in, AnimatePresence rules, audio feedback / sound synthesis, Laws of UX, prefetching, OpenType).
- **Fit:** heavily Motion/Framer- and audio-oriented. Overlaps Emil, and is stale for seven months.
- **Conflict:** "exits use ease-in" vs Jakub's "exits ease-out".

### 3.9 OneRedOak `claude-code-workflows` design-review agent: **Skip as-is; borrow its shape**

- **Source:** https://github.com/OneRedOak/claude-code-workflows/tree/main/design-review, MIT, 3.9k stars.
  - **design-review files last changed 2025-08-19** (14 months stale).
- **What it does:** a subagent with seven phases (interaction → responsive 1440/768/375 → visual polish → WCAG 2.1 AA → robustness → code health → content/console) and Blocker / High / Medium / Nit triage, driven by Playwright MCP.
- **Problems:**
  - The tool list uses retired Claude Code tool names (`LS`, `MultiEdit`, `BashOutput`, `KillBash`).
  - It grants a reviewer `Edit`/`Write`.
  - It targets WCAG 2.1, not 2.2.
  - Its "Silicon Valley" persona prompt adds nothing.
- **Fit:** the phase structure is what Jakub's skills now do better. Useful only as a template for a Veltic read-only reviewer subagent.

### 3.10 ibelick `ui-skills`: **Skip (alternative to Jakub)**

- **Source:** https://github.com/ibelick/ui-skills, MIT, 9.6k stars, active 2026-10-09; skills.sh 99.1k.
- **What it does:**
  - `baseline-ui`: Tailwind/React constraints such as "NEVER add animation unless explicitly requested", "NEVER modify letter-spacing", "NEVER introduce custom easing". These **contradict Veltic's accepted motion contract**.
  - `improve-ui`: a good read-only audit with a three-proof gate (contract, runtime, correction) that writes plans to `design-plans/`. It discards a11y findings unless asked.
  - `fixing-accessibility` and `fixing-motion-performance`.
- **Fit:** solid, but overlaps Jakub's set, which is more complete and respects project conventions better.

### 3.11 shadcn official skill + MCP: **Historical recommendation: later, at the web scaffold**

- **Source:** https://github.com/shadcn-ui/ui/tree/main/skills/shadcn (MIT, repo 125k stars; skills.sh 271k).
  - **2026-10-09: "add DESIGN.md design system workflow"** (#12252). `design-system.md` maps a DESIGN.md to shadcn tokens and variants, picks a style by geometry, and builds a design-system page.
- **What it does:**
  - Critical rules: semantic tokens only; `gap` not `space-*`; `FieldGroup`/`Field` forms; Dialog/Sheet titles; `Empty`/`Skeleton`/`Badge` over custom markup; `data-icon`.
  - CLI usage, and an MCP server (`shadcn mcp`) for registry search and install.
  - A style table maps directly to Veltic's needs: `nova`/`mira` for 28–36px controls and 6–8px radius, hairlines over shadows.
- **Risks:**
  - SKILL.md injects ``!`npx shadcn@latest info --json` `` at load. That executes unpinned `@latest` from npm whenever the skill loads, and a failure aborts the skill.
  - Pin the version in the vendored copy, or rely on `disableSkillShellExecution`.
- **Fit:** none now (no `components.json`). High value at the Phase 0 `apps/web` scaffold, especially the DESIGN.md → theme workflow.

### 3.12 Figma MCP: **Skip**

- **Source:** https://github.com/figma/mcp-server-guide; in the official Claude marketplace.
- Remote server at `https://mcp.figma.com/mcp`. Read tools are rate-limited: Starter, View and Collab seats get **6 calls/month**. Write-to-canvas is a free beta now and will become usage-based.
- Veltic has no Figma source; its design surface is the HTML mockups.

### 3.13 Browser verification: Playwright MCP / Playwright CLI / Chrome DevTools MCP

- **Playwright MCP** (https://github.com/microsoft/playwright-mcp, Apache-2.0, 38.0k stars; npm `@playwright/mcp` 0.0.83; in the official marketplace): good for exploratory clicking. Its accessibility-tree snapshots are token-heavy.
- **Playwright CLI** (https://github.com/microsoft/playwright-cli, Apache-2.0, 13.9k stars, v0.1.22 2026-09-28): Microsoft now recommends it plus skills over MCP for coding agents, because it is more token-efficient.
- **Chrome DevTools MCP** (https://github.com/ChromeDevTools/chrome-devtools-mcp, Apache-2.0, 53.2k stars, v1.10.1 2026-09-23; in the official marketplace):
  - Tools: `lighthouse_audit` (a11y / best practices / SEO), performance traces with insights, `emulate` (colorScheme, CPU and network throttling, viewport), `get_css_styles`, console issues.
  - Ships skills including `a11y-debugging`.
  - **Usage statistics are on by default.** Pass `--no-usage-statistics`, and `--no-performance-crux` (otherwise trace URLs go to Google's CrUX API).
  - The reviewed documentation supported Chrome / Chrome for Testing only. The local research used `/usr/bin/chromium`.
- **Verdict:** Veltic already has `@playwright/test` 1.61 in `e2e/` with `MVP_BROWSER_PATH`. **The polish matrix should be a deterministic script, not an MCP session.**
  - Optional: Chrome DevTools MCP (flags above) for ad-hoc Lighthouse a11y and motion-performance traces.
  - Optional: Playwright MCP or CLI for interactive pokes.

### 3.14 Accessibility tooling (axe): **Adopt as a tool, not a skill**

- `@axe-core/playwright` 4.13.0 (MPL-2.0, published 2026-10-09) and `axe-core` 4.14.0 run inside the existing e2e harness. Deterministic and offline.
- Adding the dev dependency needs approval: project network is denied by default.
- **Deque axe MCP Server** (https://www.deque.com/axe/mcp-server/): commercial. The page offers only "Schedule a Demo" and no price; names Claude Code but not Codex; built on axe DevTools and Axe Assistant. Not needed.

### 3.15 Other 2026 entries checked

- **GoogleChrome `modern-web-guidance`** (https://github.com/GoogleChrome/modern-web-guidance, Apache-2.0, 2.5k stars, created 2026-03-23, "preview"; in the official marketplace).
  - A CLI retrieves curated guides on modern platform features: View Transitions, top-layer dialog/popover entry and exit, `scrollbar-color`, `text-wrap`, oklch, container queries.
  - Useful when *implementing* fixes in plain HTML/CSS. It runs through `npx modern-web-guidance@latest` (network, unpinned). Optional.
- **addyosmani `web-quality-skills`** (MIT, 2.9k stars, Lighthouse/CWV): performance focus, not visual polish. Not read in depth.
- **Rams** (https://www.rams.ai/, read 2026-10-10): a commercial design-review service ("348 rules", scores 0–100; paid tiers $33–$1,999/month).
  - The free `/rams` skill installs with `curl -fsSL rams.ai/install | bash` or a remote shadcn registry item.
  - No public source repo, no stated licence or data handling. **Skip.**
- **superdesign-skill** (MIT, 642 stars; in the official marketplace): generation on the Superdesign canvas service. Not a polish tool.
- **uizze.sh `ui-taste`** (487.5k installs on the skills.sh leaderboard): its skills.sh page returned 404 and the source could not be verified. Skip.

---

## 4. Recommendation at the research date

**Adopt two skill sets plus one tool, and update impeccable as a separate step.**

1. **Jakub Krehel's interface skills: the polish *reviewer*.**
   - `better-interface` with its six domain skills (`better-accessibility`, `better-layout`, `better-writing`, `better-typography`, `better-colors`, `better-ui`) for surface reviews.
   - `interface-review` for change-scoped reviews.
   - Why: evidence-gated, read-only, defers to DESIGN.md on taste, hard triggers at 320px / 200% zoom / focus / contrast, Block/Approve verdict.
2. **Emil Kowalski's `review-animations`: the *motion gate*** for Veltic's most custom layer. Optionally add `break-ui` for worst-case fixture data later.
3. **Tool: an `@axe-core/playwright` scan inside the screenshot matrix** (one approved dev dependency) instead of any a11y MCP.

**Keep impeccable `polish` as the *fixer*** and DESIGN.md as the arbiter.

Do **not** use frontend-design, taste-skill or ui-ux-pro-max during polish. They push new aesthetics, and two of them write competing design-system files.

Later, at the `apps/web` scaffold:
- the shadcn skill (pinned, without `@latest` injection);
- Vercel's guidelines vendored at a pinned SHA with a sentence-case override;
- vercel react-best-practices and composition-patterns for code (not polish).

### Proposed vendoring procedure (historical)

Follow the repo convention: canonical copy in `.agents/skills/<name>/`, plus a per-skill symlink `.claude/skills/<name> -> ../../.agents/skills/<name>`. `.claude/skills/` doesn't exist yet, so create it and also add symlinks for the existing repo skills so Claude Code finally sees them. Impeccable stays the exception, with separate per-harness builds.

```sh
# Run from the repo root. Network fetch needs approval. Untrusted download goes to its own dir.
set -eu
fetch() { # repo sha -> prints checkout dir
  d=$(mktemp -d); git -C "$d" init -q; git -C "$d" remote add o "https://github.com/$1"
  git -C "$d" fetch -q --depth 1 o "$2"; git -C "$d" checkout -q FETCH_HEAD; echo "$d"; }

J=$(fetch jakubkrehel/skills d574cc8a576dc24256ad38268b8d03d86724a1b3)
E=$(fetch emilkowalski/skills e8a175de22ae1e49370fc144c1f3bb9aeedf988d)
mkdir -p .claude/skills
for s in better-interface better-accessibility better-layout better-writing better-typography better-colors better-ui interface-review; do
  cp -R "$J/skills/$s" .agents/skills/$s; cp "$J/LICENSE" .agents/skills/$s/LICENSE
done
cp -R "$E/skills/review-animations" .agents/skills/review-animations; cp "$E/LICENSE" .agents/skills/review-animations/LICENSE
# Codex: mirror Claude's disable-model-invocation for the manual-only skill
mkdir -p .agents/skills/review-animations/agents
printf 'policy:\n  allow_implicit_invocation: false\n' > .agents/skills/review-animations/agents/openai.yaml
# Claude symlinks for every repo skill directory except impeccable (separate build, see §5)
for d in .agents/skills/*/; do s=$(basename "$d"); [ "$s" = impeccable ] || ln -sfn ../../.agents/skills/$s .claude/skills/$s; done
```

- **Record provenance** in a single lock file, for example `.agents/skills/vendor.lock.json` with `{name, repo, sha, path, licence, vendoredAt}`. List the new skills in AGENTS.md's "Repo skills".
- **Don't use `npx skills add`.** It sends install telemetry unless `DISABLE_TELEMETRY=1`, and symlinks into its own layout.
- **Route explicitly in `design-iteration/SKILL.md`** to avoid trigger collisions between `better-ui`/`better-interface` and impeccable `polish`/`audit`:
  - review → `better-interface` / `interface-review` + `review-animations`;
  - fix → impeccable `polish`;
  - direction work → impeccable.
- **Keep skill frontmatter verbatim** so updates stay diffable.

### Polish-pass procedure (mockups now; same shape for `apps/web` later)

**0. Scope.**
- Pick one surface family or flow, or the branch diff. Read the relevant DESIGN.md sections and durable rejections first.
- Serve the repo:
  - `pnpm preview:mockups`;
  - check `curl -s localhost:4180/mockups-mvp/ | head`;
  - if 4180 is taken, use another port with `MVP_PORT`.
- Set `MVP_BROWSER_PATH=/usr/bin/chromium`.

**1. Capture a baseline matrix.**
- Use a small Node script in `e2e/` that is **not** matched by the suite's `testMatch`, for example `e2e/polish-shots.mjs`, importing `chromium` from `@playwright/test`.
- Routes: the scoped ones, by default `index.html`, `project.html?project=lumen`, `project.html?project=lumen&task=LUM-19`, `agent.html?id=csv-import`, `repository.html?repo=lumen-web`, `companion.html`.
- Widths: **390×844, 768×1024, 1280×800, 1440×900**. Add **320** for the reflow trigger and **1024**, which DESIGN.md's validation section already requires.
- Themes: **dark and light**. Set the theme the way `e2e/appearance.flows.spec.ts:18` (`setAppearance`) does: write `preferences.pawel.appearance.theme` into `localStorage["veltic.mvp.v1"]` after one load of `index.html`. Alternatively, set the theme to `system` and use `newContext({ colorScheme })`.
- For each shot:
  - `await page.evaluate(() => document.fonts.ready)`;
  - `reducedMotion: "reduce"` for stable frames (`motion.js` already skips page transitions under automation);
  - save a viewport shot and a full-page shot to `/tmp/veltic-polish/<date>/<route>/<theme>-<width>.png`;
  - assert `scrollWidth <= innerWidth`;
  - run `new AxeBuilder({ page }).withTags(["wcag2a","wcag2aa","wcag22aa"]).analyze()`, which checks contrast per theme. That matters because the light theme only shipped on 2026-10-09.
  - Write an `index.json` of overflow and axe violations.
- Also capture key states per route: open dialog, ⌘K open, toast, empty/error/limit states. Do these at 1440 and 390 only.

**2. Review, read-only.** Parallel subagents are fine because none of them write.
- **a. Structure and content.** `better-interface` on the scoped surface, or `/interface-review` for a branch.
  - Give it the screenshot paths as rendered evidence and point it at DESIGN.md.
  - Output: one ranked table (HIGH/MEDIUM/LOW) and **Block/Approve**.
- **b. Motion.** `/review-animations` on the motion code in scope: the `styles.css` motion tokens, `motion.js`, `palette.css` and other animated components.
  - Output: a Before/After/Why table and Block/Approve.
- **c. Detector (optional).** Impeccable's detector on *changed files only* (`node .agents/skills/impeccable/scripts/detect.mjs --json <files>`). Treat hits as leads, not findings.

**3. Arbitrate against DESIGN.md before fixing.**
- Drop any finding that contradicts an accepted decision or durable rejection.
- Turn genuine taste conflicts into one-line founder questions. Known ones today:
  - ⌘K palette entry/exit animation and `ease-in` exit;
  - cursor spotlight on high-frequency row hovers;
  - Title Case vs sentence case if Vercel rules are ever used;
  - eyebrow/section-label bans from impeccable 4.x.
- Everything left is the fix list.

**4. Fix in one batch with impeccable `polish`.**
- It classifies each drift as missing token / one-off / conceptual / local defect.
- Shared values go into `mockups-mvp/styles.css` tokens, never one-off values.
- Keep fixes surgical: polish is not a redesign.

**5. Verify once more, then stop.**
- Re-run the capture matrix and compare against the baseline per route, theme and width.
- Re-run `better-interface` and `review-animations` on the same scope; both should return Approve.
- Run `pnpm test:mockups` (or `MVP_PORT=… pnpm test:mockups`).
- Stop after **at most one** confirm round.

**6. Record.**
- Append the verdict, accepted decisions and deliberately-left items to DESIGN.md (the taste ledger), as `design-iteration` requires.
- Show the founder before/after screenshots, not CSS diffs.

For `apps/web` later: the same loop, with Storybook or route URLs, the shadcn skill's rules in the fixer step, and `toHaveScreenshot` goldens per theme and width once visuals stabilise.

---

## 5. Proposed impeccable update at the research date

The vendored copy is 3.5.x-era (June 2026). v4.5.2 brings concrete polish benefits:
- rendered, width-labelled detector checks;
- far fewer false positives on our files (DESIGN.md colours, layout-transition retired, side-tab fixes);
- `craft-floor`'s browser-surface checklist;
- a tighter `polish`;
- dashboards treated as "apps look like apps".

It is also a big behavioural shift: binary engine, roll API, visitor modes, `doctor`, hooks. Do it as its own reviewed change:

- **Pin and vendor both builds:**
  - Source: tag `skill-v4.5.2`, commit `d631a8827f99414d2b6daba4ef08b7f8701751d7`.
  - Codex build: upstream `.agents/skills/impeccable/` → `.agents/skills/impeccable/`.
  - Claude build: upstream `.claude/skills/impeccable/` → `.claude/skills/impeccable/`, plus `.claude/agents/impeccable-{finish-reviewer,documenter,asset-producer,manual-edit-applier}.md` if wanted.
  - Add LICENSE and NOTICE.
- **Engine binary:** pre-fetch `impeccable-linux-x64` for `engine-v0.1.14` from the GitHub release, check its `.sha256`, store it outside the repo, and set `IMPECCABLE_BIN`. Otherwise the launcher downloads it on first run, which needs network approval.
- **Guardrails:**
  - `.impeccable/config.json` with `"stalenessCheck": false`;
  - never set `OPENAI_API_KEY` for agent sessions;
  - never run `init`, `document` or `doctor` repairs against PRODUCT.md or DESIGN.md (merge only, per `design-iteration`);
  - optionally set `IMPECCABLE_UPDATE_HOST` to a dead host to stop the daily version ping.
- **Update `design-iteration`:** "product register" → "Operate mode". Also drop the now-deprecated `craft` from its command vocabulary.
- **Lighter alternative:** keep the current offline copy and add the Jakub and Emil skills first. The update is valuable but not blocking for polish passes.

---

## 6. Unverified or open

- No HN, Reddit or X sentiment check: the shared WebSearch budget was exhausted. There may be widely recommended 2026 newcomers not listed here.
- The reasons behind skills.sh "Socket: Warn" on impeccable and web-design-guidelines are not shown on their pages.
- Deque axe MCP pricing is not listed; it is likely commercial.
- Rams `/rams` skill contents and data handling: no public source.
- `uizze.sh ui-taste` source could not be resolved (skills.sh 404).
- I did not test whether Claude Code lets the model invoke skills marked `disable-model-invocation` through the Skill tool. That affects whether `better-interface` can load its domain skills; they are model-invocable as shipped, so it should be fine.
- Impeccable v4.5.2 was not run on Veltic. The false-positive reductions are claimed in release notes, not measured here.
- The star and install numbers are as reported. Neither was audited for inflation beyond the anomalies noted in §2.

## Sources (all read 2026-10-10)

- impeccable: https://github.com/pbakaus/impeccable · releases https://github.com/pbakaus/impeccable/releases · vendored match https://github.com/pbakaus/impeccable/commit/d0c934c03b · https://skills.sh/pbakaus/impeccable/impeccable
- Jakub Krehel: https://github.com/jakubkrehel/skills · https://skills.sh/jakubkrehel/skills · https://skills.sh/jakubkrehel/skills/better-interface
- Emil Kowalski: https://github.com/emilkowalski/skills · https://skills.sh/emilkowalski/skills/emil-design-eng · https://skills.sh/emilkowalski/skills/review-animations
- Vercel: https://github.com/vercel-labs/agent-skills · https://github.com/vercel-labs/web-interface-guidelines · https://skills.sh/vercel-labs/agent-skills/web-design-guidelines · skills CLI telemetry https://github.com/vercel-labs/skills
- Anthropic: https://github.com/anthropics/skills/tree/main/skills/frontend-design · https://github.com/anthropics/claude-plugins-official
- taste-skill: https://github.com/Leonxlnx/taste-skill · https://skills.sh/leonxlnx/taste-skill/design-taste-frontend
- ui-ux-pro-max: https://github.com/nextlevelbuilder/ui-ux-pro-max-skill · https://skills.sh/nextlevelbuilder/ui-ux-pro-max-skill/ui-ux-pro-max
- userinterface.wiki: https://github.com/raphaelsalaja/userinterface-wiki
- OneRedOak: https://github.com/OneRedOak/claude-code-workflows
- ibelick: https://github.com/ibelick/ui-skills · https://skills.sh/ibelick/ui-skills
- shadcn: https://github.com/shadcn-ui/ui/tree/main/skills/shadcn
- Figma: https://github.com/figma/mcp-server-guide
- Playwright: https://github.com/microsoft/playwright-mcp · https://github.com/microsoft/playwright-cli
- Chrome DevTools MCP: https://github.com/ChromeDevTools/chrome-devtools-mcp
- axe: https://www.npmjs.com/package/@axe-core/playwright · https://www.deque.com/axe/mcp-server/
- Google: https://github.com/GoogleChrome/modern-web-guidance
- Rams: https://www.rams.ai/ · https://www.rams.ai/skill
- skills.sh: https://skills.sh/ · https://skills.sh/audits · https://skills.sh/designed-by-ai/skills/design-mobile-apps
- Skill discovery: https://code.claude.com/docs/en/skills · https://learn.chatgpt.com/docs/build-skills
