import { LimitInput } from "../../lib/limit-input.tsx";
import {
  ID_COLORS,
  MODELS,
  OPEN_POLICY,
  ROLE_FORMATS,
  ROLE_ICONS,
  ROLE_MODEL_MODES,
  ROLE_SAMPLES,
  ROLE_SKILLS,
  ROLE_TOOLS,
  ROLE_WORK_MODES,
  SOURCES,
  STARTER_ROLES,
  modelAllowed,
  modelInfo,
  ruleError,
  sourceIds,
  type ModelPolicy,
  type Prefs,
  type Project,
  type RoleSnapshot,
  type RoleView,
  type Workspace,
} from "@veltic/shared";
import { useState } from "react";
import { useDialog } from "../../lib/dialog.tsx";
import { money } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useMe, useProjects } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { connectionStatus, defaultChoice, hosted, known } from "./ai.ts";
import { roleTargets, useComputeProfile } from "./compute-data.ts";
import { call, errorMessage, useOrg, usePolicy, useRoles } from "./data.ts";
import { idMonogram } from "./identity.tsx";
import { RuleRows, newRule, useMemory } from "./memory.tsx";
import { ModelField } from "./models.tsx";
import { openSettingsAt } from "./nav.ts";
import { Options, StField } from "./parts.tsx";
import { signal, type DialogApiLike } from "./signal.ts";

/* Agent roles (mockups-mvp/roles.js): reusable setups for new agents. Personal roles are only
   yours; project roles are shared with the project's members. Starters are roles nobody
   edits; Customize makes a personal copy. Import and export use each harness's own file. */
type AnyRole = Pick<
  RoleView,
  "name" | "icon" | "color" | "purpose" | "model" | "rules" | "tools" | "skills" | "mode" | "limit" | "target"
> & {
  id?: string;
  scope?: string;
  projectId?: string | null;
  starter?: boolean;
  from?: string | null;
  v?: number;
  revision?: number;
};
export const STARTERS: AnyRole[] = STARTER_ROLES.map((r) => ({ ...r, model: { mode: r.model.mode }, projectId: null }));

export function RoleGlyph({ role, size = "" }: { role: Pick<AnyRole, "color" | "icon" | "name">; size?: string }) {
  const color = role.color && role.color in ID_COLORS ? role.color : "violet";
  return (
    <span
      className={`project-glyph ${color}${role.icon ? " is-emoji" : ""}${size ? ` ${size}` : ""}`}
      aria-hidden="true"
    >
      {role.icon || idMonogram(role.name)}
    </span>
  );
}
const ruleCount = (role: AnyRole) =>
  role.rules.length ? `${role.rules.length} ${role.rules.length === 1 ? "rule" : "rules"}` : "No extra rules";
const toolNames = (role: AnyRole, key: "short" | "name" = "short") =>
  role.tools
    .map((t) => ROLE_TOOLS[t]?.[key])
    .filter(Boolean)
    .join(", ");
export function modelLabel(role: AnyRole) {
  const spec = role.model ?? { mode: "default" };
  if (spec.mode !== "fixed") return ROLE_MODEL_MODES[spec.mode] ?? ROLE_MODEL_MODES.default ?? "";
  return spec.source && spec.id ? `${spec.id} · ${SOURCES[spec.source]?.name ?? spec.source}` : "Choose a model";
}
const blocked = (role: AnyRole, policy: ModelPolicy) =>
  role.model.mode === "fixed" &&
  Boolean(role.model.source) &&
  known(role.model.source ?? "") &&
  !modelAllowed(role.model.source ?? "", role.model.id ?? "", policy);

/* The model a role starts with: tiers pick the best model you can use, preferring your
   default's source and lab; a turned-off model selects nothing, so the choice waits. */
export function resolveRole(
  role: Pick<AnyRole, "model">,
  prefs: Prefs,
  policy: ModelPolicy,
  projectModel: string,
  targetKind = "managed",
) {
  const spec = role.model ?? { mode: "default" };
  if (spec.mode === "fixed") {
    const source = spec.source ?? "";
    const model = spec.id ?? "";
    if (!source || !known(source) || !SOURCES[source]?.models.includes(model))
      return { source: "", model: "", none: true };
    if (!modelAllowed(source, model, policy)) return { source: "", model: "", blocked: { source, model } };
    return { source, model };
  }
  const fallback = defaultChoice(prefs, policy, projectModel);
  if (!(spec.mode in ROLE_MODEL_MODES) || spec.mode === "default") return fallback;
  const fits = (m: string) => (spec.mode === "context" ? Boolean(modelInfo(m).long) : modelInfo(m).tier === spec.mode);
  const usable = (id: string) =>
    known(id) &&
    (id === "veltic" || connectionStatus(prefs, id) === "connected") &&
    (hosted(id) || targetKind !== "managed");
  const cost = (m: string) => (modelInfo(m).price ?? [0, 0])[1] ?? 0;
  const lab = modelInfo(fallback.model).lab;
  const sources = [...new Set([fallback.source, ...sourceIds("tool"), ...sourceIds("api"), "veltic"])].filter(
    (id) => id && usable(id),
  );
  for (const source of sources) {
    const models = (SOURCES[source]?.models ?? []).filter((m) => modelAllowed(source, m, policy) && fits(m));
    models.sort(
      (a, b) =>
        Number(modelInfo(b).lab === lab) - Number(modelInfo(a).lab === lab) ||
        (spec.mode === "fast" ? cost(a) - cost(b) : cost(b) - cost(a)),
    );
    if (models[0]) return { source, model: models[0] };
  }
  return { source: "", model: "", none: true };
}
function useRoleNow() {
  const prefs = useMe().data?.prefs ?? {};
  const policy = usePolicy().data;
  const org = useOrg().data;
  return (role: Pick<AnyRole, "model">) => {
    const r = resolveRole(role, prefs, policy?.models ?? OPEN_POLICY, policy?.defaults.model ?? "GPT-6 Astra");
    if ("blocked" in r && r.blocked) return `${r.blocked.model} is off in ${org?.name ?? "your organization"}`;
    if (!r.source) return "Nothing you can use fits yet";
    return `${r.model} · ${SOURCES[r.source]?.name}`;
  };
}

/* ---------- Settings: lists ---------- */
function RoleRow({ role, onEdit, onExport }: { role: AnyRole; onEdit: () => void; onExport: () => void }) {
  const policy = usePolicy().data?.models ?? OPEN_POLICY;
  const org = useOrg().data;
  const meta = [
    modelLabel(role),
    role.mode === "plan" ? "Plan mode" : role.mode === "discuss" ? "Discuss mode" : "",
    ruleCount(role),
    toolNames(role),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="ro-row" data-role={role.id}>
      <RoleGlyph role={role} />
      <div className="ro-row-copy">
        <strong>
          {role.name}
          {blocked(role, policy) && <span className="md-tag ro-tag-warn">Model off in {org?.name}</span>}
        </strong>
        <small>{role.purpose || "No purpose yet"}</small>
        <small className="ro-row-meta">{meta}</small>
      </div>
      <div className="ro-row-actions">
        <button type="button" className="button small ghost" aria-label={`Export ${role.name}`} onClick={onExport}>
          Export
        </button>
        <button
          type="button"
          className="button small"
          aria-label={`${role.starter ? "Customize" : "Edit"} ${role.name}`}
          onClick={onEdit}
        >
          {role.starter ? "Customize" : "Edit"}
        </button>
      </div>
    </li>
  );
}
export function RolesSettings({ scope, project }: { scope: "personal" | "project"; project?: Project | undefined }) {
  const shared = scope === "project";
  const roles = useRoles(shared ? project?.id : undefined).data ?? [];
  const personal = roles.filter((r) => r.scope === "personal");
  const list = shared ? roles.filter((r) => r.scope === "project" && r.projectId === project?.id) : personal;
  const open = useRoleDialogs();
  const from: RoleReturn = { scope, ...(project ? { projectId: project.id } : {}) };
  const copied = new Set(personal.map((r) => r.from).filter(Boolean));
  return (
    <>
      <p className="st-intro">
        {shared
          ? `Shared with everyone in ${project?.name}. Anyone can start from these; each agent stays private to whoever starts it.`
          : "Reusable setups for new agents: a model, rules, tools and skills. Pick one when you start an agent, or export it to Claude Code, Codex, Copilot or OpenCode."}
      </p>
      <header className="ro-list-head">
        <h3>{shared ? `${project?.name} roles` : "Your roles"}</h3>
        <div className="ro-list-actions">
          <button type="button" className="button small ghost" onClick={() => open.importRole(from)}>
            <Icon name="upload" size={13} />
            Import
          </button>
          <button type="button" className="button small" onClick={() => open.edit({ from })}>
            <Icon name="plus" size={13} />
            New role
          </button>
        </div>
      </header>
      {list.length ? (
        <ul className="ro-list" aria-label={shared ? `${project?.name} roles` : "Your roles"}>
          {list.map((r) => (
            <RoleRow
              key={r.id}
              role={r}
              onEdit={() => open.edit({ role: r, from })}
              onExport={() => open.exportRole(r, from)}
            />
          ))}
        </ul>
      ) : (
        <div className="ro-empty">
          <p>
            {shared
              ? `No shared roles in ${project?.name} yet. A shared role gives everyone the same review or release routine.`
              : "No roles of your own yet. Customize a starter below, write one, or import one you already use."}
          </p>
        </div>
      )}
      {!shared && (
        <section className="ro-starters" aria-labelledby="ro-starters-h">
          <h3 id="ro-starters-h">Starters</h3>
          <p className="st-help">Use them as they are when you start an agent, or customize a copy.</p>
          <ul className="ro-list" aria-label="Starter roles">
            {STARTERS.filter((s) => !copied.has(s.id ?? null)).map((s) => (
              <RoleRow
                key={s.id}
                role={s}
                onEdit={() => open.edit({ starter: s, from })}
                onExport={() => open.exportRole(s, from)}
              />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/* ---------- Dialogs ---------- */
interface RoleReturn {
  scope: "personal" | "project";
  projectId?: string;
}
const back = (from: RoleReturn) =>
  openSettingsAt(
    from.scope === "project" && from.projectId
      ? { scope: "project", id: from.projectId, section: "roles" }
      : { scope: "personal", section: "roles" },
  );

export function useRoleDialogs() {
  const dialog = useDialog();
  return {
    edit: (options: { role?: RoleView; starter?: AnyRole; from: RoleReturn }) => openEditor(dialog, options),
    importRole: (from: RoleReturn) => openImport(dialog, from),
    exportRole: (role: AnyRole, from: RoleReturn) => openExport(dialog, role, from),
  };
}

/* cleanup area: plain entry points so open.tsx can load this module on demand. */
export const openNewRole = (dialog: DialogApiLike, projectId?: string) =>
  openEditor(dialog, { from: projectId ? { scope: "project", projectId } : { scope: "personal" } });
export const openImportRole = (dialog: DialogApiLike) => openImport(dialog, { scope: "personal" });

interface Draft {
  name: string;
  purpose: string;
  color: string;
  icon: string;
  scope: string;
  modelMode: string;
  source: string;
  model: string;
  mode: string;
  limit: string;
  target: string;
  rules: Array<{ id: string; text: string }>;
  tools: string[];
  skills: string[];
}
function draftOf(role: AnyRole, scope: string): Draft {
  const fixed = role.model.mode === "fixed";
  return {
    name: role.name,
    purpose: role.purpose ?? "",
    color: role.color || "violet",
    icon: role.icon ?? "",
    scope,
    modelMode: role.model.mode || "default",
    source: fixed ? (role.model.source ?? "") : "",
    model: fixed ? (role.model.id ?? "") : "",
    mode: role.mode ?? "",
    limit: role.limit ? String(role.limit) : "",
    target: role.target ?? "",
    rules: role.rules.length
      ? role.rules.map((r) => ({ id: `r-${Math.random().toString(36).slice(2)}`, text: r.text }))
      : [newRule()],
    tools: [...role.tools],
    skills: [...role.skills],
  };
}
const EMPTY: AnyRole = {
  name: "",
  purpose: "",
  color: "violet",
  icon: "",
  model: { mode: "default" },
  rules: [],
  tools: [],
  skills: [],
  mode: "",
  limit: null,
  target: "",
};
const scopeNote = (scope: string) =>
  scope === "personal"
    ? "Only you see it."
    : "Members can start from it. Each agent stays private to whoever starts it.";
const layerFor = (scope: string) =>
  scope.startsWith("project:") ? `roledef:project:${scope.slice(8)}` : "roledef:personal";

function RoleEditor({
  initial,
  existing,
  from,
}: {
  initial: Draft;
  existing?: RoleView | undefined;
  from: RoleReturn & { starter?: string };
}) {
  const [d, setD] = useState(initial);
  const projects = useProjects().data ?? [];
  const policy = usePolicy().data?.models ?? OPEN_POLICY;
  const org = useOrg().data;
  const targets = roleTargets(useComputeProfile().data);
  const memory = useMemory();
  const notify = useNotify();
  const now = useRoleNow();
  const set = (patch: Partial<Draft>) => setD((current) => ({ ...current, ...patch }));
  const fixed = d.modelMode === "fixed";
  const isBlocked = fixed && Boolean(d.source) && !modelAllowed(d.source, d.model, policy);
  const probe = { model: fixed ? { mode: "fixed", source: d.source, id: d.model } : { mode: d.modelMode } };
  const submit = async () => {
    if (!d.name.trim()) {
      const input = document.querySelector<HTMLInputElement>('#ro-form input[name="name"]');
      input?.setCustomValidity("Give the role a name.");
      input?.reportValidity();
      input?.focus();
      input?.setCustomValidity("");
      return;
    }
    const rules = d.rules.map((r) => r.text.replace(/\s+/g, " ").trim()).filter(Boolean);
    for (const text of rules) {
      const error = ruleError(text);
      if (!error) continue;
      [...document.querySelectorAll<HTMLTextAreaElement>("#ro-form .mem-rule textarea")]
        .find((t) => t.value.replace(/\s+/g, " ").trim() === text)
        ?.focus();
      return notify(
        error.kind === "secret"
          ? "Remove the credential before saving. Keep secrets in app setup."
          : "Remove the hidden characters before saving.",
        { tone: "warn" },
      );
    }
    if (fixed) {
      if (!known(d.source) || !SOURCES[d.source]?.models.includes(d.model)) {
        document.querySelector<HTMLElement>("#ro-form .mp-trigger")?.focus();
        return notify("Choose the model this role should use, or use your default.", { tone: "warn" });
      }
      if (!modelAllowed(d.source, d.model, policy))
        return notify(`${org?.name} doesn’t allow ${d.model}. Choose another model.`, { tone: "warn" });
    }
    const projectId = d.scope.startsWith("project:") ? d.scope.slice(8) : null;
    try {
      const saved = await call("saveRole", {
        ...(existing ? { roleId: existing.id } : {}),
        projectId,
        expectedRevision: existing?.revision ?? 0,
        role: {
          name: d.name.trim().slice(0, 40),
          purpose: d.purpose.trim().slice(0, 120),
          color: (d.color in ID_COLORS ? d.color : "violet") as "violet",
          icon: ROLE_ICONS.includes(d.icon) ? d.icon : "",
          model: fixed ? { mode: "fixed", source: d.source, id: d.model } : { mode: d.modelMode },
          rules: rules.map((text) => ({ text })),
          tools: d.tools.filter((t) => t in ROLE_TOOLS),
          skills: d.skills.filter((s) => s in ROLE_SKILLS),
          mode: d.mode,
          limit: d.limit ? Number(d.limit) : null,
          target: d.target,
          from: existing?.from ?? from.starter ?? null,
        },
      });
      notify(
        existing
          ? `${saved.name} saved. Agents already running keep the version they started with.`
          : `${saved.name} created.`,
      );
      back(
        projectId
          ? { scope: "project", projectId }
          : from.scope === "project" && from.projectId
            ? from
            : { scope: "personal" },
      );
    } catch (error) {
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  const checks = (name: "tools" | "skills", items: Record<string, { name: string; note: string }>) =>
    Object.entries(items).map(([id, item]) => (
      <label key={id} className="ro-check">
        <input
          type="checkbox"
          name={name === "tools" ? "tool" : "skill"}
          value={id}
          checked={d[name].includes(id)}
          onChange={(e) => set({ [name]: e.target.checked ? [...d[name], id] : d[name].filter((x) => x !== id) })}
        />
        <span>
          <strong>{item.name}</strong>
          <small>{item.note}</small>
        </span>
      </label>
    ));
  return (
    <div className="ro-content">
      <form
        id="ro-form"
        className="ro-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="ro-identity">
          <span className="ro-identity-glyph" aria-hidden="true">
            <RoleGlyph role={{ name: d.name || "Role", color: d.color, icon: d.icon }} size="large" />
          </span>
          <div className="ro-identity-fields">
            <StField label="Name">
              <input
                name="name"
                value={d.name}
                required
                maxLength={40}
                autoComplete="off"
                placeholder="e.g. Release captain"
                autoFocus
                onChange={(e) => set({ name: e.target.value })}
              />
            </StField>
            <StField label="Purpose">
              <input
                name="purpose"
                value={d.purpose}
                maxLength={120}
                autoComplete="off"
                placeholder="One line on what this role is for"
                onChange={(e) => set({ purpose: e.target.value })}
              />
            </StField>
          </div>
        </div>
        <div className="ro-look">
          <fieldset className="ro-swatches">
            <legend>Colour</legend>
            <div>
              {Object.entries(ID_COLORS).map(([id, c]) => (
                <label key={id} className="ro-swatch" title={c.name}>
                  <input
                    type="radio"
                    name="color"
                    value={id}
                    checked={d.color === id}
                    aria-label={c.name}
                    onChange={() => set({ color: id })}
                  />
                  <span className={`id-swatch ${id}`} aria-hidden="true" />
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="ro-icons">
            <legend>Icon</legend>
            <div>
              <label className="ro-icon" title="Letter">
                <input
                  type="radio"
                  name="icon"
                  value=""
                  checked={!d.icon}
                  aria-label="Letter"
                  onChange={() => set({ icon: "" })}
                />
                <span aria-hidden="true">{(d.name || "A")[0]?.toUpperCase()}</span>
              </label>
              {ROLE_ICONS.map((icon) => (
                <label key={icon} className="ro-icon">
                  <input
                    type="radio"
                    name="icon"
                    value={icon}
                    checked={d.icon === icon}
                    aria-label={icon}
                    onChange={() => set({ icon })}
                  />
                  <span aria-hidden="true">{icon}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
        <StField
          label="Who can use it"
          after={<small className="st-inherited-value ro-scope-note">{scopeNote(d.scope)}</small>}
        >
          <select name="scope" value={d.scope} onChange={(e) => set({ scope: e.target.value })}>
            <option value="personal">Only you</option>
            {projects.map((p) => (
              <option key={p.id} value={`project:${p.id}`}>
                Everyone in {p.name}
              </option>
            ))}
          </select>
        </StField>
        <section className="ro-section">
          <StField label="Model">
            <select name="modelMode" value={d.modelMode} onChange={(e) => set({ modelMode: e.target.value })}>
              <Options options={ROLE_MODEL_MODES} />
            </select>
          </StField>
          <div className="ro-fixed" hidden={!fixed}>
            <ModelField
              source={d.source}
              model={d.model}
              label="Specific model"
              onChange={(source, model) => set({ source, model })}
            />
          </div>
          <p className={`ro-model-now meta${isBlocked ? " warn" : ""}`} aria-live="polite">
            {fixed && !d.source
              ? "Choose the model this role should use."
              : isBlocked
                ? `${d.model} is off in ${org?.name}. Agents from this role will wait for a model choice.`
                : d.modelMode === "default"
                  ? `Agents use your default for new agents · now ${now(probe)}.`
                  : `Picked when an agent starts, from what you can use · now ${now(probe)}.`}
          </p>
        </section>
        <div className="ro-grid">
          <StField label="Work mode">
            <select name="mode" value={d.mode} onChange={(e) => set({ mode: e.target.value })}>
              <Options options={ROLE_WORK_MODES} />
            </select>
          </StField>
          <StField label="Spending limit">
            <LimitInput value={d.limit} onChange={(limit) => set({ limit })} emptyLabel="Project default" />
          </StField>
          <StField label="Runs on">
            <select name="target" value={d.target} onChange={(e) => set({ target: e.target.value })}>
              <Options options={targets} />
            </select>
          </StField>
        </div>
        <section
          className="mem-editor ro-rules"
          data-layer={layerFor(d.scope)}
          data-required="false"
          aria-labelledby="ro-rules-h"
        >
          <header>
            <h3 id="ro-rules-h">Instructions</h3>
            <span className="meta">Added after your personal rules, before the agent’s own</span>
          </header>
          <RuleRows
            rules={d.rules}
            onRules={(rules) => set({ rules })}
            layerKey={layerFor(d.scope)}
            editable
            allowRequired={false}
            issues={memory.issues}
          />
          <button
            type="button"
            className="button small ghost mem-add"
            onClick={() => set({ rules: [...d.rules, newRule()] })}
          >
            <Icon name="plus" size={13} />
            Add a rule
          </button>
        </section>
        <fieldset className="ro-checks">
          <legend>Tools</legend>
          <div className="ro-check-grid">{checks("tools", ROLE_TOOLS)}</div>
          <p className="st-help">
            Samples. In Veltic each tool connects once in your settings and reaches only the agent’s workspace.
          </p>
        </fieldset>
        <fieldset className="ro-checks">
          <legend>Skills</legend>
          <div className="ro-check-grid">{checks("skills", ROLE_SKILLS)}</div>
        </fieldset>
      </form>
    </div>
  );
}
function openEditor(
  dialog: DialogApiLike,
  { role, starter, from }: { role?: RoleView; starter?: AnyRole; from: RoleReturn },
) {
  const base: AnyRole = role ?? starter ?? EMPTY;
  const scope = role
    ? role.scope === "project"
      ? `project:${role.projectId}`
      : "personal"
    : from.scope === "project" && from.projectId
      ? `project:${from.projectId}`
      : "personal";
  const title = role ? `Edit ${role.name}` : starter ? `Customize ${starter.name}` : "New role";
  dialog.open({
    title,
    className: "ro-dialog",
    body: (
      <RoleEditor
        initial={draftOf(base, scope)}
        existing={role}
        from={{ ...from, ...(starter?.id ? { starter: starter.id } : {}) }}
      />
    ),
    footer: (
      <>
        {role && (
          <button
            type="button"
            className="button ghost danger ro-delete"
            onClick={() => openDelete(dialog, role, from)}
          >
            <Icon name="trash" size={13} />
            Delete
          </button>
        )}
        <button type="button" className="button" onClick={() => back(from)}>
          Cancel
        </button>
        <button type="submit" className="button primary" form="ro-form">
          {role ? "Save role" : "Create role"}
        </button>
      </>
    ),
  });
}
function DeleteBody({ role }: { role: RoleView }) {
  const projects = useProjects().data ?? [];
  const project = projects.find((p) => p.id === role.projectId);
  return (
    <div className="ro-content">
      <p>
        Agents that started from {role.name} keep their copy of it.
        {project ? ` Members of ${project.name} won’t see it when they start an agent.` : ""}
      </p>
    </div>
  );
}
function DeleteButton({ role, from }: { role: RoleView; from: RoleReturn }) {
  const notify = useNotify();
  return (
    <button
      type="button"
      className="button danger"
      autoFocus={false}
      onClick={async () => {
        try {
          await call("deleteRole", { roleId: role.id, expectedRevision: role.revision });
          back(role.scope === "project" && role.projectId ? { scope: "project", projectId: role.projectId } : from);
          notify(`${role.name} deleted. Agents that used it keep their copy.`);
        } catch (error) {
          notify(errorMessage(error), { tone: "warn" });
        }
      }}
    >
      Delete role
    </button>
  );
}
function openDelete(dialog: DialogApiLike, role: RoleView, from: RoleReturn) {
  dialog.open({
    title: `Delete ${role.name}?`,
    className: "ro-dialog",
    body: <DeleteBody role={role} />,
    footer: (
      <>
        <button type="button" className="button" autoFocus onClick={() => openEditor(dialog, { role, from })}>
          Keep it
        </button>
        <DeleteButton role={role} from={from} />
      </>
    ),
  });
}

/* ---------- Import ---------- */
const LAB_WORDS: Record<string, RegExp> = {
  anthropic: /claude|opus|sonnet|haiku|anthropic/,
  openai: /gpt|openai|codex|\bo[134]\b/,
  google: /gemini|google/,
  deepseek: /deepseek/,
  moonshot: /kimi|moonshot/,
  alibaba: /qwen|alibaba/,
  zai: /glm|z-?ai|zhipu/,
  mistral: /mistral|devstral|codestral/,
  xai: /grok|x-?ai/,
  cursor: /composer|cursor/,
};
type Yaml = string | boolean | string[] | Record<string, string | boolean | string[]>;
function yaml(value: string): string | boolean | string[] {
  const v = String(value).trim();
  if (!v) return "";
  if (/^\[.*\]$/.test(v))
    return v
      .slice(1, -1)
      .split(",")
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
      .filter(Boolean);
  if (v === "true" || v === "false") return v === "true";
  return v.replace(/^['"]|['"]$/g, "");
}
function frontmatter(text: string) {
  const match = String(text)
    .replace(/\r/g, "")
    .match(/^\s*---\n([\s\S]*?)\n---[ \t]*\n?([\s\S]*)$/);
  if (!match) return null;
  const meta: Record<string, Yaml> = {};
  let key: string | null = null;
  for (const line of (match[1] ?? "").split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const top = line.match(/^([\w.-]+):\s*(.*)$/);
    const item = line.match(/^\s+-\s+(.*)$/);
    const nested = line.match(/^\s+([\w.-]+):\s*(.*)$/);
    if (top) {
      key = top[1] ?? "";
      meta[key] = yaml(top[2] ?? "");
    } else if (item && key) {
      const current = meta[key];
      const list = Array.isArray(current) ? current : [];
      list.push(String(yaml(item[1] ?? "")));
      meta[key] = list;
    } else if (nested && key) {
      const current = meta[key];
      const map = current && typeof current === "object" && !Array.isArray(current) ? current : {};
      map[nested[1] ?? ""] = yaml(nested[2] ?? "");
      meta[key] = map;
    }
  }
  return { meta, body: match[2] ?? "" };
}
const human = (text: string) => {
  const words = String(text).replace(/[-_]+/g, " ").trim();
  return words ? (words[0]?.toUpperCase() ?? "") + words.slice(1) : "";
};
function mapModel(raw: unknown, prefs: Prefs) {
  const text = String(raw || "").trim();
  if (!text || /^(inherit|default)$/i.test(text))
    return {
      model: { mode: "default" },
      note: text ? `“${text}” → your default model` : "No model in the file → your default model",
    };
  const lower = text.toLowerCase();
  const labs = new Set(MODELS.map((m) => m.lab));
  const exact = MODELS.find((m) => m.id.toLowerCase() === lower);
  const lab = exact?.lab ?? Object.entries(LAB_WORDS).find(([id, re]) => labs.has(id) && re.test(lower))?.[0];
  if (!lab)
    return { model: { mode: "fixed", source: "", id: "" }, note: `“${text}” isn’t in the catalog → choose a model` };
  const words = lower.split(/[^a-z0-9.]+/).filter((w) => w.length > 1);
  const score = (id: string) => words.filter((w) => id.toLowerCase().includes(w)).length;
  const match =
    exact ??
    MODELS.filter((m) => m.lab === lab).sort(
      (a, b) => score(b.id) - score(a.id) || Number(b.tier === "deep") - Number(a.tier === "deep"),
    )[0]!;
  const offering = Object.keys(SOURCES).filter((id) => SOURCES[id]?.models.includes(match.id));
  const source =
    offering.find((id) => SOURCES[id]?.kind === "tool" && connectionStatus(prefs, id) === "connected") ??
    (offering.includes("veltic") ? "veltic" : (offering[0] ?? ""));
  return {
    model: { mode: "fixed", source, id: match.id },
    note: `“${text}” → ${match.id}${exact ? "" : " (closest in the catalog)"}`,
  };
}
interface Parsed {
  format: string;
  name: string;
  purpose: string;
  model: { mode: string; source?: string; id?: string };
  modelNote: string;
  tools: string[];
  builtins: string[];
  unknown: string[];
  mode: string;
  rules: string[];
}
export function parseRole(text: string, prefs: Prefs): Parsed | { error: string } {
  const front = frontmatter(text);
  if (!front)
    return {
      error: String(text).trim() ? "This doesn’t start with a --- frontmatter block. Paste the whole agent file." : "",
    };
  const { meta, body } = front;
  const tools = meta.tools;
  const toolsMap = tools && typeof tools === "object" && !Array.isArray(tools) ? tools : null;
  const format =
    toolsMap || /^(subagent|primary|all)$/.test(String(meta.mode ?? "")) || String(meta.model ?? "").includes("/")
      ? "opencode"
      : Array.isArray(tools)
        ? "copilot"
        : "claude";
  const listed = toolsMap
    ? Object.keys(toolsMap).filter((k) => toolsMap[k] !== false)
    : Array.isArray(tools)
      ? tools
      : String(tools ?? "")
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
  const words: Array<[RegExp, string]> = [
    [/github/i, "github"],
    [/linear/i, "linear"],
    [/sentry/i, "sentry"],
    [/figma/i, "figma"],
    [/postgres|database|\bdb\b|sql/i, "postgres"],
    [/web ?fetch|web ?search|browser|playwright|^fetch$/i, "browser"],
  ];
  const builtin =
    /^(read|grep|glob|bash|edit|multiedit|write|ls|list|todowrite|notebookedit|codebase|search|editfiles|runcommands|runtasks|problems|changes|usages|terminal|patch)$/i;
  const found: string[] = [];
  const builtins: string[] = [];
  const unknown: string[] = [];
  for (const t of listed) {
    const hit = words.find(([re]) => re.test(t))?.[1];
    if (hit) {
      if (!found.includes(hit)) found.push(hit);
    } else if (builtin.test(t)) builtins.push(t);
    else unknown.push(t);
  }
  const edits = toolsMap
    ? toolsMap.write !== false || toolsMap.edit !== false
    : !listed.length || listed.some((t) => /^(edit|multiedit|write|editfiles|patch|notebookedit)$/i.test(t));
  const clean = (s: string) =>
    s
      .replace(/[*_`]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const lines = body
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  const bullets = lines
    .filter((l) => /^([-*•]|\d+[.)])\s+/.test(l))
    .map((l) => clean(l.replace(/^([-*•]|\d+[.)])\s+/, "")));
  const prose = lines.filter((l) => !/^([-*•]|\d+[.)])\s+/.test(l)).join(" ");
  const rules = (bullets.length ? bullets : prose.split(/(?<=[.!?])\s+/).map(clean))
    .filter((r) => r.length > 3)
    .slice(0, 12)
    .map((r) => r.slice(0, 280));
  const description = clean(String(meta.description ?? ""));
  const name =
    human(String(meta.name ?? "")) || human(description.split(/\s+/).slice(0, 3).join(" ")) || "Imported role";
  const mapped = mapModel(meta.model, prefs);
  return {
    format,
    name: name.slice(0, 40),
    purpose: (description.split(/(?<=[.!?])\s/)[0] || prose.split(/(?<=[.!?])\s/)[0] || "").slice(0, 120),
    model: mapped.model,
    modelNote: mapped.note,
    tools: found,
    builtins,
    unknown,
    mode: edits ? "" : "plan",
    rules,
  };
}
const importText = signal("");
function ImportPreview({ parsed }: { parsed: Parsed | { error: string } | null }) {
  if (!parsed)
    return <p className="ro-preview-empty">Paste an agent file, or use a sample, to see what Veltic understood.</p>;
  if ("error" in parsed)
    return (
      <p className="pr-status warn">
        <Icon name="alert" size={13} />
        <span>{parsed.error}</span>
      </p>
    );
  const role: AnyRole = {
    ...EMPTY,
    name: parsed.name,
    purpose: parsed.purpose,
    model: parsed.model,
    rules: parsed.rules.map((text, i) => ({ id: String(i), text })),
    tools: parsed.tools,
    mode: parsed.mode,
  };
  const rows: Array<[string, string]> = [
    ["Detected", `${ROLE_FORMATS[parsed.format]} agent file`],
    ["Model", parsed.modelNote],
    [
      "Tools",
      [
        toolNames(role, "name"),
        parsed.builtins.length ? `${parsed.builtins.join(", ")} are built into every workspace` : "",
        parsed.unknown.length ? `Not available in Veltic yet: ${parsed.unknown.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join(". ") || "None",
    ],
    ["Work mode", parsed.mode === "plan" ? "Plan · the file allows no edits" : "Project default"],
    ["Rules", ruleCount(role)],
  ];
  return (
    <div className="ro-preview-card">
      <p className="ro-preview-name">
        <RoleGlyph role={role} />
        <span>
          <strong>{parsed.name}</strong>
          <small>{parsed.purpose || "No description in the file"}</small>
        </span>
      </p>
      <dl className="ro-facts">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {parsed.rules.length > 0 && (
        <ol className="ro-rules-list">
          {parsed.rules.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
function ImportBody({ from }: { from: RoleReturn }) {
  const text = importText.use();
  const prefs = useMe().data?.prefs ?? {};
  const projects = useProjects().data ?? [];
  const notify = useNotify();
  const [scope, setScope] = useState(
    from.scope === "project" && from.projectId ? `project:${from.projectId}` : "personal",
  );
  const parsed = text.trim() ? parseRole(text, prefs) : null;
  const submit = async () => {
    const result = parseRole(text, prefs);
    if ("error" in result) return notify(result.error || "Paste an agent file first.", { tone: "warn" });
    const projectId = scope.startsWith("project:") ? scope.slice(8) : null;
    try {
      const role = await call("saveRole", {
        projectId,
        expectedRevision: 0,
        role: {
          name: result.name,
          purpose: result.purpose,
          color: "violet",
          icon: "",
          model: result.model,
          rules: result.rules.map((t) => ({ text: t })),
          tools: result.tools,
          skills: [],
          mode: result.mode,
          limit: null,
          target: "",
          from: null,
          imported: result.format,
        },
      });
      notify(
        `Imported ${role.name} from a ${ROLE_FORMATS[result.format]} file.${result.model.mode === "fixed" && !result.model.source ? " Choose its model before using it." : ""}`,
      );
      importText.set("");
      back(projectId ? { scope: "project", projectId } : { scope: "personal" });
    } catch (error) {
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  return (
    <div className="ro-content ro-import">
      <form
        id="ro-import-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="st-intro">
          Paste a Claude Code subagent, a GitHub Copilot <code>.agent.md</code> or an OpenCode agent file. Veltic reads
          its name, description, model, tools and rules; nothing runs.
        </p>
        <div className="ro-import-grid">
          <div>
            <StField label="Agent file">
              <textarea
                name="source"
                id="ro-import-source"
                rows={12}
                spellCheck={false}
                placeholder={"---\nname: reviewer\ndescription: …\n---"}
                value={text}
                onChange={(e) => importText.set(e.target.value)}
              />
            </StField>
            <div className="ro-samples">
              <span className="meta">Use a sample:</span>
              <button
                type="button"
                className="button small ghost"
                onClick={() => {
                  importText.set(ROLE_SAMPLES.claude ?? "");
                  requestAnimationFrame(() => document.getElementById("ro-import-source")?.focus());
                }}
              >
                Claude Code subagent
              </button>
              <button
                type="button"
                className="button small ghost"
                onClick={() => {
                  importText.set(ROLE_SAMPLES.copilot ?? "");
                  requestAnimationFrame(() => document.getElementById("ro-import-source")?.focus());
                }}
              >
                Copilot agent
              </button>
            </div>
          </div>
          <section className="ro-import-preview" aria-label="What Veltic understood" aria-live="polite">
            <ImportPreview parsed={parsed} />
          </section>
        </div>
        <StField label="Save to">
          <select name="scope" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="personal">Only you</option>
            {projects.map((p) => (
              <option key={p.id} value={`project:${p.id}`}>
                Everyone in {p.name}
              </option>
            ))}
          </select>
        </StField>
      </form>
    </div>
  );
}
function ImportSubmit() {
  const text = importText.use();
  const prefs = useMe().data?.prefs ?? {};
  const parsed = text.trim() ? parseRole(text, prefs) : null;
  return (
    <button type="submit" className="button primary" form="ro-import-form" disabled={!parsed || "error" in parsed}>
      Import role
    </button>
  );
}
function openImport(dialog: DialogApiLike, from: RoleReturn) {
  importText.set("");
  dialog.open({
    title: "Import a role",
    className: "ro-dialog",
    body: <ImportBody from={from} />,
    footer: (
      <>
        <button type="button" className="button" onClick={() => back(from)}>
          Cancel
        </button>
        <ImportSubmit />
      </>
    ),
  });
}

/* ---------- Export ---------- */
const slug = (name: string) =>
  String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "role";
function roleBody(role: AnyRole) {
  const out = [`You are ${role.name}. ${role.purpose || ""}`.trim(), ""];
  if (role.rules.length) out.push(...role.rules.map((r) => `- ${r.text}`), "");
  const skills = role.skills.map((s) => ROLE_SKILLS[s]).filter((s): s is { name: string; note: string } => Boolean(s));
  if (skills.length) out.push("## Skills", "", ...skills.map((s) => `- ${s.name}: ${s.note}.`), "");
  return out.join("\n");
}
export function exportRole(role: AnyRole, format: string, model: string) {
  const lab = modelInfo(model).lab;
  const name = slug(role.name);
  const edits = role.mode !== "plan" && role.mode !== "discuss";
  const description = role.purpose || `${role.name} role from Veltic.`;
  if (format === "claude") {
    const alias =
      lab === "anthropic"
        ? (["opus", "sonnet", "haiku"].find((w) => model.toLowerCase().includes(w)) ?? "inherit")
        : "inherit";
    const tools = [
      "Read",
      "Grep",
      "Glob",
      "Bash",
      ...(edits ? ["Edit", "Write"] : []),
      ...role.tools.map((t) => ROLE_TOOLS[t]?.claude),
    ];
    return {
      path: `.claude/agents/${name}.md`,
      text: `---\nname: ${name}\ndescription: ${description}\ntools: ${tools.join(", ")}\nmodel: ${alias}\n---\n\n${roleBody(role)}`,
    };
  }
  if (format === "copilot") {
    const tools = [
      "codebase",
      "search",
      ...(edits ? ["editFiles", "runCommands"] : []),
      ...role.tools.map((t) => ROLE_TOOLS[t]?.copilot),
    ];
    return {
      path: `.github/agents/${name}.agent.md`,
      text: `---\nname: ${role.name}\ndescription: ${description}\ntools: [${tools.map((t) => `'${t}'`).join(", ")}]\n${model ? `model: ${model}\n` : ""}---\n\n${roleBody(role)}`,
    };
  }
  if (format === "opencode")
    return {
      path: `.opencode/agent/${name}.md`,
      text: `---\ndescription: ${description}\nmode: subagent\n${model ? `model: ${lab || "veltic"}/${slug(model)}\n` : ""}tools:\n  write: ${edits}\n  edit: ${edits}\n  bash: true\n---\n\n${roleBody(role)}`,
    };
  const skills = role.skills.map((s) => [s, ROLE_SKILLS[s]] as const).filter(([, s]) => s);
  const parts = [
    `<!-- AGENTS.md: add this section -->\n## Role: ${role.name}\n\n${description}\n${role.rules.length ? `\n${role.rules.map((r) => `- ${r.text}`).join("\n")}\n` : ""}`,
  ];
  if (lab === "openai")
    parts.push(`<!-- ~/.codex/config.toml: optional profile -->\n[profiles.${name}]\nmodel = "${slug(model)}"\n`);
  for (const [, s] of skills)
    if (s)
      parts.push(
        `<!-- .agents/skills/${slug(s.name)}/SKILL.md -->\n---\nname: ${slug(s.name)}\ndescription: ${s.note}.\n---\n\nUse this skill when ${role.name.toLowerCase()} work needs it: ${s.note.toLowerCase()}.\n`,
      );
  return {
    path: `AGENTS.md${skills.length ? " · .agents/skills/" : ""}`,
    text: parts.join("\n"),
    file: `${name}-codex.md`,
  };
}
const exportFormat = signal("claude");
function useResolvedModel(role: AnyRole) {
  const prefs = useMe().data?.prefs ?? {};
  const policy = usePolicy().data;
  return resolveRole(role, prefs, policy?.models ?? OPEN_POLICY, policy?.defaults.model ?? "GPT-6 Astra").model;
}
function ExportBody({ role }: { role: AnyRole }) {
  const format = exportFormat.use();
  const model = useResolvedModel(role);
  const notify = useNotify();
  const file = exportRole(role, format, model);
  return (
    <div className="ro-content ro-export" data-role={role.id}>
      <p className="st-intro">
        A copy of {role.name} in the agent file each tool reads. Veltic keeps the role; editing the copy doesn’t change
        it.
      </p>
      <div className="mem-harness ro-formats" role="radiogroup" aria-label="Export for">
        {Object.entries(ROLE_FORMATS).map(([id, name]) => (
          <button key={id} type="button" role="radio" aria-checked={id === format} onClick={() => exportFormat.set(id)}>
            {name}
          </button>
        ))}
      </div>
      <div className="ro-file">
        <header>
          <code className="ro-path">{file.path}</code>
          <div>
            <button
              type="button"
              className="button small ghost"
              onClick={() => {
                const fail = () => notify("Copy isn’t available here. Select the text instead.", { tone: "warn" });
                if (navigator.clipboard?.writeText)
                  navigator.clipboard.writeText(file.text).then(() => notify("Copied the file."), fail);
                else fail();
              }}
            >
              <Icon name="copy" size={13} />
              Copy
            </button>
            <button
              type="button"
              className="button small ghost"
              onClick={() => {
                const link = document.createElement("a");
                link.href = URL.createObjectURL(new Blob([file.text], { type: "text/markdown" }));
                link.download = ("file" in file && file.file) || file.path.split("/").pop() || "role.md";
                link.click();
                setTimeout(() => URL.revokeObjectURL(link.href), 1000);
                notify(`Downloaded ${link.download}.`);
              }}
            >
              <Icon name="download" size={13} />
              Download
            </button>
          </div>
        </header>
        <pre className="ro-code" tabIndex={0} aria-label={`Exported ${ROLE_FORMATS[format]} file`}>
          <code>{file.text}</code>
        </pre>
      </div>
    </div>
  );
}
function openExport(dialog: DialogApiLike, role: AnyRole, from: RoleReturn) {
  dialog.open({
    title: `Export ${role.name}`,
    className: "ro-dialog",
    body: <ExportBody role={role} />,
    footer: (
      <button type="button" className="button primary" onClick={() => back(from)}>
        Done
      </button>
    ),
  });
}

/* ---------- The agent's role ---------- */
/* The role an agent started from, as it started (roles.js roAgentDialog). Later edits to the
   role reach new agents only. */
function AgentRoleBody({ workspace, role: r }: { workspace: Workspace; role: RoleSnapshot }) {
  const projects = useProjects().data ?? [];
  const targets = roleTargets(useComputeProfile().data);
  const live = useRoles(workspace.projectId).data?.find((x) => x.id === r.id);
  const snap = r.snapshot ?? STARTERS.find((s) => s.id === r.id);
  const role: AnyRole = {
    purpose: snap?.purpose ?? "",
    model: snap?.model ?? { mode: "default" },
    rules: (snap?.rules ?? []).map((x, i) => ({ id: String(i), text: x.text })),
    tools: snap?.tools ?? [],
    skills: snap?.skills ?? [],
    mode: snap?.mode ?? "",
    limit: snap?.limit ?? null,
    target: snap?.target ?? "",
    name: r.name,
    color: r.color,
    icon: r.icon,
  };
  const audience =
    r.scope === "project"
      ? `Shared with ${projects.find((p) => p.id === r.project)?.name ?? "the project"} members`
      : r.scope === "starter"
        ? "Starter role"
        : "Your role";
  const changed = live && (live.v || 1) !== r.v;
  const facts: Array<[string, string]> = [
    ["Model", modelLabel(role)],
    ["Work mode", ROLE_WORK_MODES[role.mode] ?? ""],
    ["Spending limit", role.limit ? money(role.limit) : "Project default"],
    ["Runs on", targets[role.target] ?? ""],
    ["Tools", toolNames(role, "name") || "None"],
    [
      "Skills",
      role.skills
        .map((s) => ROLE_SKILLS[s]?.name)
        .filter(Boolean)
        .join(", ") || "None",
    ],
  ];
  return (
    <div className="ro-content">
      <p className="ro-preview-name">
        <RoleGlyph role={role} />
        <span>
          <strong>{r.name}</strong>
          <small>
            {audience} · as {workspace.name} started
          </small>
        </span>
      </p>
      {role.purpose && <p className="ro-purpose">{role.purpose}</p>}
      <dl className="ro-facts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {role.rules.length > 0 && (
        <ol className="ro-rules-list">
          {role.rules.map((x) => (
            <li key={x.id}>{x.text}</li>
          ))}
        </ol>
      )}
      <p className="meta">
        {changed
          ? `${r.name} has changed since this agent started. New agents get the new version; this one keeps its copy.`
          : "This agent keeps the role as it was when it started. Its own instructions and settings can still change."}
      </p>
    </div>
  );
}
export function openAgentRole(dialog: DialogApiLike, workspace: Workspace, onInstructions: () => void) {
  const role = (workspace.body as { role?: RoleSnapshot }).role;
  if (!role) return false;
  dialog.open({
    title: `${role.name} role`,
    className: "ro-dialog",
    body: <AgentRoleBody workspace={workspace} role={role} />,
    footer: (
      <>
        <button type="button" className="button" onClick={onInstructions}>
          View instructions
        </button>
        <button type="button" className="button primary" onClick={dialog.close}>
          Done
        </button>
      </>
    ),
  });
  return true;
}
