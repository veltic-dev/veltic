import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { SOURCES, type AskHandoff, type AskPlan, type TaskStatus } from "@veltic/shared";
import { isCode, queryClient, trpc, trpcClient } from "../../lib/api.ts";
import { columns, money } from "../../lib/format.ts";
import { Icon, type IconName } from "../../lib/icons.tsx";
import { useProjects } from "../../lib/session.ts";
import { Glyph } from "../../lib/ui.tsx";
import { useStartAgent } from "../agents/open.tsx";
import { roleTargets, useComputeProfile } from "../settings/compute-data.ts";
import { linkTarget } from "./open.tsx";
import type { PlanState, Turn } from "./thread.ts";
import { usePhoneAsk } from "./presentation.ts";

/* Plan cards (mockups-mvp/ask.js askPlanMarkup): the only way Ask changes anything. Nothing
   runs until the developer approves, and approving runs the interface's own operation with
   an idempotency key tied to the plan and the revision the plan was made against. */
const TITLES: Record<AskPlan["kind"], [string, IconName, string]> = {
  start: ["Start an agent", "sparkles", "Start agent"],
  instruct: ["Instruct an agent", "send", "Send instruction"],
  answer: ["Answer a question", "chat", "Send answer"],
  pause: ["Pause an agent", "pause", "Pause agent"],
  resume: ["Resume an agent", "play", "Resume agent"],
  move: ["Move a task", "board", "Move task"],
};
const columnName = (id: TaskStatus) => columns.find((c) => c.id === id)?.name ?? id;

export async function applyPlan(plan: AskPlan): Promise<PlanState> {
  const idempotencyKey = `ask-${plan.id}`;
  try {
    switch (plan.kind) {
      case "start": {
        const w = await trpcClient.agents.start.mutate({
          projectId: plan.projectId,
          ...(plan.taskId ? { taskId: plan.taskId } : {}),
          name: plan.name,
          prompt: plan.prompt,
          source: plan.source,
          model: plan.model,
          repoIds: plan.repoIds,
          workMode: "build",
          limit: plan.limit,
          target: plan.target,
          idempotencyKey,
        });
        await queryClient.invalidateQueries({ queryKey: trpc.agents.listMine.queryKey() });
        return { status: "done", note: `${w.name} is starting.`, workspaceId: w.id };
      }
      case "instruct":
        await trpcClient.agents.send.mutate({
          workspaceId: plan.workspaceId,
          message: plan.text,
          expectedRevision: plan.revision,
          timing: plan.deliver === "queue" ? "next" : "now",
          idempotencyKey,
        });
        return {
          status: "done",
          note:
            plan.deliver === "send"
              ? `Sent to ${plan.agentName}.`
              : `Queued for ${plan.agentName}. Run it from its queue.`,
          workspaceId: plan.workspaceId,
        };
      case "answer":
        await trpcClient.agents.answer.mutate({
          workspaceId: plan.workspaceId,
          expectedRevision: plan.revision,
          seq: plan.seq,
          answer: plan.answer,
          idempotencyKey,
        });
        return { status: "done", note: `Answered: ${plan.answer}`, workspaceId: plan.workspaceId };
      case "pause":
      case "resume":
        await trpcClient.agents[plan.kind].mutate({
          workspaceId: plan.workspaceId,
          expectedRevision: plan.revision,
          idempotencyKey,
        });
        return {
          status: "done",
          note: plan.kind === "pause" ? "Paused. App processes keep running." : "Resumed.",
          workspaceId: plan.workspaceId,
        };
      case "move":
        await trpcClient.board.moveTask.mutate({
          taskId: plan.taskId,
          to: plan.to,
          expectedRevision: plan.revision,
          idempotencyKey,
        });
        await queryClient.invalidateQueries({ queryKey: trpc.board.listTasks.queryKey({ projectId: plan.projectId }) });
        return {
          status: "done",
          note: `Moved to ${columnName(plan.to)}.`,
          taskId: plan.taskId,
          projectId: plan.projectId,
        };
    }
  } catch (error) {
    if (isCode(error, "PRECONDITION_FAILED", "CONFLICT"))
      return { status: "failed", note: "It changed since this plan was made. Ask again for a fresh plan." };
    if (isCode(error, "NOT_FOUND")) return { status: "failed", note: "It's no longer there, or no longer yours." };
    return { status: "failed", note: error instanceof Error ? error.message : "Nothing was changed." };
  }
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function StartRows({ plan }: { plan: Extract<AskPlan, { kind: "start" }> }) {
  const project = useProjects().data?.find((p) => p.id === plan.projectId);
  const tasks = useQuery(trpc.board.listTasks.queryOptions({ projectId: plan.projectId }));
  const repos = useQuery(trpc.repos.list.queryOptions({ projectId: plan.projectId }));
  const runsOn = roleTargets(useComputeProfile().data)[plan.target] ?? plan.target;
  const task = plan.taskId ? tasks.data?.find((t) => t.id === plan.taskId) : undefined;
  const source = SOURCES[plan.source];
  return (
    <dl className="ask-plan-rows">
      <Row label="Project">
        {project && <Glyph project={project} size="small" />}
        {project?.name ?? ""}
      </Row>
      <Row label="Task">
        {task ? (
          <>
            <span className="ask-ref-id">{task.key}</span>
            {task.title}
          </>
        ) : (
          <span className="muted">No task · “{plan.prompt.slice(0, 60)}”</span>
        )}
      </Row>
      <Row label="Agent">{`${source?.name ?? plan.source} · ${plan.model}`}</Row>
      <Row label="Runs on">{runsOn}</Row>
      <Row label="Repository">
        {plan.repoIds.map((id) => repos.data?.find((r) => r.id === id)?.name ?? "").join(", ")}
      </Row>
      <Row label="Spending limit">{money(plan.limit)}</Row>
    </dl>
  );
}

function Rows({
  plan,
  editable,
  onEdit,
}: {
  plan: AskPlan;
  editable: boolean;
  onEdit: (patch: Partial<AskPlan>) => void;
}) {
  if (plan.kind === "start") return <StartRows plan={plan} />;
  if (plan.kind === "instruct")
    return (
      <>
        <dl className="ask-plan-rows">
          <Row label="Agent">{plan.agentName}</Row>
          <Row label="Delivery">
            {plan.deliver === "send" ? "Sends now, in its current mode" : "Waits in its queue until you run it"}
          </Row>
        </dl>
        {editable ? (
          <label className="ask-plan-field">
            <span>Instruction</span>
            <textarea
              rows={2}
              maxLength={600}
              placeholder="What should it do?"
              value={plan.text}
              onChange={(e) => onEdit({ text: e.target.value })}
            />
          </label>
        ) : (
          <p className="ask-plan-quote">“{plan.text}”</p>
        )}
      </>
    );
  if (plan.kind === "answer")
    return (
      <fieldset className="ask-plan-options" disabled={!editable}>
        <legend>Your answer</legend>
        {plan.options.map((o) => (
          <label key={o}>
            <input
              type="radio"
              name={`ask-answer-${plan.id}`}
              value={o}
              checked={o === plan.answer}
              onChange={() => onEdit({ answer: o })}
            />
            <span>{o}</span>
          </label>
        ))}
        {!plan.options.length && (
          <label className="ask-plan-field">
            <span>Answer</span>
            <textarea
              rows={2}
              maxLength={2000}
              value={plan.answer}
              disabled={!editable}
              onChange={(e) => onEdit({ answer: e.target.value })}
            />
          </label>
        )}
      </fieldset>
    );
  if (plan.kind === "pause" || plan.kind === "resume")
    return (
      <dl className="ask-plan-rows">
        <Row label="Agent">{plan.agentName}</Row>
        <Row label="Effect">
          {plan.kind === "pause"
            ? "Stops model work. Web and API processes keep running."
            : "Model work continues from where it stopped."}
        </Row>
      </dl>
    );
  return <MoveRows plan={plan} />;
}

function MoveRows({ plan }: { plan: Extract<AskPlan, { kind: "move" }> }) {
  const tasks = useQuery(trpc.board.listTasks.queryOptions({ projectId: plan.projectId }));
  const task = tasks.data?.find((t) => t.id === plan.taskId);
  return (
    <dl className="ask-plan-rows">
      <Row label="Task">
        <span className="ask-ref-id">{task?.key}</span>
        {task?.title}
      </Row>
      <Row label="Column">
        {columnName(plan.from)} <Icon name="arrowR" size={12} /> <strong>{columnName(plan.to)}</strong>
      </Row>
    </dl>
  );
}

export function PlanCard({
  turn,
  onApprove,
  onCancel,
  onEdit,
  onLeave,
}: {
  turn: Turn & { reply: NonNullable<Turn["reply"]> };
  onApprove: (plan: AskPlan) => void;
  onCancel: () => void;
  onEdit: (patch: Partial<AskPlan>) => void;
  onLeave: () => void;
}) {
  const startAgent = useStartAgent();
  const phone = usePhoneAsk();
  const navigate = useNavigate();
  const plan = { ...turn.reply.plan!, ...turn.edited } as AskPlan;
  const state = turn.plan;
  const [title, icon, approve] = TITLES[plan.kind];
  const label = plan.kind === "instruct" && plan.deliver === "queue" ? "Queue instruction" : approve;
  const phase = state?.status ?? "proposed";
  const ready =
    plan.kind === "instruct"
      ? plan.text.trim().length > 0
      : plan.kind === "answer"
        ? plan.answer.trim().length > 0
        : true;
  const open =
    state?.status === "done" && state.workspaceId ? (
      <Link
        className={`button${plan.kind === "start" ? "" : " ghost"}`}
        {...(phone
          ? { to: "/m/agents/$workspaceId" as const, params: { workspaceId: state.workspaceId } }
          : { to: "/agents/$agentId" as const, params: { agentId: state.workspaceId } })}
        search={{}}
        onClick={onLeave}
      >
        Open workspace <Icon name="arrowR" size={13} />
      </Link>
    ) : state?.status === "done" && state.taskId && state.projectId ? (
      <Link
        className="button ghost"
        to={phone ? "/m/projects/$projectId" : "/projects/$projectId"}
        params={{ projectId: state.projectId }}
        search={{ task: state.taskId }}
        onClick={onLeave}
      >
        Open task <Icon name="arrowR" size={13} />
      </Link>
    ) : null;
  return (
    <section className={`ask-plan is-${phase}`} aria-label={`Plan: ${title}`} id={`ask-plan-${plan.id}`}>
      <header>
        <span className="ask-plan-icon" aria-hidden="true">
          <Icon name={icon} size={14} />
        </span>
        <strong>{title}</strong>
        {phase === "proposed" && <span className="ask-plan-state attention">Needs your approval</span>}
        {phase === "pending" && (
          <span className="ask-plan-state pending">
            <span className="ask-spinner" aria-hidden="true" />
            Pending
          </span>
        )}
        {phase === "done" && (
          <span className="ask-plan-state done">
            <Icon name="check" size={12} />
            Done
          </span>
        )}
        {phase === "cancelled" && <span className="ask-plan-state">Cancelled</span>}
        {phase === "failed" && (
          <span className="ask-plan-state failed">
            <Icon name="alert" size={12} />
            Not applied
          </span>
        )}
      </header>
      <Rows plan={plan} editable={phase === "proposed"} onEdit={onEdit} />
      <footer>
        {phase === "proposed" && (
          <>
            <p>
              {plan.kind === "start"
                ? "A private workspace for you. You can pause or stop it at any time."
                : plan.kind === "move"
                  ? "Project members see this change on the board."
                  : "Only you can see this agent."}
            </p>
            <div className="ask-plan-actions">
              <button type="button" className="button ghost" onClick={onCancel}>
                Cancel
              </button>

              <button type="button" className="button primary" disabled={!ready} onClick={() => onApprove(plan)}>
                {label}
              </button>
              {plan.kind === "start" && (
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => {
                    if (phone) {
                      void navigate({
                        to: "/m",
                        search: { start: 1, project: plan.projectId, ...(plan.taskId ? { task: plan.taskId } : {}) },
                      });
                      return;
                    }
                    onLeave();
                    startAgent({ projectId: plan.projectId, ...(plan.taskId ? { taskId: plan.taskId } : {}) });
                  }}
                >
                  Edit details
                </button>
              )}
            </div>
          </>
        )}
        {phase === "pending" && <p role="status">Waiting for Veltic to confirm…</p>}
        {phase === "done" && (
          <>
            <p role="status">{state?.status === "done" ? state.note : ""}</p>
            {open}
          </>
        )}
        {phase === "cancelled" && <p>Nothing was changed.</p>}
        {phase === "failed" && <p role="status">{state?.status === "failed" ? state.note : "Nothing was changed."}</p>}
      </footer>
    </section>
  );
}

export function HandoffCard({ handoff, onLeave }: { handoff: AskHandoff; onLeave: () => void }) {
  const navigate = useNavigate();
  const phone = usePhoneAsk();
  return (
    <section className="ask-handoff" aria-label={handoff.title}>
      <header>
        <span className="ask-plan-icon" aria-hidden="true">
          <Icon name="shield" size={14} />
        </span>
        <strong>{handoff.title}</strong>
        <span className="ask-plan-state">Your decision</span>
      </header>
      <p>{handoff.body}</p>
      <footer>
        {phone ? (
          <p>Open Veltic on a computer for this.</p>
        ) : (
          <button
            type="button"
            className="button"
            onClick={() => {
              onLeave();
              void navigate(linkTarget(handoff.link) as never);
            }}
          >
            {handoff.button} <Icon name="arrowR" size={13} />
          </button>
        )}
      </footer>
    </section>
  );
}
