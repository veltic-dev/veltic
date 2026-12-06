import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Workspace } from "@veltic/shared";
import { trpc } from "../lib/api.ts";
import { Icon, type IconName } from "../lib/icons.tsx";
import { usePrefs } from "../lib/prefs.ts";
import { useProjects } from "../lib/session.ts";
import { Glyph, TabIndicator } from "../lib/ui.tsx";
import { atLimit } from "./attention.ts";
import type { useShellRoute } from "./context.ts";
import { PaletteTrigger } from "./palette-trigger.tsx";

/* The sidebar (mockups-mvp/app.js projectNavigation): the same on the launcher and in a
   project, with the Veltic mark, Search, then navigation. Inside a project it lists only
   your own agents there. Items you hide in Layout stay one ⌘K away. */
const Brand = () => (
  <div className="brand">
    <Link to="/" aria-label="Veltic projects">
      <img src="/favicon.svg" alt="" />
      Veltic
    </Link>
  </div>
);

function SideTag({ agent }: { agent: Workspace }) {
  if (agent.status === "waiting") return <span className="side-tag warn">Input</span>;
  if (atLimit(agent)) return <span className="side-tag limit">Limit</span>;
  if (agent.status === "stopped") return <span className="side-tag">Off</span>;
  return null;
}

export function Navigation({ route, onPalette }: { route: ReturnType<typeof useShellRoute>; onPalette: () => void }) {
  const prefs = usePrefs();
  const projects = useProjects();
  const mine = useQuery(trpc.agents.listMine.queryOptions({}));
  const hidden = prefs.layout?.side ?? [];
  const { page } = route;
  const project = route.unavailable || page === "home" || page === "agents" ? undefined : route.project;
  const head = (
    <>
      <Brand />
      <PaletteTrigger kind="sidebar" onOpen={onPalette} />
    </>
  );
  if (!project) {
    const pins = prefs.layout?.sidebarPins
      ? (prefs.today ?? []).flatMap((id) => projects.data?.find((p) => p.id === id) ?? [])
      : [];
    return (
      <>
        {head}
        <nav className="side-nav" aria-label="Workspace">
          <Link to="/" className={page === "home" ? "active" : ""} aria-current={page === "home" ? "page" : undefined}>
            <Icon name="layers" />
            Projects
          </Link>
          {(!hidden.includes("agents") || page === "agents") && (
            <Link
              to="/agents"
              className={page === "agents" ? "active" : ""}
              aria-current={page === "agents" ? "page" : undefined}
            >
              <Icon name="terminal" />
              All my agents
            </Link>
          )}
          {pins.length > 0 && (page === "home" || page === "agents") && (
            <>
              <div className="side-label ap-side-label">
                <span>Pinned</span>
              </div>
              {pins.map((p) => (
                <Link key={p.id} className="ap-side-pin" to="/projects/$projectId" params={{ projectId: p.id }}>
                  <Glyph project={p} size="small" />
                  <span>{p.name}</span>
                </Link>
              ))}
            </>
          )}
          <div className="launcher-note">Open a project to enter its workspace.</div>
        </nav>
      </>
    );
  }
  const selected =
    page === "agent" || page === "project-agents"
      ? "agents"
      : page === "repository" || page === "repositories"
        ? "repositories"
        : "board";
  const tabs: Array<[string, string, IconName, string]> = [
    ["board", "Board", "board", "/projects/$projectId"],
    ["repositories", "Repositories", "git", "/projects/$projectId/repositories"],
    ["agents", "My agents", "terminal", "/projects/$projectId/agents"],
  ];
  const agents = (mine.data ?? []).filter((a) => a.projectId === project.id);
  return (
    <>
      {head}
      <nav className="side-nav" aria-label="Workspace">
        {tabs
          .filter(([key]) => key !== "repositories" || !hidden.includes("repositories") || selected === key)
          .map(([key, label, icon, to]) => (
            <Link
              key={key}
              to={to}
              params={{ projectId: project.id }}
              activeProps={{}}
              className={selected === key ? "active" : ""}
              aria-current={selected === key ? "page" : undefined}
            >
              {selected === key && <TabIndicator />}
              <Icon name={icon} />
              {label}
            </Link>
          ))}
        <div className="side-label">
          <span>Your agents</span>
          <Icon name="lock" size={12} />
        </div>
        {agents.length ? (
          agents.map((a) => {
            const current = route.params.agentId === a.id;
            return (
              <Link
                key={a.id}
                to="/agents/$agentId"
                params={{ agentId: a.id }}
                className={`side-run ${current ? "active" : ""} ${a.status === "stopped" ? "stopped" : ""}`}
                aria-current={current ? "page" : undefined}
              >
                <span className={`dot ${a.status}`} />
                <span>{a.name}</span>
                <SideTag agent={a} />
              </Link>
            );
          })
        ) : (
          <span className="meta side-empty">No agents in this project</span>
        )}
      </nav>
    </>
  );
}
