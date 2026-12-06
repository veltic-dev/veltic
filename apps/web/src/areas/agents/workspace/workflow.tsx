import { useQuery } from "@tanstack/react-query";
import { orderedPaths, type Attachment, type Checkpoint, type Workspace } from "@veltic/shared";
import { useState, type FormEvent } from "react";
import { queryClient, trpc } from "../../../lib/api.ts";
import { useDialog } from "../../../lib/dialog.tsx";
import { Icon } from "../../../lib/icons.tsx";
import { useLiveMode } from "../../../lib/runtime.ts";
import { useNotify } from "../../../lib/toast.tsx";
import { StatePill } from "../../../lib/ui.tsx";
import { useShareChanges } from "../../board/open.tsx";
import { useOpenSettings } from "../../settings/open.tsx";
import { Diff } from "../diff.tsx";
import { body, revisionOf, useAgentMutation, useWorkspace } from "../hooks.ts";

/* The scripted work in the conversation and its dialogs (mockups-mvp/workflows.js): the
   current approach, queued instructions, private context, checkpoints, checks and recovery. */
const SCENARIOS: Record<string, { check: string; failure: string }> = {
  signin: {
    check: "Sign-in validation",
    failure: "Invalid input shows a generic error. Show a useful inline email error before submitting.",
  },
  csv: {
    check: "CSV unknown columns",
    failure: "The importer applies the wrong unknown-column policy. The preview and validator must agree.",
  },
  filters: {
    check: "Saved filters",
    failure: "Reset leaves an old filter in storage. A reload restores the wrong selection.",
  },
  feature: {
    check: "Feature smoke test",
    failure: "The empty state renders before data loads. Show a loading state first.",
  },
};
export function workflowChecks(w: Workspace) {
  const p = body(w).product;
  const shown = p && ["plan", "building"].includes(p.phase) ? p.previewBefore : p;
  const scenario = shown ? SCENARIOS[shown.scenario] : undefined;
  const failed = shown?.phase === "failed";
  return [
    { name: "Typecheck", status: "passed", output: "tsc --noEmit: 0 errors (simulated)." },
    {
      name: scenario?.check ?? "App smoke test",
      status: failed ? "failed" : "passed",
      output: failed && scenario ? scenario.failure : "Expected interaction and resulting app state match (simulated).",
    },
  ];
}
const ready = (w: Workspace) => !["stopped", "starting", "paused", "failed"].includes(w.status);
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/* ---------- Dialog bodies: live components so they follow the workspace while open ---------- */

function ContextBody({
  id,
  onSave,
}: {
  id: string;
  onSave: (context: { instructions: string; references: string[]; attachments: Attachment[] }) => void;
}) {
  const w = useWorkspace(id).data;
  const notify = useNotify();
  const project = useQuery(trpc.projects.list.queryOptions({})).data?.find((p) => p.id === w?.projectId);
  const [draft, setDraft] = useState<{ references: string[]; attachments: Attachment[] } | null>(null);
  if (!w) return null;
  const b = body(w);
  const context = b.context ?? { instructions: "", references: [], attachments: [] };
  const current = draft ?? { references: context.references, attachments: context.attachments };
  const files = b.repos.flatMap((r) => orderedPaths(b, r).map((f) => `${r}/${f}`));
  const instructions = String((project?.settings as { instructions?: string } | undefined)?.instructions ?? "");
  return (
    <>
      <p>Private to this workspace. Selected references and attachments are included in your next instruction.</p>
      <form
        id="wf-context-form"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({
            instructions: String(new FormData(e.currentTarget).get("instructions") ?? ""),
            references: current.references,
            attachments: current.attachments,
          });
        }}
      >
        <label className="field">
          <span>Personal instructions</span>
          <textarea
            name="instructions"
            maxLength={3000}
            placeholder="Preferences for this agent"
            defaultValue={context.instructions}
          />
        </label>
        <label className="field">
          <span>Reference a file</span>
          <select
            name="reference"
            defaultValue=""
            onChange={(e) => {
              const value = e.target.value;
              if (value && !current.references.includes(value))
                setDraft({ ...current, references: [...current.references, value] });
              e.target.value = "";
            }}
          >
            <option value="">Choose a file…</option>
            {files.map((f) => (
              <option key={f} value={f}>
                {f.replace("/", " / ")}
              </option>
            ))}
          </select>
        </label>
        <div className="wf-reference-list">
          {current.references.map((ref, i) => (
            <span key={ref}>
              {ref}
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove reference ${ref}`}
                onClick={() => setDraft({ ...current, references: current.references.filter((_, k) => k !== i) })}
              >
                <Icon name="close" size={12} />
              </button>
            </span>
          ))}
        </div>
        <label className="field">
          <span>Attach a screenshot or note</span>
          <input
            type="file"
            id="wf-attachment"
            accept="image/png,image/jpeg,image/webp,text/plain,text/markdown,.md"
            aria-describedby="wf-upload-help"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              if (file.size > 200_000 || current.attachments.length >= 3)
                return notify("Choose a file under 200 KB. Up to 3 attachments per workspace.");
              const type = file.type || (/\.md$/i.test(file.name) ? "text/markdown" : "");
              if (!["image/png", "image/jpeg", "image/webp", "text/plain", "text/markdown"].includes(type))
                return notify("Choose a PNG, JPEG, WebP, text or Markdown file.");
              const reader = new FileReader();
              reader.onload = () =>
                setDraft({
                  ...current,
                  attachments: [...current.attachments, { name: file.name, type, data: String(reader.result) }],
                });
              reader.readAsDataURL(file);
            }}
          />
        </label>
        <p className="meta" id="wf-upload-help">
          Up to 200 KB per file, 3 attachments. Saved privately with this workspace.
        </p>
        <div className="wf-attachments">
          {current.attachments.map((a, i) => (
            <div key={`${a.name}-${i}`}>
              {a.type.startsWith("image/") ? <img alt={a.name} src={a.data} /> : <Icon name="file" size={20} />}
              <span>{a.name}</span>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove attachment ${a.name}`}
                onClick={() => setDraft({ ...current, attachments: current.attachments.filter((_, k) => k !== i) })}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          ))}
        </div>
      </form>
      <details className="wf-details">
        <summary>Shared project instructions</summary>
        <p style={{ whiteSpace: "pre-wrap" }}>{instructions || "No shared instructions yet."}</p>
        <ProjectInstructionsButton projectId={w.projectId} />
      </details>
    </>
  );
}
function ProjectInstructionsButton({ projectId }: { projectId: string }) {
  const openSettings = useOpenSettings();
  return (
    <button
      className="button small"
      type="button"
      onClick={() => openSettings({ scope: "project", id: projectId, section: "instructions" })}
    >
      Edit project instructions
    </button>
  );
}

function HistoryBody({ id, onCompare }: { id: string; onCompare: (cp: Checkpoint) => void }) {
  const w = useWorkspace(id).data;
  const dialog = useDialog();
  const interrupt = useAgentMutation("interrupt", { onDone: () => dialog.close() });
  const live = useLiveMode();
  if (!w) return null;
  const checkpoints = [...(body(w).checkpoints ?? [])].reverse();
  return (
    <>
      <p>Restore working code without changing published reviews. App data is restored only if you choose it.</p>
      <div className="lifecycle-list">
        {checkpoints.length ? (
          checkpoints.map((cp) => (
            <div key={cp.id} className="lifecycle-row">
              <div>
                <strong>{cp.label}</strong>
                <p>
                  {timeLabel(cp.time)} ·{" "}
                  {Object.values(cp.fileManifest ?? {}).reduce((n, fs) => n + Object.keys(fs).length, 0)} files
                  {cp.product ? ` · revision ${cp.product.revision}` : ""}
                </p>
              </div>
              <button className="button small" onClick={() => onCompare(cp)}>
                Compare &amp; restore
              </button>
            </div>
          ))
        ) : (
          <p className="meta">No checkpoints yet. Save one before trying a change.</p>
        )}
      </div>
      {!live && (
        <details className="wf-details">
          <summary>Explore recovery</summary>
          <p>Simulate a dropped connection or an interrupted worker. Files and app data stay retained.</p>
          <div className="wf-actions">
            <button
              className="button small"
              onClick={() => {
                dialog.close();
                window.dispatchEvent(new CustomEvent("veltic:connection-lost", { detail: id }));
              }}
            >
              Lose connection
            </button>
            <button
              className="button small"
              disabled={["stopped", "starting"].includes(w.status) || Boolean(body(w).recovery)}
              onClick={() => interrupt.mutate({ workspaceId: id, expectedRevision: revisionOf(id) })}
            >
              Restart worker
            </button>
          </div>
        </details>
      )}
    </>
  );
}

function CheckpointDiff({
  workspaceId,
  repo,
  path,
  checkpointId,
}: {
  workspaceId: string;
  repo: string;
  path: string;
  checkpointId: string;
}) {
  const current = useQuery(trpc.agents.file.queryOptions({ workspaceId, repo, path }));
  const checkpoint = useQuery(trpc.agents.file.queryOptions({ workspaceId, repo, path, checkpointId }));
  if (current.isPending || checkpoint.isPending) return <p role="status">Loading comparison…</p>;
  if ((current.data && current.data.kind !== "text") || (checkpoint.data && checkpoint.data.kind !== "text"))
    return <p className="meta">Binary file or removed file. Restore uses the retained Git snapshot.</p>;
  return (
    <Diff before={current.data?.content ?? ""} after={checkpoint.data?.content ?? ""} label="Checkpoint comparison" />
  );
}

function CompareBody({
  id,
  cp,
  onRestore,
}: {
  id: string;
  cp: Checkpoint;
  onRestore: (options: { keep: boolean; data: boolean }) => void;
}) {
  const w = useWorkspace(id).data;
  if (!w) return null;
  const b = body(w);
  const changes = b.repos.flatMap((repo) =>
    [...new Set([...Object.keys(b.fileManifest?.[repo] ?? {}), ...Object.keys(cp.fileManifest?.[repo] ?? {})])]
      .filter((file) => b.fileManifest?.[repo]?.[file]?.hash !== cp.fileManifest?.[repo]?.[file]?.hash)
      .map((file) => ({ repo, file })),
  );
  return (
    <>
      <p>
        <strong>{cp.label}</strong>
      </p>
      <p>{changes.length} files will change. Published main, shared reviews and the conversation stay intact.</p>
      {changes.map((c) => (
        <details key={`${c.repo}/${c.file}`} className="review-file">
          <summary>
            {c.repo} / {c.file}
          </summary>
          <CheckpointDiff workspaceId={id} repo={c.repo} path={c.file} checkpointId={cp.id} />
        </details>
      ))}
      <form
        id="wf-restore-form"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          onRestore({ keep: data.has("keep"), data: data.has("data") });
        }}
      >
        <label className="check-option">
          <input type="checkbox" name="keep" defaultChecked />
          <span>Save my current attempt as another checkpoint</span>
        </label>
        <label className="check-option">
          <input type="checkbox" name="data" />
          <span>
            Also restore this workspace’s app data
            <small>
              Replaces saved records and persistent filters. Browser-session filters and pinned tester data stay
              separate.
            </small>
          </span>
        </label>
      </form>
    </>
  );
}

function ChecksBody({ id }: { id: string }) {
  const w = useWorkspace(id).data;
  if (!w) return null;
  return (
    <>
      <p>
        Simulated results for working revision {body(w).product?.revision || "current"}. A review records checks against
        its own selected snapshot.
      </p>
      <div className="lifecycle-list">
        {workflowChecks(w).map((c) => (
          <details key={c.name} className="wf-check" open>
            <summary>
              <StatePill status={c.status === "passed" ? "running" : "failed"} label={`${c.name} · ${c.status}`} />
            </summary>
            <pre>{c.output}</pre>
          </details>
        ))}
      </div>
    </>
  );
}

function ChecksFooter({ id }: { id: string }) {
  const w = useWorkspace(id).data;
  const dialog = useDialog();
  const fix = useAgentMutation("fix", {
    done: "Correction saved. Preview and checks now use the new revision.",
    onDone: () => dialog.close(),
  });
  const rerun = useAgentMutation("rerunChecks");
  if (!w) return null;
  const failed = body(w).product?.phase === "failed";
  return (
    <>
      <button className="button" onClick={dialog.close}>
        Close
      </button>
      {failed ? (
        <button
          className="button primary"
          disabled={!ready(w) || fix.isPending}
          onClick={() => fix.mutate({ workspaceId: id, expectedRevision: revisionOf(id) })}
        >
          Fix and recheck
        </button>
      ) : (
        <button
          className="button primary"
          disabled={!ready(w) || rerun.isPending}
          onClick={() => rerun.mutate({ workspaceId: id, expectedRevision: revisionOf(id) })}
        >
          Run checks again
        </button>
      )}
    </>
  );
}

function ContextUsed({ id }: { id: string }) {
  const w = useWorkspace(id).data;
  const c = (w && body(w).product?.context) || undefined;
  const notes = c?.pinnedNotes ?? [];
  return (
    <>
      <p>The context captured when this approach started:</p>
      <div className="wf-context-read">
        <strong>Project instructions</strong>
        <p>{c?.project || "None"}</p>
        <strong>Personal instructions</strong>
        <p>{c?.personal || "None"}</p>
        <strong>File references</strong>
        <p>{c?.references?.join("\n") || "None"}</p>
        <strong>Attachments</strong>
        <p>{c?.attachments?.join(", ") || "None"}</p>
      </div>
      <section className="cn-captured">
        <h3>Private project notes captured</h3>
        {notes.length ? (
          notes.map((n) => (
            <div key={`${n.title}-${n.updatedAt}`}>
              <strong>{n.title}</strong>
              <p>{n.body}</p>
              <small>
                {n.source || "My note"} ·{" "}
                {new Date(n.updatedAt).toLocaleString([], {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </small>
            </div>
          ))
        ) : (
          <p className="meta">No pinned notes were captured for this approach.</p>
        )}
      </section>
    </>
  );
}

/* ---------- Openers ---------- */

export function useWorkflowDialogs(id: string) {
  const dialog = useDialog();
  const notify = useNotify();
  const saveContext = useAgentMutation("saveContext", {
    done: "Context saved for the next instruction.",
    onDone: () => dialog.close(),
  });
  const saveCheckpoint = useAgentMutation("saveCheckpoint", { onDone: () => history() });
  const restore = useAgentMutation("restoreCheckpoint", { done: "Checkpoint restored.", onDone: () => dialog.close() });
  const editPlan = useAgentMutation("editPlan", { onDone: () => dialog.close() });
  const planRevision = useAgentMutation("planRevision", { onDone: () => dialog.close() });

  const context = () =>
    dialog.open({
      title: `Context for ${queryName(id)}`,
      body: <ContextBody id={id} onSave={(saved) => saveContext.mutate({ workspaceId: id, ...saved })} />,
      footer: (
        <>
          <button className="button" onClick={dialog.close}>
            Close
          </button>
          <button className="button primary" form="wf-context-form" type="submit">
            Save context
          </button>
        </>
      ),
    });

  const compare = (cp: Checkpoint) =>
    dialog.open({
      title: "Restore checkpoint",
      body: (
        <CompareBody
          id={id}
          cp={cp}
          onRestore={(options) =>
            restore.mutate({ workspaceId: id, expectedRevision: revisionOf(id), checkpointId: cp.id, ...options })
          }
        />
      ),
      footer: (
        <>
          <button className="button" onClick={() => history()}>
            Back
          </button>
          <button className="button primary" form="wf-restore-form" type="submit">
            Restore working code
          </button>
        </>
      ),
    });

  const history = () =>
    dialog.open({
      title: "Checkpoints and recovery",
      body: <HistoryBody id={id} onCompare={compare} />,
      footer: (
        <>
          <button className="button" onClick={dialog.close}>
            Close
          </button>
          <button className="button primary" onClick={() => saveCheckpoint.mutate({ workspaceId: id })}>
            Save checkpoint
          </button>
        </>
      ),
    });

  const checks = () =>
    dialog.open({ title: "Workspace checks", body: <ChecksBody id={id} />, footer: <ChecksFooter id={id} /> });

  const plan = () => {
    const steps = body(queryWorkspace(id)).product?.steps ?? [];
    dialog.open({
      title: "Edit approach",
      body: (
        <form
          id="wf-plan-form"
          onSubmit={(e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            const lines = String(new FormData(e.currentTarget).get("steps") ?? "")
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean)
              .slice(0, 8);
            if (!lines.length) return notify("Add at least one step.");
            editPlan.mutate({ workspaceId: id, expectedRevision: revisionOf(id), steps: lines });
          }}
        >
          <label className="field">
            <span>Approach</span>
            <textarea name="steps" rows={6} required maxLength={2000} defaultValue={steps.join("\n")} autoFocus />
          </label>
          <p className="meta">One step per line. Keep the scope small enough to review.</p>
        </form>
      ),
      footer: (
        <>
          <button className="button" onClick={dialog.close}>
            Cancel
          </button>
          <button className="button primary" form="wf-plan-form" type="submit">
            Save approach
          </button>
        </>
      ),
    });
  };

  const feedback = () => {
    const product = body(queryWorkspace(id)).product;
    dialog.open({
      title: "Plan a revision",
      body: (
        <>
          <p>
            Review feedback against the app version the tester saw. Choose the next approach before changing your
            private work.
          </p>
          <form
            id="wf-feedback-form"
            onSubmit={(e: FormEvent<HTMLFormElement>) => {
              e.preventDefault();
              const prompt = String(new FormData(e.currentTarget).get("prompt") ?? "").trim();
              if (prompt) planRevision.mutate({ workspaceId: id, expectedRevision: revisionOf(id), prompt });
            }}
          >
            <label className="field">
              <span>Requested change</span>
              <textarea
                name="prompt"
                rows={5}
                required
                defaultValue={(product?.feedback ?? []).map((f) => `Revision ${f.revision}: ${f.body}`).join("\n")}
              />
            </label>
          </form>
          <p className="meta">
            This scripted example explores another sign-in, import or filter revision. Inspect the changed behaviour
            before resolving the report.
          </p>
        </>
      ),
      footer: (
        <>
          <button className="button" onClick={dialog.close}>
            Cancel
          </button>
          <button className="button primary" type="submit" form="wf-feedback-form">
            Start revision plan
          </button>
        </>
      ),
    });
  };

  const contextUsed = () =>
    dialog.open({
      title: "Context used",
      body: <ContextUsed id={id} />,
      footer: (
        <button className="button" onClick={dialog.close}>
          Close
        </button>
      ),
    });

  return { context, history, checks, plan, feedback, contextUsed };
}
export type WorkflowDialogs = ReturnType<typeof useWorkflowDialogs>;

const cached = (id: string) => queryClient.getQueryData(trpc.agents.get.queryKey({ workspaceId: id }));
const queryWorkspace = (id: string) => cached(id) ?? ({ body: {} } as unknown as Workspace);
const queryName = (id: string) => cached(id)?.name ?? "this agent";

/* ---------- In the conversation ---------- */

export function WorkCard({ w, dialogs }: { w: Workspace; dialogs: WorkflowDialogs }) {
  const p = body(w).product;
  const shareChanges = useShareChanges();
  const build = useAgentMutation("build");
  const fix = useAgentMutation("fix", { done: "Correction saved. Preview and checks now use the new revision." });
  if (!p || !SCENARIOS[p.scenario]) return null;
  const active = ready(w);
  const head =
    p.phase === "plan"
      ? "Proposed approach"
      : p.phase === "building"
        ? "Building"
        : p.phase === "failed"
          ? "One check needs attention"
          : "Ready to review";
  return (
    <section className="wf-work" aria-label="Current approach">
      <div className="wf-work-head">
        <strong>{head}</strong>
        <span className="meta">{p.revision ? `revision ${p.revision}` : "No files changed"}</span>
      </div>
      {p.phase === "plan" ? (
        <>
          <p>{p.prompt}</p>
          <ol>
            {p.steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
          <div className="wf-actions">
            <button
              className="button small primary"
              disabled={!active || build.isPending}
              onClick={() => build.mutate({ workspaceId: w.id, expectedRevision: revisionOf(w.id) })}
            >
              Build this approach
            </button>
            <button className="button small ghost" onClick={dialogs.plan}>
              Edit approach
            </button>
          </div>
        </>
      ) : p.phase === "building" ? (
        <p role="status">Updating files, then checking the app. This operation survives a reload.</p>
      ) : (
        <>
          <p>
            {p.phase === "failed"
              ? SCENARIOS[p.scenario]!.failure
              : "The changed app and its checks are ready. Your working files remain private."}
          </p>
          <div className="wf-actions">
            <button className="button small" onClick={dialogs.checks}>
              {p.phase === "failed" ? "Inspect failed check" : "View checks"}
            </button>
            {p.phase === "failed" ? (
              <button
                className="button small primary"
                disabled={!active || fix.isPending}
                onClick={() => fix.mutate({ workspaceId: w.id, expectedRevision: revisionOf(w.id) })}
              >
                Fix and recheck
              </button>
            ) : (
              <button className="button small primary" onClick={() => shareChanges(w.id)}>
                Share for review…
              </button>
            )}
          </div>
        </>
      )}
      {(p.feedback?.length ?? 0) > 0 && (
        <div className="wf-feedback-note">
          <span>
            {p.feedback!.length} preview report{p.feedback!.length === 1 ? "" : "s"} received
          </span>
          <button className="button small" onClick={dialogs.feedback}>
            Plan a revision
          </button>
        </div>
      )}
      <button className="wf-text-button" onClick={dialogs.contextUsed}>
        Context used for this work
      </button>
    </section>
  );
}

export function WorkQueue({
  w,
  disclosure,
}: {
  w: Workspace;
  disclosure: { open: boolean; onToggle: (e: React.SyntheticEvent<HTMLDetailsElement>) => void };
}) {
  const queue = body(w).instructionQueue ?? [];
  const run = useAgentMutation("runQueued");
  const cancel = useAgentMutation("cancelQueued", { done: "Queued instruction cancelled." });
  if (!queue.length) return null;
  return (
    <details className="wf-queue" data-disclosure="wf-queue" open={disclosure.open} onToggle={disclosure.onToggle}>
      <summary>
        {queue.length} instruction{queue.length === 1 ? "" : "s"} queued
      </summary>
      {queue.map((item) => (
        <div key={item.id} className="wf-queue-row">
          <span>{item.text}</span>
          <button
            className="button small"
            disabled={!ready(w) || run.isPending}
            onClick={() =>
              run.mutate({ workspaceId: w.id, expectedRevision: revisionOf(w.id), instructionId: item.id })
            }
          >
            Run next
          </button>
          <button
            className="icon-button"
            aria-label="Cancel queued instruction"
            onClick={() => cancel.mutate({ workspaceId: w.id, instructionId: item.id })}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
    </details>
  );
}
