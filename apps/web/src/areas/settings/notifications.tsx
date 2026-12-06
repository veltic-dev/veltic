import { CopyButton, TestResult } from "../../components/actions.tsx";
import { useState } from "react";
import { deskDigestSettings, deskWebhookUrl } from "@veltic/shared";
import { queryClient, trpc, isCode } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { useMe, useProjects } from "../../lib/session.ts";
import { usePrefs } from "../../lib/prefs.ts";
import { useVisibleDesks } from "../desks/data.ts";
import {
  idempotencyKey,
  useDeskNotificationChannels,
  useDeskDeliveryPreferences,
  useDeskDeliveryHistory,
  useCreateDeskNotificationChannel,
  useUpdateDeskNotificationChannel,
  useUpdateDeskDeliveryPreferences,
  useTestDeskNotificationChannel,
  useReplaceDeskWebhookKey,
  type DeskNotificationChannel,
} from "../desks/delivery-data.ts";
import { CU_RECAP, notificationsOf } from "./customise.ts";
import { usePrefsSaver } from "./data.ts";
import { StField, Options, useStForm } from "./parts.tsx";
import { BrowserPushChannel, ChatChannels, EXTRA_CHANNELS, ChannelFailure } from "./push-channels.tsx";
import { setStatus } from "./store.ts";
import "./notifications.css";

const KINDS = [
  ["answers", "An agent needs an answer", "A question or a secret you can resolve."],
  ["blockers", "Work is blocked", "Spending limits and interrupted workers."],
  ["reviews", "A shared review is ready", ""],
  ["completion", "Work completes", ""],
  ["finding", "A desk finds something", "What counts is set per desk, below."],
  ["brief", "Your Morning brief", ""],
] as const;
const CHANNELS = [["email", "Email"], ["webhook", "Webhook"], ...EXTRA_CHANNELS] as const;
export const kindDefaults = Object.fromEntries(
  KINDS.map(([key]) => [
    key,
    {
      email: key !== "completion",
      webhook: key !== "completion",
      web_push: ["answers", "blockers", "reviews"].includes(key),
      telegram: false,
      discord: false,
      slack_dm: false,
    },
  ]),
) as NonNullable<ReturnType<typeof deskDigestSettings.parse>["kinds"]>;
const scopes = { personal: "Only you", project: "Project", organization: "Organization" };
const payload = JSON.stringify(
  {
    type: "desk.finding",
    desk: "Security desk",
    product: "BugNest",
    title: "Malicious package event-stream-x",
    severity: "urgent",
    url: `${location.origin}/desks/desk_id/briefs/run_id`,
    sentAt: "2026-10-19T06:04:12Z",
  },
  null,
  2,
);
function Switch({
  label,
  checked,
  onChange,
  help,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  help?: string;
}) {
  return (
    <label className="cu-toggle notification-switch">
      <span>
        <strong>{label}</strong>
        {help && <small>{help}</small>}
      </span>
      <span className="hs-switch">
        <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="hs-switch-track" aria-hidden="true" />
      </span>
    </label>
  );
}
function DeliveryState({ channel }: { channel: DeskNotificationChannel }) {
  const history = useDeskDeliveryHistory(channel.id);
  const failures = (history.data ?? []).filter(
    (row) => (row.status === "pending" && row.attempts > 0) || row.status === "failed",
  );
  if (!failures.length) return null;
  if (failures.some((row) => row.status === "failed")) return <ChannelFailure channel={channel} />;
  const since = new Date(failures.at(-1)!.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return (
    <p className="notification-warning" role="status">
      Failing since {since} · {failures.filter((row) => row.status === "pending").length} waiting. Veltic retries for 24
      hours, then drops them.
    </p>
  );
}
export function NotificationSettings({ formKey, onSaved }: { formKey: string; onSaved: () => void }) {
  const me = useMe().data;
  const prefs = usePrefs();
  const savePrefs = usePrefsSaver();
  const projects = useProjects().data ?? [];
  const desks = useVisibleDesks();
  const channels = useDeskNotificationChannels();
  const preferences = useDeskDeliveryPreferences();
  const create = useCreateDeskNotificationChannel();
  const update = useUpdateDeskNotificationChannel();
  const updatePrefs = useUpdateDeskDeliveryPreferences();
  const test = useTestDeskNotificationChannel();
  const replace = useReplaceDeskWebhookKey();
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState("");
  const [replaceConfirm, setReplaceConfirm] = useState(false);
  const [changeZone, setChangeZone] = useState(false);
  const [error, setError] = useState("");
  const [urlError, setUrlError] = useState("");
  const [testResult, setTestResult] = useState<Record<string, string>>({});
  const email = channels.data?.find((channel) => channel.kind === "email");
  const webhook = channels.data?.find((channel) => channel.kind === "webhook");
  const settings = preferences.data;
  const legacy = notificationsOf(prefs);
  const loaded =
    channels.data && settings
      ? {
          email: email?.enabled ?? false,
          webhook: webhook?.enabled ?? false,
          url: webhook?.config.url ?? "",
          preferencesRevision: settings.revision,
          emailRevision: email?.revision ?? null,
          webhookRevision: webhook?.revision ?? null,
          emailId: email?.id ?? null,
          webhookId: webhook?.id ?? null,
          timeZone:
            settings.timeZone === "UTC" && settings.revision === 0
              ? new Intl.DateTimeFormat().resolvedOptions().timeZone
              : settings.timeZone,
          digestTime: settings.digestTime ?? "07:30",
          digestDays: settings.digestDays ?? "every_day",
          skipEmpty: settings.skipEmpty ?? true,
          quiet: Boolean(settings.quietHours) || (settings.revision === 0 && legacy.quiet),
          from: settings.quietHours?.start ?? legacy.from,
          until: settings.quietHours?.end ?? legacy.until,
          urgentDuringQuiet: settings.urgentDuringQuiet ?? false,
          privatePreview: settings.privatePreview ?? true,
          kinds: Object.fromEntries(
            KINDS.map(([kind]) => [
              kind,
              {
                ...kindDefaults[kind],
                ...(["answers", "blockers", "reviews", "completion"].includes(kind)
                  ? { email: legacy[kind as "answers"], webhook: legacy[kind as "answers"] }
                  : {}),
                ...settings.kinds?.[kind],
              },
            ]),
          ) as NonNullable<ReturnType<typeof deskDigestSettings.parse>["kinds"]>,
          deskOverrides: settings.deskOverrides ?? {},
          recap: notificationsOf(prefs).recap,
        }
      : undefined;
  const form = useStForm(formKey, loaded);
  if (channels.isError || preferences.isError)
    return (
      <div role="alert">
        <p>Notifications could not load.</p>
        <button
          className="button small"
          onClick={() => {
            void channels.refetch();
            void preferences.refetch();
          }}
        >
          Try again
        </button>
      </div>
    );
  if (!form.values || !settings) return <p role="status">Loading notifications…</p>;
  const p = form.values;
  const fail = (caught: unknown) => {
    const message = isCode(caught, "PRECONDITION_FAILED")
      ? "Your preferences changed elsewhere. Refresh and try again."
      : "Your notifications were not saved. Try again.";
    setError(message);
    setStatus(message);
  };
  const revealKey = async (channelId: string) => {
    const result = await queryClient.fetchQuery({
      ...trpc.deskDelivery.webhookKey.queryOptions({ channelId }),
      gcTime: 0,
    });
    setKey(result.key);
    queryClient.removeQueries({ queryKey: trpc.deskDelivery.webhookKey.queryKey({ channelId }) });
  };
  const submit = async () => {
    if (busy) return;
    setError("");
    setUrlError("");
    if (
      p.preferencesRevision !== settings.revision ||
      p.emailRevision !== (email?.revision ?? null) ||
      p.webhookRevision !== (webhook?.revision ?? null) ||
      p.emailId !== (email?.id ?? null) ||
      p.webhookId !== (webhook?.id ?? null)
    ) {
      const message = "Your preferences changed elsewhere. Refresh and try again.";
      setError(message);
      setStatus(message);
      return;
    }
    if (p.webhook || p.url) {
      const parsed = deskWebhookUrl.safeParse(p.url);
      if (!parsed.success) {
        const message = parsed.error.issues[0]?.message ?? "Use an https address.";
        setUrlError(message);
        document.getElementById("notification-url")?.focus();
        return;
      }
    }
    const parsed = deskDigestSettings.safeParse({
      timeZone: p.timeZone,
      digestTime: p.digestTime,
      digestDays: p.digestDays,
      skipEmpty: p.skipEmpty,
      quietHours: p.quiet ? { start: p.from, end: p.until } : null,
      urgentDuringQuiet: p.urgentDuringQuiet,
      privatePreview: p.privatePreview,
      kinds: p.kinds,
      deskOverrides: p.deskOverrides,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check your notification settings.");
      return;
    }
    setBusy(true);
    setStatus("Saving…");
    try {
      for (const kind of ["email", "webhook"] as const) {
        const previous = kind === "email" ? email : webhook;
        const definition = {
          kind,
          name: kind === "email" ? "Email" : "Webhook",
          enabled: p[kind],
          config: kind === "webhook" ? { url: p.url } : {},
        };
        if (!previous && !p[kind] && (kind !== "webhook" || !p.url)) continue;
        if (previous && previous.enabled === definition.enabled && previous.config.url === definition.config.url)
          continue;
        const channel = previous
          ? await update.mutateAsync({
              channelId: previous.id,
              expectedRevision: previous.revision,
              definition,
              idempotencyKey: idempotencyKey(),
            })
          : await create.mutateAsync({ definition, idempotencyKey: idempotencyKey() });
        if (kind === "webhook" && !previous) await revealKey(channel.id);
      }
      const savedPreferences = await updatePrefs.mutateAsync({
        settings: parsed.data,
        expectedRevision: p.preferencesRevision,
        idempotencyKey: idempotencyKey(),
      });
      if (p.recap !== notificationsOf(prefs).recap)
        await savePrefs((current) => ({ notifications: { ...current.notifications, recap: p.recap, brief: "off" } }));
      const latestChannels = await queryClient.ensureQueryData(trpc.deskDelivery.channels.queryOptions({}));
      const savedEmail = latestChannels.find((channel) => channel.kind === "email");
      const savedWebhook = latestChannels.find((channel) => channel.kind === "webhook");
      form.saved({
        ...p,
        preferencesRevision: savedPreferences.revision,
        emailRevision: savedEmail?.revision ?? null,
        webhookRevision: savedWebhook?.revision ?? null,
        emailId: savedEmail?.id ?? null,
        webhookId: savedWebhook?.id ?? null,
      });
      onSaved();
    } catch (caught) {
      if (caught instanceof Error && /public internet/.test(caught.message)) {
        setUrlError("Use a public address; local and private networks aren't reachable.");
        setStatus("Your notifications were not saved.");
        document.getElementById("notification-url")?.focus();
      } else fail(caught);
    } finally {
      setBusy(false);
    }
  };
  const sendTest = async (kind: "email" | "webhook") => {
    const channel = kind === "email" ? email : webhook;
    if (!channel?.enabled || p[kind] !== channel.enabled || (kind === "webhook" && p.url !== channel.config.url)) {
      setTestResult((current) => ({ ...current, [kind]: "Save first, then send a test." }));
      return;
    }
    try {
      const result = await test.mutateAsync({
        channelId: channel.id,
        expectedRevision: channel.revision,
        idempotencyKey: idempotencyKey(),
      });
      setTestResult((current) => ({
        ...current,
        [kind]: result.delivered
          ? `Delivered · ${result.elapsedMs} ms`
          : `Failed · ${result.status ? `HTTP ${result.status}. Check the URL.` : "Check the URL and try again."}`,
      }));
    } catch {
      setTestResult((current) => ({ ...current, [kind]: "Save first, then send a test." }));
    }
  };
  const quietContains =
    p.quiet &&
    (p.from < p.until
      ? p.digestTime >= p.from && p.digestTime < p.until
      : p.digestTime >= p.from || p.digestTime < p.until);
  return (
    <form
      id="st-form"
      noValidate
      data-scope="personal"
      data-section="notifications"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset disabled={busy}>
        <p className="st-intro">Decisions always wait in Needs you. Choose what else reaches you, and where.</p>
        {error && (
          <p className="notice warn" role="alert">
            {error}
          </p>
        )}
        <fieldset className="cu-group">
          <legend>Where to reach you</legend>
          <div className="st-row">
            <div>
              <strong>In Veltic</strong>
              <p>Needs you, your project top bars and the Morning brief on Home.</p>
            </div>
            <span className="meta">Always on</span>
          </div>
          <div className="notification-channel">
            <Switch
              label="Email"
              checked={p.email}
              onChange={(enabled) => form.update({ email: enabled })}
              help={`To ${me?.people.find((person) => person.id === me.userId)?.email ?? "your sign-in email"}, your sign-in email.`}
            />
            <div className="notification-test">
              <button
                type="button"
                className="button small"
                disabled={test.isPending}
                onClick={() => void sendTest("email")}
              >
                Send a test<span className="sr-only"> email</span>
              </button>
              {testResult.email && (
                <TestResult success={testResult.email.startsWith("Delivered")}>{testResult.email.replace(/^Failed · /, "")}</TestResult>
              )}
            </div>
            <p className="st-help notification-footnote">
              Every email has an unsubscribe link that turns off that kind of email.
            </p>
            {email && <DeliveryState channel={email} />}
          </div>
          <div className="notification-channel">
            <Switch
              label="Webhook"
              checked={p.webhook}
              onChange={(enabled) => form.update({ webhook: enabled })}
              help="Veltic POSTs a small JSON message signed with the X-Veltic-Signature header."
            />
            <StField label="Webhook URL">
              <input
                id="notification-url"
                className="mono"
                type="url"
                placeholder="https://ntfy.sh/your-topic"
                value={p.url}
                aria-invalid={Boolean(urlError)}
                aria-describedby={urlError ? "notification-url-error" : undefined}
                onChange={(e) => {
                  form.update({ url: e.target.value });
                  setUrlError("");
                }}
              />
            </StField>
            {urlError && (
              <p id="notification-url-error" role="alert" className="notification-warning">
                {urlError}
              </p>
            )}
            {key ? (
              <div className="notification-key">
                <p>Copy it now. Veltic shows it once.</p>
                <div>
                  <code>{key}</code>
                  <CopyButton value={key} aria-label="Copy signing key" />
                </div>
                <button type="button" className="button small ghost" onClick={() => setKey("")}>
                  I've copied it
                </button>
              </div>
            ) : (
              webhook && (
                <p className="st-help">
                  Signing key set ·{" "}
                  <button type="button" className="link-button" onClick={() => setReplaceConfirm(true)}>
                    Replace key
                  </button>
                </p>
              )
            )}
            {replaceConfirm && (
              <div className="notice">
                <p>Requests signed with the old key stop working at once.</p>
                <div className="actions">
                  <button type="button" autoFocus className="button small" onClick={() => setReplaceConfirm(false)}>
                    Keep key
                  </button>
                  <button
                    type="button"
                    className="button small danger"
                    disabled={replace.isPending || form.dirty}
                    onClick={async () => {
                      if (!webhook) return;
                      try {
                        const channel = await replace.mutateAsync({
                          channelId: webhook.id,
                          expectedRevision: webhook.revision,
                          idempotencyKey: idempotencyKey(),
                        });
                        await revealKey(channel.id);
                        setReplaceConfirm(false);
                      } catch (caught) {
                        fail(caught);
                      }
                    }}
                  >
                    Replace key
                  </button>
                </div>
                {form.dirty && <p className="st-help">Save first, then replace the key.</p>}
              </div>
            )}
            <div className="notification-test">
              <button
                type="button"
                className="button small"
                disabled={test.isPending}
                onClick={() => void sendTest("webhook")}
              >
                Send a test<span className="sr-only"> webhook</span>
              </button>
              {testResult.webhook && (
                <TestResult success={testResult.webhook.startsWith("Delivered")}>{testResult.webhook.replace(/^Failed · /, "")}</TestResult>
              )}
            </div>
            {webhook && <DeliveryState channel={webhook} />}
            <details className="rv-disclosure">
              <summary>Payload</summary>
              <pre className="notification-payload">{payload}</pre>
            </details>
            <p className="st-help">To reach your phone today, point it at a service like ntfy.</p>
          </div>
          <BrowserPushChannel />
          <ChatChannels />
          <p className="st-help">
            Emails and webhooks carry the kind, project, desk, title, severity and a link. Push and chats hide details
            by default. Never a question's text, evidence, code, prompts or secret values.
          </p>
          <p className="st-help">Runs with nothing new never notify.</p>
        </fieldset>
        <fieldset className="cu-group">
          <legend>Notify me when</legend>
          <table className="notification-grid">
            <thead>
              <tr>
                <th scope="col">
                  <span className="sr-only">Kind</span>
                </th>
                {CHANNELS.map(([kind, label]) => (
                  <th scope="col" key={kind}>
                    <span>{label}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {KINDS.map(([kind, label, help]) => (
                <tr key={kind}>
                  <th scope="row">
                    {label}
                    {help && <small>{help}</small>}
                  </th>
                  {CHANNELS.map(([channel, channelLabel]) => (
                    <td key={channel}>
                      <label>
                        <span className="notification-mobile-label">{channelLabel}</span>
                        <input
                          type="checkbox"
                          aria-label={`${channelLabel}: ${label}`}
                          disabled={
                            !(channel === "email" || channel === "webhook"
                              ? p[channel]
                              : channels.data?.some((row) => row.kind === channel && row.enabled))
                          }
                          checked={Boolean(
                            (channel === "email" || channel === "webhook"
                              ? p[channel]
                              : channels.data?.some((row) => row.kind === channel && row.enabled)) &&
                            p.kinds[kind]?.[channel],
                          )}
                          onChange={(e) =>
                            form.update({
                              kinds: { ...p.kinds, [kind]: { ...p.kinds[kind]!, [channel]: e.target.checked } },
                            })
                          }
                        />
                      </label>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {(!p.email || !p.webhook) && (
            <p className="st-help">
              {!p.email && !p.webhook ? "Email and Webhook are" : !p.email ? "Email is" : "Webhook is"} off. Turn{" "}
              {!p.email && !p.webhook ? "them" : "it"} on above.
            </p>
          )}
        </fieldset>
        <fieldset className="cu-group">
          <legend>Morning brief</legend>
          <div className="notification-schedule">
            <StField label="Send it at">
              <input
                type="time"
                required
                value={p.digestTime}
                onChange={(e) => form.update({ digestTime: e.target.value })}
              />
            </StField>
            <StField label="On">
              <select
                value={p.digestDays}
                onChange={(e) => form.update({ digestDays: e.target.value as typeof p.digestDays })}
              >
                <option value="every_day">Every day</option>
                <option value="weekdays">Weekdays</option>
              </select>
            </StField>
          </div>
          <p className="st-help">
            Times in {p.timeZone} ·{" "}
            <button
              type="button"
              className="link-button"
              onClick={() => setChangeZone(!changeZone)}
              aria-expanded={changeZone}
            >
              Change
            </button>
          </p>
          {changeZone && (
            <StField label="Time zone">
              <select value={p.timeZone} onChange={(e) => form.update({ timeZone: e.target.value })}>
                {[...new Set([p.timeZone, "UTC", ...Intl.supportedValuesOf("timeZone")])].map((zone) => (
                  <option key={zone}>{zone}</option>
                ))}
              </select>
            </StField>
          )}
          <Switch
            label="Skip it when nothing is new"
            checked={p.skipEmpty}
            onChange={(skipEmpty) => form.update({ skipEmpty })}
          />
          <p className="st-help">It's always on Home. Connected channels get a short version with links.</p>
        </fieldset>
        <fieldset className="cu-group">
          <legend>Desks</legend>
          <p className="st-help">Every finding still appears in your Morning brief and the desk's briefs.</p>
          {desks.isPending ? (
            <p role="status">Loading desks…</p>
          ) : desks.isError ? (
            <p role="alert">
              Desks could not load.{" "}
              <button type="button" className="link-button" onClick={() => void desks.refetch()}>
                Try again
              </button>
            </p>
          ) : !desks.data.length ? (
            <p className="st-help">Desks you can see appear here.</p>
          ) : (
            desks.data.map((desk) => (
              <div key={desk.id} className="st-row notification-desk">
                <div>
                  <strong>
                    <Icon name={desk.name.toLowerCase().includes("security") ? "shield" : "sparkles"} size={14} />{" "}
                    {desk.name}
                  </strong>
                  <p>
                    {desk.scope === "project"
                      ? (projects.find((project) => project.id === desk.projectId)?.name ?? scopes.project)
                      : desk.scope === "organization"
                        ? me?.accountName
                        : scopes.personal}
                  </p>
                </div>
                <StField label={`Notify me about: ${desk.name}`}>
                  <select
                    value={p.deskOverrides[desk.id] ?? "default"}
                    onChange={(e) =>
                      form.update({ deskOverrides: { ...p.deskOverrides, [desk.id]: e.target.value as "default" } })
                    }
                  >
                    <option value="default">
                      Desk default (
                      {desk.notifySeverities?.length === 4
                        ? "Every finding"
                        : desk.notifySeverities?.includes("p1")
                          ? "Urgent and high"
                          : desk.notifySeverities?.includes("p0")
                            ? "Urgent only"
                            : "Nothing"}
                      )
                    </option>
                    <option value="urgent">Urgent only</option>
                    <option value="high">Urgent and high</option>
                    <option value="every">Every finding</option>
                    <option value="nothing">Nothing</option>
                  </select>
                </StField>
              </div>
            ))
          )}
        </fieldset>
        <fieldset className="cu-group">
          <legend>Quiet hours</legend>
          <Switch
            label="Hold notifications"
            help="Held notifications arrive when quiet hours end."
            checked={p.quiet}
            onChange={(quiet) => form.update({ quiet })}
          />
          <div className="field-pair">
            <StField label="From">
              <input
                type="time"
                required
                disabled={!p.quiet}
                value={p.from}
                onChange={(e) => form.update({ from: e.target.value })}
              />
            </StField>
            <StField label="Until">
              <input
                type="time"
                required
                disabled={!p.quiet}
                value={p.until}
                onChange={(e) => form.update({ until: e.target.value })}
              />
            </StField>
          </div>
          <Switch
            label="Let urgent findings and blockers through"
            checked={p.urgentDuringQuiet}
            onChange={(urgentDuringQuiet) => form.update({ urgentDuringQuiet })}
          />
          {quietContains && (
            <p className="st-help">
              {p.digestTime.replace(/^0/, "")} is inside your quiet hours, so it arrives at {p.until.replace(/^0/, "")}.
            </p>
          )}
        </fieldset>
        <fieldset className="cu-group">
          <legend>Lock screen</legend>
          <Switch
            label="Hide details on the lock screen"
            help="Web Push shows only “An agent needs your answer”, with no names or content. Full details load after you open Veltic."
            checked={p.privatePreview}
            onChange={(privatePreview) => form.update({ privatePreview })}
          />
        </fieldset>
        <fieldset className="cu-group">
          <legend>Recaps from Ask Veltic</legend>
          <StField label="Weekly recap">
            <select value={p.recap} onChange={(e) => form.update({ recap: e.target.value })}>
              <Options options={CU_RECAP} />
            </select>
          </StField>
        </fieldset>
      </fieldset>
    </form>
  );
}
