import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import type { Workspace } from "@veltic/shared";
import { trpc } from "../../lib/api.ts";
import { statusLabel, relativeTime } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useMe, useProject, useProjects } from "../../lib/session.ts";
import { PageLoading, StatePill } from "../../lib/ui.tsx";
import { ProjectHeader } from "../board/project-header.tsx";
import { body } from "./hooks.ts";
import { useStartAgent } from "./open.tsx";
import { money, usageOf } from "./util.ts";
import { limitBadge, limitPause } from "./limit-state.ts";

/* Your private agents (mockups-mvp/app.js renderAgents), across projects or in one. Only
   the signed-in developer's own workspaces are listed. */
function AgentRow({
  agent,
  index,
  taskKey,
  projectName,
}: {
  agent: Workspace;
  index: number;
  taskKey?: string | undefined;
  projectName?: string;
}) {
  const b = body(agent);
  const limit = limitPause(agent);
  const question = b.question;
  return (
    /* Rows settle in once when the list first appears; re-renders keep them in place. */
    <Link
      className={`agent-row spotlight ${agent.status} enter-item`}
      style={{ "--i": Math.min(index, 8) } as React.CSSProperties}
      to="/agents/$agentId"
      params={{ agentId: agent.id }}
    >
      <div className="agent-row-title">
        <Icon name="terminal" size={17} />
        <div>
          <h2>{agent.name}</h2>
          <p>
            {agent.model}
            {taskKey && (
              <>
                {" · "}
                <span className="mono">{taskKey}</span>
              </>
            )}
            {projectName !== undefined && ` · ${projectName}`}
          </p>
        </div>
      </div>
      <div>
        <StatePill
          status={limit ? "waiting" : agent.status}
          label={limit ? limitBadge[limit] : (statusLabel[agent.status] ?? agent.status)}
        />
        <p className={question ? "agent-question" : ""}>{question ?? b.progress}</p>
      </div>
      <div>
        <p className="agent-repos">{(b.repos ?? []).join(" + ")}</p>
        <p>
          {b.collaborators?.length ? `${b.collaborators.length} connected · ` : ""}
          {relativeTime(agent.updatedAt)} · {money(usageOf(b).total)} used
        </p>
      </div>
      <Icon name="arrowR" size={15} />
    </Link>
  );
}

export function AgentList() {
  const { projectId } = useParams({ strict: false }) as { projectId?: string };
  const project = useProject(projectId);
  const projects = useProjects();
  const me = useMe();
  const startAgent = useStartAgent();
  const mine = useQuery({
    ...trpc.agents.listMine.queryOptions(projectId ? { projectId } : {}),
    refetchInterval: 60_000,
  });
  const agents = mine.data ?? [];
  useEffect(() => {
    document.title = `${project ? `${project.name} · ` : ""}My agents · Veltic`;
  }, [project]);
  const projectIds = [...new Set(agents.map((a) => a.projectId))];
  const tasks = useQueries({
    queries: projectIds.map((id) => trpc.board.listTasks.queryOptions({ projectId: id })),
  });
  const taskKey = (taskId: string | null) =>
    taskId ? tasks.flatMap((t) => t.data ?? []).find((t) => t.id === taskId)?.key : undefined;
  const list = (
    <>
      <section className="agent-list" aria-label="Your private agents">
        {agents.length ? (
          agents.map((a, i) => (
            <AgentRow
              key={a.id}
              agent={a}
              index={i}
              taskKey={taskKey(a.taskId)}
              {...(projectId ? {} : { projectName: projects.data?.find((p) => p.id === a.projectId)?.name ?? "" })}
            />
          ))
        ) : mine.isSuccess ? (
          <div className="empty-block">
            <h2>No agents yet</h2>
            <p>
              Start an agent with a task or a short prompt, choose its model and repositories, and Veltic prepares a
              private workspace on your selected target with its own worktrees, terminals and preview.
            </p>
          </div>
        ) : (
          <PageLoading label="Loading your agents…" failed={mine.isError} retry={() => void mine.refetch()} />
        )}
      </section>
      <p className="agent-privacy">
        Shared tasks never expose another developer’s prompts, terminals or private changes.
      </p>
    </>
  );
  const start = (
    <button className="button primary" onClick={() => startAgent(projectId ? { projectId } : {})}>
      <Icon name="plus" size={14} />
      Start agent
    </button>
  );
  if (projectId && project)
    return (
      <>
        <ProjectHeader
          project={project}
          page="agents"
          settings
          summary={
            <>
              <Icon name="lock" size={12} />
              Private to {me.data?.name} · {agents.length} {agents.length === 1 ? "agent" : "agents"}
            </>
          }
          actions={start}
        />
        <div className="project-body">{list}</div>
      </>
    );
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <h1>My agents</h1>
          <p>
            <Icon name="lock" size={12} /> Your private workspaces across projects. Only {me.data?.name} can see them.
          </p>
        </div>
        {start}
      </div>
      <div className="">{list}</div>
    </div>
  );
}
