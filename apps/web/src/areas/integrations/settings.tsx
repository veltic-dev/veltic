import { useId, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import type {
  IntegrationInstall,
  IntegrationProviderId,
  Project,
  ProviderInfo,
  SimulateScenario,
} from "@veltic/shared";
import { Icon } from "../../lib/icons.tsx";
import { relativeTime } from "../../lib/format.ts";
import { useMe } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { useRealtimeScopes } from "../realtime/data.ts";
import { errorMessage } from "../settings/data.ts";
import { StField, useNow } from "../settings/parts.tsx";
import { SentrySettings } from "./sentry.tsx";
import { ReviewBotSettings } from "./review-bots.tsx";
import { CredentialConnection } from "./credential.tsx";
import "./live-integrations.css";
import {
  useConnectIntegration,
  useDisconnectIntegration,
  useIntegrationEvents,
  useIntegrationInstalls,
  useIntegrationMappings,
  useIntegrationMcpServers,
  useIntegrationProviders,
  useLinkIntegrationAccount,
  useMapIntegrationChannel,
  useMyIntegrationLinks,
  useSimulateIntegration,
} from "./data.ts";

const order: IntegrationProviderId[] = ["linear", "slack", "jira", "notion", "teams"];
const scenarios: Record<IntegrationProviderId, Array<[SimulateScenario, string]>> = {
  linear: [
    ["linear_issue_delegated", "A delegated Linear issue"],
    ["linear_stop", "Stop a Linear session"],
  ],
  slack: [
    ["slack_mention", "A Slack mention"],
    ["slack_confirm", "Confirm a Slack task"],
    ["slack_approve", "Approve in Slack"],
    ["slack_request_changes", "Request changes in Slack"],
  ],
  jira: [
    ["jira_item_assigned", "An assigned Jira item"],
    ["jira_share", "Share from Jira"],
  ],
  notion: [["notion_page_shared", "A shared Notion page"]],
  teams: [
    ["teams_mention", "A Teams mention"],
    ["teams_approve", "Approve in Teams"],
    ["teams_request_changes", "Request changes in Teams"],
  ],
};
const privacy =
  "Veltic sends task titles, states and links there. Your prompts, files and terminals never leave Veltic.";
export const connectionDescriptions: Record<IntegrationProviderId, string> = {
  linear: "Import Linear issues as board tasks, linked back to Linear.",
  slack: "Post reviews ready, merges and finished tasks to a Slack channel.",
  jira: "Import Jira issues as board tasks, linked back to Jira.",
  notion: "Bring Notion pages and database rows onto the board as task briefs.",
  teams: "Post reviews ready, merges and finished tasks to a Teams channel.",
};
/* The mock-mode sample workspace's app-style flows. */
const descriptions: Record<IntegrationProviderId, string> = {
  linear: "Delegate issues to Veltic and follow progress in Linear.",
  slack: "Mention Veltic in a thread and follow project updates.",
  jira: "Assign work to Veltic and review changes from Jira.",
  notion: "Bring a shared page into a task as its brief.",
  teams: "Mention Veltic in a channel and follow project updates.",
};

export function IntegrationSettings({ project }: { project: Project }) {
  const providers = useIntegrationProviders();
  const installs = useIntegrationInstalls(project.id);
  const links = useMyIntegrationLinks();
  useRealtimeScopes(project.id);
  const me = useMe();
  const admin = project.currentRole === "admin" && me.data?.role !== "viewer";
  const member = me.data?.role !== "viewer" && (admin || project.currentRole === "member");
  const router = useRouter();
  const openTask = (taskId: string) =>
    router.history.push(`/projects/${project.id}?task=${encodeURIComponent(taskId)}`);
  const mock = providers.data?.some((p) => p.simulated);
  return (
    <section aria-label="Project integrations">
      <p className="st-intro">{privacy}</p>
      {mock && (
        <p className="st-help integration-mock-note">
          Mock mode: connections reach Veltic's built-in test provider instead of the real services, and the sample
          workspace is available. Set MODEL_MODE=live to connect for real.
        </p>
      )}
      <div className="integration-list">
        <SentrySettings projectId={project.id} />
        <ReviewBotSettings projectId={project.id} />
      </div>
      {(providers.isPending || installs.isPending || links.isPending) && (
        <p className="st-help" role="status">
          Loading integrations…
        </p>
      )}
      {(providers.isError || installs.isError || links.isError) && (
        <div className="notice warn" role="alert">
          <span>Integrations couldn't load.</span>
          <button
            className="button small"
            onClick={() => {
              void providers.refetch();
              void installs.refetch();
              void links.refetch();
            }}
          >
            Try again
          </button>
        </div>
      )}
      {providers.data && installs.data && links.data && (
        <div className="integration-list">
          {order.map((id) => {
            const provider = providers.data.find((p) => p.id === id);
            if (!provider) return null;
            const real = installs.data.find(
              (i) => i.provider === id && !i.sample && i.scope === "project" && i.status !== "disconnected",
            );
            const sample = installs.data.find((i) => i.provider === id && i.sample && i.status === "connected");
            if (sample && !real)
              return (
                <ProviderRow
                  key={id}
                  provider={provider}
                  install={sample}
                  projectId={project.id}
                  admin={admin}
                  member={member}
                  linkedAs={links.data.find((l) => l.installId === sample.id)?.externalUserName}
                />
              );
            return (
              <CredentialConnection
                key={id}
                provider={provider}
                install={real}
                projectId={project.id}
                scope="project"
                canManage={admin}
                canImport={member}
                onOpenTask={openTask}
                description={connectionDescriptions[id]}
                extraActions={provider.simulated && admin ? <SampleConnect provider={provider} projectId={project.id} /> : null}
              />
            );
          })}
        </div>
      )}
      {!admin && (
        <p className="st-help">
          Admins connect project integrations.
          {member && " Your own Linear, Jira and Notion access lives in Project settings → General → Your connections."}
        </p>
      )}
    </section>
  );
}

function SampleConnect({ provider, projectId }: { provider: ProviderInfo; projectId: string }) {
  const connect = useConnectIntegration(projectId);
  const notify = useNotify();
  return (
    <button
      type="button"
      className="button small ghost"
      disabled={connect.isPending}
      onClick={() =>
        connect.mutate(provider.id, { onSuccess: () => notify(`${provider.name} connected to Sample workspace.`) })
      }
    >
      {connect.isPending ? "Connecting…" : "Use sample workspace"}
    </button>
  );
}

function ProviderRow({
  provider,
  install,
  projectId,
  admin,
  member,
  linkedAs,
}: {
  provider: ProviderInfo;
  install: IntegrationInstall | undefined;
  projectId: string;
  admin: boolean;
  member: boolean;
  linkedAs: string | undefined;
}) {
  const connect = useConnectIntegration(projectId);
  const disconnect = useDisconnectIntegration(projectId);
  const link = useLinkIntegrationAccount();
  const notify = useNotify();
  const [confirm, setConfirm] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const busy = connect.isPending || disconnect.isPending || link.isPending;
  const error = connect.error ?? disconnect.error ?? link.error;
  const fail = () => {
    void connect.reset();
    void disconnect.reset();
    void link.reset();
  };
  return (
    <section className="integration-provider" aria-label={`${provider.name} integration`}>
      <div className="st-row">
        <span className="integration-mark" aria-hidden="true">
          {provider.id === "teams" ? "T" : provider.name[0]}
        </span>
        <div className="integration-description">
          <strong>{provider.name}</strong>
          <p>{descriptions[provider.id]}</p>
          {install && (
            <p>
              Connected to {install.sample ? "Sample workspace" : install.externalWorkspaceName}{" "}
              {install.sample && <span className="side-tag warn">Sample</span>}
            </p>
          )}
          {install && (
            <p className="integration-account-line">
              {linkedAs
                ? `You're linked as @${linkedAs.replace(/^@/, "").toLowerCase()}`
                : `Link your account to start agents from ${provider.name}`}
            </p>
          )}
        </div>
        <div className="integration-actions">
          {admin && (
            <button
              className="button small"
              disabled={busy}
              onClick={() => {
                fail();
                if (install) setConfirm(true);
                else
                  connect.mutate(provider.id, {
                    onSuccess: () => notify(`${provider.name} connected to Sample workspace.`),
                  });
              }}
            >
              {connect.isPending ? "Connecting…" : install ? "Disconnect" : "Connect"}
            </button>
          )}
          {install && !linkedAs && member && (
            <button className="button small" disabled={busy} onClick={() => link.mutate(install.id)}>
              {link.isPending ? "Linking…" : "Link"}
            </button>
          )}
          {install && (
            <button
              type="button"
              className="button small ghost"
              aria-label={`More ${provider.name} options`}
              aria-expanded={expanded}
              aria-controls={detailsId}
              onClick={() => setExpanded((value) => !value)}
            >
              <Icon name="more" size={16} />
            </button>
          )}
        </div>
      </div>
      {error && (
        <p className="st-help" role="alert">
          {errorMessage(error)} Try again with the latest settings.
        </p>
      )}
      {confirm && install && (
        <div className="integration-inline" role="group" aria-label={`Disconnect ${provider.name}`}>
          <p>Disconnect {provider.name}? Task links stay on the board. Agents lose access to its tools.</p>
          <div className="actions">
            <button className="button small" disabled={busy} onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <button
              className="button small danger"
              disabled={busy}
              onClick={() =>
                disconnect.mutate(install, {
                  onSuccess: () => {
                    setConfirm(false);
                    notify(`${provider.name} disconnected.`);
                  },
                })
              }
            >
              {disconnect.isPending ? "Disconnecting…" : `Disconnect ${provider.name}`}
            </button>
          </div>
        </div>
      )}
      {install && (
        <div className="integration-details">
          {(provider.id === "slack" || provider.id === "teams") && <ChannelMapping install={install} admin={admin} />}
          <div id={detailsId} hidden={!expanded}>
            {expanded && <RecentEvents install={install} member={member} />}
          </div>
        </div>
      )}
    </section>
  );
}

function ChannelMapping({ install, admin }: { install: IntegrationInstall; admin: boolean }) {
  const mappings = useIntegrationMappings(install.id);
  const map = useMapIntegrationChannel();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const channel = mappings.data?.find((m) => m.kind === "project_channel");
  return (
    <div className="integration-channel">
      {mappings.isPending ? (
        <p className="st-help" role="status">
          Loading channel…
        </p>
      ) : mappings.isError ? (
        <button className="button small" onClick={() => void mappings.refetch()}>
          Retry channel
        </button>
      ) : (
        <div className="integration-account">
          <p>
            {channel ? `Posts in #${channel.externalKey.replace(/^#/, "")}` : "Choose a channel for project updates."}
          </p>
          {admin && (
            <button
              className="button small ghost"
              onClick={() => {
                setName(channel?.externalKey.replace(/^#/, "") ?? "");
                setEditing(true);
              }}
            >
              {channel ? "Change" : "Choose channel"}
            </button>
          )}
        </div>
      )}
      {editing && (
        <form
          className="integration-inline"
          onSubmit={(e) => {
            e.preventDefault();
            const value = name.trim().replace(/^#/, "");
            if (!value) return;
            map.mutate(
              { installId: install.id, externalChannelId: value, externalChannelName: value },
              { onSuccess: () => setEditing(false) },
            );
          }}
        >
          <StField label="Channel">
            <input
              value={name}
              required
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              placeholder="lumen"
            />
          </StField>
          {map.error && (
            <p className="st-help" role="alert">
              {errorMessage(map.error)}
            </p>
          )}
          <div className="actions">
            <button type="button" className="button small" disabled={map.isPending} onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button className="button small primary" disabled={map.isPending}>
              {map.isPending ? "Saving…" : "Save channel"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function RecentEvents({ install, member }: { install: IntegrationInstall; member: boolean }) {
  const now = useNow();
  const events = useIntegrationEvents(install.id);
  const simulate = useSimulateIntegration();
  const [open, setOpen] = useState(false);
  const [scenario, setScenario] = useState<SimulateScenario>(scenarios[install.provider][0]![0]);
  return (
    <>
      <details className="rv-disclosure integration-events" open>
        <summary>Recent events</summary>
        {events.isPending && (
          <p className="st-help" role="status">
            Loading events…
          </p>
        )}
        {events.isError && (
          <p className="st-help" role="alert">
            Events couldn't load.{" "}
            <button className="text-button" onClick={() => void events.refetch()}>
              Try again
            </button>
          </p>
        )}
        {events.data?.length === 0 && (
          <p className="st-help">No project updates yet. Task state and review links will appear here.</p>
        )}
        {events.data?.map((event) => (
          <div className="integration-event" key={event.id}>
            <Icon name={event.direction === "inbound" ? "arrowR" : "link"} size={12} />
            <div>
              <p>{event.summary}</p>
              <small className="meta">
                <time dateTime={event.createdAt} title={new Date(event.createdAt).toLocaleString()}>
                  {relativeTime(event.createdAt, now)}
                </time>
                {event.status === "failed" && " · Failed"}
              </small>
            </div>
          </div>
        ))}
      </details>
      {install.sample && member && (
        <>
          <button type="button" className="button small ghost" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            Simulate an event…
          </button>
          {open && (
            <form
              className="integration-inline"
              onSubmit={(e) => {
                e.preventDefault();
                simulate.mutate({ installId: install.id, scenario });
              }}
            >
              <StField label="Sample event">
                <select value={scenario} onChange={(e) => setScenario(e.target.value as SimulateScenario)}>
                  {scenarios[install.provider].map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </StField>
              <p className="st-help">Uses sample data in this project.</p>
              {simulate.error && (
                <p className="st-help" role="alert">
                  {errorMessage(simulate.error)}
                </p>
              )}
              {simulate.isSuccess && (
                <p className="st-help" role="status">
                  Sample event queued. Recent events will update when it is processed.
                </p>
              )}
              <button className="button small" disabled={simulate.isPending}>
                {simulate.isPending ? "Sending…" : "Simulate event"}
              </button>
            </form>
          )}
        </>
      )}
    </>
  );
}

export function IntegrationTools({ workspaceId, projectId }: { workspaceId: string; projectId: string }) {
  useRealtimeScopes(projectId, workspaceId);
  const tools = useIntegrationMcpServers(workspaceId);
  if (tools.isPending)
    return (
      <p className="st-help" role="status">
        Loading tools…
      </p>
    );
  if (tools.isError)
    return (
      <p className="st-help" role="alert">
        Tools couldn't load.{" "}
        <button className="text-button" onClick={() => void tools.refetch()}>
          Try again
        </button>
      </p>
    );
  return (
    <p className="st-help">
      Tools:{" "}
      {tools.data.length
        ? tools.data.map((t) => t.name.replace(/ \(.*$/, "") + " (through Veltic)").join(", ")
        : "No connected Linear, Jira or Notion. Connect one in Project settings → Integrations."}
    </p>
  );
}
