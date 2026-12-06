import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { ReconcilePlan } from "@veltic/shared";
import { useState, type FormEvent } from "react";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { useNotify } from "../../lib/toast.tsx";
import { CommitSha, Field } from "../../lib/ui.tsx";
import { DiffLines } from "./diff.tsx";
import { errorText, useBoardDialog, useRefresh } from "./shared.tsx";

/* Private reconciliation (mockups-mvp/reviews.js rvReconcileDialog): when project main or
   GitHub moved, choose each file's resolution in your own workspace. Published main never
   changes here; the result is shared and reviewed like any other change. */
type Target = { shareId: string } | { repoId: string };

export function useReconcile() {
  const dialog = useBoardDialog();
  return (target: Target) =>
    dialog.open({
      title: "Reconcile in your workspace",
      body: <ReconcileBody target={target} />,
      footer: (
        <>
          <button className="button" onClick={dialog.close}>
            Cancel
          </button>
          <button className="button primary" type="submit" form="rv-reconcile-form">
            Apply resolution privately
          </button>
        </>
      ),
    });
}

function ReconcileBody({ target }: { target: Target }) {
  const plan = useQuery({ ...trpc.board.reconcilePlan.queryOptions(target), staleTime: Infinity });
  if (plan.isError) return <p className="meta">{errorText(plan.error, "This can’t be reconciled right now.")}</p>;
  if (!plan.data) return <p className="meta">Preparing your private workspace…</p>;
  return <ReconcileForm plan={plan.data} target={target} />;
}

function ReconcileForm({ plan, target }: { plan: ReconcilePlan; target: Target }) {
  const notify = useNotify();
  const refresh = useRefresh();
  const dialog = useBoardDialog();
  const router = useRouter();
  const forShare = "shareId" in target;
  const [choices, setChoices] = useState<string[]>(plan.items.map((i) => (i.unknownBase ? "" : "incoming")));
  const [contents, setContents] = useState(plan.items.map((i) => i.incoming));
  const apply = useMutation({
    mutationFn: () =>
      trpcClient.board.reconcile.mutate({
        ...target,
        expected: plan.expected,
        resolutions: plan.items.map((_, i) => ({
          choice: choices[i] as "incoming" | "main" | "edit",
          ...(choices[i] === "edit" ? { content: contents[i] ?? "" } : {}),
        })),
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: ({ workspaceId }) => {
      refresh("agents", "repos");
      dialog.close();
      void router.navigate({ to: "/agents/$agentId", params: { agentId: workspaceId } });
    },
    onError: (error) => notify(errorText(error, "The resolution wasn’t applied. Try again."), { tone: "warn" }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (choices.some((c) => !c)) return notify("Choose a resolution for each conflicting file.", { tone: "warn" });
    apply.mutate();
  };
  return (
    <>
      <p>
        {plan.workspaceName} · private to {plan.ownerName}. Choose each file's resolution before publishing a new
        snapshot.
      </p>
      <form id="rv-reconcile-form" onSubmit={submit}>
        {plan.items.map((c, i) => (
          <div key={`${c.repo}/${c.file}`} className="rv-conflict">
            <h3>
              {c.repo} / {c.file}
            </h3>
            <p className="meta">
              <CommitSha sha={c.headSha} /> ·{" "}
              {c.kind === "private"
                ? "Your unshared work also changed this file"
                : forShare
                  ? "Project main and your snapshot"
                  : "Veltic main and incoming GitHub change"}
            </p>
            <details className="review-file">
              <summary>Inspect both versions</summary>
              <DiffLines rows={c.rows} label={`Conflict in ${c.file}`} />
            </details>
            <Field label="Resolution">
              <select
                name={`resolution-${i}`}
                required
                value={choices[i]}
                onChange={(e) => setChoices(choices.map((v, j) => (j === i ? e.target.value : v)))}
              >
                {c.unknownBase && (
                  <option value="" disabled>
                    Choose a resolution
                  </option>
                )}
                <option value="incoming">
                  {c.kind === "private"
                    ? "Keep my private changes"
                    : forShare
                      ? "Use my selected changes"
                      : "Use incoming GitHub change"}
                </option>
                <option value="main">Keep project main</option>
                <option value="edit">Use my edited resolution below</option>
              </select>
            </Field>
            <details className="rv-disclosure">
              <summary>Edit resolved content</summary>
              <Field label="Resolved file contents">
                <textarea
                  className="mono"
                  name={`content-${i}`}
                  rows={8}
                  value={contents[i]}
                  onChange={(e) => setContents(contents.map((v, j) => (j === i ? e.target.value : v)))}
                />
              </Field>
            </details>
          </div>
        ))}
        <p className="meta">
          A checkpoint preserves this attempt. Unrelated private changes stay private; unchanged files follow the latest
          main. Publish the selected resolution for review before merging.
        </p>
      </form>
    </>
  );
}
