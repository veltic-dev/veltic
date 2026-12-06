import { useCallback, useEffect, useId, useRef, useState } from "react";
import { contracts } from "@veltic/shared";
import { isCode, queryClient, trpc } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { useProject } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { moveFocus, usePopover } from "../../shell/popover.ts";
import { StField } from "../settings/parts.tsx";
import { useStartAgent } from "../agents/open.tsx";
import { useOpenDesk } from "../desks/open.tsx";
import { useOpenTask } from "../board/open.tsx";
import { errorText, useBoardDialog } from "../board/shared.tsx";
import {
  idempotencyKey,
  useAcceptSuggestion,
  useProductShot,
  useProductSuggestions,
  useProjectAgents,
  useRejectSuggestion,
  useSnoozeSuggestion,
  type ProductSuggestion,
} from "./data.ts";
import { AGENT_KINDS, checkDateLabel, dateLabel, SeverityTag } from "./presentation.tsx";
import "./desk-origin.css";

function snoozeDate(choice: string) {
  if (choice === "again") return null;
  const date = new Date();
  if (choice === "month") {
    const day = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + 1);
    date.setDate(Math.min(day, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()));
  } else date.setDate(date.getDate() + 7);
  return date.toISOString();
}

function placeSnooze(menu: HTMLElement, trigger: HTMLElement) {
  const box = trigger.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, box.top - menu.offsetHeight - 8)}px`;
}
function SnoozeMenu({
  busy,
  pending,
  onChoose,
  initiallyOpen = false,
}: {
  busy: boolean;
  pending: boolean;
  onChoose: (value: string) => void;
  initiallyOpen?: boolean;
}) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (initiallyOpen) setTrigger(button.current);
  }, [initiallyOpen]);
  const onClosed = useCallback(() => setTrigger(null), []);
  usePopover(menu, trigger, { place: placeSnooze, onClosed, focus: '[role="menuitem"]' });
  return (
    <>
      <button
        ref={button}
        className="button"
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={Boolean(trigger)}
        aria-controls={id}
        onClick={(e) => setTrigger(trigger ? null : e.currentTarget)}
      >
        {pending ? "Snoozing…" : "Snooze"}
        <Icon name="chevronD" size={12} />
      </button>
      <div
        id={id}
        ref={menu}
        popover="auto"
        className="account-popover product-snooze-menu"
        role="menu"
        aria-label="Snooze suggestion"
        onKeyDown={(e) => {
          if (moveFocus(e, '[role="menuitem"]')) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            menu.current?.hidePopover();
            trigger?.focus();
          }
          if (e.key === "Tab") menu.current?.hidePopover();
        }}
      >
        {[
          ["7", "1 week"],
          ["month", "1 month"],
          ["again", "Until it comes up again"],
        ].map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="menuitem"
            disabled={busy}
            onClick={() => {
              menu.current?.hidePopover();
              trigger?.focus();
              onChoose(value!);
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </>
  );
}

export function useOpenSuggestion(projectId: string) {
  const dialog = useBoardDialog();
  const notify = useNotify();
  // Morning brief can open the existing suggestion flow at its requested action.
  return async (
    suggestionId: string,
    options: { onClose?: (() => void) | undefined; step?: "open" | "snooze" | "reject" } = {},
  ) => {
    try {
      const suggestions = await queryClient.ensureQueryData(trpc.product.suggestions.queryOptions({ projectId }));
      const row = suggestions.find((s) => s.id === suggestionId);
      if (!row) return notify("This suggestion is no longer available.", { tone: "warn" });
      dialog.open({
        title: row.title,
        className: "product-suggestion-dialog",
        body: (
          <SuggestionView
            projectId={projectId}
            suggestionId={suggestionId}
            onClose={options.onClose}
            step={options.step}
          />
        ),
        ...(options.onClose ? { onClose: options.onClose } : {}),
      });
    } catch {
      notify("The suggestion could not load. Try again.", { tone: "warn" });
    }
  };
}

export function ProductShot({
  shotId,
  caption,
  thumbnail = false,
  onOpen,
}: {
  shotId: string;
  caption: string;
  thumbnail?: boolean;
  onOpen?: () => void;
}) {
  const shot = useProductShot(shotId);
  if (!shot.data)
    return (
      <span
        className={thumbnail ? "product-shot-thumb product-shot-empty" : "product-shot-empty"}
        role={shot.isError ? "alert" : "status"}
      >
        {shot.isError ? (
          <button type="button" className="link-button" onClick={() => void shot.refetch()}>
            Retry image
          </button>
        ) : (
          "Loading image…"
        )}
      </span>
    );
  const image = <img src={`data:${shot.data.mimeType};base64,${shot.data.data}`} alt={caption} />;
  if (thumbnail) return <span className="product-shot-thumb">{image}</span>;
  return (
    <figure className="product-shot">
      <button type="button" aria-label={`Open screenshot: ${caption}`} onClick={onOpen}>
        {image}
        <Icon name="maximize" size={14} />
      </button>
      <figcaption>
        {caption} · {shot.data.viewport} px
      </figcaption>
    </figure>
  );
}

function FullShot({ shotId, caption }: { shotId: string; caption: string }) {
  const shot = useProductShot(shotId);
  if (!shot.data)
    return (
      <p role={shot.isError ? "alert" : "status"}>
        {shot.isError ? "Screenshot could not load." : "Loading screenshot…"}
        {shot.isError && (
          <button className="button small" onClick={() => void shot.refetch()}>
            Try again
          </button>
        )}
      </p>
    );
  return (
    <figure className="product-full-shot">
      <img src={`data:${shot.data.mimeType};base64,${shot.data.data}`} alt={caption} />
      <figcaption>
        {caption} · {shot.data.viewport} px
      </figcaption>
    </figure>
  );
}
function openFullShot(
  dialog: ReturnType<typeof useBoardDialog>,
  shotId: string,
  caption: string,
  onBack: () => void,
  onClose?: (() => void) | undefined,
) {
  dialog.open({
    title: "Screenshot evidence",
    className: "product-shot-dialog",
    body: <FullShot shotId={shotId} caption={caption} />,
    ...(onClose ? { onClose } : {}),
    footer: (
      <button className="button" onClick={onBack}>
        Back to suggestion
      </button>
    ),
  });
}
function Evidence({ row, onClose }: { row: ProductSuggestion; onClose?: (() => void) | undefined }) {
  const dialog = useBoardDialog();
  const open = useOpenSuggestion(row.projectId);
  const shots = row.evidence.filter((e) => e.kind === "screenshot" && e.shotId);
  return (
    <>
      {shots.length > 0 && (
        <div className="product-evidence-shots">
          {shots.map((e, i) => (
            <ProductShot
              key={`${e.shotId}:${i}`}
              shotId={e.shotId!}
              caption={e.note}
              onOpen={() => openFullShot(dialog, e.shotId!, e.note, () => void open(row.id, { onClose }), onClose)}
            />
          ))}
        </div>
      )}
      {row.evidence
        .filter((e) => e.kind !== "screenshot")
        .map((e, i) => (
          <div key={i} className="product-evidence-item">
            {e.kind === "quote" ? (
              <blockquote>
                <p>{e.quote}</p>
                {e.url && (
                  <a href={e.url} target="_blank" rel="noreferrer">
                    {new URL(e.url).hostname}
                    <Icon name="external" size={12} />
                  </a>
                )}
              </blockquote>
            ) : e.kind === "url" && e.url ? (
              <a className="product-source" href={e.url} target="_blank" rel="noreferrer">
                <Icon name="link" size={14} />
                <span>
                  {e.note}
                  <small>{e.url}</small>
                </span>
                <Icon name="external" size={12} />
              </a>
            ) : e.kind === "code" ? (
              <p>
                <code>{e.path}</code>
                {e.note && ` · ${e.note}`}
              </p>
            ) : (
              <p className={e.kind === "metric" ? "product-metric" : ""}>{e.note}</p>
            )}
          </div>
        ))}
    </>
  );
}

function SuggestionView({
  projectId,
  suggestionId,
  onClose,
  step,
}: {
  projectId: string;
  suggestionId: string;
  onClose?: (() => void) | undefined;
  step?: "open" | "snooze" | "reject" | undefined;
}) {
  const suggestions = useProductSuggestions(projectId);
  const agents = useProjectAgents(projectId);
  const project = useProject(projectId);
  const row = suggestions.data?.find((s) => s.id === suggestionId);
  const agent = agents.data?.find((a) => a.id === row?.agentId);
  const accept = useAcceptSuggestion();
  const reject = useRejectSuggestion();
  const snooze = useSnoozeSuggestion();
  const openTask = useOpenTask();
  const openDesk = useOpenDesk();
  const startAgent = useStartAgent();
  const notify = useNotify();
  const dialog = useBoardDialog();
  const [rejecting, setRejecting] = useState(step === "reject");
  const [reason, setReason] = useState("");
  const [revisit, setRevisit] = useState("never");
  const [revisitDate, setRevisitDate] = useState("");
  const [failure, setFailure] = useState("");
  const reasonRef = useRef<HTMLInputElement>(null);
  const rejectButton = useRef<HTMLButtonElement>(null);
  const busy = accept.isPending || reject.isPending || snooze.isPending;
  useEffect(() => {
    if (rejecting) reasonRef.current?.focus();
  }, [rejecting]);
  if (!row)
    return (
      <p role={suggestions.isError ? "alert" : "status"}>
        {suggestions.isError ? "Suggestions could not load." : "Loading suggestion…"}
        {suggestions.isError && (
          <button className="button small" onClick={() => void suggestions.refetch()}>
            Try again
          </button>
        )}
      </p>
    );
  const canAct = project?.currentRole === "admin" || project?.currentRole === "member";
  const from = agent?.name ?? row.agentName ?? "a project agent";
  const mutation = { suggestionId: row.id, expectedRevision: row.revision, idempotencyKey: idempotencyKey() };
  const failed = (error: unknown) => {
    const message = isCode(error, "PRECONDITION_FAILED")
      ? "Someone changed this suggestion first. The latest version is shown."
      : errorText(error, "The change was not saved. Try again.");
    setFailure(message);
    void suggestions.refetch();
  };
  const acceptIt = async (prototype = false) => {
    if (busy) return;
    setFailure("");
    try {
      const next = row.status === "accepted" ? row : await accept.mutateAsync(mutation);
      if (!next.taskId) return;
      if (prototype) {
        onClose?.();
        return startAgent({
          projectId,
          taskId: next.taskId,
          name: row.title.slice(0, 70),
          prompt:
            `${row.problem}\n\nSuggested change: ${row.proposedChange}\n\nHow we'll know: ${row.predictedMetric}\n\nEvidence:\n${row.evidence.map((e) => e.note).join("\n")}`.slice(
              0,
              5000,
            ),
          productSuggestion: { id: next.id, revision: next.revision },
        });
      }
      const tasks = await queryClient.fetchQuery(trpc.board.listTasks.queryOptions({ projectId }));
      const task = tasks.find((t) => t.id === next.taskId);
      dialog.close();
      notify(`${task?.key ?? "Task"} created`, { undoLabel: "Open", undo: () => void openTask(next.taskId!) });
    } catch (error) {
      failed(error);
    }
  };
  const snoozeIt = async (value: string) => {
    if (!value || busy) return;
    const until = snoozeDate(value);
    try {
      await snooze.mutateAsync({ ...mutation, until });
      dialog.close();
      notify("Suggestion snoozed.");
    } catch (error) {
      failed(error);
    }
  };
  return (
    <div className="product-suggestion-view">
      <div className="product-suggestion-content">
        <p className="product-suggestion-by">
          <SeverityTag severity={row.severity} />
          <span>
            {row.deskRunId ? (
              <button
                type="button"
                className="link-button"
                onClick={() => openDesk({ deskId: row.agentId, runId: row.deskRunId })}
              >
                From {from}
                {row.deskScope === "organization" && row.deskOrganizationName
                  ? ` · ${row.deskOrganizationName}`
                  : ""} · {dateLabel(row.createdAt)}
              </button>
            ) : (
              <>
                From {from} · {dateLabel(row.createdAt)}
              </>
            )}
          </span>
        </p>
        <section className="product-section">
          <h3>What's wrong</h3>
          <p>{row.problem}</p>
        </section>
        <section className="product-section">
          <h3>Evidence</h3>
          <Evidence row={row} onClose={onClose} />
        </section>
        <section className="product-section">
          <h3>Suggested change</h3>
          <p>{row.proposedChange}</p>
        </section>
        <section className="product-section">
          <h3>How we'll know</h3>
          <p>
            {row.predictedMetric}
            {row.checkDate && ` · Check ${checkDateLabel(row.checkDate)}`}
          </p>
        </section>
        {failure && (
          <p className="notice warn" role="alert">
            {failure}
          </p>
        )}
        {row.status === "rejected" && <p className="notice">Rejected: {row.rejectReason}</p>}
        {row.status === "snoozed" && (
          <p className="notice">
            {row.snoozedUntil
              ? `Snoozed until ${checkDateLabel(row.snoozedUntil)}`
              : "Snoozed until new evidence comes up."}
          </p>
        )}
      </div>
      {rejecting && canAct && row.status === "new" && (
        <form
          id="product-reject"
          className="product-reject"
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy) return;
            const revisitCondition =
              revisit === "reports"
                ? "It's reported 3 more times"
                : revisit === "date"
                  ? `After ${revisitDate}`
                  : undefined;
            const parsed = contracts.rejectProductSuggestion.input.safeParse({
              ...mutation,
              reason,
              revisitCondition,
            });
            if (!parsed.success) return setFailure(parsed.error.issues[0]?.message ?? "Give a reason.");
            try {
              await reject.mutateAsync(parsed.data);
              dialog.close();
              const name = AGENT_KINDS[agent?.kind ?? row.agentKind ?? "walkthrough"].shortName;
              const condition =
                revisit === "reports"
                  ? " unless it's reported 3 more times"
                  : revisit === "date"
                    ? ` unless it's after ${checkDateLabel(`${revisitDate}T12:00:00`)}`
                    : "";
              notify(`Rejected · ${name} won't suggest this again${condition}.`);
            } catch (error) {
              failed(error);
            }
          }}
        >
          <div className="product-reject-fields">
            <StField label="Why not?">
              <input
                ref={reasonRef}
                required
                disabled={busy}
                pattern={".*\\S.*"}
                maxLength={2000}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </StField>
            <StField label="Bring it back if…">
              <select disabled={busy} value={revisit} onChange={(e) => setRevisit(e.target.value)}>
                <option value="never">Never</option>
                <option value="reports">It's reported 3 more times</option>
                <option value="date">After a date…</option>
              </select>
            </StField>
            {revisit === "date" && (
              <StField label="Bring it back after">
                <input
                  type="date"
                  required
                  disabled={busy}
                  value={revisitDate}
                  onChange={(e) => setRevisitDate(e.target.value)}
                />
              </StField>
            )}
          </div>
          <div className="product-reject-actions">
            <button
              className="button ghost"
              type="button"
              disabled={busy}
              onClick={() => {
                setRejecting(false);
                setFailure("");
                requestAnimationFrame(() => rejectButton.current?.focus());
              }}
            >
              Cancel
            </button>
            <button className="button danger" type="submit" disabled={busy}>
              {reject.isPending ? "Rejecting…" : "Reject suggestion"}
            </button>
          </div>
        </form>
      )}
      {!(rejecting && canAct && row.status === "new") && (
        <div className="product-suggestion-actions">
          {!canAct ? (
            <p className="meta">Members can accept or reject suggestions.</p>
          ) : row.status === "new" ? (
            <>
              <button className="button primary" disabled={busy} onClick={() => void acceptIt()}>
                {accept.isPending ? "Accepting…" : "Accept"}
              </button>
              <button className="button" disabled={busy} onClick={() => void acceptIt(true)}>
                Prototype it
              </button>
              <SnoozeMenu
                busy={busy}
                pending={snooze.isPending}
                initiallyOpen={step === "snooze"}
                onChoose={(value) => void snoozeIt(value)}
              />
              <button ref={rejectButton} className="button ghost" disabled={busy} onClick={() => setRejecting(true)}>
                Reject
              </button>
            </>
          ) : row.taskId ? (
            <>
              <button className="button primary" onClick={() => void openTask(row.taskId!)}>
                Open task
              </button>
              <button className="button" disabled={busy} onClick={() => void acceptIt(true)}>
                Prototype it
              </button>
            </>
          ) : (
            <button className="button" onClick={dialog.close}>
              Done
            </button>
          )}
        </div>
      )}
    </div>
  );
}
