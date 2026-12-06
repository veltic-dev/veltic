import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useStartAgent } from "../agents/open.tsx";
import { useReconcile } from "../board/open.tsx";
import { trpc } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { ChooseRepoBody, SetupBody, SetupFooter, StarterBody } from "./app-setup.tsx";
import { ConnectionsBody, GuideBody, GuideFooter } from "./connections.tsx";
import { createStore, type Nav } from "./data.ts";
import { CloneBody } from "./clone.tsx";
import { ExportBody, ExportFooter, exportStore } from "./export.tsx";
import { SyncBody, SyncFooter } from "./github.tsx";
import { NewRepoFooter, NewRepoForm, type NewRepoState } from "./new-repo.tsx";
import { IdlePolicyBody, UsageBody } from "./usage.tsx";

/* Repository and app-environment entry points other areas call (settings, the workspace,
   the palette), and the dialogs behind them. Mockup sources: mockups-mvp/app.js (new-repo,
   sync-settings) and environment.js (env-*). Dialogs render outside the router, so every
   cross-area hook and navigation is resolved here and passed in; when another dialog (such
   as settings) calls these hooks there's no router at all, and links load the page. */
export interface StartAgentOptions {
  projectId: string;
  taskId?: string;
  repoId?: string;
  name?: string;
  prompt?: string;
}
export interface RepoActions {
  nav: Nav;
  startAgent: (options: StartAgentOptions) => void;
  newRepo: (projectId: string) => void;
  sync: (repoId: string) => void;
  setup: (repoId: string, focusChecks?: boolean) => void;
  chooseRepo: (projectId: string) => void;
  starter: (projectId: string) => void;
  connections: (projectId: string) => void;
  guide: (projectId: string) => void;
  exportCode: (target: { projectId?: string; repoId?: string }) => void;
  clone: (repo: { id: string; projectId: string; name: string }) => void;
  usage: () => void;
  idlePolicy: (workspaceId: string) => void;
}

export function useRepoActions(): RepoActions {
  const dialog = useDialog();
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | undefined;
  const go = (path: string) => (router ? router.history.push(path) : window.location.assign(path));
  const queryClient = useQueryClient();
  const startAgent: (options: StartAgentOptions) => void = useStartAgent();
  const reconcile = useReconcile();
  const env = "env-dialog";
  const actions: RepoActions = {
    nav: {
      agent: (agentId) => go(`/agents/${agentId}`),
      task: (projectId, taskId) => go(`/projects/${projectId}?task=${encodeURIComponent(taskId)}`),
      repo: (repoId, options) => go(`/repositories/${repoId}${options?.setup ? "?setup=1" : ""}`),
    },
    startAgent,
    newRepo: (projectId) => {
      const store = createStore<NewRepoState>({ source: "new", pending: false });
      dialog.open({
        title: "Add repository",
        body: (
          <NewRepoForm
            projectId={projectId}
            store={store}
            nav={actions.nav}
            onImported={() => go(`/projects/${projectId}/repositories`)}
          />
        ),
        footer: <NewRepoFooter store={store} />,
      });
    },
    sync: async (repoId) => {
      const repo = await queryClient.ensureQueryData(trpc.repos.get.queryOptions({ repoId }));
      dialog.open({
        title: `${repo.name} · GitHub`,
        body: <SyncBody repoId={repoId} onReconcile={(diverged) => reconcile({ repoId: diverged.id })} />,
        footer: <SyncFooter repoId={repoId} />,
      });
    },
    setup: (repoId, focusChecks) =>
      dialog.open({
        title: "Configure app",
        className: env,
        body: <SetupBody repoId={repoId} focusChecks={focusChecks} />,
        footer: <SetupFooter repoId={repoId} actions={actions} />,
      }),
    chooseRepo: (projectId) =>
      dialog.open({
        title: "Choose an app repository",
        className: env,
        body: <ChooseRepoBody projectId={projectId} actions={actions} />,
        footer: (
          <button type="button" className="button" onClick={() => actions.starter(projectId)}>
            Create starter
          </button>
        ),
      }),
    starter: (projectId) =>
      dialog.open({
        title: "Create a starter app",
        className: env,
        body: <StarterBody projectId={projectId} actions={actions} />,
        footer: (
          <>
            <button type="button" className="button" onClick={dialog.close}>
              Cancel
            </button>
            <button className="button primary" type="submit" form="env-starter-form">
              Create starter
            </button>
          </>
        ),
      }),
    connections: (projectId) =>
      dialog.open({
        title: "Project connections",
        className: env,
        body: <ConnectionsBody projectId={projectId} actions={actions} />,
        footer: (
          <button type="button" className="button" onClick={dialog.close}>
            Done
          </button>
        ),
      }),
    guide: (projectId) =>
      dialog.open({
        title: "Analytics integration guide",
        className: env,
        body: <GuideBody projectId={projectId} actions={actions} />,
        footer: <GuideFooter projectId={projectId} actions={actions} />,
      }),
    exportCode: (target) => {
      const store = exportStore();
      dialog.open({
        title: "Export published code",
        className: env,
        body: <ExportBody target={target} store={store} />,
        footer: <ExportFooter target={target} store={store} />,
      });
    },
    clone: (repo) =>
      dialog.open({
        title: `Clone ${repo.name}`,
        className: env,
        body: (
          <CloneBody repoId={repo.id} onStartAgent={() => startAgent({ projectId: repo.projectId, repoId: repo.id })} />
        ),
      }),
    usage: () =>
      dialog.open({
        title: "Account usage",
        className: env,
        body: <UsageBody actions={actions} />,
        footer: (
          <button type="button" className="button primary" onClick={dialog.close}>
            Done
          </button>
        ),
      }),
    idlePolicy: (workspaceId) =>
      dialog.open({
        title: "Environment and idle policy",
        className: env,
        body: <IdlePolicyBody workspaceId={workspaceId} actions={actions} />,
        footer: (
          <button type="button" className="button primary" onClick={dialog.close}>
            Done
          </button>
        ),
      }),
  };
  return actions;
}

export function useNewRepo() {
  return useRepoActions().newRepo;
}
/* GitHub import and sync for one repository. */
export function useGithubSync() {
  return useRepoActions().sync;
}
/* Your private app setup: services, startup commands, sample secrets, database. With only a
   project, you choose the repository first. */
export function useConfigureApp() {
  const actions = useRepoActions();
  return (target: { projectId?: string; repoId?: string; checks?: boolean }) =>
    target.repoId
      ? actions.setup(target.repoId, target.checks)
      : target.projectId
        ? actions.chooseRepo(target.projectId)
        : undefined;
}
/* Your repository-scoped connections (issues, docs). */
export function useConnections() {
  return useRepoActions().connections;
}
/* Download a published revision. */
export function useExportCode() {
  return useRepoActions().exportCode;
}
/* A workspace's idle policy, with compute and storage estimates. */
export function useIdlePolicy() {
  return useRepoActions().idlePolicy;
}
/* Your own usage: workspaces, model usage and hosting estimates. */
export function useUsage() {
  return useRepoActions().usage;
}
