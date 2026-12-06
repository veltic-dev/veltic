// Access tokens and MCP
import { AccessTokensSettings } from "./access-tokens.tsx";
// Native sign-in
import { SessionsSettings } from "./sessions.tsx";
import "./navigation.css";
import { RouterContextProvider } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { queryClient, trpc } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { Icon, type IconName } from "../../lib/icons.tsx";
import { useMe, useProjects } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { Glyph } from "../../lib/ui.tsx";
import { DesksSettings } from "../desks/section.tsx";
import { DESKS_LABEL } from "../desks/presentation.ts";
/* integrations area */
import { IntegrationSettings } from "../integrations/settings.tsx";
import { AppearanceSettings } from "./appearance.tsx";
import { openAutomation } from "./automations.tsx";
import { ProjectAutomations } from "./automation-templates.tsx";
import { useAgentSettings, useInstructions, useOrg, useRepoSettings } from "./data.ts";
import { OrgMark } from "./identity.tsx";
import {
  OrganizationInstructions,
  PersonalInstructions,
  ProjectInstructions,
  RepositoryInstructions,
  openEffective,
} from "./memory.tsx";
import { openSettingsAt, registerOpener, rememberDialog, type SettingsTarget } from "./nav.ts";
import { KeysSettings, SubscriptionsSettings, useConnectToasts } from "./providers.tsx";
import { RolesSettings, openAgentRole } from "./roles.tsx";
import { getRouter, routeContext } from "./routing.ts";
import {
  AgentContext,
  AgentGeneral,
  AgentRuntime,
  OrganizationBilling,
  OrganizationCompute,
  OrganizationDefaults,
  OrganizationGeneral,
  OrganizationModels,
  Profile,
  ProjectDefaults,
  ProjectGeneral,
  ProjectSharing,
  RepositoryGeneral,
  RepositoryRuntime,
  RepositorySync,
} from "./sections.tsx";
import type { DialogApiLike } from "./signal.ts";
import { draftStore, settingsStore, useSettingsState, type RouteContext, type SettingsScope } from "./store.ts";
import { Hub, LayoutSettings, NotificationSettings, ShortcutsSettings } from "./yours.tsx";
// People and organization policy.
import { OrganizationPeople, ProjectPeople } from "../teams/people.tsx";
import { OrganizationAudit, OrganizationNetwork } from "../teams/organization.tsx";
/* Secrets area */
import { SecretsSettings } from "../secrets/settings.tsx";
import { GitHubSettings } from "../github/settings.tsx";
import { ObservabilityFooter, OrganizationObservability } from "./observability.tsx";
// Self-host instance settings.
import { InstanceSettings } from "./instance.tsx";
import { useInstanceAccess } from "./instance-data.ts";

/* The scope-aware settings dialog (mockups-mvp/settings.js stOpen): a scope rail for the
   organization, the current project, repository or private agent, and personal preferences;
   grouped sections in a searchable sidebar; Save changes when the section can be saved. */
export const ST_TITLES: Record<SettingsScope, string> = {
  organization: "Organization settings",
  project: "Project settings",
  repository: "Repository settings",
  agent: "Agent settings",
  personal: "Personal preferences",
};
export const ST_SECTIONS: Record<SettingsScope, Record<string, string>> = {
  organization: {
    general: "General",
    instructions: "Instructions",
    compute: "Compute",
    models: "Models",
    defaults: "Agent defaults",
    desks: DESKS_LABEL,
    people: "People",
    billing: "Billing",
    // People and organization policy.
    network: "Network",
    github: "GitHub",
    secrets: "Secrets",
    audit: "Audit log",
    observability: "Observability",
    instance: "Instance",
  },
  project: {
    general: "General",
    instructions: "Instructions",
    roles: "Agent roles",
    desks: DESKS_LABEL,
    defaults: "Agent defaults",
    secrets: "Secrets",
    sharing: "Sharing",
    /* integrations area */
    integrations: "Integrations",
    automations: "Automations",
    people: "People",
  },
  repository: { general: "General", instructions: "AGENTS.md", runtime: "App setup", sync: "GitHub" },
  agent: { general: "General", context: "Context", runtime: "Runtime" },
  personal: {
    general: "Profile",
    sessions: "Sessions",
    yours: "Make it yours",
    appearance: "Appearance",
    layout: "Layout",
    shortcuts: "Shortcuts",
    notifications: "Notifications",
    subscriptions: "Subscriptions",
    keys: "API keys",
    "access-tokens": "Access tokens",
    secrets: "Secrets",
    instructions: "Instructions",
    roles: "Agent roles",
    desks: DESKS_LABEL,
  },
};
const SECTION_GROUPS: Record<SettingsScope, string[][]> = {
  organization: [
    ["general", "instructions", "defaults", "models", "compute"],
    ["desks"],
    ["people", "github", "network", "secrets"],
    ["billing", "audit", "observability", "instance"],
  ],
  project: [
    ["general", "instructions", "roles", "defaults"],
    ["desks", "automations"],
    ["secrets", "sharing", "integrations", "people"],
  ],
  personal: [
    ["general", "yours", "appearance", "layout", "shortcuts"],
    ["notifications"],
    ["subscriptions", "keys", "sessions", "access-tokens", "secrets"],
    ["instructions", "roles", "desks"],
  ],
  repository: [
    ["general", "instructions"],
    ["runtime", "sync"],
  ],
  agent: [["general", "context"], ["runtime"]],
};
const SECTION_ICONS: Record<string, IconName> = {
  general: "settings",
  sessions: "monitor",
  instructions: "book",
  defaults: "sliders",
  models: "sparkles",
  compute: "cpu",
  desks: "compass",
  automations: "clock",
  people: "users",
  github: "git",
  network: "globe",
  secrets: "lock",
  billing: "file",
  audit: "list",
  observability: "activity",
  roles: "users",
  sharing: "link",
  integrations: "puzzle",
  yours: "sliders",
  appearance: "image",
  layout: "sidebar",
  shortcuts: "command",
  notifications: "chat",
  subscriptions: "ticket",
  keys: "key",
  "access-tokens": "terminal",
  runtime: "terminal",
  sync: "git",
  context: "layers",
};
const projectImage = (settings: Record<string, unknown>) =>
  typeof settings.image === "string" && settings.image ? settings.image : undefined;
export function canSave(scope: SettingsScope, section: string, owner: boolean, billing = false) {
  if (["secrets", "desks", "observability", "sessions", "access-tokens", "instance"].includes(section)) return false;
  if (scope === "organization")
    return (owner || (section === "billing" && billing)) && !["people", "network", "github", "audit"].includes(section);
  return !(
    (scope === "project" && ["people", "agents", "integrations", "automations"].includes(section)) ||
    (scope === "repository" && section !== "general") ||
    (scope === "personal" && ["keys", "yours"].includes(section)) ||
    section === "roles"
  );
}

function open(dialog: DialogApiLike, target: SettingsTarget, context: RouteContext = routeContext()) {
  rememberDialog(dialog);
  const scope = target.scope;
  const id =
    target.id ??
    (scope === "project"
      ? context.projectId
      : scope === "repository"
        ? context.repoId
        : scope === "agent"
          ? context.agentId
          : "") ??
    "";
  const requested = scope === "project" && target.section === "agents" ? "desks" : target.section;
  const section = requested && ST_SECTIONS[scope][requested] ? requested : "general";
  settingsStore.set({
    place: { scope, id, section },
    context,
    status: "",
    mobileDetail: target.detail ?? !matchMedia("(max-width: 759px)").matches,
  });
  dialog.open({
    title: ST_TITLES[scope],
    className: scope === "project" ? "st-dialog env-dialog" : "st-dialog",
    body: (
      <WithRouter>
        <SettingsView />
      </WithRouter>
    ),
    footer: (
      <WithRouter>
        <SettingsFooter />
      </WithRouter>
    ),
  });
}
registerOpener(open);

/* The dialog renders outside the router, so other areas' hooks used inside settings (project
   members, repositories) still see it. */
function WithRouter({ children }: { children: ReactNode }) {
  const router = getRouter();
  return router ? <RouterContextProvider router={router}>{children}</RouterContextProvider> : children;
}

/* Opens settings at a scope and section, like the mockups' stOpen(scope, id, section). */
export function useSettingsOpener() {
  const dialog = useDialog();
  const notify = useNotify();
  return (target: SettingsTarget = { scope: "organization" }) => openSettings(dialog, notify, target);
}

/* cleanup area: the plain opener behind the hook, so entry points can load this
   module (and every section it renders) only when settings first opens. */
export function openSettings(
  dialog: ReturnType<typeof useDialog>,
  notify: ReturnType<typeof useNotify>,
  target: SettingsTarget = { scope: "organization" },
) {
  const context = routeContext();
  const needsId = ["project", "repository", "agent"].includes(target.scope);
  const id =
    target.id ??
    (target.scope === "project"
      ? context.projectId
      : target.scope === "repository"
        ? context.repoId
        : target.scope === "agent"
          ? context.agentId
          : "");
  if (needsId && !id && !(target.scope === "project" && context.agentId))
    return notify("These settings are not available to this account.");
  /* An agent's schedule and triggers, and everything it receives, are dialogs of their own. */
  if (target.scope === "agent" && id && ["automation", "automations"].includes(target.section ?? ""))
    return openAutomation(dialog, id);
  const unavailable = () => notify("These settings are not available to this account.");
  const instructions = (workspaceId: string, name: string) =>
    openEffective(dialog, workspaceId, name, (scope, scopeId, section) =>
      open(dialog, { scope, id: scopeId, section }, context),
    );
  if (target.scope === "agent" && id && target.section === "instructions") {
    void queryClient
      .fetchQuery(trpc.settings.agentSettings.queryOptions({ workspaceId: id }))
      .then((agent) => instructions(id, agent.name))
      .catch(unavailable);
    return;
  }
  /* The role an agent started from, as it started; agents without one open their settings. */
  if (target.scope === "agent" && id && target.section === "role") {
    void queryClient
      .fetchQuery(trpc.agents.get.queryOptions({ workspaceId: id }))
      .then((workspace) => {
        if (!openAgentRole(dialog, workspace, () => instructions(id, workspace.name)))
          open(dialog, { scope: "agent", id, section: "general" }, context);
      })
      .catch(unavailable);
    return;
  }
  open(dialog, target, context);
}

interface RailItem {
  scope: SettingsScope;
  id: string;
  label: string;
  kind: string;
  mark: React.ReactNode;
}
export function SettingsView() {
  const { place, context, mobileDetail: detail } = useSettingsState();
  const [search, setSearch] = useState("");
  const setDetail = (mobileDetail: boolean) => settingsStore.set({ mobileDetail });
  const heading = useRef<HTMLHeadingElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const me = useMe().data;
  const instance = useInstanceAccess();
  const org = useOrg();
  const projects = useProjects().data ?? [];
  const dialog = useDialog();
  const notify = useNotify();
  const instructions = useInstructions().data;
  useConnectToasts();
  const agentId = place.scope === "agent" ? place.id : context.agentId;
  const repoId = place.scope === "repository" ? place.id : context.repoId;
  const agent = useAgentSettings(agentId);
  const repo = useRepoSettings(repoId);
  const projectId =
    place.scope === "project"
      ? place.id || agent.data?.projectId || ""
      : (context.projectId ?? repo.data?.projectId ?? agent.data?.projectId);
  const project = projects.find((p) => p.id === projectId);
  const unavailable =
    (place.scope === "agent" && agent.isError) ||
    (place.scope === "repository" && repo.isError) ||
    (place.scope === "project" && projects.length > 0 && projectId && !project);
  useEffect(() => {
    if (!unavailable) return;
    dialog.close();
    notify("These settings are not available to this account.");
  }, [unavailable, dialog, notify]);
  /* A project scope opened from an agent page names the agent's project once it loads. */
  useEffect(() => {
    if (place.scope === "project" && !place.id && project) settingsStore.set({ place: { ...place, id: project.id } });
  }, [place, project]);
  const ready = Boolean(
    me &&
    org.data &&
    (place.scope !== "project" || project) &&
    (place.scope !== "repository" || repo.data) &&
    (place.scope !== "agent" || agent.data),
  );
  useLayoutEffect(() => {
    if (!ready) return;
    pane.current?.scrollTo({ top: 0 });
    sidebar.current
      ?.querySelector<HTMLElement>(`[data-section-key="${place.scope}:${place.section}"]`)
      ?.scrollIntoView({ block: "nearest" });
    const frame = requestAnimationFrame(() => {
      if (pane.current?.contains(document.activeElement)) return;
      if (detail || !matchMedia("(max-width: 759px)").matches) heading.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [place, detail, ready]);
  if (!me || !org.data) return null;
  const o = org.data;
  const items: RailItem[] = [
    { scope: "organization", id: o.id, label: o.name, kind: "Organization", mark: <OrgMark org={o} size="small" /> },
    ...(project
      ? [
          {
            scope: "project" as const,
            id: project.id,
            label: project.name,
            kind: "Project",
            mark: <Glyph project={{ ...project, image: projectImage(project.settings) }} size="small" />,
          },
        ]
      : []),
    ...(repo.data
      ? [
          {
            scope: "repository" as const,
            id: repo.data.id,
            label: repo.data.name,
            kind: "Repository",
            mark: <Icon name="git" size={15} />,
          },
        ]
      : []),
    ...(agent.data
      ? [
          {
            scope: "agent" as const,
            id: agent.data.id,
            label: agent.data.name,
            kind: "Private agent",
            mark: <Icon name="terminal" size={15} />,
          },
        ]
      : []),
    {
      scope: "personal",
      id: me.userId,
      label: me.name,
      kind: "Personal",
      mark: <Icon name={"user" as IconName} size={15} />,
    },
  ];
  const entityName =
    place.scope === "organization"
      ? o.name
      : place.scope === "project"
        ? project?.name
        : place.scope === "repository"
          ? repo.data?.name
          : place.scope === "agent"
            ? agent.data?.name
            : me.name;
  const go = (scope: SettingsScope, id: string, section = "general", showDetail = false) =>
    open(
      dialog,
      { scope, id, section, detail: showDetail },
      { ...context, ...(project ? { projectId: project.id } : {}) },
    );
  const visibleSections = (scope: SettingsScope) =>
    SECTION_GROUPS[scope]
      .map((group) =>
        group.filter(
          (value) =>
            (scope !== "organization" || value !== "audit" || ["owner", "admin"].includes(me.role)) &&
            (scope !== "organization" || value !== "instance" || Boolean(instance.data?.operator)) &&
            !(scope === "project" && value === "secrets" && ["viewer", "guest"].includes(project?.currentRole ?? "")) &&
            (!search.trim() || ST_SECTIONS[scope][value]?.toLowerCase().includes(search.trim().toLowerCase())),
        ),
      )
      .filter((group) => group.length);
  const openSection = (item: RailItem, value: string) => {
    setDetail(true);
    setSearch("");
    go(item.scope, item.id, value, true);
  };
  const matches = items.filter((item) => visibleSections(item.scope).length);
  const scopeLine =
    place.scope === "personal" || place.scope === "agent"
      ? "Only you"
      : `${entityName ?? ""} · ${items.find((item) => item.scope === place.scope)?.kind ?? ""}`;
  const section = place.section;
  const readonly =
    place.scope === "organization" && !o.isOwner && ["general", "defaults", "instructions"].includes(section);
  const formKey = `${me.userId}:${place.scope}:${place.scope === "organization" ? o.id : place.scope === "personal" ? me.userId : place.id}:${section}`;
  const onSaved = () => notify("Settings saved.");
  const goSection = (s: string) => go(place.scope, place.id, s, true);
  const props = { formKey, onSaved, go: goSection };
  const suggestions = instructions?.suggestions.length ?? 0;
  let content: React.ReactNode = null;
  if (place.scope === "organization")
    content =
      section === "instance" ? (
        <InstanceSettings />
      ) : section === "secrets" ? (
        <SecretsSettings scope="organization" />
      ) : section === "instructions" ? (
        <OrganizationInstructions formKey={formKey} onSaved={onSaved} />
      ) : section === "compute" ? (
        <OrganizationCompute org={o} {...props} />
      ) : section === "models" ? (
        <OrganizationModels org={o} {...props} />
      ) : section === "defaults" ? (
        <OrganizationDefaults org={o} {...props} />
      ) : section === "desks" ? (
        <DesksSettings scope="organization" />
      ) : section === "people" ? (
        <OrganizationPeople org={o} />
      ) : section === "network" ? (
        <OrganizationNetwork />
      ) : section === "github" ? (
        <GitHubSettings />
      ) : section === "audit" ? (
        <OrganizationAudit />
      ) : section === "observability" ? (
        <OrganizationObservability />
      ) : section === "billing" ? (
        <OrganizationBilling org={o} {...props} />
      ) : (
        <OrganizationGeneral org={o} {...props} />
      );
  else if (place.scope === "project" && project)
    content =
      section === "secrets" ? (
        <SecretsSettings scope="project" projectId={project.id} />
      ) : section === "instructions" ? (
        <ProjectInstructions project={project} formKey={formKey} onSaved={onSaved} />
      ) : section === "roles" ? (
        <RolesSettings scope="project" project={project} />
      ) : section === "desks" ? (
        <DesksSettings scope="project" projectId={project.id} />
      ) : section === "defaults" ? (
        <ProjectDefaults project={project} {...props} />
      ) : section === "integrations" ? (
        <IntegrationSettings project={project} />
      ) : section === "automations" ? (
        <ProjectAutomations projectId={project.id} />
      ) : section === "sharing" ? (
        <ProjectSharing project={project} {...props} />
      ) : section === "people" ? (
        <ProjectPeople project={project} />
      ) : (
        <ProjectGeneral
          project={project}
          {...props}
          ruleCount={instructions?.layers.find((l) => l.key === `project:${project.id}`)?.rules.length ?? 0}
        />
      );
  else if (place.scope === "repository" && repo.data)
    content =
      section === "instructions" ? (
        <form id="st-form" data-scope="repository" data-section="instructions" onSubmit={(e) => e.preventDefault()}>
          <fieldset>
            <RepositoryInstructions repo={repo.data} />
          </fieldset>
        </form>
      ) : section === "runtime" ? (
        <RepositoryRuntime repoId={repo.data.id} />
      ) : section === "sync" ? (
        <RepositorySync repoId={repo.data.id} />
      ) : (
        <RepositoryGeneral repoId={repo.data.id} {...props} />
      );
  else if (place.scope === "agent" && agent.data)
    content =
      section === "context" ? (
        <AgentContext
          agentId={agent.data.id}
          {...props}
          edit={(scope, id, s) => open(dialog, { scope, id, section: s }, context)}
        />
      ) : section === "runtime" ? (
        <AgentRuntime agentId={agent.data.id} {...props} />
      ) : (
        <AgentGeneral agentId={agent.data.id} {...props} />
      );
  else if (place.scope === "personal")
    content =
      section === "sessions" ? (
        <SessionsSettings />
      ) : section === "secrets" ? (
        <SecretsSettings scope="personal" projectId={project?.id} />
      ) : section === "yours" ? (
        <Hub />
      ) : section === "appearance" ? (
        <AppearanceSettings {...props} />
      ) : section === "layout" ? (
        <LayoutSettings {...props} />
      ) : section === "shortcuts" ? (
        <ShortcutsSettings {...props} />
      ) : section === "notifications" ? (
        <NotificationSettings {...props} />
      ) : section === "subscriptions" ? (
        <SubscriptionsSettings formKey={formKey} onSaved={onSaved} />
      ) : section === "access-tokens" ? (
        <AccessTokensSettings />
      ) : section === "keys" ? (
        <KeysSettings />
      ) : section === "instructions" ? (
        <PersonalInstructions formKey={formKey} projectId={project?.id} onSaved={onSaved} />
      ) : section === "desks" ? (
        <DesksSettings scope="personal" />
      ) : section === "roles" ? (
        <RolesSettings scope="personal" />
      ) : (
        <Profile {...props} />
      );
  return (
    <div className="st-layout" data-detail={detail}>
      <nav
        ref={sidebar}
        className="st-sidebar"
        aria-label="Settings sections"
        onKeyDown={(event) => {
          if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) || event.target instanceof HTMLInputElement)
            return;
          const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-settings-row]")];
          const index = rows.indexOf(document.activeElement as HTMLButtonElement);
          if (index < 0) return;
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? rows.length - 1
                : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
          event.preventDefault();
          rows[next]?.focus();
        }}
      >
        <label className="st-search">
          <Icon name="search" size={14} />
          <input
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && search) {
                event.preventDefault();
                event.stopPropagation();
                setSearch("");
              }
              if (event.key === "Enter") {
                event.preventDefault();
                const item = matches[0];
                const value = item && visibleSections(item.scope)[0]?.[0];
                if (item && value) openSection(item, value);
              }
            }}
          />
        </label>
        <ul className="st-scope-list">
          {matches.map((item) => {
            const expanded = Boolean(search.trim()) || place.scope === item.scope;
            return (
              <li key={item.scope}>
                <button
                  type="button"
                  data-settings-row
                  className="st-scope-header"
                  aria-expanded={expanded}
                  aria-controls={expanded ? `st-sections-${item.scope}` : undefined}
                  onClick={() => go(item.scope, item.id, SECTION_GROUPS[item.scope][0]?.[0])}
                >
                  {item.mark}
                  <strong>{item.label}</strong>
                  <small>{item.kind}</small>
                </button>
                {expanded && (
                  <div id={`st-sections-${item.scope}`}>
                    {visibleSections(item.scope).map((group) => (
                      <ul className="st-section-group" key={group[0]}>
                        {group.map((value) => (
                          <li key={value}>
                            <button
                              type="button"
                              data-settings-row
                              data-section-key={`${item.scope}:${value}`}
                              aria-current={place.scope === item.scope && section === value ? "page" : undefined}
                              onClick={() => openSection(item, value)}
                            >
                              <Icon name={SECTION_ICONS[value] ?? "settings"} size={16} />
                              <span>{ST_SECTIONS[item.scope][value]}</span>
                              {item.scope === "personal" && value === "instructions" && suggestions > 0 && (
                                <small>{suggestions}</small>
                              )}
                            </button>
                          </li>
                        ))}
                      </ul>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {search.trim() && (
          <p className="st-search-status" role="status">
            {matches.length
              ? `${matches.reduce((count, item) => count + visibleSections(item.scope).flat().length, 0)} sections found`
              : "No settings found"}
          </p>
        )}
      </nav>
      <div className="st-main">
        <button
          type="button"
          className="st-back"
          onClick={() => {
            setDetail(false);
            requestAnimationFrame(() => sidebar.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus());
          }}
        >
          <Icon name="chevronL" size={16} />
          {items.find((item) => item.scope === place.scope)?.kind}
        </button>
        <header className="st-section-heading">
          <h2 ref={heading} tabIndex={-1}>
            {ST_SECTIONS[place.scope][section]}
          </h2>
          <p>{scopeLine}</p>
        </header>
        <div ref={pane} className="st-content" role="region" aria-label="Settings content">
          {content}
          {readonly && section === "instructions" && (
            <p className="st-help">
              The organization owner can change these. Your project and personal instructions add to them.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
export function SettingsFooter() {
  const { place, status } = useSettingsState();
  const org = useOrg().data;
  const dialog = useDialog();
  const me = useMe().data;
  const save = canSave(place.scope, place.section, Boolean(org?.isOwner), me?.role === "billing");
  if (place.scope === "organization" && place.section === "observability") return <ObservabilityFooter />;
  return (
    <>
      <span className="st-save-status" role="status">
        {status}
      </span>
      <button className="button" onClick={dialog.close}>
        Done
      </button>
      {save && (
        <button className="button primary" form="st-form" type="submit">
          Save changes
        </button>
      )}
    </>
  );
}
export const hasDraft = (key: string) => draftStore.get(key) !== undefined;
export { openSettingsAt };
