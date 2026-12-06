@AGENTS.md

## Claude Code specifics

- Veltic's own skills are authored once in `.agents/skills/` (Agent Skills standard, shared with Codex); `.claude/skills/<name>` entries are per-skill symlinks to them. Exception: `impeccable` is vendored only as its Codex build in `.agents/skills/impeccable` (see `.agents/skills/vendor.lock.json`); a Claude build is not included, and the two must never be symlinked or merged.
- A PostToolUse hook auto-formats edited files with Prettier once `node_modules` exists — don't run manual format passes after edits.
- Use `mcp__ide__getDiagnostics` for type errors when available instead of running `pnpm typecheck`.
