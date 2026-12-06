import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { trpc } from "../../lib/api.ts";
import type { DeskBriefItem } from "@veltic/shared";
import { money, plural } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useProjects } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { useOpenTask } from "../board/open.tsx";
import { useOpenSuggestion, ProductShot } from "../product/suggestion.tsx";
import { idempotencyKey, useDeskBrief, useDeskRuns, usePublishDeskBriefItem, type Desk } from "./data.ts";
import { dateTime, severity } from "./presentation.ts";
import { SecurityTitle, SecurityDetails } from "./security.tsx";
type DeskRun = NonNullable<ReturnType<typeof useDeskRuns>["data"]>[number];
function BriefItem({
  item,
  desk,
  run,
  highlighted,
  focusItem,
  onReturn,
}: {
  item: DeskBriefItem;
  desk: Desk;
  run: DeskRun;
  highlighted: boolean;
  focusItem: boolean;
  onReturn: () => void;
}) {
  const target = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!highlighted || !focusItem) return;
    const frame = requestAnimationFrame(() => {
      target.current?.focus({ preventScroll: true });
      target.current?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [highlighted, focusItem]);
  const publish = usePublishDeskBriefItem();
  const projects = useProjects().data ?? [];
  const openTask = useOpenTask();
  const task = useQuery({
    ...trpc.board.getTask.queryOptions({ taskId: item.taskId ?? "" }),
    enabled: Boolean(item.taskId),
    refetchInterval: false,
  });
  const openSuggestion = useOpenSuggestion(item.product.projectId ?? "");
  const notify = useNotify();
  const [error, setError] = useState("");
  const canAct =
    desk.canAct &&
    ["admin", "member"].includes(projects.find((p) => p.id === item.product.projectId)?.currentRole ?? "");
  const route = (to: "tasks" | "suggestions") =>
    publish.mutate(
      {
        deskId: desk.id,
        runId: run.id,
        itemId: item.id,
        to,
        expectedRevision: desk.revision,
        idempotencyKey: idempotencyKey(),
      },
      {
        onSuccess: () => notify(to === "tasks" ? "Finding added to the board." : "Finding sent to Suggested."),
        onError: (err) => setError(err.message || "The finding wasn't added. Try again."),
      },
    );
  return (
    <article
      ref={target}
      className={`desk-brief-item${highlighted ? " is-linked" : ""}`}
      data-brief-item-id={item.id}
      aria-labelledby={`desk-finding-${item.id}`}
      tabIndex={-1}
    >
      <div className="desk-item-title">
        <span className={`desk-severity ${item.finding.severity}`}>{severity[item.finding.severity]}</span>
        <h4 id={`desk-finding-${item.id}`}>
          <SecurityTitle finding={item.finding} />
        </h4>
        <span className={`desk-item-state ${item.change}`}>
          <span className="dot" />
          {item.change === "new" ? "New" : item.change === "updated" ? "Updated" : "Seen before"}
          {item.change === "updated" && item.changeReason && ` · ${item.changeReason}`}
        </span>
      </div>
      <p>{item.finding.problem}</p>
      <SecurityDetails finding={item.finding} />
      <div className="desk-item-destination">
        {run.draft ? (
          <span className="meta">
            Would go to{" "}
            {item.wouldDestination === "tasks"
              ? "the board"
              : item.wouldDestination === "suggestions"
                ? "Suggested"
                : "Brief only"}
          </span>
        ) : item.taskId ? (
          <button className="link-button mono" onClick={() => void openTask(item.taskId!, { onClose: onReturn })}>
            {task.data?.task.key ?? "Open task"}
            <Icon name="arrowR" size={12} />
          </button>
        ) : item.suggestionId ? (
          <button
            className="link-button"
            onClick={() => void openSuggestion(item.suggestionId!, { onClose: onReturn })}
          >
            Suggested · {item.product.name}
            <Icon name="arrowR" size={12} />
          </button>
        ) : (
          <>
            <span className="meta">Brief only</span>
            {canAct && !desk.definition?.tools.includes("private_activity") && (
              <>
                <button className="button small" disabled={publish.isPending} onClick={() => route("tasks")}>
                  Add to board
                </button>
                <button
                  className="button small ghost"
                  disabled={publish.isPending}
                  onClick={() => route("suggestions")}
                >
                  Suggest it
                </button>
              </>
            )}
          </>
        )}
      </div>
      {error && (
        <p className="notice warn" role="alert">
          {error}
        </p>
      )}
      <details className="rv-disclosure desk-evidence">
        <summary>Evidence · {item.finding.evidence.length}</summary>
        {item.finding.evidence.map((e, i) => (
          <div className="product-evidence-item" key={i}>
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
                <Icon name="link" size={13} />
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
            ) : e.kind === "screenshot" && e.shotId ? (
              <ProductShot shotId={e.shotId} caption={e.note} />
            ) : (
              <p className={e.kind === "metric" ? "product-metric" : undefined}>{e.note}</p>
            )}
          </div>
        ))}
      </details>
    </article>
  );
}
export function DeskBriefView({
  desk,
  run,
  focusHeading,
  onBack,
  onRun,
  onUse,
  onEdit,
  onKeep,
  onReturn,
  itemId,
}: {
  itemId?: string | undefined;
  focusHeading: boolean;
  desk: Desk;
  run: DeskRun;
  onBack: () => void;
  onRun: () => void;
  onUse: (versionId: string) => void;
  onEdit: (versionId: string) => void;
  onKeep: () => void;
  onReturn: () => void;
}) {
  const brief = useDeskBrief(desk.id, run.id);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusHeading && brief.data?.runId === run.id && !brief.data.items.some((item) => item.id === itemId))
      heading.current?.focus({ preventScroll: true });
  }, [brief.data, run.id, itemId, focusHeading]);
  const projects = useProjects().data ?? [];
  if (brief.isPending)
    return (
      <p className="meta" role="status">
        Loading brief…
      </p>
    );
  if (brief.isError)
    return (
      <div role="alert">
        <p>
          {["queued", "running"].includes(run.status)
            ? "This desk is running. Its brief appears here."
            : "This brief could not load."}
        </p>
        <button className="button small" onClick={() => void brief.refetch()}>
          Try again
        </button>
      </div>
    );
  const b = brief.data;
  const groups = new Map<string, DeskBriefItem[]>();
  for (const item of b.items) {
    const key = item.product.projectId ?? item.product.url ?? item.product.name;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const capturedSources = run.inputs.flatMap((input) => {
    const data = input.data as {
      url?: string;
      fetchedAt?: string;
      time?: string;
      sources?: Array<{ url: string; fetchedAt?: string }>;
    } | null;
    return (
      data?.sources ??
      (data?.url
        ? [{ url: data.url, fetchedAt: data.fetchedAt ?? data.time }]
        : input.key.startsWith("http")
          ? [{ url: input.key }]
          : [])
    );
  });
  const sources = b.sources?.length ? b.sources : capturedSources;
  const elapsed = run.completedAt
    ? Math.max(0, Math.floor((new Date(run.completedAt).getTime() - new Date(run.createdAt).getTime()) / 60000))
    : null;
  return (
    <div className="desk-brief-detail">
      <button className="link-button desk-brief-back" onClick={onBack}>
        <Icon name="arrowL" size={12} />
        Back to briefs
      </button>
      {b.draft && (
        <div className="desk-draft-band">
          <p>Draft run of v{b.versionNumber} · Only you can see this. Nothing was delivered.</p>
          {desk.canManage && b.versionId && (
            <div>
              <button className="button primary small" onClick={() => onUse(b.versionId!)}>
                Use v{b.versionNumber}
              </button>
              <button className="button small ghost" onClick={() => onEdit(b.versionId!)}>
                Edit v{b.versionNumber}
              </button>
              <button className="button small ghost" onClick={onKeep}>
                Keep v{desk.activeVersionNumber}
              </button>
            </div>
          )}
        </div>
      )}
      <div className="desk-brief-heading">
        <h3 tabIndex={-1} ref={heading} data-testid="desk-brief-heading" data-brief-heading>
          {dateTime(b.createdAt)}
        </h3>
        {desk.stats && <span className="mono meta">{money(b.costUsd)}</span>}
      </div>
      <p className="meta desk-brief-subline">
        {run.reason} · v{b.versionNumber}
      </p>
      {desk.scope === "organization" && !desk.canManage && (
        <p className="notice">You see items about your projects and external products.</p>
      )}
      <p className="desk-headline">{b.headline}</p>
      {["failed", "missed", "uncertain", "stopped"].includes(run.status) && (
        <div className="notice warn">
          <p>
            {run.summary}
            {desk.stats && ` ${money(b.costUsd)} spent.`}
            {desk.nextRunAt && ` Next run ${dateTime(desk.nextRunAt)}.`}
          </p>
          {desk.canManage && (
            <button className="button small" onClick={onRun}>
              Run now
            </button>
          )}
        </div>
      )}
      {[...groups].map(([key, items]) => {
        const product = items[0]!.product;
        const project = projects.find((p) => p.id === product.projectId);
        return (
          <section className="desk-product-group" key={key}>
            <h3>
              {product.projectId ? (
                <span className="desk-product-glyph">{project?.icon || project?.mark || product.name.slice(0, 1)}</span>
              ) : (
                <Icon name="globe" size={15} />
              )}
              {product.name}
              {!product.projectId && <span className="product-tag">External</span>}
              <span className="meta">{items.length}</span>
            </h3>
            {items.map((item) => (
              <BriefItem
                key={item.id}
                item={item}
                desk={desk}
                run={run}
                highlighted={item.id === itemId}
                focusItem={focusHeading}
                onReturn={onReturn}
              />
            ))}
          </section>
        );
      })}
      {b.omitted > 0 && (
        <div className="meta">
          <p>{b.omitted} more, summarized</p>
          <p>
            {b.checked
              .map((entry) =>
                entry.summary.includes("Additional findings:")
                  ? entry.summary.slice(entry.summary.indexOf("Additional findings:"))
                  : "",
              )
              .filter(Boolean)
              .join(" ")}
          </p>
        </div>
      )}
      {b.checked.length > 0 && (
        <section className="desk-checked">
          <h4>What it checked</h4>
          {b.checked.map((c, i) => (
            <p className="meta" key={i}>
              {c.product}: {c.summary}
            </p>
          ))}
        </section>
      )}
      <div className="desk-brief-facts meta">
        {desk.stats && (
          <>
            Cost {money(b.costUsd)} · {b.modelCostUsd != null && <>model {money(b.modelCostUsd)} · </>}
            {b.searchCostUsd != null && <>search {money(b.searchCostUsd)} · </>}
          </>
        )}
        {elapsed !== null && `${elapsed < 1 ? "<1" : elapsed} min · `}v{b.versionNumber} ·{" "}
        {plural(b.sourcesCount, "source")}
      </div>
      <details className="rv-disclosure">
        <summary>Sources · {b.sourcesCount}</summary>
        {sources.length
          ? sources.map((source, i) => (
              <p className="desk-source meta" key={i}>
                <a href={source.url} target="_blank" rel="noreferrer">
                  {source.url}
                </a>
                {source.fetchedAt && <time>{dateTime(source.fetchedAt)}</time>}
              </p>
            ))
          : run.inputs.map((input, i) => (
              <p className="meta" key={i}>
                {input.product && `${input.product} · `}
                {input.kind} · {input.key}
              </p>
            ))}
      </details>
    </div>
  );
}
export function DeskBriefs({
  desk,
  selectedId,
  focusHeading,
  itemId,
  onSelect,
  onRun,
  onUse,
  onEdit,
  onKeep,
  onReturn,
}: {
  desk: Desk;
  focusHeading: boolean;
  selectedId?: string | undefined;
  itemId?: string | undefined;
  onSelect: (id: string | undefined) => void;
  onRun: () => void;
  onUse: (id: string) => void;
  onEdit: (id: string) => void;
  onKeep: () => void;
  onReturn: () => void;
}) {
  const runs = useDeskRuns(desk.id);
  if (runs.isPending)
    return (
      <p className="meta" role="status">
        Loading briefs…
      </p>
    );
  if (runs.isError)
    return (
      <div role="alert">
        <p>Briefs could not load.</p>
        <button className="button small" onClick={() => void runs.refetch()}>
          Try again
        </button>
      </div>
    );
  if (!runs.data.length)
    return (
      <div className="desk-empty">
        <Icon name="book" size={24} />
        <h3>No briefs yet.</h3>
        {desk.nextRunAt && <p>The first run is {dateTime(desk.nextRunAt)}.</p>}
        {desk.canManage && (
          <button className="button" onClick={onRun}>
            Run now
          </button>
        )}
      </div>
    );
  const selected = runs.data.find((r) => r.id === selectedId);
  const card = desk.stats;
  return (
    <div className={`desk-briefs ${selected ? "has-selection" : ""}`}>
      {card && (
        <div className="desk-scorecard meta">
          Last 30 days · {plural(card.runs, "run")} · {plural(card.findings, "finding")} · {card.used} used ·{" "}
          {card.shipped} shipped
          {card.costPerUsed !== null && ` · ${money(card.costPerUsed)} per used finding`}
        </div>
      )}
      {desk.status === "throttled" && (
        <p className="notice warn">Few findings were used, so it runs every {plural(desk.cadenceMultiplier, "day")}.</p>
      )}
      <div className="desk-briefs-columns">
        <ul className="desk-run-list" aria-label="Briefs">
          {runs.data.map((run) => (
            <li key={run.id}>
              <button
                className={`desk-run-row ${selected?.id === run.id ? "selected" : ""}`}
                aria-current={selected?.id === run.id ? "true" : undefined}
                onClick={() => onSelect(run.id)}
              >
                <span className="desk-run-heading">
                  <strong>{dateTime(run.createdAt)}</strong>
                  <span
                    className={`product-tag ${run.draft ? "desk-draft" : run.status === "failed" ? "desk-warning" : ""}`}
                  >
                    {run.draft ? (
                      "Draft"
                    ) : ["queued", "running"].includes(run.status) ? (
                      <span className="shimmer">Running</span>
                    ) : run.status !== "succeeded" ? (
                      run.status
                    ) : (
                      ""
                    )}
                  </span>
                </span>
                <span className="desk-run-summary">
                  {run.summary.split(/(?<=[.!?])\s/)[0] || "Brief is being prepared"}
                </span>
                <span className="desk-run-meta meta">
                  {run.reason} · v{run.versionNumber}
                  {desk.stats && <span className="mono">{money(run.costUsd)}</span>}
                </span>
                {run.status === "succeeded" && (
                  <span className="meta">
                    {run.newCount || run.updatedCount
                      ? `${run.newCount} new${run.updatedCount ? ` · ${run.updatedCount} updated` : ""}`
                      : "Nothing new"}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
        {selected ? (
          <DeskBriefView
            key={selected.id}
            desk={desk}
            run={selected}
            focusHeading={focusHeading}
            itemId={itemId}
            onBack={() => onSelect(undefined)}
            onRun={onRun}
            onUse={onUse}
            onEdit={onEdit}
            onKeep={onKeep}
            onReturn={onReturn}
          />
        ) : (
          <p className="desk-select-brief meta">Choose a brief to read its findings.</p>
        )}
      </div>
    </div>
  );
}
