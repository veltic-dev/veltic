import { useQueries, useQuery } from "@tanstack/react-query";
import type { Handoff, Workspace } from "@veltic/shared";
import type { FormEvent } from "react";
import { trpc } from "../../../lib/api.ts";
import { useDialog } from "../../../lib/dialog.tsx";
import { useNotify } from "../../../lib/toast.tsx";
import { CommitSha } from "../../../lib/ui.tsx";
import { Diff, StatsLabel } from "../diff.tsx";
import { body, useAgentMutation, useChanges, useWorkspace } from "../hooks.ts";

/* Cooperation between your own agents in this project (mockups-mvp/workspace.js): connections
   with a responsibility, handoffs with repository scope and optional selected files, and a
   review of incoming files that resolves each overlap before applying. */
function usePeers(w: Workspace | undefined) {
  const mine = useQuery({
    ...trpc.agents.listMine.queryOptions({ projectId: w?.projectId ?? "" }),
    enabled: Boolean(w),
  });
  return (mine.data ?? []).filter((a) => a.id !== w?.id);
}

function ConnectBody({ id, onSubmit }: { id: string; onSubmit: (peerId: string, responsibility: string) => void }) {
  const w = useWorkspace(id).data;
  const peers = usePeers(w);
  const disconnect = useAgentMutation("disconnect");
  if (!w) return null;
  const linked = peers.filter((p) => body(w).collaborators.includes(p.id));
  const available = peers.filter((p) => !linked.includes(p));
  return (
    <>
      <p>Divide the work between agents you own in this project. Each agent keeps its own worktrees and terminals.</p>
      {linked.length > 0 && (
        <div className="connection-list">
          {linked.map((a) => (
            <div key={a.id} className="connection-row">
              <div>
                <strong>{a.name}</strong>
                <small>
                  {body(a).responsibility ?? a.name} · {a.model}
                </small>
              </div>
              <button className="button small" onClick={() => disconnect.mutate({ workspaceId: id, peerId: a.id })}>
                Disconnect
              </button>
            </div>
          ))}
        </div>
      )}
      <form
        id="connect-form"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          onSubmit(String(data.get("peer")), String(data.get("responsibility")).trim());
        }}
      >
        <label className="field">
          <span>Agent</span>
          <select name="peer" required disabled={!available.length}>
            {available.length ? (
              available.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {a.model}
                </option>
              ))
            ) : (
              <option>No other agents in this project</option>
            )}
          </select>
        </label>
        <label className="field">
          <span>Their responsibility</span>
          <input name="responsibility" maxLength={70} required placeholder="e.g. Build the billing API" />
        </label>
        <p className="meta">
          Connection adds a collaborator. Send a handoff to share specific instructions and repository scope.
        </p>
      </form>
    </>
  );
}
function ConnectFooter({ id }: { id: string }) {
  const w = useWorkspace(id).data;
  const dialog = useDialog();
  const available = usePeers(w).filter((p) => !(w && body(w).collaborators.includes(p.id)));
  return (
    <>
      <button className="button" onClick={dialog.close}>
        Done
      </button>
      <button className="button primary" form="connect-form" type="submit" disabled={!available.length}>
        Connect agent
      </button>
    </>
  );
}

function HandoffBody({
  id,
  peer,
  onSubmit,
}: {
  id: string;
  peer: Workspace;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
}) {
  const w = useWorkspace(id).data;
  const changes = useChanges(id, w?.updatedAt).data?.changes ?? [];
  if (!w) return null;
  const shared = body(w).repos.filter((r) => body(peer).repos.includes(r));
  const patches = changes.filter((c) => shared.includes(c.repo));
  return (
    <form id="handoff-form" onSubmit={onSubmit}>
      <p>
        {peer.model} · {body(peer).responsibility ?? peer.name}
      </p>
      <label className="field">
        <span>What should they do?</span>
        <textarea
          name="summary"
          maxLength={600}
          required
          placeholder="Describe the work or decision you want to hand over."
          autoFocus
        />
      </label>
      <fieldset className="handoff-scope">
        <legend>Repository scope</legend>
        {shared.length ? (
          shared.map((r) => (
            <label key={r} className="check-option">
              <input type="checkbox" name="repos" value={r} defaultChecked />
              <span>{r}</span>
            </label>
          ))
        ) : (
          <p>No shared repositories. Use a task-context handoff.</p>
        )}
      </fieldset>
      {patches.length > 0 && (
        <details className="handoff-patches">
          <summary>Include selected changes (optional)</summary>
          <p className="meta">A frozen copy of only these files. Nothing is applied automatically.</p>
          {patches.map((c) => (
            <label key={`${c.repo}:${c.file}`} className="check-option">
              <input type="checkbox" name="patches" value={`${c.repo}:${c.file}`} />
              <span>
                {c.repo} / {c.file} <StatsLabel before={c.base} after={c.content} />
              </span>
            </label>
          ))}
        </details>
      )}
      <p className="meta">
        Sends this note and repository scope. Optionally select changes below; the recipient reviews them before
        applying. Conversation and terminal history stay private.
      </p>
    </form>
  );
}

function PatchBody({ id, h, from }: { id: string; h: Handoff; from: string }) {
  const w = useWorkspace(id).data;
  const exists = (index: number) => Boolean(body(w).fileManifest?.[h.patches[index]!.repo]?.[h.patches[index]!.file]);
  const reads = useQueries({
    queries: h.patches.map((patch, index) => ({
      ...trpc.agents.file.queryOptions({ workspaceId: id, repo: patch.repo, path: patch.file }),
      enabled: Boolean(w) && exists(index),
    })),
  });
  if (!w) return null;
  if (reads.some((read, index) => exists(index) && read.isPending)) return <p role="status">Loading current files…</p>;
  if (reads.some((read, index) => exists(index) && read.isError))
    return <p role="alert">Could not read current working files. Reopen the handoff to try again.</p>;
  return (
    <>
      <p>{h.summary}</p>
      <p className="meta">
        {h.patches.length} selected file{h.patches.length === 1 ? "" : "s"} from {from}. Your other files stay as they
        are.
      </p>
      <form id="handoff-patch-form">
        {h.patches.map((p, i) => {
          const current = reads[i]?.data?.content ?? "";
          const seen = `file-hash:${reads[i]?.data?.hash ?? "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"}`;
          const conflict = current !== p.base && current !== p.content;
          return (
            <section key={`${p.repo}:${p.file}`} className="handoff-patch-file" data-current={seen}>
              <strong>
                {p.repo} / {p.file}
              </strong>
              <p className="meta">
                Sent from base <CommitSha sha={p.baseSha} />
                {conflict ? " · Overlap or base revision changed" : " · Ready to apply"}
              </p>
              <Diff before={current} after={p.content} label={`Incoming ${p.file}`} />
              {conflict ? (
                <label className="field">
                  <span>Resolve {p.file}</span>
                  <select name={`resolve-${i}`} required defaultValue="">
                    <option value="">Choose how to resolve this file</option>
                    <option value="keep">Keep my current version</option>
                    <option value="incoming">Use incoming version</option>
                  </select>
                </label>
              ) : (
                <input type="hidden" name={`resolve-${i}`} value="incoming" />
              )}
            </section>
          );
        })}
      </form>
      {h.patches.some((p, i) => {
        const current = reads[i]?.data?.content ?? "";
        return current !== p.base && current !== p.content;
      }) && (
        <div className="notice">
          Your work is preserved until you choose a resolution. Using an incoming version replaces that selected file
          only.
        </div>
      )}
    </>
  );
}

export function useCollab(id: string) {
  const dialog = useDialog();
  const notify = useNotify();
  const w = useWorkspace(id).data;
  const peers = usePeers(w);
  const connect = useAgentMutation("connect");
  const send = useAgentMutation("sendHandoff");
  const accept = useAgentMutation("acceptHandoff");

  const openConnect = () =>
    dialog.open({
      title: "Connect your agents",
      body: (
        <ConnectBody
          id={id}
          onSubmit={(peerId, responsibility) => {
            const peer = peers.find((p) => p.id === peerId);
            connect.mutate(
              { workspaceId: id, peerId, responsibility },
              {
                onSuccess: () => {
                  dialog.close();
                  notify(`${peer?.name ?? "The agent"} connected. Send a handoff when you’re ready.`);
                },
              },
            );
          }}
        />
      ),
      footer: <ConnectFooter id={id} />,
    });

  const openHandoff = (peerId: string) => {
    const peer = peers.find((p) => p.id === peerId);
    if (!peer) return;
    dialog.open({
      title: `Handoff to ${peer.name}`,
      body: (
        <HandoffBody
          id={id}
          peer={peer}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const summary = String(data.get("summary") ?? "").trim();
            if (!summary) return;
            send.mutate(
              {
                workspaceId: id,
                peerId,
                summary,
                repos: data.getAll("repos").map(String),
                patches: data.getAll("patches").map(String),
              },
              {
                onSuccess: () => {
                  dialog.close();
                  notify(`Handoff sent to ${peer.name}.`);
                },
              },
            );
          }}
        />
      ),
      footer: (
        <>
          <button className="button" onClick={dialog.close}>
            Cancel
          </button>
          <button className="button primary" form="handoff-form" type="submit">
            Send handoff
          </button>
        </>
      ),
    });
  };

  const reviewPatch = (h: Handoff) => {
    const from = peers.find((p) => p.id === h.fromWorkspaceId)?.name ?? "another agent";
    dialog.open({
      title: "Review handoff changes",
      body: <PatchBody id={id} h={h} from={from} />,
      footer: (
        <>
          <button className="button" onClick={dialog.close}>
            Cancel
          </button>
          <button
            className="button primary"
            onClick={() => {
              const form = document.getElementById("handoff-patch-form") as HTMLFormElement | null;
              if (!form?.reportValidity()) return;
              const data = new FormData(form);
              const resolutions = h.patches.map((_, i) => data.get(`resolve-${i}`) as "keep" | "incoming");
              const seen = [...form.querySelectorAll<HTMLElement>(".handoff-patch-file")].map(
                (el) => el.dataset.current ?? "",
              );
              accept.mutate(
                { workspaceId: id, handoffId: h.id, resolutions, seen },
                {
                  onSuccess: (result) => {
                    dialog.close();
                    const applied = result.applied ?? 0;
                    notify(`${applied} file${applied === 1 ? "" : "s"} applied. Other working files preserved.`);
                  },
                },
              );
            }}
          >
            Apply selected changes
          </button>
        </>
      ),
    });
  };

  return { connect: openConnect, handoff: openHandoff, reviewPatch };
}
