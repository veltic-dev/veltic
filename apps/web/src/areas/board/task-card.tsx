import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { sgHash, type Person, type SharedChange, type Task, type TaskAgent } from "@veltic/shared";
import type { CSSProperties, DragEvent } from "react";
import { trpc } from "../../lib/api.ts";
import { statusLabel } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { Avatar } from "../../lib/ui.tsx";

import type { ProductImpact } from "../product/data.ts";
import { ImpactTag } from "../product/presentation.tsx";

/* A board card (mockups-mvp/app.js taskCard): repository chips without the project prefix,
   a High flag, the viewer's own agent state linking to their private workspace, and a
   review line while a snapshot waits. The whole card opens the task; the title stays the
   keyboard target. */
export function TaskCard({
  task,
  impact,
  projectSlug,
  reviews,
  merged,
  own,
  assignee,
  viewer,
  authorName,
  dragging,
  entering,
  index,
  onOpen,
  onDragStart,
  onDragEnd,
}: {
  task: Task;
  impact?: ProductImpact | undefined;
  projectSlug: string;
  reviews: SharedChange[];
  merged: boolean;
  own: TaskAgent | undefined;
  assignee: Person | undefined;
  viewer: string | undefined;
  authorName: (id: string) => string;
  dragging: boolean;
  entering: boolean;
  index: number;
  onOpen: () => void;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
}) {
  const files = reviews.reduce((n, r) => n + r.files, 0);
  const prefix = `${projectSlug}-`;
  const decision = Boolean((task.extras as { decision?: boolean }).decision);
  const mockup = (task.extras as { mockup?: PinnedMockup }).mockup;
  const severity = (task.extras as { severity?: string }).severity;
  return (
    <article
      className={`task-card spotlight${entering ? " enter-item" : ""}${dragging ? " dragging" : ""}`}
      style={entering ? ({ "--i": Math.min(index, 8) } as CSSProperties) : undefined}
      draggable="true"
      data-task={task.id}
      data-flip={`card-${task.key}`}
      aria-label={`${task.key} ${task.title}`}
      onClick={(e) => !(e.target as Element).closest("a, button, input, select, textarea, summary") && onOpen()}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      <div className="task-card-id">
        <span className="mono">{task.key}</span>
        {(task.priority === "high" || severity === "p0" || severity === "p1") && (
          <span className="task-priority">
            <Icon name="flag" size={11} />
            {severity === "p0" ? "Urgent" : "High"}
          </span>
        )}
      </div>
      <h2>
        <button onClick={onOpen}>{task.title}</button>
      </h2>
      <div className="task-card-repos">
        {task.repos.map((r) => (
          <span key={r} className="repo-label" title={r}>
            {r.startsWith(prefix) ? r.slice(prefix.length) : r}
          </span>
        ))}
        {decision && (
          <span className="sg-card-chip decision">
            <Icon name="flag" size={10} />
            Decision
          </span>
        )}
        {mockup && <MockupChip mockup={mockup} />}
      </div>
      {reviews.length > 0 && (
        <div className="task-card-review">
          <Icon name="branch" size={11} />
          <span>
            {reviews.every((r) => r.authorUserId === viewer)
              ? "Your snapshot · awaiting review"
              : `Review · ${files} ${files === 1 ? "file" : "files"} from ${[...new Set(reviews.map((r) => authorName(r.authorUserId)))].join(", ")}`}
          </span>
        </div>
      )}
      <ImpactTag impact={impact} />
      <div className="task-card-footer">
        {own ? (
          <AgentLine agent={own} />
        ) : task.status === "done" ? (
          <span>{merged ? "Merged into main" : "Completed"}</span>
        ) : (
          <span />
        )}
        <Avatar person={assignee} />
      </div>
    </article>
  );
}

function AgentLine({ agent }: { agent: TaskAgent }) {
  const label =
    agent.attention === "waiting"
      ? "Needs your answer"
      : agent.attention === "limit"
        ? "Limit reached"
        : agent.attention === "failed"
          ? "A check needs a fix"
          : `${statusLabel[agent.status] ?? "Working"}${agent.changes ? ` · ${agent.changes} ${agent.changes === 1 ? "change" : "changes"}` : ""}`;
  const status = agent.attention === "waiting" ? "waiting" : agent.attention ? "failed" : agent.status;
  return (
    <Link
      className={`task-card-agent ${agent.attention === "waiting" ? "waiting" : ""}`}
      to="/agents/$agentId"
      params={{ agentId: agent.workspaceId }}
      aria-label={`Your workspace: ${label}`}
      title={`Your private workspace · ${agent.name}`}
    >
      <span className={`dot ${status}`} />
      <span className={status === "running" ? "shimmer" : ""}>{label}</span>
    </Link>
  );
}

/* A task converted from an Explore mockup (mockups-mvp/stage.js): pinned to one file at the
   hash it had when the project started building, flagged once the file changes or goes. */
interface PinnedMockup {
  repo: string;
  file: string;
  hash: string;
}
function MockupChip({ mockup }: { mockup: PinnedMockup }) {
  const repo = useQuery({ ...trpc.repos.get.queryOptions({ repoId: mockup.repo }), staleTime: 60_000 });
  const current = repo.data?.files[mockup.file];
  const changed = !repo.data
    ? ""
    : current === undefined
      ? "removed"
      : sgHash(current) !== mockup.hash
        ? "changed"
        : "";
  return (
    <span
      className={`sg-card-chip mockup${changed ? " changed" : ""}`}
      title={changed ? "The mockup changed after conversion" : `Pinned to ${mockup.file} @ ${mockup.hash}`}
    >
      <Icon name={changed ? "alert" : "eye"} size={10} />
      {changed === "changed" ? "Mockup changed" : changed === "removed" ? "Mockup removed" : "Mockup"}
    </span>
  );
}
