import { ConfirmInline, TestResult } from "../../components/actions.tsx";
import { SavedSecret, ValueField } from "../secrets/fields.tsx";
import { useState } from "react";
import { chatChannelKind } from "@veltic/shared";
import { useProjects } from "../../lib/session.ts";
import { useBrowserPush } from "./push.ts";
import {
  idempotencyKey,
  useDeleteDeskNotificationChannel,
  useDeskNotificationChannels,
  useSaveChatChannel,
  useLinkTelegram,
  useTestDeskNotificationChannel,
  useRetryNotificationChannel,
  useDeskDeliveryHistory,
  type DeskNotificationChannel,
} from "../desks/delivery-data.ts";
import { StField } from "./parts.tsx";

export const EXTRA_CHANNELS = [
  ["web_push", "Web Push"],
  ["telegram", "Telegram"],
  ["discord", "Discord"],
  ["slack_dm", "Slack"],
] as const;
export function ChannelFailure({ channel }: { channel: DeskNotificationChannel }) {
  const history = useDeskDeliveryHistory(channel.id);
  const retry = useRetryNotificationChannel();
  const failed = history.data?.some((row) => row.status === "failed");
  const waiting = history.data?.some((row) => row.status === "pending" && row.attempts > 0);
  return failed ? (
    <p className="notification-warning" role="status">
      Last delivery failed ·{" "}
      <button
        type="button"
        className="link-button"
        disabled={retry.isPending}
        onClick={() =>
          void retry
            .mutateAsync({
              channelId: channel.id,
              expectedRevision: channel.revision,
              idempotencyKey: idempotencyKey(),
            })
            .catch(() => {})
        }
      >
        Retry
      </button>
      {retry.isError && " · Could not retry. Try again."}
    </p>
  ) : waiting ? (
    <p className="notification-warning" role="status">
      Delivery waiting. Veltic retries for 24 hours.
    </p>
  ) : null;
}
function ChannelActions({ channel }: { channel: DeskNotificationChannel }) {
  const remove = useDeleteDeskNotificationChannel();
  const test = useTestDeskNotificationChannel();
  const [status, setStatus] = useState("");
  const [result, setResult] = useState<boolean>();
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <div className="notification-test">
        <button
          type="button"
          className="button small"
          disabled={test.isPending || !channel.enabled}
          onClick={async () => {
            try {
              const response = await test.mutateAsync({
                channelId: channel.id,
                expectedRevision: channel.revision,
                idempotencyKey: idempotencyKey(),
              });
              setResult(response.delivered);
              setStatus(
                response.delivered ? `Delivered · ${response.elapsedMs} ms` : "Check the connection and try again.",
              );
            } catch {
              setResult(false);
              setStatus("Try again.");
            }
          }}
        >
          Send a test<span className="sr-only"> {channel.name}</span>
        </button>
        {result !== undefined && <TestResult success={result}>{status}</TestResult>}
        <button
          type="button"
          className="button ghost danger small"
          disabled={remove.isPending}
          onClick={() => setConfirm(true)}
        >
          Remove<span className="sr-only"> {channel.name}</span>
        </button>
        {confirm && (
          <ConfirmInline
            question={channel.kind === "web_push" ? "Remove this browser?" : `Remove this ${channel.name} chat?`}
            safeLabel={channel.kind === "web_push" ? "Keep browser" : "Keep chat"}
            confirmLabel={channel.kind === "web_push" ? "Remove browser" : "Remove chat"}
            busy={remove.isPending}
            onCancel={() => setConfirm(false)}
            onConfirm={() => {
              void remove
                .mutateAsync({
                  channelId: channel.id,
                  expectedRevision: channel.revision,
                  idempotencyKey: idempotencyKey(),
                })
                .catch(() => {
                  setResult(false);
                  setStatus("Could not remove this channel. Refresh and try again.");
                });
            }}
          />
        )}
      </div>
      <ChannelFailure channel={channel} />
    </>
  );
}
export function BrowserPushChannel() {
  const channels = useDeskNotificationChannels();
  const { iphone, homeScreen, supported, pending, status, subscribe } = useBrowserPush();
  const browsers = channels.data?.filter((channel) => channel.kind === "web_push") ?? [];
  return (
    <div className="notification-channel" data-testid="browser-push-channel">
      <div className="st-row">
        <div>
          <strong>{iphone ? "This iPhone (Home Screen app)" : "This browser"}</strong>
          <p>Web Push for Needs you and reviews, even when Veltic is closed.</p>
        </div>
        <button
          type="button"
          className="button small"
          disabled={pending || (iphone && !homeScreen) || !supported}
          onClick={() => void subscribe()}
        >
          Turn on
        </button>
      </div>
      {iphone && !homeScreen && (
        <p className="st-help">
          On iPhone, add Veltic to your Home Screen first (Share → Add to Home Screen), then turn on notifications
          there.
        </p>
      )}
      {!supported && !(iphone && !homeScreen) && (
        <p className="st-help">This browser doesn't support Web Push. Try a current browser over HTTPS.</p>
      )}
      {status && (
        <p role="status" className="st-help">
          {status}
        </p>
      )}
      {browsers.map((channel) => (
        <div key={channel.id} className="notification-device">
          <p>
            <strong>{channel.name}</strong> · On
          </p>
          <ChannelActions channel={channel} />
        </div>
      ))}
    </div>
  );
}
function ChatChannel({ kind, label }: { kind: "telegram" | "discord" | "slack_dm"; label: string }) {
  const channels = useDeskNotificationChannels();
  const projects = useProjects().data ?? [];
  const save = useSaveChatChannel();
  const link = useLinkTelegram();
  const saved = channels.data?.filter((channel) => channel.kind === kind) ?? [];
  const [editing, setEditing] = useState<string | null | undefined>(undefined);
  const [credential, setCredential] = useState("");
  const [chatId, setChatId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [details, setDetails] = useState(false);
  const [status, setStatus] = useState("");
  const previous = saved.find((channel) => channel.id === editing);
  const begin = (channel?: DeskNotificationChannel) => {
    setEditing(channel?.id ?? null);
    setProjectId(channel?.projectId ?? "");
    setDetails(channel?.details ?? false);
    setCredential("");
    setChatId("");
    setStatus("");
  };
  return (
    <div className="notification-channel" data-testid={`chat-channel-${kind}`}>
      <div className="st-row">
        <div>
          <strong>{label}</strong>
          <p>
            {kind === "telegram" ? "Connect a bot from @BotFather." : "Connect an incoming webhook."} Short
            notifications with a link to Veltic.
          </p>
        </div>
        <button type="button" className="button small" onClick={() => begin()}>
          {saved.length ? "Add another" : "Connect"}
          <span className="sr-only"> {label}</span>
        </button>
      </div>
      {saved.map((channel) => (
        <div key={channel.id} className="notification-device">
          <p>
            <strong>{channel.name}</strong> · Saved ·{" "}
            {channel.projectId
              ? (projects.find((project) => project.id === channel.projectId)?.name ?? "Project")
              : "Only you"}
            {channel.details ? " · Details on" : " · Short form"}
          </p>
          {kind === "telegram" && !channel.linked && (
            <>
              <p className="st-help">
                Send /start to{" "}
                <a href={`https://t.me/${channel.botName}`} target="_blank" rel="noreferrer">
                  @{channel.botName}
                </a>
              </p>
              <button
                type="button"
                className="button small"
                disabled={link.isPending}
                onClick={async () => {
                  try {
                    await link.mutateAsync({
                      channelId: channel.id,
                      expectedRevision: channel.revision,
                      idempotencyKey: idempotencyKey(),
                    });
                    setStatus("Telegram chat linked.");
                  } catch {
                    setStatus("Send /start to your bot, then try again, or use Replace to paste a chat ID.");
                  }
                }}
              >
                Link chat
              </button>
            </>
          )}
          <SavedSecret
            replacing={editing === channel.id}
            key={`${channel.id}:${channel.revision}`}
            onReplace={() => begin(channel)}
            label={`${label} ${kind === "telegram" ? "bot token" : "webhook URL"}`}
            value={editing === channel.id ? credential : ""}
            onChange={setCredential}
            onCancel={() => {
              setCredential("");
              setEditing(undefined);
            }}
          />
          <ChannelActions channel={channel} />
        </div>
      ))}
      {editing !== undefined && (
        <div className="notification-connect">
          {!previous && (
            <ValueField
              label={`${label} ${kind === "telegram" ? "bot token" : "webhook URL"}`}
              value={credential}
              onChange={setCredential}
              allowFile={false}
            />
          )}
          {kind === "telegram" && (
            <StField label="Chat ID (optional)">
              <input value={chatId} inputMode="text" onChange={(event) => setChatId(event.target.value)} />
            </StField>
          )}
          <StField label={`${label} scope`}>
            <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
              <option value="">Only you</option>
              {projects
                .filter((project) => !["viewer", "guest"].includes(project.currentRole ?? "viewer"))
                .map((project) => (
                  <option value={project.id} key={project.id}>
                    {project.name} · Shared content only
                  </option>
                ))}
            </select>
          </StField>
          <label className="notification-detail">
            <input type="checkbox" checked={details} onChange={(event) => setDetails(event.target.checked)} />
            Include project, desk and title
          </label>
          <p className="st-help">
            Tokens and webhook URLs are encrypted. They are never shown again. Project channels receive shared content
            only.
          </p>
          <div className="notification-test">
            <button
              type="button"
              className="button small"
              disabled={save.isPending}
              onClick={async () => {
                try {
                  await save.mutateAsync({
                    kind,
                    name: label,
                    ...(previous ? { channelId: previous.id, expectedRevision: previous.revision } : {}),
                    ...(credential ? { credential } : {}),
                    ...(chatId ? { chatId } : {}),
                    projectId: projectId || null,
                    details,
                    enabled: true,
                    idempotencyKey: idempotencyKey(),
                  });
                  setCredential("");
                  setChatId("");
                  setEditing(undefined);
                  setStatus(`${label} saved. Choose what to send below.`);
                } catch {
                  setStatus(`Could not save ${label}. Check the connection details and try again.`);
                }
              }}
            >
              Save {label}
            </button>
            {!previous && (
              <button
                type="button"
                className="button small ghost"
                onClick={() => {
                  setCredential("");
                  setChatId("");
                  setEditing(undefined);
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
      {status && (
        <p className="st-help" role="status">
          {status}
        </p>
      )}
    </div>
  );
}
export function ChatChannels() {
  return (
    <>
      {EXTRA_CHANNELS.filter(([kind]) => chatChannelKind.safeParse(kind).success).map(([kind, label]) => (
        <ChatChannel key={kind} kind={kind as "telegram" | "discord" | "slack_dm"} label={label} />
      ))}
    </>
  );
}
