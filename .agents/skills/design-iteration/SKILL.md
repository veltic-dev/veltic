---
name: design-iteration
description: Iterate on Veltic's visual design — the static mockups now, the React app later. Use when changing look and feel, layout, typography, color, or when the user gives any design feedback.
---

# Design iteration

The mockups in `mockups-mvp/` are the design playground. They are plain HTML/CSS/JS with shared tokens in `mockups-mvp/styles.css` — cheap to iterate on, no build step. `mockups-mvp/README.md` is the route map.

This skill is the veltic-specific layer; the vendored **impeccable** skill supplies the design craft. Use them together: impeccable's **product** register applies (dashboard-class tool), and its commands (`craft`, `critique`, `bolder`, `quieter`, `typeset`, `colorize`, `layout`) are the vocabulary for iteration rounds. If `/impeccable init` runs, merge its design context into the existing root `DESIGN.md` — never overwrite the ledger.

## Polish passes: review, then fix

Final polish uses the vendored third-party review skills, pinned in `.agents/skills/vendor.lock.json`. Route by job so triggers don't collide:

- **Review**, read-only: `better-interface` on a surface (it calls `better-accessibility`, `better-layout`, `better-writing`, `better-typography`, `better-colors` and `better-ui`), or `interface-review` on a branch or uncommitted change. Use `review-animations` for motion.
- **Fix:** impeccable `polish`, with shared values as `styles.css` tokens.
- **Direction work:** impeccable.

`DESIGN.md` wins every taste conflict: drop findings that contradict an accepted decision or a durable rejection, and turn real taste conflicts into one-line questions for the user. The full procedure is in `DESIGN.md` → Validation and handoff.

## The taste ledger — read first, write always

`DESIGN.md` at repo root records every accepted and rejected direction. Before proposing anything, read it. After every round of user feedback, append what was decided — including _rejections_ ("no glassmorphism", "too cramped") so no future session re-proposes them. Feedback that lives only in chat is lost; feedback in DESIGN.md compounds.

## The loop

1. Read DESIGN.md and the current page(s).
2. Make the change. Shared decisions (colors, spacing, type scale, radii) go in `mockups-mvp/styles.css` custom properties — never fork a one-off value into a single page; keep the registered route suite consistent.
3. **Render and look at it yourself before showing the user**:
   ```sh
   npx playwright screenshot --viewport-size=1440,900 "http://127.0.0.1:4180/mockups-mvp/project.html?project=lumen" /tmp/board.png
   ```
   Read the screenshot. If it looks broken, cramped, or generic, fix it before presenting. Serve the repository with `pnpm preview:mockups`. Also inspect 390×844 for the board and agent panels.
4. Show the user screenshots of changed pages, not CSS diffs.
5. Append the verdict to DESIGN.md.

## Iteration discipline

- When the user rejects a direction, the next proposal must be **meaningfully different** — change the actual design decision (layout, density, palette strategy), don't nudge a hex value and re-present.
- When direction is genuinely open, offer 2–3 divergent options as screenshots rather than one safe middle-ground.
- Beware default-model aesthetics (purple gradients, glassy cards, Inter-everywhere, hero-centered everything). Veltic is a dense operational tool — board, terminals, diffs, cost tables. Bias toward information density and calm hierarchy unless DESIGN.md says otherwise.

## Hand-off to the real app

`apps/web` uses the suite's stylesheets verbatim (`apps/web/src/styles/mockup/`) and React components that reproduce its markup and class names. A visual change made in `mockups-mvp/` must be copied there too.
