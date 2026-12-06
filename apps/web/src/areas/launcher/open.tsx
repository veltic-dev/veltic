import type { Project, Workspace, WorkspaceBody } from "@veltic/shared";
import { useQuery } from "@tanstack/react-query";
import { trpc, trpcClient } from "../../lib/api.ts";
import { useEffect, useRef } from "react";
import { useNotify } from "../../lib/toast.tsx";
import {
  liveFirstRunOf,
  MockupThumb,
  NextStepsCard,
  ProposedTasksCard,
  setupOf,
  SetupPanel,
  SuggestionsCard,
} from "./first-run.tsx";
import { useNewProjectDialog } from "./new-project.tsx";
import { StageChip as Chip, StagePhoneStrip as PhoneStrip, useStartBuildingDialog } from "./stage.tsx";

/* The launcher's entry points for other areas. */

/* New project (mockups-mvp/entry.js): the prompt-first dialog, then the guided first run on
   top of the new project's board. */
export function useNewProject() {
  const open = useNewProjectDialog();
  return () => open();
}

/* Explore → Build (mockups-mvp/stage.js): the three-step Start building wizard. */
export function useStartBuilding() {
  return useStartBuildingDialog();
}

/* For the board header (app.js projectSummary): the Explore stage chip with Start building,
   or "Built from {repo} @ {version}" after conversion. Renders nothing for other projects. */
export function StageChip({ project }: { project: Project }) {
  const start = useStartBuilding();
  return <Chip project={project} onStart={() => start(project.id)} />;
}
/* For the board on phones, under the view tabs. */
export function StagePhoneStrip({ project }: { project: Project }) {
  const start = useStartBuilding();
  return <PhoneStrip project={project} onStart={() => start(project.id)} />;
}

/* For the agent workspace: a new project's first run lives in its agent's body.setup (mock)
   or body.liveFirstRun (live). While a scripted run runs, Preview shows <FirstRunPanel>; the
   transcript's "suggestions" and "next" events render with <FirstRunEvent>, including tasks
   a live agent suggested later. */
export const hasFirstRun = (workspace: Workspace | undefined) => {
  const s = setupOf(workspace);
  return Boolean(s && !s.done);
};
export function FirstRunPanel({ workspace, project }: { workspace: Workspace; project: Project }) {
  return setupOf(workspace) ? <SetupPanel workspace={workspace} project={project} /> : null;
}
/* An Explore project's first mockup, once set up: shown in Preview instead of an app. */
export function firstRunMockup(workspace: Workspace | undefined) {
  const s = setupOf(workspace);
  if (!s?.done || !s.mockup) return undefined;
  const file = (workspace?.body as Partial<WorkspaceBody> | undefined)?.fileManifest?.[s.repo]?.[s.mockup];
  return file ? { repo: s.repo, path: s.mockup, hash: file.hash } : undefined;
}
export function FirstRunMockup({
  workspaceId,
  mockup,
  project,
}: {
  workspaceId: string;
  mockup: NonNullable<ReturnType<typeof firstRunMockup>>;
  project: Project;
}) {
  const file = useQuery({
    queryKey: [...trpc.agents.file.pathKey(), workspaceId, mockup.repo, mockup.path, mockup.hash],
    queryFn: () => trpcClient.agents.file.query({ workspaceId, repo: mockup.repo, path: mockup.path }),
  });
  if (file.isPending) return <p role="status">Loading mockup…</p>;
  if (file.isError) return <p role="alert">{file.error.message}</p>;
  return (
    <figure className="first-run-mockup">
      <MockupThumb html={file.data.content ?? ""} label={`${project.name} mockup`} />
      <figcaption className="meta">Mockup · not a working app</figcaption>
    </figure>
  );
}
export function FirstRunEvent({
  kind,
  seq,
  data,
  workspace,
  project,
  onOpenBoard,
  onShare,
}: {
  kind: string;
  seq?: number;
  data?: Record<string, unknown>;
  workspace: Workspace;
  project: Project;
  onOpenBoard: () => void;
  onShare: () => void;
}) {
  /* A live agent's suggest_tasks proposal, in any of its workspaces. */
  if (kind === "suggestions" && data?.proposal === true && seq !== undefined)
    return (
      <ProposedTasksCard workspace={workspace} project={project} seq={seq} data={data} onOpenBoard={onOpenBoard} />
    );
  if (kind === "next" && (setupOf(workspace) || liveFirstRunOf(workspace)))
    return <NextStepsCard workspace={workspace} project={project} onShare={onShare} />;
  if (!setupOf(workspace)) return null;
  if (kind === "suggestions")
    return <SuggestionsCard workspace={workspace} project={project} onOpenBoard={onOpenBoard} />;
  return null;
}

/* "{Project} is ready. Set up in Ns." once, when the first run finishes while you watch its
   workspace (mockups-mvp/entry.js). */
export function useFirstRunReady(workspace: Workspace | undefined, project: Project | undefined) {
  const notify = useNotify();
  const s = setupOf(workspace);
  const was = useRef(s?.done);
  useEffect(() => {
    if (s?.done && was.current === false && project)
      notify(`${project.name} is ready.${s.seconds ? ` Set up in ${s.seconds}s.` : ""}`, { tone: "done" });
    was.current = s?.done;
  }, [s?.done, s?.seconds, project, notify]);
}
