import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { connectionScope, SAMPLE_GUIDE, SAMPLE_ISSUE, type Connection } from "@veltic/shared";
import { Fragment } from "react";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { useLiveMode } from "../../lib/runtime.ts";
import { useMe } from "../../lib/session.ts";
import { CredentialConnection } from "../integrations/credential.tsx";
import { useIntegrationInstalls, useIntegrationProviders } from "../integrations/data.ts";
import { useNotify } from "../../lib/toast.tsx";
import { Field, StatePill } from "../../lib/ui.tsx";
import { reason, stale, useRepos } from "./data.ts";
import type { RepoActions } from "./open.tsx";

/* Your project connections: your own Linear, Jira and Notion credentials in this project,
   private to you. Imports land on the shared board; your agents read them through Veltic.
   In mock mode the dialog also keeps the demo issue tracker and docs (mockups-mvp/
   environment.js envIntegrationsDialog and envDocsDialog), which never reach live mode. */
function useConnection(projectId: string) {
  return useQuery(trpc.repos.connection.queryOptions({ projectId }));
}

function useConnectionChange(projectId: string) {
  const queryClient = useQueryClient();
  const notify = useNotify();
  const key = trpc.repos.connection.queryKey({ projectId });
  return useMutation({
    mutationFn: ({
      connection,
      change,
    }: {
      connection: Connection;
      change:
        { status: "connected"; repoId: string; scope: Connection["scope"] } | { status: "expired" | "disconnected" };
    }) =>
      change.status === "connected"
        ? trpcClient.repos.connect.mutate({
            projectId,
            repoId: change.repoId,
            scope: change.scope,
            expectedRevision: connection.revision,
            idempotencyKey: idempotencyKey(),
          })
        : trpcClient.repos.setConnectionStatus.mutate({
            projectId,
            status: change.status,
            expectedRevision: connection.revision,
            idempotencyKey: idempotencyKey(),
          }),
    onSuccess: (connection) => {
      queryClient.setQueryData(key, connection);
      if (connection.status === "connected") notify("Demo connection updated for the selected repository.");
    },
    onError: (error) => {
      if (stale(error)) void queryClient.invalidateQueries({ queryKey: key });
      notify(
        stale(error)
          ? "Your connection changed in another tab. It now shows the latest."
          : reason(error, "That didn’t work. Try again."),
        { tone: "warn" },
      );
    },
  });
}

const personalDescriptions: Record<string, string> = {
  linear: "Import issues you can see in Linear onto this project's board.",
  jira: "Import issues from your Jira Cloud site onto this project's board.",
  notion: "Bring pages and database rows shared with your integration in as task briefs.",
};

function PersonalConnections({ projectId, actions }: { projectId: string; actions: RepoActions }) {
  const providers = useIntegrationProviders();
  const installs = useIntegrationInstalls(projectId);
  const me = useMe();
  const dialog = useDialog();
  const canEdit = me.data?.role !== "viewer";
  if (providers.isError || installs.isError)
    return (
      <div className="notice warn" role="alert">
        <span>Your connections couldn't load.</span>
        <button
          className="button small"
          onClick={() => {
            void providers.refetch();
            void installs.refetch();
          }}
        >
          Try again
        </button>
      </div>
    );
  if (!providers.data || !installs.data)
    return (
      <p className="st-help" role="status">
        Loading your connections…
      </p>
    );
  return (
    <section className="personal-connections" aria-label="Your connections">
      <p>
        Connect your own account with a token. Only you can see or use these connections; your agents in this project
        can read them through Veltic.
      </p>
      {(["linear", "jira", "notion"] as const).map((id) => {
        const provider = providers.data.find((p) => p.id === id);
        if (!provider) return null;
        return (
          <CredentialConnection
            key={id}
            provider={provider}
            install={installs.data.find(
              (i) => i.provider === id && !i.sample && i.scope === "personal" && i.status !== "disconnected",
            )}
            projectId={projectId}
            scope="personal"
            canManage={canEdit}
            canImport={canEdit}
            description={personalDescriptions[id]!}
            onOpenTask={(taskId) => {
              dialog.close();
              actions.nav.task(projectId, taskId);
            }}
          />
        );
      })}
    </section>
  );
}

export function ConnectionsBody({ projectId, actions }: { projectId: string; actions: RepoActions }) {
  const live = useLiveMode();
  return (
    <>
      <PersonalConnections projectId={projectId} actions={actions} />
      {!live && <DemoConnection projectId={projectId} actions={actions} />}
    </>
  );
}

function DemoConnection({ projectId, actions }: { projectId: string; actions: RepoActions }) {
  const connection = useConnection(projectId).data;
  const repos = useRepos(projectId).data;
  const change = useConnectionChange(projectId);
  const dialog = useDialog();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const importIssue = useMutation({
    mutationFn: () => trpcClient.repos.importIssue.mutate({ projectId, idempotencyKey: idempotencyKey() }),
    onSuccess: (task) => {
      void queryClient.invalidateQueries({ queryKey: trpc.board.listTasks.queryKey({ projectId }) });
      dialog.close();
      actions.nav.task(projectId, task.taskId);
      if (task.created) notify("Sample issue imported into the shared board.");
    },
    onError: (error) => notify(reason(error, "The issue wasn’t imported. Try again."), { tone: "warn" }),
  });
  if (!connection || !repos) return null;
  const connected = connection.status === "connected";
  const expired = connection.status === "expired";
  const docs = connection.scope === "issues-docs";
  return (
    <section className="demo-connection" aria-label="Demo connection">
      <h3>Demo connection (mock mode)</h3>
      <div className="env-dialog-context">
        <strong>Issue tracker + docs</strong>
        <StatePill
          status={connected ? "running" : "waiting"}
          label={connected ? "Connected" : expired ? "Access expired" : "Not connected"}
        />
      </div>
      <p>
        Connect your sample account to one repository. Access is scoped to reading issues and optional documentation.
      </p>
      <form
        id="env-connect-form"
        key={connection.revision}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const scope = connectionScope.safeParse(data.get("scope"));
          const repoId = String(data.get("repo") ?? "");
          if (!change.isPending && repoId)
            change.mutate({
              connection,
              change: { status: "connected", repoId, scope: scope.success ? scope.data : "issues" },
            });
        }}
      >
        <Field label="Repository scope">
          <select name="repo" required defaultValue={connection.repoId ?? undefined}>
            {repos.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Read access">
          <select name="scope" defaultValue={connection.scope}>
            <option value="issues">Issues only</option>
            <option value="issues-docs">Issues and documentation</option>
          </select>
        </Field>
        <button className={connected ? "button" : "button primary"} type="submit" disabled={!repos.length}>
          {connected ? "Update scope" : expired ? "Reconnect demo account" : "Connect demo account"}
        </button>
      </form>
      {connected ? (
        <>
          <div className="lifecycle-list">
            <div className="lifecycle-row">
              <div>
                <strong>
                  {SAMPLE_ISSUE.externalId} · {SAMPLE_ISSUE.title}
                </strong>
                <p>Import an issue as a shared project task.</p>
              </div>
              <button
                type="button"
                className="button"
                disabled={importIssue.isPending}
                onClick={() => importIssue.mutate()}
              >
                Import issue
              </button>
            </div>
            <div className="lifecycle-row">
              <div>
                <strong>{SAMPLE_GUIDE.title}</strong>
                <p>
                  {docs
                    ? "Read sample documentation and pass it to your agent."
                    : "Add documentation to the scope to read this guide."}
                </p>
              </div>
              <button type="button" className="button" disabled={!docs} onClick={() => actions.guide(projectId)}>
                Read guide
              </button>
            </div>
          </div>
          <details className="env-details">
            <summary>Connection controls</summary>
            <div className="actions">
              <button
                type="button"
                className="button small"
                onClick={() => change.mutate({ connection, change: { status: "expired" } })}
              >
                Simulate expired access
              </button>
              <button
                type="button"
                className="button small"
                onClick={() => change.mutate({ connection, change: { status: "disconnected" } })}
              >
                Disconnect
              </button>
            </div>
          </details>
        </>
      ) : expired ? (
        <div className="notice warn">
          The connection needs your attention. Imported tasks and saved context remain available; new reads wait for
          reconnection.
        </div>
      ) : null}
      <p className="meta env-demo-note">
        Local integration demo. No login, token or external account is used. Connecting grants no access to another
        developer’s private workspace.
      </p>
    </section>
  );
}

export function GuideBody({ projectId, actions }: { projectId: string; actions: RepoActions }) {
  const connection = useConnection(projectId).data;
  const repos = useRepos(projectId).data;
  const mine = useQuery(trpc.agents.listMine.queryOptions({ projectId }));
  const dialog = useDialog();
  const notify = useNotify();
  const send = useMutation({
    mutationFn: (workspaceId: string) =>
      trpcClient.repos.sendGuide.mutate({ projectId, workspaceId, idempotencyKey: idempotencyKey() }),
    onSuccess: ({ workspaceId }) => {
      dialog.close();
      actions.nav.agent(workspaceId);
    },
    onError: (error) => notify(reason(error, "The guide wasn’t sent. Try again."), { tone: "warn" }),
  });
  const repo = repos?.find((r) => r.id === connection?.repoId);
  if (!connection || !repo) return null;
  const agents = (mine.data ?? []).filter((a) => ((a.body as { repos?: string[] }).repos ?? []).includes(repo.slug));
  return (
    <>
      <p className="meta">
        Sample documentation · {repo.slug} · revision {SAMPLE_GUIDE.revision}
      </p>
      <div className="env-guide">
        {SAMPLE_GUIDE.sections.map((s) => (
          <Fragment key={s.heading}>
            <h3>{s.heading}</h3>
            <p>{s.body}</p>
          </Fragment>
        ))}
      </div>
      <form
        id="env-docs-form"
        onSubmit={(e) => {
          e.preventDefault();
          const workspaceId = String(new FormData(e.currentTarget).get("agent") ?? "");
          if (workspaceId && !send.isPending) send.mutate(workspaceId);
        }}
      >
        <Field label="Send context to">
          <select name="agent" required>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </Field>
        <p className="meta">A copy of this guide is added to the selected agent’s private conversation.</p>
      </form>
    </>
  );
}

export function GuideFooter({ projectId, actions }: { projectId: string; actions: RepoActions }) {
  const connection = useConnection(projectId).data;
  const repos = useRepos(projectId).data;
  const mine = useQuery(trpc.agents.listMine.queryOptions({ projectId }));
  const slug = repos?.find((r) => r.id === connection?.repoId)?.slug ?? "";
  const any = (mine.data ?? []).some((a) => ((a.body as { repos?: string[] }).repos ?? []).includes(slug));
  return (
    <>
      <button type="button" className="button" onClick={() => actions.connections(projectId)}>
        Back
      </button>
      <button className="button primary" type="submit" form="env-docs-form" disabled={!any}>
        Send guide to agent
      </button>
    </>
  );
}
