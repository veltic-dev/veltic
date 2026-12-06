import { useState } from "react";
import { Icon } from "../../lib/icons.tsx";
import { money, plural, timeUntil } from "../../lib/format.ts";
import { useMe, useProjects } from "../../lib/session.ts";
import { useOrg } from "../settings/data.ts";
import { useNow } from "../settings/parts.tsx";
import { openSettingsAt } from "../settings/nav.ts";
import { useDesks, type Desk } from "./data.ts";
import { useVisibleDesks } from "./visible.ts";
import { useOpenDesk, useAddDesk } from "./open.tsx";
import { DeskTemplates } from "./templates.tsx";
import { InternalModelNotice } from "../settings/model-access.tsx";
import { cadence, DESKS_LABEL, TEMPLATES } from "./presentation.ts";
import "./styles.css";

export function DeskState({ desk }: { desk: Desk }) {
  const running = ["queued", "running"].includes(desk.lastRunStatus ?? "");
  const state = running
    ? "Running"
    : /cap|stopped at limit/.test(desk.pauseReason?.toLowerCase() ?? "")
      ? "Paused at its monthly cap"
      : /access|model blocked|search key/.test(desk.pauseReason?.toLowerCase() ?? "")
        ? "Waiting for AI access"
        : desk.status === "paused"
          ? "Paused"
          : desk.status === "throttled"
            ? "Slowed down"
            : "Active";
  return (
    <span className={`desk-state ${running ? "shimmer" : desk.status}`}>
      <span className="dot" />
      {state}
      {desk.status === "paused" && desk.pauseReason && <small> · {desk.pauseReason}</small>}
    </span>
  );
}
export function DeskRow({ desk }: { desk: Desk }) {
  const now = useNow();
  const open = useOpenDesk();
  const projects = useProjects().data ?? [];
  const coverage = !desk.coverage
    ? "Your projects and external products"
    : desk.coverage.allProjects
      ? "All projects"
      : desk.coverage.projectIds
          .map((id) => projects.find((p) => p.id === id)?.name)
          .filter(Boolean)
          .join(", ") || "No projects selected";
  const external = desk.coverage?.externalProducts.length ?? 0;
  const next = desk.nextRunAt ? timeUntil(desk.nextRunAt, now) : null;
  return (
    <li>
      <button className="desk-row" data-desk-id={desk.id} onClick={() => void open({ deskId: desk.id })}>
        <span className="desk-row-head">
          <Icon name={TEMPLATES[desk.template]?.icon ?? "sliders"} size={18} />
          <strong>{desk.name}</strong>
          <small className="meta">v{desk.activeVersionNumber}</small>
          <Icon name="chevronR" size={14} />
        </span>
        {desk.scope !== "project" && (
          <span className="meta desk-row-coverage">
            {coverage}
            {external > 0 && ` · ${plural(external, "external product")}`}
          </span>
        )}
        <span className="desk-row-cadence">
          <span className="meta">
            {cadence(desk.about.settings)}
            {desk.about.triggers.includes("main_merge") && " and on merges to main"}
            {next !== null && desk.status !== "paused" && ` · next ${next}`}
          </span>
          <DeskState desk={desk} />
        </span>
        {desk.status === "throttled" && (
          <span className="meta desk-warning">
            Few findings were used, so it runs every {plural(desk.cadenceMultiplier, "day")}
          </span>
        )}
        {desk.stats && (
          <span className="desk-row-budget meta">
            <span>
              {money(desk.stats.monthlySpentUsd)} of {money(desk.stats.monthlyCap)} this month
            </span>
            <span
              className="au-budget-bar"
              role="img"
              aria-label={`${money(desk.stats.monthlySpentUsd)} of ${money(desk.stats.monthlyCap)} this month`}
            >
              <span
                style={{ width: `${Math.min(100, (desk.stats.monthlySpentUsd / desk.stats.monthlyCap) * 100)}%` }}
              />
            </span>
          </span>
        )}
        <span className="desk-row-counts meta">
          {plural(desk.findings, "finding")} · {desk.used} used
          {desk.lastRunStatus === "failed" && <span className="product-tag desk-warning">Last run failed</span>}
        </span>
      </button>
    </li>
  );
}
export function DesksSettings({ scope, projectId }: { scope: Desk["scope"]; projectId?: string }) {
  const me = useMe().data;
  const org = useOrg().data;
  const projects = useProjects().data ?? [];
  const project = projects.find((p) => p.id === projectId);
  const desks = useDesks(scope, projectId);
  const visible = useVisibleDesks();
  const open = useOpenDesk();
  const [adding, setAdding] = useState(false);
  const migrationKey = `veltic.desks-migration.${me?.userId}:${projectId}`;
  const [migration, setMigration] = useState(() => {
    try {
      return localStorage.getItem(migrationKey) !== "seen";
    } catch {
      return true;
    }
  });
  const canManage =
    scope === "personal"
      ? me?.role !== "viewer" && !me?.guest
      : scope === "project"
        ? project?.currentRole === "admin"
        : me?.role === "owner" || me?.role === "admin";
  const permission =
    scope === "project"
      ? `Admins manage ${project?.name ?? "this project's"}'s desks. You can read their briefs and choose what notifies you.`
      : `Owners and Admins manage ${org?.name ?? "your organization"}'s desks. You see items about your projects and external products.`;
  if (adding)
    return (
      <DeskTemplates
        scope={scope}
        projectId={projectId}
        onBack={() => setAdding(false)}
        onReturn={() => openSettingsAt({ scope, ...(projectId ? { id: projectId } : {}), section: "desks" })}
      />
    );
  if (desks.isPending)
    return (
      <p role="status" className="meta">
        Loading desks…
      </p>
    );
  if (desks.isError)
    return (
      <div role="alert">
        <p>Desks could not load.</p>
        <button className="button small" onClick={() => void desks.refetch()}>
          Try again
        </button>
      </div>
    );
  const other = visible.data.filter((d) =>
    scope === "personal"
      ? d.scope !== "personal"
      : scope === "project" && d.scope === "organization" && d.coveredProjectIds.includes(projectId!),
  );
  const groups = Map.groupBy(other, (d) =>
    d.scope === "organization"
      ? (org?.name ?? "Organization")
      : (projects.find((p) => p.id === d.projectId)?.name ?? "Project"),
  );
  const empty = !canManage
    ? {
        title: "No desks yet",
        text:
          scope === "project" ? `Admins add ${project?.name}'s desks.` : `Owners and Admins add ${org?.name}'s desks.`,
      }
    : scope === "personal"
      ? {
          title: "A desk keeps watch for you",
          text: "Desks run on a schedule, check what you ask and file a short brief. Only you see your desks.",
        }
      : scope === "project"
        ? {
            title: "A fresh look at your product",
            text: "Add a desk to bring evidence-backed suggestions to your board.",
          }
        : {
            title: "Watch every product at once",
            text: `An organization desk covers all of ${org?.name}'s projects and any products you list, and files one brief.`,
          };
  return (
    <div className="desks-settings">
      <div className="product-section-heading">
        <h3>
          {DESKS_LABEL} <span className="meta">{desks.data.length}</span>
        </h3>
        {canManage && desks.data.length > 0 && (
          <button className="button small" data-add-desk onClick={() => setAdding(true)}>
            <Icon name="plus" size={13} />
            Add a desk
          </button>
        )}
      </div>
      {scope === "project" && migration && desks.data.length > 0 && (
        <div className="desk-teaching notice">
          <span>Project agents are now desks. They run as before.</span>
          <button
            className="link-button"
            onClick={() => {
              try {
                localStorage.setItem(migrationKey, "seen");
              } catch {
                /* The note can be dismissed for this visit. */
              }
              setMigration(false);
            }}
          >
            Got it
          </button>
        </div>
      )}
      <InternalModelNotice feature="Desks" scope={scope === "personal" ? "personal" : "shared"} />
      {!canManage && (
        <p className="notice">
          <Icon name="lock" size={13} />
          {permission}
        </p>
      )}
      {desks.data.length ? (
        <ul className="desk-list">
          {desks.data.map((d) => (
            <DeskRow key={d.id} desk={d} />
          ))}
        </ul>
      ) : (
        <div className="desk-empty">
          <Icon name="eye" size={24} />
          <h3>{empty.title}</h3>
          <p>{empty.text}</p>
          {canManage && (
            <button className="button" onClick={() => setAdding(true)}>
              Add a desk
            </button>
          )}
        </div>
      )}
      {other.length > 0 && (
        <section className="desk-other">
          <h3>{scope === "project" ? `Also watching ${project?.name}` : "Other desks you can see"}</h3>
          {[...groups].map(([name, items]) => (
            <div key={name}>
              {scope === "personal" && (
                <h4 className="meta">
                  {name} · {items.length}
                </h4>
              )}
              {items.map((d) => (
                <div className="st-row" key={d.id}>
                  <div>
                    <strong>{d.name}</strong>
                    <p>
                      {name} · {cadence(d.about.settings)} ·{" "}
                      {d.status === "active" ? "Active" : d.status === "paused" ? "Paused" : "Slowed down"}
                    </p>
                  </div>
                  <button
                    className="button small"
                    aria-label={`Open ${d.name}`}
                    data-desk-id={d.id}
                    onClick={() => void open({ deskId: d.id })}
                  >
                    Open
                  </button>
                </div>
              ))}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

export function DeskTeachingRow() {
  const me = useMe().data;
  const desks = useVisibleDesks();
  const projects = useProjects().data ?? [];
  const add = useAddDesk();
  const key = `veltic.desk-teaching.${me?.userId}`;
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(key) === "hidden";
    } catch {
      return false;
    }
  });
  if (
    hidden ||
    desks.isPending ||
    desks.isError ||
    desks.data.length ||
    projects.length < 2 ||
    !["owner", "admin"].includes(me?.role ?? "")
  )
    return null;
  return (
    <div className="desk-teaching notice">
      <span>Get a Morning brief: a desk can watch your products overnight.</span>
      <button className="button small" onClick={() => add()}>
        Add a desk
      </button>
      <button
        className="link-button"
        onClick={() => {
          try {
            localStorage.setItem(key, "hidden");
          } catch {
            /* This visit still dismisses the row. */
          }
          setHidden(true);
        }}
      >
        Not now
      </button>
    </div>
  );
}
