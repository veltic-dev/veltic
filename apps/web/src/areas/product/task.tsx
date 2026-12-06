import { Icon } from "../../lib/icons.tsx";
import { useQuery } from "@tanstack/react-query";
import { trpc } from "../../lib/api.ts";
import { useOpenDesk } from "../desks/open.tsx";
import { useProductImpacts, useProductSuggestions, useProjectAgents } from "./data.ts";
import { dateLabel, ImpactTag } from "./presentation.tsx";
import { useOpenSuggestion } from "./suggestion.tsx";

export function TaskSuggestion({ projectId, taskId }: { projectId: string; taskId: string }) {
  const suggestions = useProductSuggestions(projectId);
  const agents = useProjectAgents(projectId);
  const impacts = useProductImpacts(projectId, taskId);
  const open = useOpenSuggestion(projectId);
  const openDesk = useOpenDesk();
  const detail = useQuery(trpc.board.getTask.queryOptions({ taskId }));
  const suggestion = suggestions.data?.find((s) => s.taskId === taskId);
  const extras = detail.data?.task.extras as { deskId?: string; deskRunId?: string; deskName?: string } | undefined;
  if (!suggestion && !extras?.deskId) return null;
  const deskId = extras?.deskId ?? (suggestion?.deskScope ? suggestion.agentId : undefined);
  const runId = extras?.deskRunId ?? suggestion?.deskRunId;
  if (deskId)
    return (
      <div className="product-task-origin">
        <button className="link-button" onClick={() => openDesk({ deskId, ...(runId ? { runId } : {}) })}>
          <Icon name="link" size={12} />
          From {extras?.deskName ?? suggestion?.agentName ?? "desk"}
          {suggestion ? ` · ${dateLabel(suggestion.createdAt)} brief` : ""}
        </button>
        <ImpactTag impact={impacts.data?.find((i) => i.verdict)} />
      </div>
    );
  if (!suggestion) return null;
  const name = agents.data?.find((a) => a.id === suggestion.agentId)?.name ?? suggestion.agentName ?? "a project agent";
  return (
    <div className="product-task-origin">
      <button className="link-button" onClick={() => void open(suggestion.id)}>
        <Icon name="link" size={12} />
        From a suggestion by {name}
      </button>
      <ImpactTag impact={impacts.data?.find((i) => i.verdict)} />
    </div>
  );
}
