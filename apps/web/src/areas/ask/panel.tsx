import { fetchServerSentEvents } from "@tanstack/ai-client";
import { useChat } from "@tanstack/ai-react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { askReply, lintInstruction, type AskPlan } from "@veltic/shared";
import { useEffect, useRef, useState } from "react";
import { trpc } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { useMe, useProjects } from "../../lib/session.ts";
import { Avatar, Glyph } from "../../lib/ui.tsx";
import { useAttention } from "../../shell/attention.ts";
import { linkTarget } from "./open.tsx";
import { applyPlan, HandoffCard, PlanCard } from "./plan.tsx";
import { AskText } from "./text.tsx";
import { useThread, type Turn } from "./thread.ts";
import { useAddSecret } from "../secrets/open.tsx";
import { usePhoneAsk } from "./presentation.ts";
import { InternalModelNotice } from "../settings/model-access.tsx";

/* Ask Veltic inside the ⌘K panel (mockups-mvp/ask.js): the conversation, the scope chip and
   the footer. The palette owns the input; this owns everything the input asks. */
const reducedMotion = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches ||
  document.documentElement.classList.contains("st-reduce-motion");
const connection = fetchServerSentEvents("/ask/chat");
const answerError = "Something went wrong answering that. Nothing was changed. Try again.";

interface ActiveTurn {
  id: string;
  userId: string;
  threadId: string;
  runId?: string;
  messageId?: string;
  text: string;
  final: boolean;
}

export function useAskSuggestions(scope: string | null) {
  const attention = useAttention(scope ?? undefined);
  const mine = useQuery(trpc.agents.listMine.queryOptions({}));
  const projects = useProjects();
  const tasks = useQueries({
    queries: (projects.data ?? []).map((p) => trpc.board.listTasks.queryOptions({ projectId: p.id })),
    combine: (results) => results.flatMap((r) => r.data ?? []),
  });
  const todo = tasks.find((t) => t.status === "todo" && (!scope || t.projectId === scope));
  const running = (mine.data ?? []).find((a) => a.status === "running" && (!scope || a.projectId === scope));
  return [
    attention.length ? "What needs me?" : "What's blocked?",
    "What did my agents do overnight?",
    todo && `Start an agent on ${todo.key}`,
    running && `How is ${running.name} going?`,
  ]
    .filter((q): q is string => Boolean(q))
    .slice(0, 4);
}

export function useAsk(projectId: string | null, onClose: (restoreFocus?: boolean) => void) {
  const phone = usePhoneAsk();
  const me = useMe().data;
  const userId = me?.userId ?? "anonymous";
  const thread = useThread(userId);
  const navigate = useNavigate();
  const [scope, setScope] = useState<string | null>(projectId);
  const [busy, setBusy] = useState(false);
  const active = useRef<ActiveTurn | null>(null);
  const conversation = useRef({ userId, threadId: thread.threadId });
  useEffect(() => {
    conversation.current = { userId, threadId: thread.threadId };
  }, [userId, thread.threadId]);
  const navigation = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentTurn = () => {
    const turn = active.current;
    return turn?.userId === userId && turn.threadId === thread.threadId ? turn : null;
  };
  const chat = useChat({
    threadId: thread.threadId,
    persistence: false,
    connection,
    queue: "drop",
    onChunk: (chunk) => {
      const turn = currentTurn();
      if (!turn || turn.final) return;
      if ("threadId" in chunk && chunk.threadId !== turn.threadId) return;
      if (chunk.type === "RUN_STARTED") turn.runId = chunk.runId;
      if ("runId" in chunk && turn.runId && chunk.runId !== turn.runId) return;
      if (chunk.type === "TEXT_MESSAGE_START" && !turn.messageId) turn.messageId = chunk.messageId;
      if (chunk.type !== "TEXT_MESSAGE_CONTENT" || chunk.messageId !== turn.messageId) return;
      turn.text += chunk.delta;
      thread.update(turn.id, { status: "streaming", text: turn.text });
    },
    onCustomEvent: (name, data) => {
      const turn = currentTurn();
      if (name !== "ask.reply" || !turn || turn.final) return;
      const parsed = askReply.safeParse(data);
      if (!parsed.success) return;
      const reply = parsed.data;
      turn.final = true;
      thread.update(turn.id, { status: "done", reply });
      if (!reply.navigate) return;
      const to = linkTarget(reply.navigate, phone);
      navigation.current = setTimeout(
        () => {
          const current = conversation.current;
          if (current.userId !== turn.userId || current.threadId !== turn.threadId) return;
          onClose(false);
          void navigate(to as never);
        },
        reducedMotion() ? 0 : 450,
      );
    },
  });

  const ask = async (raw: string, agentId?: string) => {
    const q = raw.trim().slice(0, 400);
    if (!q || active.current) return;
    if (
      lintInstruction(q).some((issue) => issue.kind === "secret") ||
      /\b(?:add|save|store|need|set|paste|secret|credential)\b.*\b(?:secret|key|credential)\b|\bsecret\b/i.test(q)
    ) {
      thread.add({ id: crypto.randomUUID(), q: "Add a secret", scope, status: "done", secretHandoff: true });
      return;
    }
    const history = thread.turns
      .filter((t) => t.status === "done" && t.reply)
      .slice(-2)
      .map((t) => ({ q: t.q, a: t.reply!.text.slice(0, 4000) }));
    const turn: Turn = { id: crypto.randomUUID(), q, scope, status: "thinking" };
    const pending: ActiveTurn = { id: turn.id, userId, threadId: thread.threadId, text: "", final: false };
    active.current = pending;
    thread.add(turn);
    setBusy(true);
    try {
      // An opening question comes from a mount effect. Let Strict Mode reattach before sending.
      await Promise.resolve();
      if (active.current !== pending) return;
      // useThread supplies the bounded history; avoid resending an unbounded second transcript.
      chat.setMessages([]);
      await chat.sendMessage(q, {
        body: { projectId: scope, history, ...(agentId ? { agentId } : {}) },
      });
    } catch {
      if (active.current === pending) thread.update(turn.id, { status: "done", error: answerError });
    } finally {
      if (active.current === pending) {
        if (!pending.final) thread.update(turn.id, { status: "done", error: answerError });
        active.current = null;
        setBusy(false);
      }
    }
  };

  const stop = () => {
    const turn = currentTurn();
    active.current = null;
    if (navigation.current) clearTimeout(navigation.current);
    chat.stop();
    setBusy(false);
    if (turn && !turn.final)
      thread.update(turn.id, {
        status: "done",
        ...(!turn.text ? { error: "This answer was interrupted. Ask again." } : {}),
      });
  };
  const clear = () => {
    stop();
    if (navigation.current) clearTimeout(navigation.current);
    chat.clear();
    thread.clear();
  };

  const approve = async (turn: Turn, plan: AskPlan) => {
    if (turn.plan) return;
    if (phone && (plan.kind === "instruct" || plan.kind === "answer") && plan.revision === undefined) {
      thread.update(turn.id, {
        plan: { status: "failed", note: "Ask again for a fresh plan before applying this action." },
      });
      return;
    }
    thread.update(turn.id, { plan: { status: "pending" } });
    thread.update(turn.id, { plan: await applyPlan(plan) });
  };

  return { ...thread, clear, scope, setScope, busy, ask, approve, stop };
}
export type AskState = ReturnType<typeof useAsk>;

function Answer({ turn }: { turn: Turn }) {
  return (
    <>
      <AskText text={turn.reply?.text ?? turn.text ?? ""} refs={turn.reply?.refs ?? {}} partial={!turn.reply} />
      {turn.error && <p>{turn.error}</p>}
    </>
  );
}

export function AskThread({
  state,
  onClose,
  onFocusInput,
}: {
  state: AskState;
  onClose: (restoreFocus?: boolean) => void;
  onFocusInput: () => void;
}) {
  const addSecret = useAddSecret();
  const me = useMe().data;
  const projects = useProjects();
  const phone = usePhoneAsk();
  const root = useRef<HTMLDivElement>(null);
  const person = me?.people.find((p) => p.id === me.userId);

  const turns = state.turns.length;
  const busy = state.busy;
  const text = state.turns.at(-1)?.text;
  useEffect(() => {
    const el = root.current;
    if (el && (turns || busy || text)) el.scrollTop = el.scrollHeight;
  }, [turns, busy, text]);

  const chip = (label: string, q = label, agentId?: string) => (
    <button
      key={`${label}-${agentId ?? ""}`}
      type="button"
      className="ask-chip"
      onClick={() => void state.ask(q, agentId)}
    >
      {label}
    </button>
  );
  const leave = () => onClose(false);
  return (
    <div className="ask-thread" id="ask-thread" role="log" aria-label="Ask Veltic conversation" ref={root}>
      {state.turns.length ? (
        state.turns.map((turn) => {
          const scopeName = turn.scope ? projects.data?.find((p) => p.id === turn.scope)?.name : null;
          const reply = turn.reply;
          return (
            <article
              key={turn.id}
              className="ask-turn"
              data-status={turn.status}
              aria-label={turn.q.slice(0, 60)}
              aria-busy={turn.status !== "done" || undefined}
            >
              <div className="ask-q">
                <Avatar person={person} />
                <p>{turn.q}</p>
                {scopeName && <span className="ask-turn-scope">{scopeName}</span>}
              </div>
              <div className="ask-a">
                <span className="ask-mark" aria-hidden="true">
                  <Icon name="sparkles" size={13} />
                </span>
                <div className="ask-body">
                  <div className="ask-text">
                    {turn.status === "thinking" ? (
                      <div className="ask-thinking">
                        <span className="shimmer">Thinking</span>
                        <span className="thinking-dots" aria-hidden="true">
                          <i />
                          <i />
                          <i />
                        </span>
                      </div>
                    ) : reply || turn.text ? (
                      <Answer turn={turn} />
                    ) : (
                      <p>{turn.error}</p>
                    )}
                  </div>
                  {reply?.plan && (
                    <PlanCard
                      turn={{ ...turn, reply }}
                      onApprove={(plan) => {
                        void state.approve(turn, plan);
                        onFocusInput();
                      }}
                      onCancel={() => {
                        if (!turn.plan) state.update(turn.id, { plan: { status: "cancelled" } });
                        onFocusInput();
                      }}
                      onEdit={(patch) =>
                        state.update(turn.id, (t) => ({ edited: { ...t.edited, ...patch } as Turn["edited"] }))
                      }
                      onLeave={leave}
                    />
                  )}
                  {reply?.handoff && <HandoffCard handoff={reply.handoff} onLeave={leave} />}
                  {turn.secretHandoff && (
                    <section className="ask-handoff" aria-label="Add a secret">
                      <p>Secrets go into a secure field, never a message.</p>
                      {phone ? (
                        <p>Add these keys on a computer</p>
                      ) : (
                        <footer>
                          <button
                            type="button"
                            className="button"
                            onClick={() => {
                              leave();
                              addSecret({ ...(turn.scope ? { projectId: turn.scope } : {}) });
                            }}
                          >
                            Add a secret <Icon name="key" size={13} />
                          </button>
                        </footer>
                      )}
                    </section>
                  )}
                  {reply && reply.followups.length > 0 && (
                    <div className="ask-followups" role="group" aria-label="Follow-ups">
                      {reply.followups.map((f) => chip(f.label, f.q, f.agentId))}
                    </div>
                  )}
                  {reply?.live && (
                    <p className="ask-live">
                      <Icon name="zap" size={11} />
                      Live AI{reply.ms ? ` · ${(reply.ms / 1000).toFixed(1)}s` : ""}
                    </p>
                  )}
                </div>
              </div>
            </article>
          );
        })
      ) : (
        <div className="ask-intro">
          <span className="ask-intro-mark" aria-hidden="true">
            <Icon name="sparkles" size={18} />
          </span>
          <h2>Ask Veltic</h2>
          <p>
            Questions about your projects and agents, or something to start. I see only what you can see, and actions
            wait for your approval.
          </p>
          <InternalModelNotice feature="Ask" />
          <div className="ask-followups" role="group" aria-label="Suggestions">
            {phone ? (
              ["What needs me?", "What did my agents do overnight?"].map((q) => chip(q))
            ) : (
              <DesktopSuggestions scope={state.scope} ask={(q) => void state.ask(q)} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function DesktopSuggestions({ scope, ask }: { scope: string | null; ask: (q: string) => void }) {
  const suggestions = useAskSuggestions(scope);
  return suggestions.map((q) => (
    <button key={q} type="button" className="ask-chip" onClick={() => ask(q)}>
      {q}
    </button>
  ));
}

export function AskScope({ state, projectId }: { state: AskState; projectId: string | null }) {
  const projects = useProjects();
  const project = state.scope ? projects.data?.find((p) => p.id === state.scope) : undefined;
  const available = projectId ? projects.data?.find((p) => p.id === projectId) : undefined;
  if (!available && !project) return null;
  return (
    <button
      type="button"
      className="ask-scope"
      aria-label={
        project
          ? `Scope: ${project.name}. Widen to all your projects`
          : `Scope: all your projects. Narrow to ${available?.name}`
      }
      onClick={() => state.setScope(state.scope ? null : projectId)}
    >
      {project ? (
        <>
          <Glyph project={project} size="small" />
          <span>{project.name}</span>
          <Icon name="close" size={11} />
        </>
      ) : (
        <>
          <Icon name="layers" size={12} />
          <span>All projects</span>
        </>
      )}
    </button>
  );
}

export function AskFooter({ state, onFocusInput }: { state: AskState; onFocusInput: () => void }) {
  return (
    <div className="ask-footer">
      {state.busy && (
        <button type="button" className="link-button" onClick={state.stop}>
          Stop
        </button>
      )}
      {state.turns.length > 0 && (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            state.clear();
            onFocusInput();
          }}
        >
          New conversation
        </button>
      )}
      <span>
        <Icon name="lock" size={11} />
        Sees only what you can see. Actions wait for your approval.
      </span>
    </div>
  );
}
