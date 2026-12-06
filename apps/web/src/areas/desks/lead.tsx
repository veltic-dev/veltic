import { useQueries, useQuery } from "@tanstack/react-query";
import type { AskRef } from "@veltic/shared";
import { trpc } from "../../lib/api.ts";
import { useProjects } from "../../lib/session.ts";
import { AskInline } from "../ask/text.tsx";

// Resolve only resources this person can read; a headline cannot invent a private link.
export function BriefLead({ text }: { text: string }) {
  const mine = useQuery(trpc.agents.listMine.queryOptions({}));
  const projects = useProjects();
  const tasks = useQueries({
    queries: (projects.data ?? [])
      .filter((project) => text.includes(`${project.key}-`))
      .map((project) => trpc.board.listTasks.queryOptions({ projectId: project.id })),
  });
  const refs: Record<string, AskRef> = {};
  const labels: Array<{ label: string; token: string }> = [];
  for (const workspace of mine.data ?? []) {
    const token = `[agent:${workspace.id}]`;
    refs[token] = {
      kind: "agent",
      id: workspace.id,
      label: workspace.name,
      status: workspace.status,
      projectId: workspace.projectId,
      key: null,
    };
    labels.push({ label: workspace.name, token });
  }
  for (const task of tasks.flatMap((query) => query.data ?? [])) {
    const token = `[task:${task.key}]`;
    refs[token] = {
      kind: "task",
      id: task.id,
      label: task.title,
      status: task.status,
      projectId: task.projectId,
      key: task.key,
    };
    labels.push({ label: task.key, token });
  }
  const byLabel = new Map(
    labels.sort((a, b) => b.label.length - a.label.length).map((entry) => [entry.label, entry.token]),
  );
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = byLabel.size
    ? new RegExp(`(?<![a-zA-Z0-9_:-])(${[...byLabel.keys()].map(escape).join("|")})(?![a-zA-Z0-9_-])`, "g")
    : null;
  const source = pattern ? text.replace(pattern, (label) => byLabel.get(label) ?? label) : text;
  return <AskInline text={source} refs={refs} />;
}
