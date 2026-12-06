import { useQuery } from "@tanstack/react-query";
import type { Handoff, Workspace } from "@veltic/shared";
import { useCallback } from "react";
import { trpc } from "../../../lib/api.ts";
import { useDialog } from "../../../lib/dialog.tsx";
import { Icon } from "../../../lib/icons.tsx";
import { body, useWorkspace } from "../hooks.ts";
import { money, plural, usageOf } from "../util.ts";
import { useCollab } from "./collab.tsx";

/* Delegation and context (mockups-mvp/delegation.js), from real records only: the agents you
   own in this project that this one is connected to, the explicit handoffs between them
   (invariant 5) and what each agent's model use cost, as the gateway metered it or its
   official CLI reported it. Nothing here is estimated; a scripted (mock) agent says its
   figures are simulated. */
const tokens = (n: number) => Math.round(n).toLocaleString("en-US");

/* One agent's model use, as recorded (dgCost). */
export function agentCost(w: Workspace) {
  const b = body(w);
  if (b.engine !== "live") return `${money(usageOf(b).total)} simulated by the scripted agent`;
  const cli = b.live?.cli;
  if (cli?.telemetry?.status === "unmetered") return "Official CLI · no usage reported, so not metered";
  if (cli) {
    const t = cli.tokens ?? { input: 0, output: 0, cacheRead: 0 };
    return `${tokens(t.input)} input, ${tokens(t.output)} output tokens reported by the CLI · its plan pays`;
  }
  const t = b.live?.tokens;
  return `${money(usageOf(b).model)} metered by the gateway${t ? ` · ${tokens(t.input)} input, ${tokens(t.output)} output tokens` : ""}`;
}

const handoffStatus: Record<Handoff["status"], string> = {
  pending: "Waiting for review",
  accepted: "Accepted",
  cancelled: "Cancelled",
};
const when = (value: string) =>
  new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function useMine(w: Workspace | undefined) {
  return (
    useQuery({ ...trpc.agents.listMine.queryOptions({ projectId: w?.projectId ?? "" }), enabled: Boolean(w) }).data ??
    []
  );
}

function DelegationBody({ workspaceId }: { workspaceId: string }) {
  const ws = useWorkspace(workspaceId).data;
  const mine = useMine(ws);
  const handoffs = useQuery(trpc.agents.handoffs.queryOptions({ workspaceId })).data;
  const collab = useCollab(workspaceId);
  if (!ws) return null;
  const b = body(ws);
  const connected = mine.filter((a) => a.id !== ws.id && b.collaborators.includes(a.id));
  const name = (id: string) => (id === ws.id ? ws.name : (mine.find((a) => a.id === id)?.name ?? "A removed agent"));
  return (
    <>
      <div className="dg-scope">
        <span>{ws.name}</span>
        <span>
          <Icon name="lock" size={12} /> Only you
        </span>
      </div>
      <p className="dg-intro">
        Split work between agents you own in this project. Each keeps its own worktrees and terminals; a handoff carries
        a note, repository scope and selected files, which the receiving agent&apos;s owner reviews before applying.
      </p>
      <section aria-label="Model use by agent">
        <h3>Model use by agent</h3>
        <dl className="dg-costs" data-testid="dg-agent-costs">
          {[ws, ...connected].map((a) => (
            <div key={a.id}>
              <dt>
                {a.name}
                {a.id === ws.id ? " · this agent" : body(a).responsibility ? ` · ${body(a).responsibility}` : ""}
              </dt>
              <dd>{agentCost(a)}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section aria-label="Connected agents">
        <h3>Connected agents</h3>
        {connected.length ? (
          <div className="connection-list">
            {connected.map((a) => (
              <div key={a.id} className="connection-row">
                <div>
                  <strong>{a.name}</strong>
                  <small>
                    {body(a).responsibility ?? "No responsibility stated"} · {a.model}
                  </small>
                </div>
                <button type="button" className="button small" onClick={() => collab.handoff(a.id)}>
                  Send handoff
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="meta">
            {mine.length > 1
              ? "This agent isn't connected to another of your agents in this project."
              : "You have no other agent in this project to hand work to."}
          </p>
        )}
      </section>
      <section aria-label="Handoffs" data-testid="dg-handoffs">
        <h3>Handoffs</h3>
        {!handoffs ? null : handoffs.length ? (
          <div className="connection-list">
            {[...handoffs].reverse().map((h) => {
              const incoming = h.toWorkspaceId === ws.id;
              return (
                <div key={h.id} className="connection-row">
                  <div>
                    <strong>
                      {incoming ? `From ${name(h.fromWorkspaceId)}` : `To ${name(h.toWorkspaceId)}`} ·{" "}
                      {handoffStatus[h.status]}
                    </strong>
                    <small>{h.summary}</small>
                    <small>
                      {h.repos.length ? h.repos.join(", ") : "No repository scope"} · {plural(h.patches.length, "file")}
                      {h.applied !== null ? `, ${h.applied} applied` : ""} · {when(h.createdAt)}
                    </small>
                  </div>
                  {incoming && h.status === "pending" && (
                    <button type="button" className="button small" onClick={() => collab.reviewPatch(h)}>
                      Review handoff
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="meta">No handoffs to or from this agent yet.</p>
        )}
      </section>
      <p className="dg-help">
        {b.engine === "live"
          ? "Figures are what the gateway metered or the CLI reported for each agent. Official CLI plans pay for their own tokens, so they have no dollar figure."
          : "Scripted demo agent: its figures are simulated. Handoffs between your agents are recorded as shown."}
      </p>
    </>
  );
}

function DelegationFooter({ workspaceId }: { workspaceId: string }) {
  const dialog = useDialog();
  const collab = useCollab(workspaceId);
  return (
    <>
      <button type="button" className="button" onClick={dialog.close}>
        Close
      </button>
      <button type="button" className="button primary" onClick={collab.connect}>
        Connect an agent
      </button>
    </>
  );
}

export function useDelegation() {
  const dialog = useDialog();
  return useCallback(
    (workspaceId: string) =>
      dialog.open({
        title: "Delegation & context",
        body: <DelegationBody workspaceId={workspaceId} />,
        footer: <DelegationFooter workspaceId={workspaceId} />,
        className: "dg-dialog",
      }),
    [dialog],
  );
}
