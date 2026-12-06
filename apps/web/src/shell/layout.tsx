import { UrgentSuggestionChip } from "../areas/product/attention.tsx";
import { useProductSuggestions } from "../areas/product/data.ts";
import { useOpenTeammateHandoff } from "../areas/teams/handoffs.tsx";
// Realtime
import { useRealtimeScopes } from "../areas/realtime/data.ts";
import { Link, Outlet, useNavigate, useRouter } from "@tanstack/react-router";
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../lib/icons.tsx";
import { usePrefs, useUpdatePrefs } from "../lib/prefs.ts";
import { useMe } from "../lib/session.ts";
import { useNotify } from "../lib/toast.tsx";
import { Avatar } from "../lib/ui.tsx";
import { AccountMenu } from "./account-menu.tsx";
import { useAttention, type AttentionItem } from "./attention.ts";
import { Breadcrumb, ProjectMenu, useSwitchProjectDialog } from "./breadcrumb.tsx";
import { OPENED_KEY, PAGE_NAMES, useShellRoute, type ShellPage } from "./context.ts";
import { applyFavicon } from "./identity.tsx";
import { Navigation } from "./navigation.tsx";
import { useAskRequests } from "../areas/ask/open.tsx";
/* cleanup area: the palette and Ask load on first open, not with the shell. */
import { PaletteTrigger } from "./palette-trigger.tsx";

const CommandPalette = lazy(() => import("./palette.tsx").then((m) => ({ default: m.CommandPalette })));
import { useGotoKeys } from "./shortcuts.tsx";

/* The mockups' shell (mockups-mvp/app.js render): the sidebar, the top bar with the
   breadcrumb, attention chips and profile, the page, the account and project menus and the
   command palette. On phones the sidebar is a drawer. */
export function Layout() {
  const route = useShellRoute();
  useRealtimeScopes(route.projectId, route.params.agentId);
  const { page, project, unavailable } = route;
  const attention = useAttention(project?.id);
  const [drawer, setDrawer] = useState(false);
  const drawerToggle = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  /* Open, and in Ask mode when `ask` is a string (the question, possibly empty). */
  const [palette, setPalette] = useState<{ ask: string | null } | null>(null);
  const [accountTrigger, setAccountTrigger] = useState<HTMLElement | null>(null);
  const [projectTrigger, setProjectTrigger] = useState<HTMLElement | null>(null);
  const paletteReturn = useRef<Element | null>(null);
  const switchDialog = useSwitchProjectDialog();
  const inProject = Boolean(project) && !unavailable && page !== "home" && page !== "agents" && page !== "other";

  const openPalette = useCallback((ask: string | null = null) => {
    if (document.querySelector("dialog[open]")) return;
    paletteReturn.current = document.activeElement;
    setDrawer(false);
    setPalette({ ask });
  }, []);
  const closePalette = useCallback((restore = true) => {
    setPalette(null);
    const back = paletteReturn.current;
    if (restore && back instanceof HTMLElement && back.isConnected)
      requestAnimationFrame(() => back.focus({ preventScroll: true }));
  }, []);
  const switchProject = useCallback(() => {
    const crumb = document.querySelector<HTMLElement>(".crumb-project");
    if (crumb) setProjectTrigger(crumb);
    else switchDialog();
  }, [switchDialog]);
  const accountClosed = useCallback(() => setAccountTrigger(null), []);
  const projectMenuClosed = useCallback(() => setProjectTrigger(null), []);

  useDocumentIdentity(route);
  useOpenedNotice(project?.name);
  useLastProject(inProject ? project?.id : undefined);
  useGotoKeys(inProject ? project?.id : undefined, Boolean(palette));
  useAskRequests(
    useCallback(
      (question: string) => {
        setPalette(null);
        requestAnimationFrame(() => openPalette(question));
      },
      [openPalette],
    ),
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        if (document.querySelector("dialog[open]")) return;
        e.preventDefault();
        e.stopPropagation();
        if (palette) closePalette();
        else openPalette();
        return;
      }
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
        if (sidebar.current?.classList.contains("mobile-open") && sidebar.current.contains(document.activeElement))
          drawerToggle.current?.focus();
        setDrawer(false);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [palette, openPalette, closePalette]);
  const router = useRouter();
  useEffect(() => router.subscribe("onBeforeNavigate", () => setDrawer(false)), [router]);
  /* The drawer comes after the toggle in reading order only visually, so opening it moves focus
     to the current page's link; Escape (above) returns it to the toggle. */
  useEffect(() => {
    if (!drawer) return;
    const nav = sidebar.current;
    (
      nav?.querySelector<HTMLElement>('.side-nav [aria-current="page"]') ??
      nav?.querySelector<HTMLElement>(".side-nav a")
    )?.focus();
  }, [drawer]);
  useEffect(() => {
    if (!drawer) return;
    const onClick = (e: MouseEvent) => {
      if (e.target === document.body || e.target === document.documentElement) setDrawer(false);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [drawer]);

  const toggleAccount = (trigger: HTMLElement) => setAccountTrigger((t) => (t === trigger ? null : trigger));
  return (
    <>
      <div className="layout" inert={Boolean(palette) || undefined}>
        <aside
          ref={sidebar}
          className={`sidebar${drawer ? " mobile-open" : ""}`}
          id="sidebar"
          aria-label="Workspace navigation"
        >
          <Navigation route={route} onPalette={() => openPalette()} />
          <div className="sidebar-bottom">
            <AccountButton expanded={Boolean(accountTrigger?.closest(".sidebar-bottom"))} onToggle={toggleAccount} />
          </div>
        </aside>
        <main className="main" id="main" tabIndex={-1}>
          <header className="topbar">
            <button
              ref={drawerToggle}
              className="icon-button mobile-menu"
              onClick={() => setDrawer((o) => !o)}
              aria-label={drawer ? "Close navigation" : "Open navigation"}
              aria-expanded={drawer}
              aria-controls="sidebar"
            >
              <Icon name="sidebar" />
            </button>
            <nav className="breadcrumb" aria-label="Breadcrumb">
              <Breadcrumb
                route={route}
                menuOpen={Boolean(projectTrigger)}
                onSwitch={(trigger) => setProjectTrigger((t) => (t === trigger ? null : trigger))}
              />
            </nav>
            <div className="topbar-right">
              <PaletteTrigger kind="mobile" onOpen={() => openPalette()} />
              {inProject && project && <ProjectAttentionChips projectId={project.id} items={attention} />}
              {page === "agent" && (
                <span className="topbar-note">
                  <Icon name="lock" size={13} />
                  Only you can see this workspace
                </span>
              )}
              <button
                className="icon-button"
                aria-label="Open account menu"
                aria-haspopup="menu"
                aria-expanded={Boolean(accountTrigger?.closest(".topbar"))}
                aria-controls="account-menu"
                onClick={(e) => toggleAccount(e.currentTarget)}
              >
                <Icon name="user" size={15} />
              </button>
            </div>
          </header>
          {unavailable ? <ProjectUnavailable /> : <Outlet />}
        </main>
      </div>
      <AccountMenu trigger={accountTrigger} onClosed={accountClosed} />
      <ProjectMenu
        trigger={projectTrigger}
        current={inProject ? project?.id : undefined}
        onClosed={projectMenuClosed}
      />
      {palette && (
        <Suspense fallback={null}>
          <CommandPalette onClose={closePalette} onSwitchProject={switchProject} ask={palette.ask} />
        </Suspense>
      )}
    </>
  );
}

function AccountButton({ expanded, onToggle }: { expanded: boolean; onToggle: (trigger: HTMLElement) => void }) {
  const me = useMe().data;
  if (!me) return null;
  return (
    <button
      className="account-button account-profile"
      aria-label={`Account menu for ${me.name}`}
      aria-haspopup="menu"
      aria-expanded={expanded}
      aria-controls="account-menu"
      onClick={(e) => onToggle(e.currentTarget)}
    >
      <Avatar person={me.people.find((p) => p.id === me.userId)} />
      <span className="account-profile-copy">
        <strong>{me.name}</strong>
        <span>{me.accountName}</span>
      </span>
      <Icon name="chevronD" size={13} />
    </button>
  );
}

const CHIP_LABELS = {
  question: "Needs your answer",
  limit: "Limit reached",
  review: "Review waiting",
  handoff: "Handoff waiting",
  // Morning brief and Secrets attention kinds.
  desk: "Urgent",
  secret: "Needs your answer",
};
function ProjectAttentionChips({ projectId, items }: { projectId: string; items: AttentionItem[] }) {
  const suggestions = useProductSuggestions(projectId);
  const urgent = suggestions.data?.some((suggestion) => suggestion.status === "new" && suggestion.severity === "p0");
  const deskUrgent = items.some((item) => item.kind === "desk");
  return (
    <>
      <AttentionChips items={items} compact={Boolean(urgent && !deskUrgent)} />
      {!deskUrgent && <UrgentSuggestionChip projectId={projectId} />}
    </>
  );
}

export function AttentionChips({ items, compact = false }: { items: AttentionItem[]; compact?: boolean }) {
  const openHandoff = useOpenTeammateHandoff();
  if (!items.length) return null;
  return (
    <div className={`attention-chips${compact ? " compact" : ""}`} aria-label="Needs your attention">
      {items.slice(0, 2).map((item) =>
        item.handoff ? (
          <button
            key={item.key}
            className="attention-chip handoff"
            title={item.title}
            onClick={() => openHandoff(item.handoff!)}
          >
            <Icon name="branch" size={13} />
            <span>Handoff waiting</span>
          </button>
        ) : (
          <Link
            key={item.key ?? item.title}
            className={`attention-chip ${item.kind}`}
            to={item.to}
            params={item.params}
            {...(item.search ? { search: item.search } : {})}
            title={item.title}
          >
            <Icon
              name={
                item.kind === "secret"
                  ? "key"
                  : item.kind === "desk"
                    ? "flag"
                    : item.kind === "review"
                      ? "branch"
                      : item.kind === "limit"
                        ? "alert"
                        : "chat"
              }
              size={13}
            />
            <span>{CHIP_LABELS[item.kind]}</span>
          </Link>
        ),
      )}
      {items.length > 2 && (
        <span className={`attention-more${compact ? " attention-more-wide" : ""}`}>+{items.length - 2}</span>
      )}
      {compact && items.length > 1 && (
        <span className="attention-more attention-more-compact">+{items.length - 1}</span>
      )}
    </div>
  );
}

function ProjectUnavailable() {
  return (
    <section className="empty">
      <Icon name="lock" size={25} />
      <h1>Project unavailable</h1>
      <p>Choose a project you belong to.</p>
      <Link className="button" to="/">
        Open projects
      </Link>
    </section>
  );
}

/* "Project · View · Veltic" in the tab title and the project's glyph as its favicon. */
function useDocumentIdentity(route: ReturnType<typeof useShellRoute>) {
  const { page, project, agent, repo, unavailable } = route;
  const shown = page === "home" || page === "agents" || unavailable ? undefined : project;
  const name =
    page === "agent"
      ? (agent?.name ?? PAGE_NAMES.agent)
      : page === "repository"
        ? (repo?.name ?? PAGE_NAMES.repository)
        : PAGE_NAMES[page];
  /* Pages the shell doesn't know name their own tab. */
  const known = page !== "other";
  useEffect(() => {
    if (known) document.title = `${shown ? `${shown.name} · ` : ""}${name} · Veltic`;
  }, [known, shown, name]);
  useEffect(() => applyFavicon(shown), [shown]);
  /* The mockups' stylesheets key some rules on body[data-page], named after their pages. */
  useEffect(() => {
    document.body.dataset.page = MOCKUP_PAGES[page];
    return () => void delete document.body.dataset.page;
  }, [page]);
}
const MOCKUP_PAGES: Record<ShellPage, string> = {
  home: "index",
  agents: "agents",
  board: "project",
  repositories: "repositories",
  "project-agents": "agents",
  agent: "agent",
  repository: "repository",
  other: "other",
};

/* After "Open Veltic to" redirected a fresh open, say so once, with a way Home. */
function useOpenedNotice(projectName: string | undefined) {
  const notify = useNotify();
  const navigate = useNavigate();
  useEffect(() => {
    const opened = sessionStorage.getItem(OPENED_KEY);
    if (!opened || (opened === "last" && !projectName)) return;
    sessionStorage.removeItem(OPENED_KEY);
    notify(
      opened === "agents"
        ? "Opened All my agents, as set in your preferences."
        : `Opened ${projectName}, the last project you used.`,
      { tone: "info", undo: () => void navigate({ to: "/" }), undoLabel: "Go to Home" },
    );
  }, [projectName, notify, navigate]);
}

/* Where "Open Veltic to: the last project you used" goes. Saved only when it changes. */
function useLastProject(projectId: string | undefined) {
  const prefs = usePrefs();
  const me = useMe();
  const update = useUpdatePrefs();
  const sent = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!projectId || !me.data || prefs.lastProject === projectId || sent.current === projectId) return;
    sent.current = projectId;
    update.mutate({ lastProject: projectId });
  }, [projectId, me.data, prefs.lastProject, update]);
}
