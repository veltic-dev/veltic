import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { Project, ProjectOverview, Workspace } from "@veltic/shared";
import { Fragment, useEffect, useRef } from "react";
// Morning brief.
import { MorningBrief } from "../desks/morning.tsx";
import { homeOrder } from "../settings/customise.ts";
import { useOpenTeammateHandoff } from "../teams/handoffs.tsx";
import { OrganizationInvitations } from "../signin/invitations.tsx";
import { ProjectInvitations } from "../board/open.tsx";
import { useUsage } from "../repos/open.tsx";
import { trpc } from "../../lib/api.ts";
import { greeting, money, plural } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { usePrefs } from "../../lib/prefs.ts";
import { useMe, useProjects } from "../../lib/session.ts";
import { Avatar, Glyph, PageLoading, StatePill } from "../../lib/ui.tsx";
import { isWaiting, useAttention, type AttentionItem } from "../../shell/attention.ts";
import { agentSummary, appRunning, isWorking, summaryStatus } from "./agents.ts";
import { ContinueCard } from "./continue.tsx";
import { Entrance, useEnter, useEntrance } from "./entrance.ts";
import { useNewProject } from "./open.tsx";
import { AskBox } from "../ask/box.tsx";
import { PinButton, TodaySection, useTodayPins } from "./today.tsx";
import { DeskTeachingRow } from "../desks/section.tsx";
import { PhoneEntry } from "../companion/entry.tsx";

/* Home (mockups-mvp/app.js renderProjects): a greeting and summary, then your sections in
   your order (Needs you always shows when something needs you), then every project. */

export function Launcher() {
  const me = useMe();
  const prefs = usePrefs();
  const projects = useProjects();
  const overview = useQuery(trpc.projects.overview.queryOptions({}));
  const mine = useQuery(trpc.agents.listMine.queryOptions({}));
  const items = useAttention();
  const newProject = useNewProject();
  const search = useSearch({ strict: false });
  const navigate = useNavigate();
  const opened = useRef(false);
  useEffect(() => {
    if (!search.newProject || opened.current) return;
    opened.current = true;
    newProject();
    void navigate({ to: "/", search: {}, replace: true });
  }, [search.newProject, newProject, navigate]);
  const agents = mine.data ?? [];
  const pins = useTodayPins(projects.data);
  const project = (id: string) => projects.data?.find((p) => p.id === id);
  const hidden = prefs.layout?.hidden ?? [];
  const order = homeOrder(prefs.layout?.home);
  const recent = agents.filter((a) => a.status !== "stopped").slice(0, 3);
  const entering = useEntrance(Boolean(projects.data && mine.data && overview.data));
  return (
    <Entrance value={entering}>
      <div className="page launcher">
        <div className="page-heading">
          <div>
            <p className="launcher-greeting">{greeting(me.data?.name ?? "")}</p>
            <h1>Projects</h1>
            {mine.isSuccess ? (
              <Summary agents={agents} reviews={items.filter((i) => i.kind === "review").length} />
            ) : (
              <p className="launcher-summary" aria-hidden="true">
                &nbsp;
              </p>
            )}
          </div>
          <div className="actions wf-launcher-actions">
            <button className="button primary" onClick={() => newProject()}>
              <Icon name="plus" size={14} />
              New project
            </button>
          </div>
        </div>
        <UsageLine />
        <PhoneEntry />
        <OrganizationInvitations />
        <ProjectInvitations />
        {order
          .filter((id) => id === "needs" || !hidden.includes(id))
          .map((id) => (
            <Fragment key={id}>
              {id === "ask" && <AskBox />}
              {id === "needs" && (
                <>
                  <NeedsYou items={items} />
                  <DeskTeachingRow />
                </>
              )}
              {id === "brief" && <MorningBrief />}
              {id === "today" && (
                <TodaySection pins={pins} agents={agents} attention={items} overview={overview.data} />
              )}
              {id === "resume" && recent.length > 0 && (
                <>
                  <div className="section-heading">
                    <h2>Pick up where you left off</h2>
                    <Link to="/agents">All my agents →</Link>
                  </div>
                  <section className="continue-grid" aria-label="Resume your work">
                    {recent.map((a, i) => (
                      <ContinueCard key={a.id} agent={a} project={project(a.projectId)} index={i} />
                    ))}
                  </section>
                </>
              )}
            </Fragment>
          ))}
        <div className="section-heading">
          <h2>Your projects</h2>
          {pins.length < 2 && <span className="meta">Pin the ones you’re working on today</span>}
        </div>
        {projects.isError ? (
          <section className="empty">
            <Icon name="alert" size={25} />
            <h1>Projects didn’t load</h1>
            <p>Check your connection and try again.</p>
            <button className="button" onClick={() => void projects.refetch()}>
              Try again
            </button>
          </section>
        ) : projects.isPending ? (
          <PageLoading label="Loading your projects…" />
        ) : projects.data && !projects.data.length ? (
          <section className="empty">
            <Icon name="layers" size={25} />
            <h1>Start your first project</h1>
            <p>Describe what you want to build. Veltic sets up its repository, its board and your first agent.</p>
            <button className="button primary" onClick={() => newProject()}>
              <Icon name="plus" size={14} />
              New project
            </button>
          </section>
        ) : (
          <section className="project-list" aria-label="Your projects">
            {projects.data?.map((p, i) => (
              <ProjectRow
                key={p.id}
                project={p}
                agents={agents.filter((a) => a.projectId === p.id)}
                overview={overview.data?.find((o) => o.projectId === p.id)}
                pins={pins}
                index={i}
              />
            ))}
          </section>
        )}
      </div>
    </Entrance>
  );
}

function Summary({ agents, reviews }: { agents: Workspace[]; reviews: number }) {
  const working = agents.filter(isWorking).length;
  const waiting = agents.filter(isWaiting).length;
  const apps = agents.filter(appRunning).length;
  if (!working && !waiting && !apps && !reviews)
    return <p className="launcher-summary">Everything is quiet. Start an agent from a project.</p>;
  return (
    <p className="launcher-summary">
      {working > 0 && (
        <span>
          <span className="dot running" />
          {plural(working, "agent")} working
        </span>
      )}
      {waiting > 0 && (
        <span>
          <span className="dot waiting" />
          {waiting} {waiting === 1 ? "needs" : "need"} your answer
        </span>
      )}
      {apps > 0 && (
        <span>
          <Icon name="globe" size={13} />
          {plural(apps, "app")} running
        </span>
      )}
      {reviews > 0 && (
        <span>
          <Icon name="branch" size={13} />
          {plural(reviews, "review")} waiting
        </span>
      )}
    </p>
  );
}

/* Your own usage only (mockups-mvp/environment.js): recorded model and compute spend, and
   the current Veltic compute and storage estimates. */
function UsageLine() {
  const usage = useUsage();
  const summary = useQuery(trpc.repos.usage.queryOptions({}));
  const totals = summary.data;
  if (!totals) return null;
  return (
    <div className="env-account-line">
      <span>
        Your usage <strong>{money(totals.total)}</strong>
        <span className="env-account-detail muted">
          Veltic compute {money(totals.hourly)}/hr · retained storage {money(totals.storage)}/month
          {totals.external ? " · external infrastructure billed separately" : ""}
        </span>
      </span>
      <button type="button" className="button ghost small" onClick={() => usage()}>
        Account usage
      </button>
    </div>
  );
}

export function NeedsYou({ items }: { items: AttentionItem[] }) {
  const enter = useEnter();
  const openHandoff = useOpenTeammateHandoff();
  if (!items.length) return null;
  return (
    <>
      <div className="section-heading">
        <h2>Needs you</h2>
        <span className="meta">{plural(items.length, "item")}</span>
      </div>
      <section className="needs-list" aria-label="Needs your attention">
        {items.map((item, i) => (
          <div
            key={item.key ?? item.title}
            className={`needs-row spotlight ${item.kind}${enter(i).className}`}
            style={enter(i).style}
          >
            <span className="needs-icon" aria-hidden="true">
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
            </span>
            <div>
              <strong>{item.title}</strong>
              <p>
                {item.projectName} · {item.detail}
              </p>
            </div>
            {item.handoff ? (
              <button
                className="button"
                aria-label={`Start my agent: ${item.title}`}
                onClick={() => openHandoff(item.handoff!)}
              >
                Start my agent<span className="sr-only">: {item.title}</span>
                <Icon name="arrowR" size={13} />
              </button>
            ) : (
              <Link
                className="button"
                to={item.to}
                params={item.params}
                {...(item.search ? { search: item.search } : {})}
              >
                {item.action}
                <span className="sr-only">: {item.title}</span> <Icon name="arrowR" size={13} />
              </Link>
            )}
          </div>
        ))}
      </section>
    </>
  );
}

function ProjectRow({
  project,
  agents,
  overview,
  pins,
  index,
}: {
  project: Project;
  agents: Workspace[];
  overview: ProjectOverview | undefined;
  pins: Project[];
  index: number;
}) {
  const me = useMe().data;
  const enter = useEnter()(index);
  const repos = overview?.repositories ?? 0;
  const members = project.memberIds;
  return (
    <div className={`project-row-wrap${enter.className}`} style={enter.style}>
      <Link className="project-row spotlight" to="/projects/$projectId" params={{ projectId: project.id }}>
        <div className="project-identity">
          <Glyph project={project} />
          <div>
            <h2>{project.name}</h2>
            <p>{project.description}</p>
          </div>
        </div>
        <span className="project-meta">
          {repos} {repos === 1 ? "repository" : "repositories"}
          <br />
          <span className="project-members">
            {members.map((id) => (
              <Avatar key={id} person={me?.people.find((u) => u.id === id)} />
            ))}
            {members.length === 1 ? "Just you" : `${members.length} members`}
          </span>
        </span>
        <div>
          {project.import && project.import.status !== "succeeded" ? (
            <span className="meta">{project.import.status === "failed" ? "Import needs attention" : "Importing…"}</span>
          ) : agents.length ? (
            <StatePill status={summaryStatus(agents)} label={agentSummary(agents).join(" · ")} />
          ) : (
            <span className="meta">No agents yet</span>
          )}
        </div>
        <Icon name="arrowR" size={16} />
      </Link>
      <PinButton project={project} pins={pins} />
    </div>
  );
}
