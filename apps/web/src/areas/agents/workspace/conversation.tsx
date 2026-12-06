import { QuickAnswers } from "./question-answers.tsx";
import { groupBlockedEvents } from "../../sandboxes/network-events.ts";
import { modelCallStatus } from "./model-status.ts";
import { BlockedHostNotice, blockedHostname } from "../../settings/sandbox-runtime.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  friendlyModelError,
  isNetworkHousekeeping,
  type AgentEvent,
  type Handoff,
  type Workspace,
  type WorkspaceBody,
} from "@veltic/shared";
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { trpc } from "../../../lib/api.ts";
import { statusLabel } from "../../../lib/format.ts";
import { Icon, type IconName } from "../../../lib/icons.tsx";
import { useDialog } from "../../../lib/dialog.tsx";
import { isImage, MESSAGE_IMAGES, prepareImage, type PendingImage } from "./images.ts";
import { ReviewFeedbackNotice } from "../../board/open.tsx";
import { FirstRunEvent, useFirstRunReady } from "../../launcher/open.tsx";
import { useProject } from "../../../lib/session.ts";
import { useNotify } from "../../../lib/toast.tsx";
import { useShareApp } from "./share-app.tsx";
import { body, revisionOf, useAgentMutation } from "../hooks.ts";
import { openQuestion, timeOf } from "../util.ts";
import { useCollab } from "./collab.tsx";
import { forgetReveal, revealText, useReveal, type RevealItem } from "./reveal.ts";
import { WorkCard, WorkQueue, useWorkflowDialogs } from "./workflow.tsx";
import { SecretQuestion, isKeysQuestion, secretRequest, secretRequests } from "../../secrets/question.tsx";
import { RedactedText } from "../../secrets/redaction.tsx";
import { CredentialGuard, looksLikeCredential } from "../../secrets/guard.tsx";
import { BlockedSecretNotice } from "../../secrets/agent-blocked.tsx";
import { activityOf, ToolActivityRow } from "./tool-activity.tsx";
import { conversationRuns, isPlanUpdate, stepAssignments, stepKey, stepSummary } from "./conversation-steps.ts";
import { ConversationStep, StartupRow } from "./conversation-step.tsx";
import { RunningNowMessage } from "./running-now.tsx";
import { useCapacityDialog } from "./capacity.tsx";
import { queuedAtLimit, useLifecycle } from "./lifecycle.tsx";
import { limitLine, limitPause } from "../limit-state.ts";
import { useOpenSettings } from "../../settings/open.tsx";

/* The conversation with one named agent (mockups-mvp/workspace.js conversation, lifecycle.js
   questions, workflows.js composer tools). Checks, system notes and handoffs are compact
   entries; a question sits in a warm block with quick replies. */
export function statusLine(w: Workspace, now = Date.now()) {
  const b = body(w);
  if (b.live?.stopPending) return "Stop pending · compute is still running while the workspace stops";
  if (w.status === "stopped" && b.live?.capacity) return "Couldn't start · not enough memory on this server";
  if (w.status === "stopped" && b.live?.error) return `Couldn't start · ${b.live.error.replace(/[.\s]+$/, "")}`;
  if (w.status === "stopped") return "Stopped · files and app data retained, no compute running";
  const limit = limitPause(w);
  if (limit) return limitLine[limit];
  if (w.status === "paused") return "Paused · app processes keep running";
  if (["running", "starting"].includes(w.status)) {
    const waiting = modelCallStatus(b.live?.modelCall, now);
    if (waiting) return waiting;
  }
  return b.progress ?? "";
}

function eventIcon(e: AgentEvent): IconName {
  if (e.kind === "check") return "check";
  if (e.kind === "handoff") return "branch";
  if (/paused|limit/i.test(e.text)) return "pause";
  if (/stopped|interrupted/i.test(e.text)) return "stop";
  if (/ready|restored|resumed|started/i.test(e.text)) return "play";
  if (/native|runner/i.test(e.text)) return "phone";
  if (/snapshot|shared|merged/i.test(e.text)) return "branch";
  if (/queued|instruction/i.test(e.text)) return "clock";
  return "info";
}

/* A disclosure that keeps its open state across re-renders (data-disclosure in the mockup). */
function useDisclosures() {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  return {
    props: (key: string) => ({
      "data-disclosure": key,
      open: open.has(key),
      onToggle: (e: React.SyntheticEvent<HTMLDetailsElement>) => {
        const isOpen = e.currentTarget.open;
        setOpen((current) => {
          if (current.has(key) === isOpen) return current;
          const next = new Set(current);
          if (isOpen) next.add(key);
          else next.delete(key);
          return next;
        });
      },
    }),
  };
}
type Disclosure = ReturnType<typeof useDisclosures>["props"];

/* A thumbnail that opens full size in a dialog. */
function ImageThumb({ src, title, label }: { src: string; title: string; label?: string }) {
  const dialog = useDialog();
  const image = <img src={src} alt={title} />;
  return (
    <button
      type="button"
      className="chat-shot"
      aria-label={`Open ${title}`}
      onClick={() => dialog.open({ title, className: "shot-dialog", body: image })}
    >
      {image}
      {label && <span>{label}</span>}
    </button>
  );
}

/* What a live agent saw with its browser tool: a thumbnail per screenshot. */
function Shot({ workspaceId, shotId }: { workspaceId: string; shotId: string }) {
  const shot = useQuery({ ...trpc.agents.liveShot.queryOptions({ workspaceId, shotId }), staleTime: Infinity });
  if (shot.isError) return null;
  if (!shot.data) return <span className="chat-shot is-loading" aria-hidden="true" />;
  const label = `${shot.data.path} · ${shot.data.viewport}`;
  return <ImageThumb src={shot.data.src} title={`What the agent saw · ${label}`} label={label} />;
}

/* An image you sent with a message. */
function Upload({ workspaceId, uploadId }: { workspaceId: string; uploadId: string }) {
  const image = useQuery({ ...trpc.agents.upload.queryOptions({ workspaceId, uploadId }), staleTime: Infinity });
  if (image.isError) return null;
  if (!image.data) return <span className="chat-shot is-loading" aria-hidden="true" />;
  return <ImageThumb src={image.data.src} title={image.data.name} />;
}

function WorkspaceStartNotice({ e, workspaceId, fresh }: { e: AgentEvent; workspaceId: string; fresh: string }) {
  const lifecycle = useLifecycle(workspaceId, undefined);
  const settings = useOpenSettings();
  return (
    <div className={`${fresh}chat-event blocked-host`} role="group" aria-label="Workspace could not start">
      <p>
        <Icon name="info" size={13} />
        <span>
          <RedactedText
            text={e.data.action === "limit" ? "Your message is queued until you raise the spending limit." : e.text}
          />
        </span>
        {e.data.action === "limit" && (
          <button className="text-button" onClick={lifecycle.usage}>
            Raise limit
          </button>
        )}
        {e.data.action === "compute" && (
          <button className="text-button" onClick={() => settings({ scope: "organization", section: "compute" })}>
            Open Compute
          </button>
        )}
      </p>
    </div>
  );
}

function CapacityNotice({ e, workspaceId, fresh }: { e: AgentEvent; workspaceId: string; fresh: string }) {
  const open = useCapacityDialog(workspaceId);
  return (
    <div className={`${fresh}chat-event blocked-host`} role="group" aria-label="Workspace could not start">
      <p>
        <Icon name="info" size={13} />
        <span>
          <RedactedText text={e.text} />
        </span>
        <button className="text-button" onClick={open}>
          See what's using memory
        </button>
      </p>
    </div>
  );
}

function CompactEvent({
  e,
  workspaceId,
  peers,
  disclosure,
  fresh,
}: {
  e: AgentEvent;
  workspaceId: string;
  peers: Workspace[];
  disclosure: Disclosure;
  fresh: string;
}) {
  if (e.data.workspaceStartBlocked) return <WorkspaceStartNotice e={e} workspaceId={workspaceId} fresh={fresh} />;
  if (e.data.capacity) return <CapacityNotice e={e} workspaceId={workspaceId} fresh={fresh} />;
  if (e.data.modelFallback)
    return (
      <div className={`${fresh}chat-event blocked-host`} role="group" aria-label="Veltic model notice">
        <p>
          <Icon name="info" size={13} />
          <span>
            <RedactedText text={e.text} />
          </span>
        </p>
      </div>
    );
  if (e.data.checkStatus === "failed")
    return (
      <details className={`${fresh}chat-event wf-failed-check`} {...disclosure(`event:${e.seq}`)}>
        <summary>
          <Icon name="alert" size={13} />
          <span>Check failed · revision {String(e.data.revision ?? "")}</span>
          <Icon name="chevronD" size={11} />
        </summary>
        <div className="chat-event-detail">
          <p>
            <RedactedText text={e.text} />
          </p>
        </div>
      </details>
    );
  /* Events recorded before model failures were stored in plain words carry the raw text. */
  const modelError = typeof e.data.title === "string" ? null : friendlyModelError(e.text);
  const repetitions =
    e.data.backupAlert && typeof e.data.count === "number" && e.data.count > 1 ? ` (${e.data.count} times)` : "";
  const first =
    modelError ?? (typeof e.data.title === "string" ? e.data.title : (e.text.split(/(?<=[.!?])\s+/)[0] ?? e.text));
  const title = !modelError && first.length > 95 ? `${first.slice(0, 92)}…` : first;
  const peer = peers.find((p) => p.id === e.data.agent);
  const shots = (e.data.shots as string[] | undefined) ?? [];
  const details = (
    <details
      className={`${fresh}chat-event ${e.kind === "check" ? "check-event" : ""}${shots.length ? " has-shots" : ""}`}
      {...disclosure(`event:${e.seq}`)}
    >
      <summary>
        <Icon name={eventIcon(e)} size={13} />
        <span>
          <RedactedText text={title} />
          {repetitions}
        </span>
        <Icon name="chevronD" size={11} />
      </summary>
      <div className="chat-event-detail">
        <p>
          <RedactedText text={e.text} />
        </p>
        {typeof e.data.detail === "string" && (
          <p>
            <RedactedText text={e.data.detail} />
          </p>
        )}
        {Boolean(e.data.backupAlert) && typeof e.data.reason === "string" && (
          <p>
            <RedactedText text={e.data.reason} />
          </p>
        )}
        {peer && (
          <Link className="handoff-link" to="/agents/$agentId" params={{ agentId: peer.id }}>
            Open {peer.name} <Icon name="arrowR" size={11} />
          </Link>
        )}
        <time>{timeOf(e)}</time>
      </div>
    </details>
  );
  if (!shots.length) return details;
  return (
    <>
      {details}
      <div className="chat-shots">
        {shots.map((id) => (
          <Shot key={id} workspaceId={workspaceId} shotId={id} />
        ))}
      </div>
    </>
  );
}

/* A coding CLI waiting for its owner to sign in (Claude Code, Codex, Grok Build): the page to
   open, the code to enter there, or a box for the code the page gives back. The sign-in
   happens in the CLI, in the sandbox; Veltic only passes a pasted code through. Once the
   sign-in ends, the card reads like any other Veltic note. */
interface SignIn {
  tool: string;
  name: string;
  url: string;
  code: string | null;
  paste: boolean;
}
function SignInEntry({ w, e, active, fresh }: { w: Workspace; e: AgentEvent; active: boolean; fresh: string }) {
  const signin = e.data.signin as SignIn;
  const notify = useNotify();
  const [code, setCode] = useState("");
  const send = useAgentMutation("cliSignIn", {
    done: `Code sent to ${signin.name}. Signing in…`,
    onDone: () => setCode(""),
  });
  const titleId = `signin-${e.seq}`;
  return (
    <section className={`${fresh}chat-signin${active ? "" : " is-done"}`} aria-labelledby={titleId}>
      <h3 id={titleId}>
        <Icon name="key" size={13} />
        {active ? `Sign in to ${signin.name}` : `${signin.name} sign-in`}
      </h3>
      <p>
        <RedactedText text={e.text} />
      </p>
      {active && (
        <>
          <div className="chat-signin-actions">
            <a className="button primary small" href={signin.url} target="_blank" rel="noreferrer noopener">
              <Icon name="external" size={12} />
              Open the sign-in page
            </a>
            {signin.code && (
              <button
                type="button"
                className="chat-signin-code"
                aria-label={`Copy the code ${signin.code}`}
                onClick={() => void navigator.clipboard.writeText(signin.code!).then(() => notify("Code copied."))}
              >
                <span className="mono">{signin.code}</span>
                <Icon name="copy" size={12} />
              </button>
            )}
          </div>
          {signin.paste && (
            <form
              className="chat-signin-paste"
              onSubmit={(ev) => {
                ev.preventDefault();
                if (code.trim()) send.mutate({ workspaceId: w.id, code });
              }}
            >
              <label>
                <span>Code from the sign-in page</span>
                <input
                  value={code}
                  onChange={(ev) => setCode(ev.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Paste the code"
                />
              </label>
              <button className="button small" type="submit" disabled={!code.trim() || send.isPending}>
                Sign in
              </button>
            </form>
          )}
        </>
      )}
      <time>{timeOf(e)}</time>
    </section>
  );
}

function HandoffEntry({
  w,
  h,
  peers,
  disclosure,
  onAccept,
  onReview,
}: {
  w: Workspace;
  h: Handoff;
  peers: Workspace[];
  disclosure: Disclosure;
  onAccept: (h: Handoff) => void;
  onReview: (h: Handoff) => void;
}) {
  const peer = peers.find((p) => p.id === (h.fromWorkspaceId === w.id ? h.toWorkspaceId : h.fromWorkspaceId));
  const label = {
    pending: h.toWorkspaceId === w.id ? "Review" : "Pending",
    accepted: "Accepted",
    cancelled: "Cancelled",
  }[h.status];
  return (
    <details className="chat-event handoff-event" data-handoff={h.id} {...disclosure(`handoff:${h.id}`)}>
      <summary>
        <Icon name="branch" size={13} />
        <span>
          Handoff {h.fromWorkspaceId === w.id ? "to" : "from"} {peer?.name ?? "another agent"}
        </span>
        <span className="handoff-state" data-status={h.status}>
          {label}
        </span>
        <Icon name="chevronD" size={11} />
      </summary>
      <div className="chat-event-detail">
        <p>
          <RedactedText text={h.summary} />
        </p>
        <p className="event-scope">{h.repos.length ? h.repos.join(" + ") : "Task context only"}</p>
        {h.patches.length > 0 && (
          <p className="event-scope">
            {h.patches.length} selected file{h.patches.length === 1 ? "" : "s"} · frozen when sent
          </p>
        )}
        {h.toWorkspaceId === w.id && h.status === "pending" && (
          <button className="button small" onClick={() => (h.patches.length ? onReview(h) : onAccept(h))}>
            {h.patches.length ? "Review selected changes" : "Accept handoff"}
          </button>
        )}
        {peer && (
          <Link className="handoff-link" to="/agents/$agentId" params={{ agentId: peer.id }}>
            Open {peer.name} <Icon name="arrowR" size={11} />
          </Link>
        )}
      </div>
    </details>
  );
}

function QuestionEntry({
  w,
  e,
  answered,
  onAnswer,
  fresh,
}: {
  w: Workspace;
  e: AgentEvent;
  answered: string | undefined;
  onAnswer: (seq: number, answer: string) => void;
  fresh: string;
}) {
  const open = answered === undefined;
  const options = (e.data.options as string[] | undefined) ?? [];
  return (
    <article
      id={`question-${e.seq}`}
      tabIndex={-1}
      className={`${fresh}chat-message from-agent chat-question ${open ? "open" : "answered"}`}
      aria-label={`Question from ${w.name}`}
    >
      <div className="chat-message-heading">
        <strong>{w.name}</strong>
        {open && <span className="question-tag">Needs your answer</span>}
        <time>{timeOf(e)}</time>
      </div>
      <p>
        <RedactedText text={e.text} />
      </p>
      {open ? (
        <>
          <QuickAnswers options={options} onAnswer={(answer) => onAnswer(e.seq, answer)} />
          <span className="question-hint">Or reply in the message box.</span>
        </>
      ) : (
        <span className="question-hint answered">
          <Icon name="check" size={11} />
          Answered{answered ? `: ${answered}` : ""}
        </span>
      )}
    </article>
  );
}

function Message({
  w,
  e,
  text,
  streaming,
  fresh,
}: {
  w: Workspace;
  e: AgentEvent;
  text: string;
  streaming: boolean;
  fresh: string;
}) {
  const fromUser = e.kind === "user";
  const uploads = Array.isArray(e.data.images) ? (e.data.images as string[]) : [];
  return (
    <article
      className={`${fresh}chat-message ${fromUser ? "from-user" : "from-agent"}${streaming ? " streaming" : ""}`}
      aria-label={fromUser ? "Message from you" : `Message from ${w.name}`}
    >
      <div className="chat-message-heading">
        <strong>{fromUser ? "You" : w.name}</strong>
        <time>{timeOf(e)}</time>
      </div>
      {!text ? null : fromUser || (body(w).engine !== "live" && !/\bRunning now\b/.test(text)) ? (
        <p>
          <RedactedText text={text} />
        </p>
      ) : (
        <div className="chat-markdown">
          <RunningNowMessage w={w} text={text} event={e} />
        </div>
      )}
      {uploads.length > 0 && (
        <div className="chat-uploads">
          {uploads.map((id) => (
            <Upload key={id} workspaceId={w.id} uploadId={id} />
          ))}
        </div>
      )}
    </article>
  );
}

const Thinking = ({ w }: { w: Workspace }) => (
  <article className="chat-message from-agent is-thinking" aria-label={`${w.name} is thinking`}>
    <div className="chat-message-heading">
      <strong>{w.name}</strong>
    </div>
    <div className="chat-thinking" aria-hidden="true">
      <span className="shimmer">Thinking</span>
      <span className="thinking-dots">
        <i />
        <i />
        <i />
      </span>
    </div>
  </article>
);

function AwayDivider({ count }: { count: number }) {
  return (
    <div className="away-divider" role="separator" aria-label="Since you were away">
      <span>
        <Icon name="clock" size={11} />
        Since you were away · {count} {count === 1 ? "update" : "updates"}
      </span>
    </div>
  );
}

export function Cooperation({ w, peers }: { w: Workspace; peers: Workspace[] }) {
  const b = body(w);
  const linked = peers.filter((p) => b.collaborators.includes(p.id));
  const collab = useCollab(w.id);
  const [open, setOpen] = useState(false);
  const label =
    linked.length === 1
      ? `Working with ${linked[0]!.name}`
      : linked.length
        ? `Working with ${linked.length} agents`
        : "Working independently";
  return (
    <details
      className="collaboration-disclosure"
      data-disclosure="collaborators"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <Icon name="users" size={13} />
        <span>{label}</span>
        <Icon name="chevronD" size={12} />
      </summary>
      <section className="collaboration-content" aria-label="Connected agents">
        {linked.length ? (
          linked.map((peer) => (
            <div key={peer.id} className="collaborator-row">
              <div>
                <Link to="/agents/$agentId" params={{ agentId: peer.id }} aria-label={`Open ${peer.name} workspace`}>
                  {peer.name} <Icon name="arrowR" size={11} />
                </Link>
                <p>{peer.model}</p>
                <small>
                  {body(peer).responsibility ?? peer.name} · {statusLabel[peer.status] ?? peer.status}
                </small>
              </div>
              <button
                className="icon-button"
                aria-label={`Send handoff to ${peer.name}`}
                title="Send handoff"
                onClick={() => collab.handoff(peer.id)}
              >
                <Icon name="branch" size={13} />
              </button>
            </div>
          ))
        ) : (
          <p className="collaboration-note">Connect another of your agents when you want to divide the work.</p>
        )}
        <button className="text-button" aria-label="Manage agent connections" onClick={collab.connect}>
          {linked.length ? "Manage connections" : "Connect an agent"}
        </button>
      </section>
    </details>
  );
}

/* The away marker: where the updates you hadn't seen begin, fixed for this visit (the
   mockup's ui.awayMarker). Reconnecting after a lost connection moves it. */
const awayMarkers = new Map<string, { seq: number | null; count: number }>();
function awayMarker(w: Workspace, events: AgentEvent[] | undefined, userId: string) {
  const known = awayMarkers.get(w.id);
  if (known || !events) return known;
  const seen = body(w).seen?.[userId];
  const last = events.at(-1)?.seq ?? 0;
  const away = typeof seen === "number" && seen < last;
  const marker = {
    seq: away ? (events.find((e) => e.seq > seen)?.seq ?? null) : null,
    count: away ? events.filter((e) => e.seq > seen).length : 0,
  };
  awayMarkers.set(w.id, marker);
  return marker;
}
export function markAwaySince(workspaceId: string, events: AgentEvent[], count: number) {
  const unseen = events.slice(count);
  awayMarkers.set(workspaceId, { seq: unseen[0]?.seq ?? null, count: unseen.length });
}
/* Forget this visit's markers, so the next visit starts from what was seen. */
export function forgetVisit(workspaceId: string) {
  awayMarkers.delete(workspaceId);
  forgetReveal(workspaceId);
}

export function Conversation({
  w,
  events,
  userId,
  peers,
  composerRef,
}: {
  w: Workspace;
  events: AgentEvent[] | undefined;
  userId: string;
  peers: Workspace[];
  composerRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const b = body(w) as WorkspaceBody;
  const handoffs = useQuery({ ...trpc.agents.handoffs.queryOptions({ workspaceId: w.id }), refetchInterval: 60_000 });
  const collab = useCollab(w.id);
  const dialogs = useWorkflowDialogs(w.id);
  const { props: disclosure } = useDisclosures();
  const reveal = useReveal(w.id, events);
  const away = awayMarker(w, events, userId);
  const feed = useRef<HTMLDivElement>(null);
  const answer = useAgentMutation("answer", { done: "Answer sent. The agent is continuing." });
  const accept = useAgentMutation("acceptHandoff", { done: "Handoff accepted. Your working files are unchanged." });
  const project = useProject(w.projectId);
  const navigate = useNavigate();
  const shareApp = useShareApp(w.id);
  useFirstRunReady(w, project);

  /* Open at the Since you were away marker, else at the latest message; follow new output
     while you're at the bottom. */
  const opened = useRef<string | null>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const el = feed.current;
    if (!el || !events) return;
    if (opened.current !== w.id) {
      opened.current = w.id;
      const divider = el.querySelector<HTMLElement>(".away-divider");
      el.scrollTop = divider
        ? Math.max(0, el.scrollTop + divider.getBoundingClientRect().top - el.getBoundingClientRect().top - 12)
        : el.scrollHeight;
      return;
    }
    if (pinned.current) el.scrollTop = el.scrollHeight;
  });

  const all = handoffs.data ?? [];
  const displayed = new Set<string>();
  const transcript: ReactNode[] = [];
  const lastSignIn = (events ?? []).findLast((e) => e.kind === "system" && e.data.signin)?.seq;
  const currentQuestion = events ? openQuestion(events, b) : undefined;
  let waiting = false;
  const runs = conversationRuns(events ?? [], b.live?.plan, b.live?.planFor);
  const activeRun = runs.find((run) => run.key === b.live?.planFor) ?? runs.at(-1);
  const latestStartup = events?.findLast((event) => event.data.startup)?.seq;
  for (const run of runs) {
    const entries: ReactNode[] = [];
    const assignments = stepAssignments(run);
    const finalMessage = run.events.findLast((event) => event.kind === "agent");
    if (
      finalMessage &&
      (finalMessage.data.final === true ||
        ((run !== activeRun || w.status === "done") &&
          !run.events.some((event) => event.seq > finalMessage.seq && activityOf(event))))
    )
      assignments.delete(finalMessage.seq);
    const grouped = new Map(
      run.plan.map((step, index) => [
        stepKey(step, index),
        {
          messages: [] as ReactNode[],
          actions: [] as ReactNode[],
          notices: [] as ReactNode[],
          summary: undefined as string | undefined,
        },
      ]),
    );
    let planIndex: number | undefined;
    let lastGroup: { messages: ReactNode[]; actions: ReactNode[]; notices: ReactNode[] } | undefined;
    for (const e of groupBlockedEvents(run.events)) {
      if (isPlanUpdate(e)) continue;
      if (e.data.startup) {
        if (e.seq === latestStartup) entries.push(<StartupRow key="startup" w={w} events={events ?? []} />);
        continue;
      }
      const group = grouped.get(assignments.get(e.seq) ?? "");
      if (group) lastGroup = group;
      const contextual =
        group ??
        (!e.data.stepId &&
        (["system", "question", "check", "handoff"].includes(e.kind) || typeof e.data.answers === "number")
          ? lastGroup
          : undefined);
      const eventEntries = contextual?.notices ?? entries;
      if (group && planIndex === undefined) planIndex = entries.length;
      if (e.data.networkError !== true && isNetworkHousekeeping(e.data.destination)) continue;
      const activity = activityOf(e);
      if (activity) {
        if (away?.seq === e.seq) eventEntries.push(<AwayDivider key={`away-${e.seq}`} count={away.count} />);
        (group?.actions ?? entries).push(
          <ToolActivityRow key={e.seq} activity={activity} disclosure={disclosure(`tool:${e.seq}`)}>
            <div className={`chat-shots${activity.tool.kind === "browse" ? " tool-browse-shots" : ""}`}>
              {activity.tool.shots?.map((id) => (
                <Shot key={id} workspaceId={w.id} shotId={id} />
              ))}
            </div>
          </ToolActivityRow>,
        );
        continue;
      }
      const item: RevealItem | undefined = reveal.items.get(e.seq);
      if (item && (waiting || reveal.now < item.start)) continue;
      if (item && reveal.now < item.stream) {
        waiting = true;
        if (item.thinking) eventEntries.push(<Thinking key={`thinking-${e.seq}`} w={w} />);
        continue;
      }
      const fresh = item ? "is-new " : "";
      if (away?.seq === e.seq) eventEntries.push(<AwayDivider key={`away-${e.seq}`} count={away.count} />);
      const handoff = typeof e.data.handoffId === "string" ? all.find((h) => h.id === e.data.handoffId) : undefined;
      if (handoff) {
        if (displayed.has(handoff.id)) continue;
        displayed.add(handoff.id);
        eventEntries.push(
          <HandoffEntry
            key={`h-${handoff.id}`}
            w={w}
            h={handoff}
            peers={peers}
            disclosure={disclosure}
            onAccept={(h) => accept.mutate({ workspaceId: w.id, handoffId: h.id })}
            onReview={(h) => collab.reviewPatch(h)}
          />,
        );
        continue;
      }
      if (e.kind === "question") {
        if (isKeysQuestion(e)) {
          eventEntries.push(
            <SecretQuestion
              key={e.seq}
              w={w}
              event={e}
              active={e.seq === currentQuestion?.seq && w.status === "waiting"}
              fresh={fresh}
              answerEvent={events?.findLast((candidate) => candidate.data.answers === e.seq)}
            />,
          );
          continue;
        }
        eventEntries.push(
          <QuestionEntry
            key={e.seq}
            w={w}
            e={e}
            fresh={fresh}
            answered={b.answered?.[String(e.seq)]}
            onAnswer={(seq, value) =>
              answer.mutate(
                { workspaceId: w.id, seq, answer: value },
                {
                  onSuccess: () => {
                    feed.current?.scrollTo(0, feed.current.scrollHeight);
                    composerRef.current?.focus();
                  },
                },
              )
            }
          />,
        );
        continue;
      }
      if ((e.kind === "suggestions" || e.kind === "next") && project) {
        eventEntries.push(
          <FirstRunEvent
            key={e.seq}
            kind={e.kind}
            seq={e.seq}
            data={e.data}
            workspace={w}
            project={project}
            onOpenBoard={() => void navigate({ to: "/projects/$projectId", params: { projectId: project.id } })}
            onShare={shareApp}
          />,
        );
        continue;
      }
      if (e.kind === "system" && e.data.signin) {
        const active = Boolean(b.live?.cli?.signin) && e.seq === lastSignIn;
        eventEntries.push(<SignInEntry key={e.seq} w={w} e={e} active={active} fresh={fresh} />);
        continue;
      }
      if (e.data.secretBlocked) {
        eventEntries.push(<BlockedSecretNotice key={e.seq} event={e} projectId={w.projectId} />);
        continue;
      }
      if (blockedHostname(e)) {
        eventEntries.push(<BlockedHostNotice key={e.seq} event={e} workspaceId={w.id} />);
        continue;
      }
      if (
        e.kind === "user" &&
        typeof e.data.answers === "number" &&
        isKeysQuestion(events?.find((candidate) => candidate.seq === e.data.answers))
      )
        continue;
      if (["check", "handoff", "system"].includes(e.kind)) {
        eventEntries.push(
          <CompactEvent key={e.seq} e={e} workspaceId={w.id} peers={peers} disclosure={disclosure} fresh={fresh} />,
        );
        continue;
      }
      const streaming = Boolean(item && reveal.now < item.end);
      const summary = group && !streaming && stepSummary(e);
      const lastStepMessage =
        summary &&
        !run.events.some(
          (later) =>
            later.seq > e.seq && later.kind === "agent" && assignments.get(later.seq) === assignments.get(e.seq),
        );
      if (group && summary && lastStepMessage) group.summary = summary;
      else if (e.text || Array.isArray(e.data.images))
        (group?.messages ?? entries).push(
          <Message
            key={e.seq}
            w={w}
            e={e}
            fresh={fresh}
            text={streaming && item ? revealText(e.text, item, reveal.now) : e.text}
            streaming={streaming}
          />,
        );
      /* What Veltic added to the owner's first message (a new project's setup): shown as Veltic's. */
      if (e.kind === "user" && typeof e.data.instructions === "string")
        eventEntries.push(
          <CompactEvent
            key={`veltic-${e.seq}`}
            e={{
              ...e,
              kind: "system",
              text: e.data.instructions,
              data: { title: "Veltic's setup instructions for the agent" },
            }}
            workspaceId={w.id}
            peers={peers}
            disclosure={disclosure}
            fresh={fresh}
          />,
        );
    }
    if (run.plan.length)
      entries.splice(
        planIndex ?? entries.length,
        0,
        ...run.plan.map((step, index) => {
          const key = stepKey(step, index);
          const group = grouped.get(key)!;
          return (
            <ConversationStep
              key={`step-${run.key}-${key}`}
              step={step}
              events={run.events.filter((event) => assignments.get(event.seq) === key)}
              messages={group.messages}
              summary={group.summary}
              actions={group.actions}
              notices={group.notices}
              state={run === activeRun ? w.status : "done"}
            />
          );
        }),
      );
    transcript.push(...entries);
  }
  const loose = all.filter((h) => !displayed.has(h.id));
  const forYou = loose.filter((h) => h.status === "pending" && h.toWorkspaceId === w.id);
  const handoffEntry = (h: Handoff) => (
    <HandoffEntry
      key={`h-${h.id}`}
      w={w}
      h={h}
      peers={peers}
      disclosure={disclosure}
      onAccept={(x) => accept.mutate({ workspaceId: w.id, handoffId: x.id })}
      onReview={(x) => collab.reviewPatch(x)}
    />
  );
  return (
    <div
      className="activity-feed conversation-feed"
      id="activity-feed"
      role="log"
      aria-label={`${w.name} conversation`}
      ref={feed}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 96;
      }}
    >
      {loose.filter((h) => !forYou.includes(h)).map(handoffEntry)}
      {!events?.some((event) => event.data.startup) && <StartupRow w={w} events={events ?? []} />}
      {transcript}
      {b.engine === "live" && b.live?.draft && w.status === "running" && (
        <Message
          key="draft"
          w={w}
          e={{ seq: 0, kind: "agent", text: b.live.draft, data: {}, createdAt: w.updatedAt }}
          fresh=""
          text={b.live.draft}
          streaming
        />
      )}
      {forYou.length > 0 && (
        <section className="chat-waiting" aria-label="Waiting for you">
          <span className="chat-waiting-label">Waiting for you</span>
          {forYou.map(handoffEntry)}
        </section>
      )}
      {!reveal.busy && <WorkCard w={w} dialogs={dialogs} />}
      {!reveal.busy && <WorkQueue w={w} disclosure={disclosure("wf-queue")} />}
      {events && !events.length && !all.length && (
        <p className="conversation-empty">Message {w.name} to get started.</p>
      )}
      <ReviewFeedbackNotice workspace={w} />
    </div>
  );
}

const enterSends = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

export function Composer({
  w,
  events,
  inputRef,
}: {
  w: Workspace;
  events: AgentEvent[] | undefined;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const b = body(w);
  const question = events ? openQuestion(events, b) : undefined;
  const requestedSecret = secretRequest(question);
  const requestedCount = secretRequests(question).length;
  const limitQueued = queuedAtLimit(w, events);
  const [credential, setCredential] = useState("");
  const dialogs = useWorkflowDialogs(w.id);
  const [timing, setTiming] = useState<"now" | "next">("now");
  /* Long messages get a large editor: Enter adds a line there, and ⌘/Ctrl+Enter sends. */
  const [expanded, setExpanded] = useState(false);
  const fit = () => {
    const el = inputRef.current;
    if (!el || expanded) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  const toggle = (next = !expanded) => {
    setExpanded(next);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.style.height = "";
      if (!next) fit();
      el.focus();
    });
  };
  const [images, setImages] = useState<PendingImage[]>([]);
  const [imageNote, setImageNote] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const addImages = async (files: File[]) => {
    const wanted = files.filter(isImage);
    if (!wanted.length) return;
    const room = MESSAGE_IMAGES - images.length;
    setImageNote(wanted.length > room ? `Up to ${MESSAGE_IMAGES} images per message.` : "");
    try {
      const ready = await Promise.all(wanted.slice(0, Math.max(0, room)).map(prepareImage));
      setImages((current) => [...current, ...ready].slice(0, MESSAGE_IMAGES));
    } catch {
      setImageNote("That image couldn't be read. Try a PNG or JPEG.");
    }
  };
  const send = useAgentMutation("send", {
    onDone: () => {
      if (inputRef.current) {
        inputRef.current.value = "";
        inputRef.current.style.height = "";
      }
      setImages([]);
      setImageNote("");
      setExpanded(false);
      inputRef.current?.focus();
      const feed = document.getElementById("activity-feed");
      feed?.scrollTo(0, feed.scrollHeight);
    },
  });
  const submit = (e?: FormEvent, allowCredential = false) => {
    e?.preventDefault();
    const message = inputRef.current?.value.trim() ?? "";
    if ((!message && !images.length) || send.isPending) return;
    if (!allowCredential && looksLikeCredential(message)) {
      setCredential(message);
      return;
    }
    setCredential("");
    send.mutate({
      workspaceId: w.id,
      expectedRevision: revisionOf(w.id),
      message,
      images: images.map(({ name, type, data }) => ({ name, type, data })),
      ...(b.product ? { timing } : { timing: "now" }),
    });
  };
  const attachments = b.context?.attachments?.length ?? 0;
  return (
    <form
      className={`composer ${question ? "answering" : ""} ${expanded ? "expanded" : ""}${dragging ? " dragging" : ""}`}
      id="message-form"
      onSubmit={submit}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        void addImages([...e.dataTransfer.files]);
      }}
    >
      <div className="wf-composer-tools">
        <button type="button" className="wf-text-button" onClick={dialogs.context}>
          <Icon name="file" size={12} />
          Context{attachments ? ` · ${attachments}` : ""}
        </button>
        {b.product && (
          <label className="wf-delivery">
            <span className="sr-only">Instruction timing</span>
            <select
              id="wf-timing"
              name="timing"
              aria-label="Instruction timing"
              value={b.product ? timing : "now"}
              onChange={(e) => setTiming(e.target.value as "now" | "next")}
            >
              <option value="now">Steer now</option>
              <option value="next">Queue next</option>
            </select>
          </label>
        )}
        <button
          type="button"
          className="wf-text-button composer-attach"
          aria-label="Attach images"
          title="Attach images (or paste or drop them)"
          disabled={images.length >= MESSAGE_IMAGES}
          onClick={() => fileRef.current?.click()}
        >
          <Icon name="image" size={12} />
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          onChange={(e) => {
            void addImages([...(e.currentTarget.files ?? [])]);
            e.currentTarget.value = "";
          }}
        />
        <button
          type="button"
          className="wf-text-button composer-size"
          aria-pressed={expanded}
          aria-label={expanded ? "Shrink message box" : "Expand message box"}
          title={expanded ? "Shrink (Esc)" : "Expand for a long message"}
          onClick={() => toggle()}
        >
          <Icon name={expanded ? "minimize" : "maximize"} size={12} />
        </button>
      </div>
      {images.length > 0 && (
        <ul className="composer-images" aria-label="Images to send">
          {images.map((image) => (
            <li key={image.key}>
              <img src={image.src} alt={image.name} />
              <button
                type="button"
                className="composer-image-remove"
                aria-label={`Remove ${image.name}`}
                onClick={() => setImages((current) => current.filter((i) => i.key !== image.key))}
              >
                <Icon name="close" size={10} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {imageNote && (
        <p className="composer-image-note" role="status">
          {imageNote}
        </p>
      )}
      <textarea
        ref={inputRef}
        aria-label={`Message ${w.name}`}
        id="agent-message"
        name="message"
        placeholder={question && !requestedSecret ? `Answer ${w.name}…` : `Message ${w.name}…`}
        onInput={() => {
          setCredential("");
          fit();
        }}
        onPaste={(e) => {
          const files = [...e.clipboardData.files].filter(isImage);
          if (!files.length) return;
          if (!e.clipboardData.getData("text/plain")) e.preventDefault();
          void addImages(files);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape" && expanded) {
            e.preventDefault();
            toggle(false);
            return;
          }
          const sends = expanded ? e.metaKey || e.ctrlKey : !e.shiftKey && enterSends();
          if (e.key === "Enter" && sends) {
            e.preventDefault();
            if (e.currentTarget.value.trim() || images.length) submit();
          }
        }}
      />
      {requestedSecret && (
        <p className="secret-composer-hint">
          Use the Keys panel for {requestedCount === 1 ? "this key" : `these ${requestedCount} keys`}.
        </p>
      )}
      {credential && (
        <CredentialGuard
          value={credential}
          projectId={w.projectId}
          onMove={() => {
            setCredential("");
            if (inputRef.current) {
              inputRef.current.value = "";
              fit();
            }
          }}
          onSend={() => submit(undefined, true)}
        />
      )}
      <div className="composer-footer">
        <span>
          {limitQueued
            ? "Queued until you raise the limit"
            : w.status === "stopped"
              ? "Sending starts the workspace"
              : w.status === "starting"
                ? "Starting the workspace · your message is queued"
                : w.status === "paused"
                  ? "Queued until you resume"
                  : `Only to ${w.name}`}
        </span>
        <span className="composer-hint" aria-hidden="true">
          <kbd>{expanded ? `${navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl"} Enter` : "Enter"}</kbd> to send
        </span>
        <button className="send-button" aria-label="Send message" disabled={send.isPending}>
          <Icon name="arrowR" size={14} />
        </button>
      </div>
    </form>
  );
}
