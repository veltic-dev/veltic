import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useVisibleDesks } from "../areas/desks/visible.ts";
import { useOpenDesk, useAddDesk } from "../areas/desks/open.tsx";
import { useOrg } from "../areas/settings/data.ts";
import { useNewTask } from "../areas/board/open.tsx";
import { useStartAgent } from "../areas/agents/open.tsx";
import { looksLikeQuestion } from "../areas/ask/open.tsx";
import { AskFooter, AskScope, AskThread, useAsk } from "../areas/ask/panel.tsx";
import { useStartBuilding } from "../areas/launcher/open.tsx";
import { useOpenSettings } from "../areas/settings/open.tsx";
import { trpc } from "../lib/api.ts";
import { columns, statusLabel } from "../lib/format.ts";
import { Icon, type IconName } from "../lib/icons.tsx";
import { usePrefs } from "../lib/prefs.ts";
import { useMe, useProjects } from "../lib/session.ts";
import { useShellRoute } from "./context.ts";

/* The ⌘K / Ctrl+K command palette (mockups-mvp/palette.js): jump to project views, your
   agents, tasks and projects, or run a common action. Fuzzy matches are marked. A query that
   reads like a sentence offers Ask Veltic first, and Tab asks from anywhere; Ask mode turns
   the list into the conversation (mockups-mvp/ask.js). */
/* cleanup area: the trigger and platform label live in palette-trigger.tsx. */
const LIMIT = { empty: 4, query: 8 };
const GROUPS = ["Jump to", "Desks", "Your agents", "Tasks", "Projects", "Actions"] as const;
type Group = (typeof GROUPS)[number] | "Ask Veltic";
interface Entry {
  group: Group;
  label: string;
  meta: string;
  icon?: IconName;
  status?: string;
  prefix?: string;
  keywords: string;
  ask?: boolean;
  run: () => void;
}

export function score(entry: Pick<Entry, "label" | "meta" | "keywords" | "prefix">, query: string) {
  if (!query) return 1;
  const label = `${entry.prefix ? entry.prefix + " " : ""}${entry.label}`.toLowerCase();
  const hay = `${label} ${entry.meta} ${entry.keywords}`.toLowerCase();
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.every((t) => hay.includes(t))) {
    /* Word initials in order, e.g. "emsi" → Email sign-in, never loose letters. */
    const words = entry.label
      .toLowerCase()
      .split(/[\s·-]+/)
      .filter(Boolean);
    let word = 0;
    let rest = query.toLowerCase().replace(/\s+/g, "");
    while (rest && word < words.length) {
      const w = words[word++]!;
      let take = 0;
      while (take < w.length && rest[take] === w[take]) take++;
      rest = rest.slice(take);
    }
    return rest ? 0 : 0.2;
  }
  return tokens.reduce(
    (total, t) =>
      total +
      (label.startsWith(t)
        ? 3
        : new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(label)
          ? 2
          : label.includes(t)
            ? 1.5
            : 0.5),
    0,
  );
}
export function highlight(text: string, query: string): ReactNode[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [text];
  const lower = text.toLowerCase();
  const marks = new Array<boolean>(text.length).fill(false);
  for (const t of tokens) {
    const at = lower.indexOf(t);
    if (at >= 0) for (let i = at; i < at + t.length; i++) marks[i] = true;
  }
  const out: ReactNode[] = [];
  let run = "";
  let marked = false;
  const flush = () => {
    if (run) out.push(marked ? <mark key={out.length}>{run}</mark> : run);
    run = "";
  };
  [...text].forEach((ch, i) => {
    if (marks[i] !== marked) {
      flush();
      marked = Boolean(marks[i]);
    }
    run += ch;
  });
  flush();
  return out;
}

/* Mounted while open, so every opening starts from an empty search. */
export function CommandPalette({
  onClose,
  onSwitchProject,
  ask: initialAsk = null,
}: {
  onClose: (restoreFocus?: boolean) => void;
  onSwitchProject: () => void;
  /* Opens in Ask mode, asking this question if it isn't empty. */
  ask?: string | null;
}) {
  const navigate = useNavigate();
  const { page, project } = useShellRoute();
  const projects = useProjects();
  const me = useMe().data;
  const prefs = usePrefs();
  const desks = useVisibleDesks();
  const openDesk = useOpenDesk();
  const addDesk = useAddDesk();
  const org = useOrg().data;
  const mine = useQuery(trpc.agents.listMine.queryOptions({}));
  const allTasks = useQueries({
    queries: (projects.data ?? []).map((p) => trpc.board.listTasks.queryOptions({ projectId: p.id })),
    combine: (results) => results.flatMap((r) => r.data ?? []),
  });
  const newTask = useNewTask();
  const startAgent = useStartAgent();
  const startBuilding = useStartBuilding();
  const openSettings = useOpenSettings();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [asking, setAsking] = useState(initialAsk !== null);
  const askScope = project && page !== "home" && page !== "agents" ? project.id : null;
  const askState = useAsk(askScope, onClose);
  const focusInput = () => input.current?.focus({ preventScroll: true });
  const enterAsk = (question = "") => {
    setAsking(true);
    setQuery("");
    if (question.trim()) void askState.ask(question);
    focusInput();
  };

  const askedOpening = useRef(false);
  useEffect(() => {
    input.current?.focus();
    if (askedOpening.current || !initialAsk?.trim()) return;
    askedOpening.current = true;
    void askState.ask(initialAsk);
    // Only the opening question is asked, once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lastProject = prefs.lastProject;
  const entries = (() => {
    const all: Entry[] = [];
    const name = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? "";
    const go = (to: string, params?: Record<string, string>, search?: Record<string, string>) => () =>
      void navigate({ to, ...(params ? { params } : {}), ...(search ? { search } : {}) } as never);
    const inProject = project && page !== "home" && page !== "agents" ? project : undefined;
    if (inProject)
      for (const [label, icon, to] of [
        ["Board", "board", "/projects/$projectId"],
        ["Repositories", "git", "/projects/$projectId/repositories"],
        ["My agents", "terminal", "/projects/$projectId/agents"],
      ] as const)
        all.push({
          group: "Jump to",
          label,
          meta: inProject.name,
          icon,
          keywords: "go open view",
          run: go(to, { projectId: inProject.id }),
        });
    else {
      all.push({
        group: "Jump to",
        label: "Projects",
        meta: "Launcher",
        icon: "layers",
        keywords: "home launcher",
        run: go("/"),
      });
      all.push({
        group: "Jump to",
        label: "All my agents",
        meta: "Across projects",
        icon: "terminal",
        keywords: "agents",
        run: go("/agents"),
      });
    }
    all.push({
      group: "Actions",
      label: "Add a desk",
      meta: "Watch products on a schedule",
      icon: "plus",
      keywords: "create new persistent desk",
      run: addDesk,
    });
    all.push({
      group: "Jump to",
      label: "Morning brief",
      meta: "Home",
      icon: "book",
      keywords: "desk findings overnight",
      run: go("/", undefined, { section: "brief" }),
    });
    for (const desk of desks.data)
      all.push({
        group: "Desks",
        label: desk.name,
        meta:
          desk.scope === "personal"
            ? "Only you"
            : desk.scope === "organization"
              ? (org?.name ?? "Organization")
              : name(desk.projectId ?? ""),
        icon: "eye",
        keywords: `desk ${desk.scope}`,
        run: () => void openDesk({ deskId: desk.id }),
      });
    for (const a of mine.data ?? []) {
      const body = a.body as { repos?: string[] };
      const task = allTasks.find((t) => t.id === a.taskId);
      all.push({
        group: "Your agents",
        label: a.name,
        meta: `${name(a.projectId)} · ${statusLabel[a.status] ?? a.status}`,
        status: a.status,
        keywords: `${a.model} ${task?.key ?? ""} ${(body.repos ?? []).join(" ")} agent workspace`,
        run: go("/agents/$agentId", { agentId: a.id }),
      });
    }
    for (const t of allTasks)
      all.push({
        group: "Tasks",
        label: t.title,
        prefix: t.key,
        meta: `${name(t.projectId)} · ${columns.find((c) => c.id === t.status)?.name ?? t.status}`,
        icon: t.status === "done" ? "checkCircle" : "board",
        keywords: `${t.key} ${t.repos.join(" ")} task`,
        run: go("/projects/$projectId", { projectId: t.projectId }, { task: t.id }),
      });
    for (const p of projects.data ?? [])
      all.push({
        group: "Projects",
        label: p.name,
        meta: p.description,
        icon: "layers",
        keywords: "project switch",
        run: go("/projects/$projectId", { projectId: p.id }),
      });
    all.push({
      group: "Actions",
      label: "Make it yours",
      meta: "Theme, layout, keys and notifications",
      icon: "sliders",
      keywords: "customise customize personalize theme appearance setup make yours",
      run: () => openSettings({ scope: "personal", section: "yours" }),
    });
    if (inProject)
      all.push({
        group: "Actions",
        label: "New task",
        meta: inProject.name,
        icon: "plus",
        keywords: "create add task",
        run: () => newTask(inProject.id),
      });
    const agentProject = inProject ?? projects.data?.find((p) => p.id === lastProject) ?? projects.data?.[0];
    if (agentProject)
      all.push({
        group: "Actions",
        label: "Start agent",
        meta: inProject ? inProject.name : "Choose a project",
        icon: "sparkles",
        keywords: "new create agent workspace",
        run: () => startAgent({ projectId: agentProject.id }),
      });
    if (inProject?.stage === "explore")
      all.push({
        group: "Actions",
        label: "Start building",
        meta: inProject.name,
        icon: "rocket",
        keywords: "explore build convert stage mockups",
        run: () => startBuilding(inProject.id),
      });
    all.push({
      group: "Actions",
      label: "Switch project",
      meta: `${projects.data?.length ?? 0} projects`,
      icon: "layers",
      keywords: "change project",
      run: onSwitchProject,
    });
    all.push({
      group: "Actions",
      label: "Personal preferences",
      meta: me?.name ?? "",
      icon: "settings",
      keywords: "settings preferences account ai connections",
      run: () => openSettings({ scope: "personal" }),
    });
    return all;
  })();

  const q = query.trim();
  const limit = q ? LIMIT.query : LIMIT.empty;
  const scored = entries.map((e) => ({ ...e, score: score(e, q) })).filter((e) => e.score > 0);
  const askEntry: Entry & { score: number } = {
    group: "Ask Veltic",
    label: q,
    meta: "",
    icon: "sparkles",
    keywords: "",
    ask: true,
    score: 1,
    run: () => enterAsk(q),
  };
  const groups: Group[] = !q
    ? [...GROUPS]
    : looksLikeQuestion(q)
      ? ["Ask Veltic", ...GROUPS]
      : [...GROUPS, "Ask Veltic"];
  if (q) scored.push(askEntry);
  const items = groups.flatMap((group) =>
    scored
      .filter((e) => e.group === group)
      .sort((a, b) => b.score - a.score)
      .slice(0, group === "Actions" || group === "Jump to" ? 6 : limit),
  );
  const current = Math.min(active, Math.max(0, items.length - 1));

  useEffect(() => {
    list.current?.querySelector(`#cmdk-option-${current}`)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const run = (entry: Entry | undefined) => {
    if (!entry) return;
    if (entry.ask) return entry.run();
    onClose(false);
    entry.run();
  };
  const onAskKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      const text = query;
      setQuery("");
      void askState.ask(text);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Backspace" && !query) {
      e.preventDefault();
      setAsking(false);
    } else if (e.key === "ArrowUp" && !query && askState.turns.length) {
      e.preventDefault();
      setQuery(askState.turns.at(-1)!.q);
    } else return;
    e.stopPropagation();
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length) setActive((current + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
    } else if (e.key === "Home" && e.ctrlKey) {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      run(items[current]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Tab") {
      e.preventDefault();
      if (!e.shiftKey) enterAsk(q);
    } else return;
    e.stopPropagation();
  };

  let index = 0;
  return (
    <div className={`cmdk${asking ? " is-ask" : ""}`}>
      <div className="cmdk-backdrop" onClick={() => onClose()} />
      <div
        className="cmdk-panel"
        role="dialog"
        aria-modal="true"
        aria-label={asking ? "Ask Veltic" : "Command palette"}
      >
        <div className="cmdk-search">
          <span className="cmdk-search-icon" aria-hidden="true">
            <Icon name="search" size={16} />
          </span>
          <span className="cmdk-ask-icon" aria-hidden="true">
            <Icon name="sparkles" size={16} />
          </span>
          {asking ? (
            <input
              ref={input}
              id="cmdk-input"
              type="text"
              aria-label="Ask Veltic"
              enterKeyHint="send"
              placeholder={
                askState.turns.length
                  ? "Ask a follow-up…"
                  : askState.scope
                    ? `Ask about ${projects.data?.find((p) => p.id === askState.scope)?.name ?? "this project"}, or say what to start…`
                    : "Ask about your projects, or say what to start…"
              }
              autoComplete="off"
              maxLength={400}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onAskKeyDown}
            />
          ) : (
            <input
              ref={input}
              id="cmdk-input"
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-controls="cmdk-list"
              aria-autocomplete="list"
              aria-label="Search or jump to"
              aria-activedescendant={items.length ? `cmdk-option-${current}` : undefined}
              placeholder="Search agents, tasks, projects and actions…"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
            />
          )}
          {asking && <AskScope state={askState} projectId={askScope} />}
          <button type="button" className="cmdk-esc" aria-label="Close" onClick={() => onClose()}>
            <span className="cmdk-esc-key">esc</span>
            <span className="cmdk-esc-touch">Close</span>
          </button>
        </div>
        <div className="cmdk-list" id="cmdk-list" role="listbox" aria-label="Results" ref={list}>
          {!items.some((e) => !e.ask) && !(q && looksLikeQuestion(q)) && (
            <div className="cmdk-empty" role="presentation">
              <Icon name="search" size={20} />
              <p>No results for “{q}”</p>
              <span>Try an agent, a task ID like LUM-19, or ask Veltic in a sentence.</span>
            </div>
          )}
          {groups.map((group) => {
            const inGroup = items.filter((e) => e.group === group);
            if (!inGroup.length) return null;
            const id = `cmdk-group-${group.replace(/\s+/g, "-")}`;
            return (
              <div key={group} className="cmdk-group" role="group" aria-labelledby={id}>
                <div className="cmdk-group-label" id={id} role="presentation">
                  {group}
                </div>
                {inGroup.map((item) => {
                  const i = index++;
                  if (item.ask)
                    return (
                      <div
                        key={`ask-${i}`}
                        className="cmdk-item cmdk-ask"
                        role="option"
                        id={`cmdk-option-${i}`}
                        data-index={i}
                        aria-selected={i === current}
                        onPointerMove={() => i !== current && setActive(i)}
                        onClick={() => run(item)}
                      >
                        <span className="cmdk-icon">
                          <Icon name="sparkles" size={14} />
                        </span>
                        <span className="cmdk-label">
                          <span className="cmdk-ask-label">Ask Veltic</span> {item.label}
                        </span>
                        <kbd className="cmdk-enter" aria-hidden="true">
                          ↵
                        </kbd>
                      </div>
                    );
                  return (
                    <div
                      key={`${group}-${i}-${item.label}`}
                      className="cmdk-item"
                      role="option"
                      id={`cmdk-option-${i}`}
                      data-index={i}
                      aria-selected={i === current}
                      onPointerMove={() => i !== current && setActive(i)}
                      onClick={() => run(item)}
                    >
                      {item.status ? (
                        <span className="cmdk-icon cmdk-agent">
                          <span className={`dot ${item.status}`} />
                        </span>
                      ) : (
                        <span className="cmdk-icon">{item.icon && <Icon name={item.icon} size={14} />}</span>
                      )}
                      <span className="cmdk-label">
                        {item.prefix && <span className="cmdk-prefix">{item.prefix}</span>}
                        {highlight(item.label, q)}
                      </span>
                      <span className="cmdk-meta">{item.meta}</span>
                      <kbd className="cmdk-enter" aria-hidden="true">
                        ↵
                      </kbd>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div className="cmdk-footer" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> to move
          </span>
          <span>
            <kbd>↵</kbd> to open
          </span>
          <span>
            <kbd>Tab</kbd> to ask Veltic
          </span>
          <span>
            <kbd>esc</kbd> to close
          </span>
        </div>
        {asking && <AskThread state={askState} onClose={onClose} onFocusInput={focusInput} />}
        {asking && <AskFooter state={askState} onFocusInput={focusInput} />}
      </div>
    </div>
  );
}
