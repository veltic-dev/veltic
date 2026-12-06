import { useQuery } from "@tanstack/react-query";
import { useCallback, useId, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { ContractOutput, contracts } from "@veltic/shared";
import { queryClient, trpc, isCode } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { plural } from "../../lib/format.ts";
import { usePrefs } from "../../lib/prefs.ts";
import { useProjects } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { Glyph } from "../../lib/ui.tsx";
import { moveFocus, usePopover } from "../../shell/popover.ts";
import { useOpenSettings } from "../settings/open.tsx";
import { useStartAgent } from "../agents/open.tsx";
import { useOpenTask } from "../board/open.tsx";
import { useAcceptSuggestion } from "../product/data.ts";
import { ageLabel, SeverityTag } from "../product/presentation.tsx";
import { useOpenSuggestion } from "../product/suggestion.tsx";
import { useDeskDeliveryPreferences } from "./delivery-data.ts";
import { deskBriefHref } from "./brief-links.ts";
import {
  idempotencyKey,
  useMorningBrief,
  useReadMorningBrief,
  usePublishDeskBriefItem,
  useVisibleDesks,
  type Desk,
} from "./data.ts";
import "./morning.css";
import { BriefLead } from "./lead.tsx";
import { useOpenDesk } from "./open.tsx";

type Morning = ContractOutput<typeof contracts.morningBrief>;
type Group = Morning["groups"][number];
type Item = Group["items"][number];
type MoreAction = "prototype" | "suggestions" | "snooze" | "reject";
export function orderedBriefGroups(groups: Group[], pins: string[]) {
  const attention = (group: Group) => group.items.some((item) => ["p0", "p1"].includes(item.finding.severity));
  return [...groups].sort(
    (a, b) =>
      Number(Boolean(b.projectId)) - Number(Boolean(a.projectId)) ||
      Number(attention(b)) - Number(attention(a)) ||
      Number(pins.includes(b.projectId ?? "")) - Number(pins.includes(a.projectId ?? "")) ||
      b.items.length - a.items.length ||
      a.product.localeCompare(b.product),
  );
}
function MoreMenu({
  title,
  actions,
  onChoose,
  disabled,
}: {
  title: string;
  actions: Array<{ step: MoreAction; label: string }>;
  onChoose: (step: MoreAction) => void;
  disabled: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const onClosed = useCallback(() => setTrigger(null), []);
  usePopover(ref, trigger, {
    onClosed,
    focus: '[role="menuitem"]',
    place: (menu, target) => {
      const bounds = target.getBoundingClientRect();
      menu.style.left = `${Math.max(8, Math.min(bounds.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`;
      menu.style.top = `${Math.min(bounds.bottom + 4, innerHeight - menu.offsetHeight - 8)}px`;
    },
  });
  return (
    <>
      <button
        type="button"
        className="icon-button"
        disabled={disabled}
        aria-label={`More actions for ${title}`}
        aria-haspopup="menu"
        aria-controls={id}
        aria-expanded={Boolean(trigger)}
        onClick={(e) => setTrigger(trigger ? null : e.currentTarget)}
      >
        <Icon name="more" size={15} />
      </button>
      <div
        id={id}
        ref={ref}
        popover="auto"
        className="account-popover"
        role="menu"
        aria-label={`Actions for ${title}`}
        onKeyDown={(e) => {
          if (moveFocus(e, '[role="menuitem"]')) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            ref.current?.hidePopover();
            trigger?.focus();
          }
          if (e.key === "Tab") ref.current?.hidePopover();
        }}
      >
        {actions.map(({ step, label }) => (
          <button
            type="button"
            role="menuitem"
            key={step}
            onClick={() => {
              ref.current?.hidePopover();
              onChoose(step);
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </>
  );
}
function BriefRow({ item, desk, createdAt }: { item: Item; desk: Desk | undefined; createdAt?: string }) {
  const navigate = useNavigate();
  const project = useProjects().data?.find((candidate) => candidate.id === item.product.projectId);
  const suggestions = useQuery({
    ...trpc.product.suggestions.queryOptions({ projectId: item.product.projectId ?? "" }),
    enabled: Boolean(item.product.projectId && item.suggestionId),
  });
  const tasks = useQuery({
    ...trpc.board.listTasks.queryOptions({ projectId: item.product.projectId ?? "" }),
    enabled: Boolean(item.product.projectId && (item.taskId || item.suggestionId)),
  });
  const row = suggestions.data?.find((suggestion) => suggestion.id === item.suggestionId);
  const taskId = row?.taskId ?? item.taskId;
  const task = tasks.data?.find((candidate) => candidate.id === taskId);
  const openSuggestion = useOpenSuggestion(item.product.projectId ?? "");
  const openTask = useOpenTask();
  const accept = useAcceptSuggestion();
  const route = usePublishDeskBriefItem();
  const start = useStartAgent();
  const notify = useNotify();
  const [handled, setHandled] = useState(false);
  const [failure, setFailure] = useState("");
  const canAct = Boolean(
    desk?.canAct &&
    !desk.definition?.tools.includes("private_activity") &&
    ["admin", "member"].includes(project?.currentRole ?? ""),
  );
  const busy = accept.isPending || route.isPending;
  const href = desk
    ? deskBriefHref(desk, item.runId, item.id)
    : `/settings/personal/desks?desk=${item.deskId}&view=briefs&run=${item.runId}&item=${item.id}`;
  const open = (step: "open" | "snooze" | "reject" = "open") => {
    if (taskId && step === "open") void openTask(taskId);
    else if (item.suggestionId && item.product.projectId) void openSuggestion(item.suggestionId, { step });
    else void navigate({ to: href });
  };
  const act = async (action: "accept" | "prototype" | "tasks" | "suggestions") => {
    if (busy) return;
    setFailure("");
    try {
      let nextTaskId = taskId;
      if (item.suggestionId && row) {
        const next =
          row.status === "accepted"
            ? row
            : await accept.mutateAsync({
                suggestionId: row.id,
                expectedRevision: row.revision,
                idempotencyKey: idempotencyKey(),
              });
        nextTaskId = next.taskId ?? undefined;
      } else if (!nextTaskId && desk) {
        const routed = await route.mutateAsync({
          deskId: desk.id,
          runId: item.runId,
          itemId: item.id,
          to: action === "suggestions" ? "suggestions" : "tasks",
          expectedRevision: desk.revision,
          idempotencyKey: idempotencyKey(),
        });
        nextTaskId = routed.item.taskId;
      }
      setHandled(true);
      if (action === "prototype" && nextTaskId && item.product.projectId)
        start({
          projectId: item.product.projectId,
          taskId: nextTaskId,
          name: item.finding.title.slice(0, 70),
          prompt: `${item.finding.problem}\n\nSuggested change: ${item.finding.proposedChange}`.slice(0, 5000),
          ...(row
            ? {
                productSuggestion: {
                  id: row.id,
                  revision: (
                    queryClient
                      .getQueryData(trpc.product.suggestions.queryKey({ projectId: item.product.projectId }))
                      ?.find((s) => s.id === row.id) ?? row
                  ).revision,
                },
              }
            : {}),
        });
    } catch (error) {
      setFailure(
        isCode(error, "PRECONDITION_FAILED")
          ? "This finding changed. Try again with the latest version."
          : "The finding was not updated. Try again.",
      );
      notify("The finding was not updated.", { tone: "warn" });
      void queryClient.invalidateQueries({ queryKey: trpc.desks.pathKey() });
    }
  };
  const accepted = row?.status === "accepted" || handled;
  const canAccept = canAct && !taskId && row?.status === "new";
  const canPublish = canAct && !taskId && !item.suggestionId && item.destination === "brief";
  const moreActions: Array<{ step: MoreAction; label: string }> = [];
  if (canAct && (taskId || canAccept || canPublish)) moreActions.push({ step: "prototype", label: "Prototype it" });
  if (canPublish) moreActions.push({ step: "suggestions", label: "Suggest it" });
  if (canAccept) moreActions.push({ step: "snooze", label: "Snooze" }, { step: "reject", label: "Reject…" });
  return (
    <article className={`morning-row${accepted ? " is-handled" : ""}`} aria-label={item.finding.title}>
      <span className="morning-unread">
        <span className="sr-only">New</span>
      </span>
      <div className="morning-item-body">
        <div className="morning-title">
          <SeverityTag severity={item.finding.severity} />
          {!["p0", "p1"].includes(item.finding.severity) && (
            <span className="meta">{item.finding.severity === "p2" ? "Medium" : "Low"}</span>
          )}
          <button type="button" className="link-button" onClick={() => open()}>
            {item.finding.title}
          </button>
        </div>
      </div>
      <div className="morning-actions">
        {taskId ? (
          <button className="button small" onClick={() => open()}>
            Open task
          </button>
        ) : canAccept ? (
          <button className="button small" disabled={busy} onClick={() => void act("accept")}>
            {accept.isPending ? "Accepting…" : "Accept"}
          </button>
        ) : canPublish ? (
          <button className="button small" disabled={busy} onClick={() => void act("tasks")}>
            {route.isPending ? "Adding…" : "Add to board"}
          </button>
        ) : (
          <button className="button small" onClick={() => open()}>
            Open
          </button>
        )}
        {(canAccept || canPublish) && (
          <button className="button small ghost" onClick={() => open()}>
            Open
          </button>
        )}
        {moreActions.length > 0 && (
          <MoreMenu
            title={item.finding.title}
            actions={moreActions}
            disabled={busy}
            onChoose={(step) => {
              if (step === "snooze" || step === "reject") open(step);
              else void act(step);
            }}
          />
        )}
      </div>
      <p className="morning-meta">
        <a href={href}>{item.deskName.replace(/ desk$/i, "")}</a> ·{" "}
        {accepted && taskId
          ? `Accepted · ${task?.key ?? "Task"}`
          : (task?.key ?? (item.suggestionId ? "Suggested" : "Brief only"))}
        {createdAt && ` · ${ageLabel(createdAt)}`}
      </p>
      {failure && (
        <p className="notification-warning morning-failure" role="alert">
          {failure}
        </p>
      )}
    </article>
  );
}
function ProductGroup({ group, desks, briefs }: { group: Group; desks: Desk[]; briefs: Morning["briefs"] }) {
  const project = useProjects().data?.find((candidate) => candidate.id === group.projectId);
  const [expanded, setExpanded] = useState(false);
  const heading = useId();
  return (
    <section className="morning-product" aria-labelledby={heading}>
      <h3 id={heading}>
        {project ? <Glyph project={project} size="small" /> : <Icon name="globe" size={16} />} {group.product}
        <span className="meta">
          {group.items.length}
          {!group.projectId && " · External"}
        </span>
      </h3>
      <div className="needs-list">
        {group.items.slice(0, expanded ? undefined : 3).map((item) => (
          <BriefRow
            key={item.id}
            item={item}
            desk={desks.find((desk) => desk.id === item.deskId)}
            createdAt={briefs.find((brief) => brief.runId === item.runId)?.createdAt}
          />
        ))}
        {group.items.length > 3 && (
          <button
            type="button"
            className="button ghost small morning-expand"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show fewer" : `${group.items.length - 3} more in ${group.product}`}
            <Icon name="chevronD" size={12} />
          </button>
        )}
      </div>
    </section>
  );
}
export function MorningBrief() {
  const morning = useMorningBrief();
  const desks = useVisibleDesks();
  const read = useReadMorningBrief();
  const prefs = usePrefs();
  const delivery = useDeskDeliveryPreferences();
  const openSettings = useOpenSettings();
  const openDesk = useOpenDesk();
  const [allProducts, setAllProducts] = useState(false);
  const [failure, setFailure] = useState("");
  const heading = useId();
  if (!desks.isPending && !desks.isError && !desks.data.length) return null;
  const data = morning.data;
  const groups = orderedBriefGroups(
    (data?.groups ?? [])
      .map((group) => ({ ...group, items: group.items.filter((item) => item.finding.severity !== "p0") }))
      .filter((group) => group.items.length),
    prefs.today ?? [],
  );
  const urgent =
    data?.urgent.filter((item) => {
      const override = delivery.data?.deskOverrides?.[item.deskId] ?? "default";
      return (
        override !== "nothing" &&
        (override !== "default" ||
          desks.data.find((desk) => desk.id === item.deskId)?.notifySeverities?.includes("p0") !== false)
      );
    }).length ?? 0;
  const count = groups.reduce((sum, group) => sum + group.items.length, 0);
  const digest = data?.briefs.find((brief) => /digest/i.test(brief.deskName));
  const checked = data?.briefs.flatMap((brief) => brief.checked) ?? [];
  const caughtUp = !data?.briefs.length && Boolean(data?.revision);
  const deskLink = (
    <button className="link-button" onClick={() => openSettings({ scope: "personal", section: "desks" })}>
      Desks <Icon name="arrowR" size={12} />
    </button>
  );
  return (
    <section className="morning-brief" aria-labelledby={heading}>
      <div className="section-heading morning-heading">
        <div>
          <h2 id={heading}>Morning brief</h2>
          {data && !caughtUp && (
            <span className="meta">
              {data.briefs.length
                ? `Since ${new Date(data.readThrough ?? Math.min(...data.briefs.map((brief) => Date.parse(brief.createdAt)))).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`
                : "Next up"}{" "}
              · {plural(desks.data.length, "desk")}
            </span>
          )}
        </div>
        <div className="actions">
          {data && data.briefs.length > 0 && (
            <button
              className="button small ghost"
              disabled={read.isPending}
              onClick={async () => {
                setFailure("");
                try {
                  await read.mutateAsync({
                    through: data.through,
                    expectedRevision: data.revision,
                    idempotencyKey: idempotencyKey(),
                  });
                } catch {
                  setFailure("Read state was not saved. Try again.");
                  void morning.refetch();
                }
              }}
            >
              {read.isPending ? "Marking…" : "Mark all read"}
            </button>
          )}
          {deskLink}
        </div>
      </div>
      {data && data.deskCounts.length > 0 && (
        <div className="morning-desk-counts" aria-label="Desk finding counts">
          {data.deskCounts.map((desk) => (
            <p className="st-help" key={desk.deskId}>
              {desk.deskName} · {desk.newCount} new ·{" "}
              <button
                className="link-button"
                onClick={() => void openDesk({ deskId: desk.deskId, view: "briefs" })}
                aria-label={`${desk.stillOpenCount} still open from ${desk.deskName}`}
              >
                {desk.stillOpenCount} still open
              </button>
            </p>
          ))}
        </div>
      )}
      {morning.isError || desks.isError ? (
        <p role="alert">
          The Morning brief could not load.{" "}
          <button
            className="button small"
            onClick={() => {
              void morning.refetch();
              void desks.refetch();
            }}
          >
            Try again
          </button>
        </p>
      ) : !data || desks.isPending ? (
        <div className="morning-loading" role="status">
          Loading Morning brief…
        </div>
      ) : caughtUp ? (
        <p className="morning-lead">You're caught up. Earlier briefs are in each desk.</p>
      ) : !data.briefs.length ? (
        <p className="morning-lead">
          Your first brief arrives after {desks.data[0]?.name ?? "your desk"} runs
          {desks.data[0]?.nextRunAt
            ? ` at ${new Date(desks.data[0].nextRunAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
            : ""}
          .
        </p>
      ) : (
        <>
          <p className="morning-lead">
            {digest?.headline ? (
              <BriefLead text={digest.headline} />
            ) : count ? (
              `${plural(count, "new finding")} across ${plural(groups.length, "product")} from ${plural(new Set(data.briefs.map((brief) => brief.deskId)).size, "desk")}.`
            ) : urgent ? (
              "Your desks checked in overnight."
            ) : (
              `Nothing new overnight. ${plural(new Set(data.briefs.map((brief) => brief.deskId)).size, "desk")} checked ${plural(new Set(checked.map((entry) => entry.projectId ?? entry.product)).size, "product")}.`
            )}
            {urgent > 0 && ` ${urgent} urgent ${urgent === 1 ? "item is" : "items are"} in Needs you.`}
          </p>
          {!count && !urgent && (
            <details className="rv-disclosure">
              <summary>What they checked</summary>
              {checked.map((entry, i) => (
                <p className="st-help" key={i}>
                  {entry.product} · {entry.summary}
                </p>
              ))}
            </details>
          )}
          {groups.slice(0, allProducts ? undefined : 4).map((group) => (
            <ProductGroup
              key={group.projectId ?? group.product}
              group={group}
              desks={desks.data}
              briefs={data.briefs}
            />
          ))}
          {groups.length > 4 && (
            <button
              className="button ghost small"
              aria-expanded={allProducts}
              onClick={() => setAllProducts(!allProducts)}
            >
              {allProducts ? "Show fewer products" : `Show ${plural(groups.length - 4, "more product")}`}
            </button>
          )}
        </>
      )}
      {failure && (
        <p className="notice warn" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}
