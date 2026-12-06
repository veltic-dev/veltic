import { useEffect, useRef, useState, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { RouterContextProvider } from "@tanstack/react-router";
import type { ContractOutput, contracts, DeskDefinition } from "@veltic/shared";
import { deskDefinition } from "@veltic/shared";
import { isCode, trpc } from "../../lib/api.ts";
import { money } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useMe, useProjects } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { tz } from "../settings/automations.tsx";
import { useOrg } from "../settings/data.ts";
import type { DialogApiLike } from "../settings/signal.ts";
import { StField } from "../settings/parts.tsx";
import { getRouter } from "../settings/routing.ts";
import {
  idempotencyKey,
  useCreateDesk,
  useDeleteDesk,
  useDesks,
  useDraftDeskRun,
  usePauseDesk,
  usePromoteDeskVersion,
  useResumeDesk,
  useRollbackDeskVersion,
  useRunDesk,
  useUpdateDesk,
  type Desk,
} from "./data.ts";
import { DeskSetup, DeskAbout } from "./setup.tsx";
import { DeskHistory, DeskComparison, type DeskVersion } from "./history.tsx";
import { DeskBriefs } from "./briefs.tsx";
import { DeskState } from "./section.tsx";
import { NotifyMenu } from "./notification-override.tsx";
import { TEMPLATES } from "./presentation.ts";
import "./styles.css";
import { DeskImprovements } from "./improvements.tsx";
export type DeskView = "briefs" | "setup" | "history";
type Template = ContractOutput<typeof contracts.deskTemplates>[number];
interface Draft {
  name: string;
  definition: DeskDefinition;
  note: string;
}
const drafts = new Map<string, Draft>();
interface DeskDialogOptions {
  dialog: DialogApiLike;
  desk?: Desk | undefined;
  template?: Template | undefined;
  scope: Desk["scope"];
  projectId?: string | undefined;
  view?: DeskView | undefined;
  runId?: string | undefined;
  itemId?: string | undefined;
  onBack: () => void;
}
export function openDeskDialog(
  dialog: DialogApiLike,
  options: {
    desk: Desk;
    view?: DeskView | undefined;
    runId?: string | undefined;
    itemId?: string | undefined;
    onBack: () => void;
  },
) {
  const router = getRouter();
  const body = (
    <DeskDialog
      dialog={dialog}
      key={options.desk.id}
      {...options}
      view={options.view === "history" && !options.desk.definition ? "briefs" : options.view}
      scope={options.desk.scope}
      projectId={options.desk.projectId ?? undefined}
    />
  );
  dialog.open({
    title: <DeskTitle template={options.desk.template} name={options.desk.name} />,
    back: <DeskBack onBack={options.onBack} />,
    onDismiss: options.onBack,
    className: "desk-dialog",
    body: router ? <RouterContextProvider router={router}>{body}</RouterContextProvider> : body,
  });
}
export function openNewDesk(
  dialog: DialogApiLike,
  options: { scope: Desk["scope"]; projectId?: string | undefined; template: Template; onBack: () => void },
) {
  const router = getRouter();
  const body = (
    <DeskDialog dialog={dialog} key={`new:${options.scope}:${options.template.id}`} {...options} view="setup" />
  );
  dialog.open({
    title: <DeskTitle template={options.template.id} name="New desk" />,
    back: <DeskBack onBack={options.onBack} />,
    onDismiss: options.onBack,
    className: "desk-dialog",
    body: router ? <RouterContextProvider router={router}>{body}</RouterContextProvider> : body,
  });
}
function DeskTitle({ template, name }: { template: string; name: string }) {
  return (
    <>
      <Icon name={TEMPLATES[template]?.icon ?? "sliders"} size={20} />
      {name}
    </>
  );
}
function DeskBack({ onBack }: { onBack: () => void }) {
  return (
    <button className="button ghost small desk-back" onClick={onBack}>
      <Icon name="chevronL" size={14} />
      Back to desks
    </button>
  );
}
function DraftConfirmation({
  versionNumber,
  limit,
  payer,
  onRun,
  onCancel,
  busy,
}: {
  versionNumber: number;
  limit: number;
  payer: string;
  onRun: () => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!el.matches(":popover-open")) el.showPopover();
    el.querySelector<HTMLButtonElement>("button")?.focus();
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState === "closed") onCancel();
    };
    el.addEventListener("toggle", toggle);
    return () => el.removeEventListener("toggle", toggle);
  }, [onCancel]);
  return (
    <div ref={ref} popover="auto" className="desk-draft-popover" role="dialog" aria-label="Run draft version">
      <p>
        Run v{versionNumber} once now? Its brief is only for you. Nothing goes to boards, the Morning brief or
        notifications. Up to {money(limit)} from {payer}.
      </p>
      <div>
        <button className="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button className="button primary" disabled={busy} onClick={onRun}>
          {busy ? "Queuing…" : "Run draft"}
        </button>
      </div>
    </div>
  );
}
function DeskDialog({
  dialog,
  desk: initialDesk,
  template,
  scope,
  projectId,
  view: initialView,
  runId,
  itemId,
  onBack,
}: DeskDialogOptions) {
  const me = useMe().data;
  const org = useOrg().data;
  const projects = useProjects().data ?? [];
  const list = useDesks(scope, projectId);
  const desk = list.data?.find((d) => d.id === initialDesk?.id) ?? initialDesk;
  const newDesk = !initialDesk;
  const loaded = desk?.definition ?? template?.definition;
  const versions = useQuery({
    ...trpc.desks.versions.queryOptions({ deskId: desk?.id ?? "" }),
    enabled: Boolean(desk?.definition),
    refetchInterval: false,
  });
  const key = `${me?.userId}:${initialDesk?.id ?? `${scope}:${projectId}:${template?.id}`}`;
  const makeDraft = (): Draft => ({
    name: desk?.name ?? template?.name ?? "",
    definition: loaded
      ? {
          ...loaded,
          ...(newDesk
            ? {
                settings: { ...loaded.settings, timezone: tz(), perRun: 0.5 },
                coverage: {
                  ...loaded.coverage,
                  allProjects: scope === "organization",
                  projectIds: scope === "project" && projectId ? [projectId] : loaded.coverage.projectIds,
                },
              }
            : {}),
        }
      : (undefined as unknown as DeskDefinition),
    note: "",
  });
  const [draft, setDraft] = useState<Draft>(() => drafts.get(key) ?? makeDraft());
  const savedName = desk?.name;
  const baseline = useRef({ name: savedName, definition: loaded });
  const [view, setView] = useState<DeskView>(initialView ?? (newDesk ? "setup" : "briefs"));
  const [selected, setSelected] = useState<string | undefined>(runId);
  const [focusBrief, setFocusBrief] = useState(true);
  const [error, setError] = useState("");
  const [conflicted, setConflicted] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [trying, setTrying] = useState<DeskVersion | "unsaved" | null>(null);
  const [compare, setCompare] = useState(false);
  const [improving, setImproving] = useState<string | boolean>(false);
  const [runOnce, setRunOnce] = useState(true);
  const [more, setMore] = useState(false);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const create = useCreateDesk();
  const update = useUpdateDesk();
  const draftRun = useDraftDeskRun();
  const promote = usePromoteDeskVersion();
  const rollback = useRollbackDeskVersion();
  const pause = usePauseDesk();
  const resume = useResumeDesk();
  const run = useRunDesk();
  const remove = useDeleteDesk();
  const notify = useNotify();
  const busy = [create, update, draftRun, promote, rollback, pause, resume, run, remove].some((m) => m.isPending);
  const dirty =
    !newDesk &&
    Boolean(loaded && (draft.name !== desk?.name || JSON.stringify(draft.definition) !== JSON.stringify(loaded)));
  useEffect(() => {
    const previous = baseline.current;
    baseline.current = { name: savedName, definition: loaded };
    if (!savedName || !loaded) return;
    setDraft((current) =>
      current.name === previous.name && JSON.stringify(current.definition) === JSON.stringify(previous.definition)
        ? { name: savedName, definition: loaded, note: current.note }
        : current,
    );
  }, [savedName, loaded]);
  useEffect(() => {
    if (draft.definition && (dirty || newDesk)) drafts.set(key, draft);
    else drafts.delete(key);
  }, [key, draft, dirty, newDesk]);
  useEffect(() => {
    if (itemId) return;
    document
      .querySelector<HTMLButtonElement>(`[data-desk-tab="${initialView ?? (newDesk ? "setup" : "briefs")}"]`)
      ?.focus({ preventScroll: true });
  }, [initialView, newDesk, itemId]);
  useEffect(() => {
    document.querySelector(`[id="desk-panel-${view}"]`)?.scrollTo(0, 0);
  }, [view]);
  useEffect(() => {
    if (error) document.getElementById(`desk-panel-${view}`)?.scrollTo(0, 0);
  }, [error, view]);
  const nextVersion = Math.max(desk?.activeVersionNumber ?? 0, ...(versions.data ?? []).map((v) => v.number)) + 1;
  const cancelTry = useCallback(() => setTrying(null), []);
  const payer =
    scope === "organization"
      ? `${org?.name}'s account`
      : scope === "project"
        ? `${projects.find((p) => p.id === projectId)?.name}'s budget`
        : "your monthly limit";
  const failure = (err: unknown) => {
    const conflict = isCode(err, "PRECONDITION_FAILED");
    const editing = view === "setup" && dirty;
    setConflicted(conflict && editing);
    setError(
      conflict
        ? editing
          ? `Someone saved a new version while you were editing. Compare your changes with v${desk?.activeVersionNumber ?? 1}, then save them as v${nextVersion}.`
          : "This desk changed. Review its latest settings and try again."
        : err instanceof Error
          ? err.message
          : "The change wasn't saved. Try again.",
    );
    void list.refetch();
    if (desk?.definition) void versions.refetch();
  };
  const editDraft = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setCompare(false);
    setError("");
    setConflicted(false);
  };
  const validate = () => {
    const parsed = deskDefinition.safeParse(draft.definition);
    if (!draft.name.trim()) {
      setError("Give this desk a name.");
      document.querySelector<HTMLInputElement>('[name="deskName"]')?.focus();
      return null;
    }
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check this desk's setup.");
      document.querySelector<HTMLElement>('[name="instructions"]')?.focus();
      return null;
    }
    return parsed.data;
  };
  const runNow = async () => {
    if (!desk || busy) return;
    setError("");
    setConflicted(false);
    try {
      const queued = await run.mutateAsync({
        deskId: desk.id,
        expectedRevision: desk.revision,
        idempotencyKey: idempotencyKey(),
      });
      setView("briefs");
      setSelected(queued.id);
      notify(`${desk.name} is running. Its brief appears here.`);
    } catch (err) {
      failure(err);
    }
  };
  const useVersion = async (versionId: string, number?: number) => {
    if (!desk || busy) return;
    try {
      const mutation = number && number < desk.activeVersionNumber ? rollback : promote;
      await mutation.mutateAsync({
        deskId: desk.id,
        versionId,
        expectedRevision: desk.revision,
        idempotencyKey: idempotencyKey(),
      });
      drafts.delete(key);
      setView("history");
      setError("");
      setConflicted(false);
      notify("Desk version is now in use.");
      const latest = await list.refetch();
      const changed = latest.data?.find((d) => d.id === desk.id);
      if (changed?.definition) setDraft({ name: changed.name, definition: changed.definition, note: "" });
    } catch (err) {
      failure(err);
    }
  };
  const save = async () => {
    if (busy) return;
    const definition = validate();
    if (!definition) return;
    try {
      if (newDesk) {
        const created = await create.mutateAsync({
          scope,
          ...(projectId ? { projectId } : {}),
          name: draft.name.trim(),
          templateId: template!.id,
          definition,
          idempotencyKey: idempotencyKey(),
        });
        drafts.delete(key);
        let firstRunFailed = false;
        if (runOnce) {
          try {
            await run.mutateAsync({
              deskId: created.id,
              expectedRevision: created.revision,
              idempotencyKey: idempotencyKey(),
            });
          } catch {
            firstRunFailed = true;
          }
        }
        notify(
          firstRunFailed
            ? `${created.name} was added, but its first run could not start. Use Run now to retry.`
            : `${created.name} added.`,
        );
        const latest = await list.refetch();
        const full = latest.data?.find((d) => d.id === created.id);
        if (full) {
          openDeskDialog(dialog, { desk: full, onBack });
        } else onBack();
      } else if (desk) {
        await update.mutateAsync({
          deskId: desk.id,
          name: draft.name.trim(),
          definition,
          note: draft.note || undefined,
          promote: true,
          expectedRevision: desk.revision,
          idempotencyKey: idempotencyKey(),
        });
        drafts.delete(key);
        setDraft({ ...draft, definition, note: "" });
        setError("");
        notify("Desk version saved and in use.");
        const latest = await list.refetch();
        const savedDesk = latest.data?.find((item) => item.id === desk.id);
        if (savedDesk) openDeskDialog(dialog, { desk: savedDesk, view: "setup", onBack });
      }
    } catch (err) {
      failure(err);
    }
  };
  const tryDraft = async () => {
    if (!desk || !trying || busy) return;
    try {
      let revision = desk.revision;
      let versionId: string;
      if (trying === "unsaved") {
        const definition = validate();
        if (!definition) return;
        const result = await update.mutateAsync({
          deskId: desk.id,
          definition,
          note: draft.note || undefined,
          promote: false,
          expectedRevision: revision,
          idempotencyKey: idempotencyKey(),
        });
        versionId = result.version.id;
        revision = result.desk.revision;
      } else versionId = trying.id;
      const queued = await draftRun.mutateAsync({
        deskId: desk.id,
        versionId,
        expectedRevision: revision,
        idempotencyKey: idempotencyKey(),
      });
      setTrying(null);
      setFocusBrief(true);
      setView("briefs");
      setSelected(queued.id);
    } catch (err) {
      setTrying(null);
      failure(err);
    }
  };
  const controls = desk?.canManage && (
    <>
      <button
        className="button ghost danger"
        onClick={() => {
          setDeleting(true);
          setMore(false);
        }}
      >
        Delete
      </button>
      <button
        className="button"
        disabled={busy || dirty}
        onClick={() => {
          setImproving(true);
          setMore(false);
        }}
      >
        Improve this desk
      </button>
      <span className="desk-footer-spacer" />
      <button
        className="button"
        disabled={busy}
        onClick={async () => {
          try {
            await (desk.status === "paused" ? resume : pause).mutateAsync({
              deskId: desk.id,
              expectedRevision: desk.revision,
              idempotencyKey: idempotencyKey(),
            });
            setError("");
            setConflicted(false);
            notify(desk.status === "paused" ? "Desk resumed." : `Paused by ${me?.name} · now`);
          } catch (err) {
            failure(err);
          }
        }}
      >
        {desk.status === "paused" ? "Resume" : "Pause"}
      </button>
      <button
        className="button"
        disabled={busy || desk.status === "paused"}
        title={desk.status === "paused" ? "Resume this desk before running it." : undefined}
        onClick={() => void runNow()}
      >
        Run now
      </button>
    </>
  );
  const currentVersion = versions.data?.find((version) => version.id === desk?.activeVersionId);
  const displayedError = conflicted
    ? `${currentVersion?.authorName ?? "Someone"} saved v${desk?.activeVersionNumber ?? 1} while you were editing. Compare your changes with v${desk?.activeVersionNumber ?? 1}, then save them as v${nextVersion}.`
    : error;
  if (initialDesk && list.isSuccess && !list.data.some((item) => item.id === initialDesk.id))
    return (
      <div className="desk-dialog-scroll">
        <p>This desk is no longer available.</p>
      </div>
    );
  if (improving && desk?.canManage)
    return (
      <DeskImprovements
        desk={desk}
        initialId={typeof improving === "string" ? improving : undefined}
        nextVersion={nextVersion}
        onBack={() => {
          setImproving(false);
          requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-desk-tab="${view}"]`)?.focus());
        }}
        onApproved={() => {
          setImproving(false);
          setView("history");
          notify("Desk improvement approved as a new version.");
          requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-desk-tab="history"]')?.focus());
        }}
      />
    );
  return (
    <div
      className="desk-dialog-inner"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !trying) {
          event.preventDefault();
          event.stopPropagation();
          if (more) {
            setMore(false);
            requestAnimationFrame(() => moreTrigger.current?.focus());
            return;
          }
          onBack();
        }
        if (
          (event.metaKey || event.ctrlKey) &&
          event.key === "Enter" &&
          view === "setup" &&
          (desk?.canManage || newDesk)
        ) {
          event.preventDefault();
          void save();
        }
      }}
    >
      <div className="desk-dialog-context">
        <div className="desk-header-facts">
          <span>
            {scope === "personal" ? (
              <>
                <Icon name="lock" size={12} />
                Only you
              </>
            ) : (
              `${scope === "project" ? projects.find((p) => p.id === projectId)?.name : org?.name} · ${scope} desk`
            )}
          </span>
          {desk && (
            <>
              <DeskState desk={desk} />
              <span>v{desk.activeVersionNumber} in use</span>
              {desk.stats && (
                <span>
                  {money(desk.stats.monthlySpentUsd)} of {money(desk.stats.monthlyCap)} this month
                </span>
              )}
            </>
          )}
        </div>
        {desk && <NotifyMenu deskId={desk.id} defaults={desk.about.delivery.severities} />}
      </div>
      <div
        className="desk-tabs"
        role="tablist"
        aria-label="Desk views"
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
          const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? tabs.length - 1
                : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
          event.preventDefault();
          tabs[next]?.click();
          tabs[next]?.focus();
        }}
      >
        {(["briefs", "setup", "history"] as const)
          .filter((v) => (newDesk ? v === "setup" : v !== "history" || desk?.definition))
          .map((v) => (
            <button
              type="button"
              key={v}
              id={`desk-tab-${v}`}
              role="tab"
              data-desk-tab={v}
              data-autofocus={view === v ? "" : undefined}
              aria-selected={view === v}
              aria-controls={`desk-panel-${v}`}
              tabIndex={view === v ? 0 : -1}
              onClick={() => {
                setFocusBrief(false);
                setView(v);
                setCompare(false);
              }}
            >
              {v === "setup" && !desk?.definition && !newDesk
                ? "About this desk"
                : v.charAt(0).toUpperCase() + v.slice(1)}
            </button>
          ))}
      </div>
      <div
        className="desk-dialog-scroll"
        role="tabpanel"
        id={`desk-panel-${view}`}
        aria-labelledby={`desk-tab-${view}`}
      >
        {desk && !desk.canManage && (
          <p className="notice">
            {desk.scope === "project"
              ? `Admins manage ${projects.find((p) => p.id === projectId)?.name}'s desks. You can read their briefs and choose what notifies you.`
              : `Owners and Admins manage ${org?.name}'s desks. You see items about your projects and external products.`}
          </p>
        )}
        {displayedError && (
          <div className="notice warn" role="alert">
            <p>{displayedError}</p>
            {dirty && (
              <button className="button small" onClick={() => setCompare(true)}>
                Compare
              </button>
            )}
          </div>
        )}
        {view === "setup" ? (
          !loaded && desk ? (
            <DeskAbout desk={desk} />
          ) : compare && loaded ? (
            <DeskComparison
              before={loaded}
              after={draft.definition}
              beforeLabel={`v${desk?.activeVersionNumber ?? 1}`}
              afterLabel="your changes"
              onBack={() => setCompare(false)}
            />
          ) : (
            draft.definition && (
              <>
                <DeskSetup
                  name={draft.name}
                  definition={draft.definition}
                  scope={scope}
                  projectId={projectId}
                  desk={desk}
                  nextVersion={nextVersion}
                  onName={(name) => editDraft({ name })}
                  onChange={(definition) => editDraft({ definition })}
                />
                {dirty && (
                  <StField label="What changed? (shown in history)">
                    <input value={draft.note} maxLength={1000} onChange={(e) => editDraft({ note: e.target.value })} />
                  </StField>
                )}
              </>
            )
          )
        ) : desk && view === "history" ? (
          <DeskHistory
            desk={desk}
            busy={busy}
            onProposal={(id) => setImproving(id)}
            onTry={(version) => setTrying(version)}
            onUse={(version) => void useVersion(version.id, version.number)}
          />
        ) : (
          desk && (
            <DeskBriefs
              desk={desk}
              selectedId={selected}
              focusHeading={focusBrief}
              itemId={itemId}
              onSelect={(id) => {
                setFocusBrief(true);
                setSelected(id);
              }}
              onRun={() => void runNow()}
              onUse={(id) => void useVersion(id)}
              onEdit={(id) => {
                void import("../../lib/api.ts").then(async ({ queryClient }) => {
                  const history = await queryClient.fetchQuery(trpc.desks.versions.queryOptions({ deskId: desk.id }));
                  const version = history.find((v) => v.id === id);
                  if (version) {
                    setDraft({ name: desk.name, definition: version.definition, note: "" });
                    setView("setup");
                  }
                });
              }}
              onKeep={() => {
                setSelected(undefined);
                setView("briefs");
              }}
              onReturn={() => openDeskDialog(dialog, { desk, view: "briefs", runId: selected, itemId, onBack })}
            />
          )
        )}
      </div>
      <div className="dialog-foot desk-footer">
        {deleting && desk ? (
          <div className="desk-delete-confirm">
            <p>Delete {desk.name}? Its briefs and memory go too. Suggestions and tasks it made stay.</p>
            <button className="button" ref={(el) => el?.focus()} disabled={busy} onClick={() => setDeleting(false)}>
              Keep desk
            </button>
            <button
              className="button danger"
              disabled={busy}
              onClick={() =>
                remove.mutate(
                  { deskId: desk.id, expectedRevision: desk.revision, idempotencyKey: idempotencyKey() },
                  {
                    onSuccess: () => {
                      drafts.delete(key);
                      onBack();
                    },
                    onError: failure,
                  },
                )
              }
            >
              Delete desk
            </button>
          </div>
        ) : newDesk ? (
          <>
            <label className="desk-checkbox">
              <input type="checkbox" checked={runOnce} onChange={(e) => setRunOnce(e.target.checked)} />
              Run once now <span className="meta">up to {money(draft.definition?.settings.perRun ?? 0.5)}</span>
            </label>
            <span className="desk-footer-spacer" />
            <button className="button" disabled={busy} onClick={onBack}>
              Cancel
            </button>
            <button className="button primary" disabled={busy} onClick={() => void save()}>
              {busy ? "Adding…" : "Add desk"}
            </button>
          </>
        ) : view === "setup" && dirty && desk?.canManage ? (
          <>
            <span className="meta desk-unsaved">
              Unsaved · becomes v{nextVersion} ·{" "}
              <button className="link-button" onClick={() => setCompare(true)}>
                Compare with v{desk.activeVersionNumber}
              </button>
            </span>
            <button
              className="button ghost"
              disabled={busy}
              onClick={() => {
                setDraft({ name: desk.name, definition: loaded!, note: "" });
                drafts.delete(key);
                setError("");
                setConflicted(false);
              }}
            >
              Discard changes
            </button>
            <button className="button" disabled={busy} onClick={() => setTrying("unsaved")}>
              Try this version
            </button>
            <button className="button primary" disabled={busy} onClick={() => void save()}>
              {busy ? "Saving…" : `Save and use v${nextVersion}`}
            </button>
          </>
        ) : (
          <>
            {view !== "history" && (
              <>
                <div className="desk-desktop-controls">{controls}</div>
                {desk?.canManage && (
                  <div className="desk-mobile-controls">
                    <button ref={moreTrigger} className="button" aria-expanded={more} onClick={() => setMore(!more)}>
                      More
                      <Icon name="chevronD" size={12} />
                    </button>
                    {more && <div className="desk-mobile-menu">{controls}</div>}
                  </div>
                )}
              </>
            )}
            {view === "history" && <span className="desk-footer-spacer" />}
            <button className="button" onClick={onBack}>
              Done
            </button>
          </>
        )}
      </div>
      {trying && (
        <DraftConfirmation
          versionNumber={trying === "unsaved" ? nextVersion : trying.number}
          limit={trying === "unsaved" ? draft.definition.settings.perRun : trying.definition.settings.perRun}
          payer={payer}
          onCancel={cancelTry}
          onRun={() => void tryDraft()}
          busy={busy}
        />
      )}
    </div>
  );
}
