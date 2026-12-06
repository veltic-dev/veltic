import { useState } from "react";
import type { SecretMetadata, SecretScope } from "@veltic/shared";
import { Icon } from "../../lib/icons.tsx";
import { relativeTime } from "../../lib/format.ts";
import { useMe, usePeople, useProjects } from "../../lib/session.ts";
import { useOrg } from "../settings/data.ts";
import { useNow } from "../settings/parts.tsx";
import { openSettingsAt } from "../settings/nav.ts";
import { useSecrets, useSecretUses } from "./data.ts";
import { SecretModeTag } from "./fields.tsx";
import { HowSecretsReachAgents } from "./limits.tsx";
import { useAddSecret, usePasteSecrets } from "./open.tsx";
import type { SecretTarget } from "./scopes.ts";

function SecretRow({ secret, note, onOpen }: { secret: SecretMetadata; note?: string; onOpen: () => void }) {
  const { person } = usePeople();
  const uses = useSecretUses(secret.id);
  const now = useNow();
  const weekStart = new Date(now);
  weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7));
  const since = weekStart.toISOString().slice(0, 10);
  const blocked = uses.data?.filter((u) => u.day >= since).reduce((sum, u) => sum + u.blocked, 0) ?? 0;
  const actor = person(secret.updatedBy)?.name ?? "a member";
  const meta = (
    <>
      <div className="secret-row-main">
        <strong className="secret-name" title={secret.name}>
          {secret.name}
        </strong>
        <SecretModeTag mode={secret.mode} hosts={secret.hosts} />
      </div>
      <div className="secret-row-meta">
        {secret.hint && <span className="secret-mono">ends {secret.hint}</span>}
        <span>
          {secret.revision > 0 ? "Changed" : "Set"} by {actor}
          {secret.updatedAt ? ` · ${relativeTime(secret.updatedAt)}` : ""}
        </span>
        <span>
          {secret.mode === "app"
            ? "Use isn't counted"
            : secret.useCount
              ? `${secret.useCount} uses${secret.lastUsedAt ? ` · last ${relativeTime(secret.lastUsedAt)}` : ""}`
              : "Not used yet"}
        </span>
      </div>
      {note && (
        <div className="secret-row-meta">
          <Icon name="layers" size={12} />
          {note}
        </div>
      )}
      {blocked > 0 && <div className="secret-warning">{blocked} blocked requests this week · See uses</div>}
    </>
  );
  return secret.canManage ? (
    <button type="button" className="secret-row" data-secret-id={secret.id} onClick={onOpen}>
      <span>{meta}</span>
      <Icon name="chevronR" size={14} />
    </button>
  ) : (
    <div className="secret-row readonly">
      <span>{meta}</span>
    </div>
  );
}

export function SecretsSettings({ scope, projectId }: { scope: SecretScope; projectId?: string }) {
  const projects = useProjects().data ?? [];
  const me = useMe().data;
  const org = useOrg().data;
  const [selectedProject, setSelectedProject] = useState(projectId ?? projects[0]?.id ?? "");
  const currentId = scope === "personal" ? selectedProject : projectId;
  const project = projects.find((p) => p.id === currentId);
  const query = useSecrets(scope === "project" ? currentId : undefined);
  const add = useAddSecret();
  const paste = usePasteSecrets();
  const canManage =
    scope === "personal" ||
    (scope === "organization" ? ["owner", "admin"].includes(me?.role ?? "") : project?.currentRole === "admin");
  const rows = query.data ?? [];
  const own = rows.filter(
    (r) => r.scope === scope && (scope === "organization" || scope === "personal" ? true : r.projectId === projectId),
  );
  const target: SecretTarget = { scope, ...(scope === "project" && projectId ? { projectId } : {}) };
  const actions = (to = target) => (
    <div className="secret-actions">
      <button className="button small" type="button" onClick={() => paste(to, currentId)}>
        Paste .env
      </button>
      <button className="button small" type="button" onClick={() => add({ target: to, projectId: currentId })}>
        <Icon name="plus" size={13} />
        Add secret
      </button>
    </div>
  );
  const noteFor = (secret: SecretMetadata) => {
    const notes: string[] = [];
    if (secret.scope !== "personal" && rows.some((r) => r.name === secret.name && r.scope === "personal"))
      notes.push("Your personal value is used in your agents");
    if (secret.scope === "project" && rows.some((r) => r.name === secret.name && r.scope === "organization"))
      notes.push(`Overrides ${org?.name ?? "the organization"}'s value`);
    if (secret.scope === "organization") {
      const overridden = rows
        .filter((r) => r.name === secret.name && r.scope === "project")
        .map((r) => projects.find((p) => p.id === r.projectId)?.name)
        .filter(Boolean);
      if (overridden.length) notes.push(`${overridden.join(", ")} uses its own value`);
    }
    return notes.length ? notes.join(" · ") : undefined;
  };
  const list = (items: SecretMetadata[]) => (
    <div className="secret-list">
      {items.map((secret) =>
        scope === "organization" && !secret.canManage ? (
          <div className="secret-name-only secret-name" key={secret.id} title={secret.name}>
            {secret.name}
          </div>
        ) : (
          <SecretRow
            key={secret.id}
            secret={secret}
            note={noteFor(secret)}
            onOpen={() =>
              add({
                target: { scope: secret.scope, ...(secret.projectId ? { projectId: secret.projectId } : {}) },
                projectId: currentId,
                secret,
              })
            }
          />
        ),
      )}
    </div>
  );
  const empty = (to = target) => (
    <div className="secret-empty">
      <Icon name="key" size={22} />
      <h3>
        {scope === "personal"
          ? "No secrets yet"
          : scope === "project"
            ? canManage
              ? "No project secrets yet"
              : "No project secrets"
            : canManage
              ? "No organization secrets yet"
              : "No organization secrets"}
      </h3>
      <p>
        {scope === "personal"
          ? "Add the keys your apps need. Only your agents get them."
          : scope === "project"
            ? canManage
              ? `Project secrets reach every member's agents in ${project?.name ?? "this project"} and its desks. Members see names, never values.`
              : `${project?.name ?? "This project"}'s Admins add these. To use your own key, add it under Personal → Secrets.`
            : canManage
              ? `Every agent in ${org?.name ?? "the organization"} gets these, unless a project or person sets the same name.`
              : "Owners and Admins manage these."}
      </p>
      {canManage
        ? actions(to)
        : scope === "project" && (
            <button
              className="button small"
              type="button"
              onClick={() => openSettingsAt({ scope: "personal", section: "secrets" })}
            >
              Your secrets
            </button>
          )}
    </div>
  );
  const disabled = query.error?.message.includes("VELTIC_SECRETS_KEY");
  if (scope === "project" && ["viewer", "guest"].includes(project?.currentRole ?? "")) return null;
  return (
    <section className="secrets-settings" aria-label="Secrets">
      <p className="st-intro">
        {scope === "personal"
          ? "Only your agents get these. Teammates, desks and organization owners never see them, not even their names."
          : scope === "project"
            ? `Every member's agents in ${project?.name ?? "this project"} get these, and so do ${project?.name ?? "this project"}'s desks. Members see names and details, never values.`
            : `Every agent in ${org?.name ?? "the organization"} gets these unless its project or its owner sets the same name. Members see names only.`}
      </p>
      <div className="secret-heading">
        <h3>
          Secrets <span className="muted">{own.length}</span>
        </h3>
        {canManage && !disabled && !query.isError && actions()}
      </div>
      {query.isLoading ? (
        <p role="status">Loading secrets…</p>
      ) : disabled ? (
        <p className="secret-warning">
          Secrets are off on this Veltic server until its administrator sets an encryption key.
        </p>
      ) : query.isError ? (
        <div role="alert">
          <p>Secrets could not load.</p>
          <button className="button small" onClick={() => void query.refetch()}>
            Try again
          </button>
        </div>
      ) : scope === "personal" ? (
        <>
          <div className="secret-group">
            <h4>Everywhere</h4>
            {own.some((r) => !r.projectId) ? (
              list(own.filter((r) => !r.projectId))
            ) : own.length ? (
              <p className="st-help">No secrets for every project.</p>
            ) : (
              empty()
            )}
          </div>
          {projects.length > 0 && (
            <div className="secret-group">
              <div className="secret-heading">
                <label className="secret-only-project">
                  Only in{" "}
                  <select
                    aria-label="Only in project"
                    value={currentId}
                    onChange={(e) => setSelectedProject(e.target.value)}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="button ghost small"
                  onClick={() => add({ target: { scope: "personal", projectId: currentId }, projectId: currentId })}
                >
                  <Icon name="plus" size={13} />
                  Add secret
                </button>
              </div>
              {own.some((r) => r.projectId === currentId) ? (
                list(own.filter((r) => r.projectId === currentId))
              ) : (
                <p className="st-help">
                  No secrets only in {project?.name}.
                  {own.some((r) => !r.projectId) ? " Your Everywhere secrets apply here." : ""}
                </p>
              )}
            </div>
          )}
        </>
      ) : own.length ? (
        list(own)
      ) : (
        empty()
      )}
      {scope === "project" && !query.isError && rows.some((r) => r.scope === "organization") && (
        <details className="rv-disclosure secret-disclosure">
          <summary>
            From {org?.name ?? "Organization"} · {rows.filter((r) => r.scope === "organization").length}
          </summary>
          {rows
            .filter((r) => r.scope === "organization")
            .map((r) => (
              <div className="secret-name-only" key={r.id}>
                <span className="secret-name">{r.name}</span>
                {own.some((s) => s.name === r.name) && <small>Overridden in {project?.name}</small>}
              </div>
            ))}
        </details>
      )}
      <HowSecretsReachAgents />
    </section>
  );
}
