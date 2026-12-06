import { useState } from "react";
import type { Desk } from "./data.ts";
import { useDeskTemplates } from "./data.ts";
import { useMe, useProjects } from "../../lib/session.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { Icon } from "../../lib/icons.tsx";
import { useOrg } from "../settings/data.ts";
import { StField } from "../settings/parts.tsx";
import { openNewDesk } from "./dialog.tsx";
import { TEMPLATES } from "./presentation.ts";

export function DeskTemplates({
  scope: initialScope,
  projectId: initialProject,
  outside = false,
  onBack,
  onReturn,
}: {
  scope: Desk["scope"];
  projectId?: string;
  outside?: boolean;
  onBack: () => void;
  onReturn?: (() => void) | undefined;
}) {
  const me = useMe().data;
  const org = useOrg().data;
  const projects = useProjects().data ?? [];
  const templates = useDeskTemplates();
  const dialog = useDialog();
  const [scope, setScope] = useState(initialScope);
  const [projectId, setProjectId] = useState(
    initialProject ?? projects.find((p) => p.currentRole === "admin")?.id ?? "",
  );
  const [selected, setSelected] = useState("market");
  const chosen = templates.data?.find((t) => t.id === selected);
  const orgAdmin = ["owner", "admin"].includes(me?.role ?? "");
  return (
    <div className="desk-template-picker">
      <button className="button ghost small desk-back" onClick={onBack}>
        <Icon name="chevronL" size={14} />
        Back to desks
      </button>
      {outside && (
        <fieldset className="desk-scope-cards">
          <legend>Where it lives</legend>
          {(["organization", "project", "personal"] as const).map((value) => (
            <label className="check-option" key={value}>
              <input
                type="radio"
                name="desk-scope"
                value={value}
                checked={scope === value}
                disabled={
                  value === "organization"
                    ? !orgAdmin
                    : value === "project"
                      ? !projects.some((p) => p.currentRole === "admin")
                      : false
                }
                onChange={() => setScope(value)}
              />
              <span>
                <strong>
                  {value === "organization"
                    ? `${org?.name ?? "Organization"} · all projects`
                    : value === "project"
                      ? "One project"
                      : "Only you"}
                </strong>
                <small>
                  {value === "organization"
                    ? `Every member sees items about their projects · ${org?.name}'s account`
                    : value === "project"
                      ? `${projects.find((p) => p.id === projectId)?.name ?? "Project"}'s members · ${projects.find((p) => p.id === projectId)?.name ?? "Project"}'s budget`
                      : "Only you · counts toward your monthly limit"}
                </small>
                {value === "organization" && !orgAdmin && <small>Owners and Admins add organization desks.</small>}
              </span>
            </label>
          ))}
          {scope === "project" && (
            <StField label="Project">
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                {projects
                  .filter((p) => p.currentRole === "admin")
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </StField>
          )}
        </fieldset>
      )}
      <h3>Add a desk</h3>
      {templates.isPending ? (
        <p className="meta" role="status">
          Loading templates…
        </p>
      ) : templates.isError ? (
        <div role="alert">
          <p>Templates could not load.</p>
          <button className="button small" onClick={() => void templates.refetch()}>
            Try again
          </button>
        </div>
      ) : (
        <>
          <fieldset className="desk-templates">
            <legend className="sr-only">Choose a template</legend>
            {templates.data.map((t) => {
              const info = TEMPLATES[t.id] ?? TEMPLATES.custom!;
              const disabled = !t.scopes.includes(scope);
              const reason =
                t.id === "overnight"
                  ? "Only personal desks can read your agents' activity."
                  : "Preview Walkthrough needs a project's published app.";
              return (
                <label className={`check-option desk-template ${disabled ? "is-disabled" : ""}`} key={t.id}>
                  <input
                    type="radio"
                    name="desk-template"
                    checked={selected === t.id}
                    disabled={disabled}
                    value={t.id}
                    onChange={() => setSelected(t.id)}
                  />
                  <span>
                    <span className="desk-template-heading">
                      <Icon name={info.icon} size={18} />
                      <strong>{t.name}</strong>
                    </span>
                    <span>{info.sentence}</span>
                    <small>{info.defaults}</small>
                    <small>Needs: {info.needs}</small>
                    <small>{info.estimate} · estimate</small>
                    {disabled && <small className="desk-warning">{reason}</small>}
                  </span>
                </label>
              );
            })}
          </fieldset>
          <div className="desk-template-actions">
            <button
              className="button primary"
              disabled={!chosen?.scopes.includes(scope) || (scope === "project" && !projectId)}
              onClick={() =>
                chosen &&
                openNewDesk(dialog, {
                  scope,
                  ...(scope === "project" ? { projectId } : {}),
                  template: chosen,
                  onBack: onReturn ?? onBack,
                })
              }
            >
              Continue
              <Icon name="arrowR" size={13} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
