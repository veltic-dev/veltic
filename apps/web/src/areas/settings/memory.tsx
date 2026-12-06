import { useQuery } from "@tanstack/react-query";
import {
  MEM_BUDGET,
  MEM_HIDDEN,
  lintInstruction,
  ruleError,
  type EffectiveLayer,
  type InstructionIssue,
  type InstructionLayer,
  type InstructionsView,
  type Project,
} from "@veltic/shared";
import { useEffect, useRef, useState } from "react";
import { trpc } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { Icon, type IconName } from "../../lib/icons.tsx";
import { useProjects } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { CommitSha } from "../../lib/ui.tsx";
import { call, errorMessage, useInstructions, useOrg } from "./data.ts";
import { StRow, useStForm } from "./parts.tsx";
import { go } from "./routing.ts";
import type { DialogApiLike } from "./signal.ts";
import { setStatus, type SettingsScope } from "./store.ts";
import { useAddSecret } from "../secrets/open.tsx";

/* Layered instructions (mockups-mvp/memory.js): Organization → Project → Repository AGENTS.md
   → Personal (everywhere, then per project) → Role → This agent. More specific layers win,
   except Required organization rules. Lint warns about conflicts, duplicates and long rules
   and refuses credentials and hidden characters; suggestions change nothing until accepted. */
export const MEM_HARNESSES = {
  claude: {
    name: "Claude Code",
    compiled: "Written to the workspace’s managed CLAUDE.md. Claude Code reads it with each repository’s AGENTS.md.",
  },
  codex: {
    name: "Codex",
    compiled: "Written to ~/.codex/AGENTS.md inside the workspace. Codex reads it before each repository’s AGENTS.md.",
  },
  agents: {
    name: "Other CLIs",
    compiled:
      "Written to a managed AGENTS.md above your repositories. Copilot CLI, Cursor CLI, Grok Build, Antigravity CLI, Vibe CLI and Kiro CLI read it with each repository’s AGENTS.md.",
  },
  api: { name: "API model", compiled: "Sent as the system prompt, in this order, for Veltic AI and your API keys." },
} as const;
type Harness = keyof typeof MEM_HARNESSES;
const MEM_TOPICS: Array<Record<string, RegExp>> = [
  { npm: /\bnpm\b/, pnpm: /\bpnpm\b/, yarn: /\byarn\b/, bun: /\bbun\b/ },
  { tabs: /\btabs?\b/, spaces: /\bspaces?\b/ },
  { jest: /\bjest\b/, vitest: /\bvitest\b/ },
  { conventional: /conventional commits?|\bfeat:/, plain: /without (a )?prefix|no prefix/ },
  { single: /single quotes?/, double: /double quotes?/ },
];
export const clip = (text: string, max: number) => {
  const s = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : s;
};
const tokens = (text: string) => Math.ceil(String(text || "").length / 4);
function polarity(text: string) {
  const t = String(text).toLowerCase();
  return MEM_TOPICS.map((topic) => {
    const pos = new Set<string>();
    const neg = new Set<string>();
    for (const [option, re] of Object.entries(topic)) {
      const m = re.exec(t);
      if (!m) continue;
      const before = t.slice(Math.max(0, m.index - 24), m.index);
      (/\b(not|never|no|don’t|don't|avoid|instead of|rather than|or)\b[^.]*$/.test(before) ? neg : pos).add(option);
    }
    return { pos, neg };
  });
}
export function conflicts(a: string, b: string) {
  const pa = polarity(a);
  const pb = polarity(b);
  return pa.some((x, i) => {
    const y = pb[i]!;
    const clash = [...x.pos].some((o) => y.neg.has(o)) || [...y.pos].some((o) => x.neg.has(o));
    const differ = x.pos.size && y.pos.size && ![...x.pos].some((o) => y.pos.has(o));
    return clash || Boolean(differ);
  });
}

/* ---------- Layers ---------- */
export interface LayerInfo {
  key: string;
  kind: string;
  name: string;
  audience: string;
  icon: IconName;
  rank: number;
  editable: boolean;
  private: boolean;
}
interface Rule {
  id: string;
  text: string;
  required?: boolean | undefined;
}
export function useMemory() {
  const view = useInstructions().data;
  const org = useOrg().data;
  const projects = useProjects().data ?? [];
  const project = (id: string | undefined) => projects.find((p) => p.id === id);
  const info = (key: string): LayerInfo => {
    if (key === "org")
      return {
        key,
        kind: "Organization",
        name: org?.name ?? "Organization",
        audience: `Everyone in ${org?.name ?? "the organization"}`,
        icon: "layers",
        rank: 0,
        editable: Boolean(org?.isOwner),
        private: false,
      };
    if (key.startsWith("project:")) {
      const p = project(key.slice(8));
      return {
        key,
        kind: "Project",
        name: p?.name ?? "Project",
        audience: `Shared with ${p?.name} members`,
        icon: "folder",
        rank: 1,
        editable: true,
        private: false,
      };
    }
    if (key.startsWith("repo:")) {
      const r = view?.repos.find((x) => x.id === key.slice(5));
      return {
        key,
        kind: "Repository",
        name: `${r?.name}/AGENTS.md`,
        audience: "Published in Git · changed through review",
        icon: "git",
        rank: 2,
        editable: false,
        private: false,
      };
    }
    if (key.startsWith("roledef:")) {
      const p = project(key.split(":")[2]);
      return {
        key,
        kind: "Role",
        name: "This role",
        audience: p ? `Shared with ${p.name} members` : "Only you",
        icon: "bookmark",
        rank: 4.5,
        editable: true,
        private: !p,
      };
    }
    const p = project(key.split(":")[1]);
    return {
      key,
      kind: p ? `Personal · ${p.name}` : "Personal",
      name: p ? `You, in ${p.name}` : "You, everywhere",
      audience: "Only you",
      icon: "user",
      rank: p ? 4 : 3,
      editable: true,
      private: true,
    };
  };
  const layer = (key: string) => view?.layers.find((l) => l.key === key);
  const rulesOf = (key: string): Rule[] => {
    if (key.startsWith("repo:")) {
      const r = view?.repos.find((x) => x.id === key.slice(5));
      return (r?.rules ?? []).map((text, i) => ({ id: `${r?.id}-${i}`, text }));
    }
    return layer(key)?.rules ?? [];
  };
  /* Rules from other layers that apply alongside the layer being edited. */
  const neighbours = (key: string) => {
    const ids = new Set(["org"]);
    const addProject = (pid: string) => {
      ids.add(`project:${pid}`);
      for (const r of view?.repos.filter((x) => x.projectId === pid) ?? []) ids.add(`repo:${r.id}`);
    };
    if (key === "org") projects.forEach((p) => addProject(p.id));
    else if (key.startsWith("project:")) addProject(key.slice(8));
    else if (key.startsWith("personal:")) {
      addProject(key.slice(9));
      ids.add("personal");
    } else if (key.startsWith("roledef:")) {
      const pid = key.split(":")[2];
      if (pid) addProject(pid);
      ids.add("personal");
    }
    ids.delete(key);
    return [...ids].flatMap((id) => rulesOf(id).map((r) => ({ ...r, layer: info(id) })));
  };
  const issues = (text: string, key: string): InstructionIssue[] => {
    const list = lintInstruction(text);
    const own = info(key);
    const norm = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
    for (const other of neighbours(key)) {
      if (norm(other.text) === norm(text)) {
        list.push({
          level: "info",
          kind: "duplicate",
          message: `Already in ${other.layer.kind} · ${other.layer.name}.`,
        });
        continue;
      }
      if (!conflicts(text, other.text)) continue;
      const verdict = other.required
        ? "The Required rule wins."
        : other.layer.rank > own.rank
          ? `${other.layer.kind} wins where both apply.`
          : "This rule wins where both apply.";
      list.push({
        level: "warn",
        kind: "conflict",
        message: `May conflict with ${other.layer.kind} · ${other.layer.name}${other.required ? " (Required)" : ""}: “${clip(other.text, 90)}” ${verdict}`,
      });
    }
    return list;
  };
  return { view, org, projects, info, layer, rulesOf, issues };
}

const memWhen = (at: string) => {
  const days = Math.floor((Date.now() - new Date(at).getTime()) / 86_400_000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : `${days} days ago`;
};
export function Issues({ issues, onStrip }: { issues: InstructionIssue[]; onStrip?: () => void }) {
  const addSecret = useAddSecret();
  return (
    <>
      {issues.map((i, n) => (
        <p key={n} className={`mem-issue ${i.level}`}>
          <Icon name={i.level === "error" ? "alert" : i.level === "warn" ? "info" : "check"} size={11} />
          <span>{i.message}</span>
          {i.kind === "secret" && (
            <button type="button" className="link-button" onClick={() => addSecret()}>
              Add as a secret
            </button>
          )}
          {i.kind === "hidden" && onStrip && (
            <button type="button" className="link-button" onClick={onStrip}>
              Remove them
            </button>
          )}
        </p>
      ))}
    </>
  );
}
/* One-line rules in auto-growing fields with lint under each (memory.js memRuleRow). */
export function RuleRows({
  rules,
  onRules,
  layerKey,
  editable,
  allowRequired,
  issues,
}: {
  rules: Rule[];
  onRules: (next: Rule[]) => void;
  layerKey: string;
  editable: boolean;
  allowRequired: boolean;
  issues: (text: string, key: string) => InstructionIssue[];
}) {
  const list = useRef<HTMLOListElement>(null);
  const focus = useRef<number | null>(null);
  useEffect(() => {
    if (focus.current === null) return;
    const fields = list.current?.querySelectorAll<HTMLTextAreaElement>("textarea");
    const target = fields?.[Math.min(focus.current, (fields?.length ?? 1) - 1)];
    focus.current = null;
    if (target) target.focus();
  });
  const set = (i: number, patch: Partial<Rule>) => onRules(rules.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  return (
    <ol className="mem-rules" ref={list}>
      {rules.map((rule, i) => (
        <li key={rule.id} className="mem-rule" data-rule={rule.id}>
          <textarea
            name={`rule-${i}`}
            rows={1}
            maxLength={400}
            aria-label={`Rule ${i + 1}`}
            readOnly={!editable}
            value={rule.text}
            onChange={(e) => set(i, { text: e.target.value })}
          />
          {allowRequired && (
            <label className="mem-required" title="Required rules apply everywhere and can’t be overridden">
              <input
                type="checkbox"
                name={`req-${i}`}
                checked={Boolean(rule.required)}
                disabled={!editable}
                onChange={(e) => set(i, { required: e.target.checked })}
              />
              <Icon name="lock" size={11} />
              <span>Required</span>
            </label>
          )}
          {editable && (
            <button
              type="button"
              className="icon-button"
              aria-label={`Remove rule ${i + 1}`}
              onClick={() => {
                focus.current = i;
                onRules(rules.filter((_, n) => n !== i));
              }}
            >
              <Icon name="close" size={13} />
            </button>
          )}
          <div className="mem-issues" aria-live="polite">
            <Issues
              issues={issues(rule.text.replace(/\s+/g, " ").trim(), layerKey)}
              onStrip={() => set(i, { text: rule.text.replace(MEM_HIDDEN, "") })}
            />
          </div>
        </li>
      ))}
    </ol>
  );
}

let fresh = 0;
export const newRule = (): Rule => ({ id: `new-${++fresh}`, text: "" });
/* One layer's editor (memory.js memEditor). */
export function LayerEditor({
  layerKey,
  title,
  note,
  allowRequired = false,
  rules,
  onRules,
  layer,
}: {
  layerKey: string;
  title: string;
  note?: string;
  allowRequired?: boolean;
  rules: Rule[];
  onRules: (next: Rule[]) => void;
  layer: InstructionLayer | undefined;
}) {
  const memory = useMemory();
  const info = memory.info(layerKey);
  const notify = useNotify();
  const editable = info.editable;
  const count = rules.reduce((sum, r) => sum + tokens(r.text), 0);
  const headingId = `mem-h-${layerKey.replace(/:/g, "-")}`;
  const history = layer?.history ?? [];
  const current = history.at(-1)?.v;
  const restore = async (v: number) => {
    if (!layer) return;
    const [kind, projectId] = layerKey === "org" ? ["organization"] : layerKey.split(":");
    try {
      await call("saveInstructions", {
        layer: (kind === "org" ? "organization" : kind) as "organization" | "project" | "personal",
        ...(projectId ? { projectId } : {}),
        rules: [],
        restore: v,
        expectedRevision: layer.revision,
      });
      setStatus("");
      notify(`Restored version ${v}. The previous version stays in history.`);
    } catch (error) {
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  return (
    <section className="mem-editor" data-layer={layerKey} aria-labelledby={headingId}>
      <header>
        <h3 id={headingId}>{title}</h3>
        <span className="meta">
          {info.private && <Icon name="lock" size={11} />}
          {info.audience} · v{layer?.version ?? 0} · ≈ {count} tokens
        </span>
      </header>
      {note && <p className="st-help">{note}</p>}
      <RuleRows
        rules={rules}
        onRules={onRules}
        layerKey={layerKey}
        editable={editable}
        allowRequired={allowRequired}
        issues={memory.issues}
      />
      {rules.length ? null : <p className="mem-empty">No rules yet.</p>}
      {editable && (
        <button type="button" className="button small ghost mem-add" onClick={() => onRules([...rules, newRule()])}>
          <Icon name="plus" size={13} />
          Add a rule
        </button>
      )}
      {history.length > 0 && (
        <details className="mem-history">
          <summary>
            History · {history.length} {history.length === 1 ? "version" : "versions"}
          </summary>
          <ol>
            {[...history].reverse().map((h) => (
              <li key={h.v}>
                <span>
                  <strong>v{h.v}</strong> · {h.byName} · {memWhen(h.at)}
                </span>
                <span className="meta">{h.summary}</span>
                {h.v === current ? (
                  <span className="meta">Current</span>
                ) : editable ? (
                  <button type="button" className="button small ghost" onClick={() => void restore(h.v)}>
                    Restore v{h.v}
                  </button>
                ) : null}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

/* ---------- Settings sections ---------- */
type Layers = Record<string, Rule[]>;
const layerTarget = (key: string) => {
  if (key === "org") return { layer: "organization" as const };
  const [kind, projectId] = key.split(":");
  return { layer: kind as "project" | "personal", ...(projectId ? { projectId } : {}) };
};
/* Saves every changed, editable layer in the form; refuses credentials and hidden characters. */
export async function saveLayers(
  values: Layers,
  baseline: Layers,
  view: InstructionsView | undefined,
  notify: ReturnType<typeof useNotify>,
) {
  for (const rules of Object.values(values))
    for (const rule of rules) {
      const text = rule.text.replace(/\s+/g, " ").trim();
      const error = text && ruleError(text);
      if (!error) continue;
      const field = [...document.querySelectorAll<HTMLTextAreaElement>(".mem-rule textarea")].find(
        (t) => t.value.replace(/\s+/g, " ").trim() === text,
      );
      field?.focus();
      notify(
        error.kind === "secret"
          ? "Remove the credential before saving. Keep secrets in app setup."
          : "Remove the hidden characters before saving.",
        { tone: "warn" },
      );
      return false;
    }
  try {
    for (const [key, rules] of Object.entries(values)) {
      const clean = rules
        .map((r) => ({ text: r.text.replace(/\s+/g, " ").trim(), required: Boolean(r.required) }))
        .filter((r) => r.text);
      const before = (baseline[key] ?? []).map((r) => ({ text: r.text, required: Boolean(r.required) }));
      if (JSON.stringify(clean) === JSON.stringify(before)) continue;
      const layer = view?.layers.find((l) => l.key === key);
      await call("saveInstructions", { ...layerTarget(key), rules: clean, expectedRevision: layer?.revision ?? 0 });
    }
  } catch (error) {
    notify(errorMessage(error), { tone: "warn" });
    return false;
  }
  return true;
}
function useLayerForm(formKey: string, keys: string[]) {
  const memory = useMemory();
  const loaded = memory.view ? (Object.fromEntries(keys.map((k) => [k, memory.rulesOf(k)])) as Layers) : undefined;
  const form = useStForm<Layers>(formKey, loaded);
  return { memory, form, loaded };
}

export function OrganizationInstructions({ formKey, onSaved }: { formKey: string; onSaved: () => void }) {
  const { memory, form } = useLayerForm(formKey, ["org"]);
  const notify = useNotify();
  if (!form.values) return null;
  const values = form.values;
  return (
    <InstructionsForm
      scope="organization"
      onSubmit={async () => {
        if (await saveLayers(values, form.baseline ?? {}, memory.view, notify)) {
          form.saved();
          onSaved();
        }
      }}
      readonly={!memory.org?.isOwner}
    >
      <p className="st-intro">
        Every agent in {memory.org?.name} starts with these. Mark a rule Required to stop projects and people from
        overriding it.
      </p>
      <LayerEditor
        layerKey="org"
        title="Organization instructions"
        allowRequired
        rules={values.org ?? []}
        onRules={(rules) => form.update({ org: rules })}
        layer={memory.layer("org")}
      />
      <p className="st-help">
        Hard limits such as credentials, network access and protected branches are enforced by the workspace itself, not
        by instructions.
      </p>
    </InstructionsForm>
  );
}

export function ProjectInstructions({
  project,
  formKey,
  onSaved,
}: {
  project: Project;
  formKey: string;
  onSaved: () => void;
}) {
  const key = `project:${project.id}`;
  const { memory, form } = useLayerForm(formKey, [key]);
  const notify = useNotify();
  if (!form.values) return null;
  const values = form.values;
  const repos = memory.view?.repos.filter((r) => r.projectId === project.id) ?? [];
  return (
    <InstructionsForm
      scope="project"
      onSubmit={async () => {
        if (await saveLayers(values, form.baseline ?? {}, memory.view, notify)) {
          form.saved();
          onSaved();
        }
      }}
    >
      <p className="st-intro">
        Shared with everyone in {project.name}. They apply after organization rules and before each repository’s
        AGENTS.md.
      </p>
      <LayerEditor
        layerKey={key}
        title={`${project.name} instructions`}
        rules={values[key] ?? []}
        onRules={(rules) => form.update({ [key]: rules })}
        layer={memory.layer(key)}
      />
      <div className="mem-repos">
        <h3>Repository AGENTS.md</h3>
        <p className="st-help">Kept in Git with the code and changed through review.</p>
        {repos.map((r) => (
          <div className="st-row" key={r.id}>
            <div>
              <strong>{r.name}</strong>
              <p>{r.rules.length ? `${r.rules.length} rules` : "No AGENTS.md yet"}</p>
            </div>
            <a
              className="button small"
              href={`/repositories/${r.id}${r.rules.length ? "?file=AGENTS.md" : ""}`}
              onClick={(e) => {
                e.preventDefault();
                go(`/repositories/${r.id}${r.rules.length ? "?file=AGENTS.md" : ""}`);
              }}
            >
              {r.rules.length ? "View file" : "Open repository"}
            </a>
          </div>
        ))}
      </div>
      <p className="st-help">
        <Icon name="lock" size={11} /> Personal instructions stay private to each person and aren’t shown here.
      </p>
    </InstructionsForm>
  );
}

export function RepositoryInstructions({
  repo,
}: {
  repo: { id: string; name: string; sha: string; agentsMd: string | null };
}) {
  const notify = useNotify();
  const rules = (repo.agentsMd ?? "")
    .split("\n")
    .map((line) =>
      line
        .match(/^\s*[-*]\s+(.*)$/)?.[1]
        ?.replace(/`/g, "")
        .trim(),
    )
    .filter((t): t is string => Boolean(t));
  return (
    <>
      <p className="st-intro">
        Agents working in {repo.name} read its AGENTS.md from the published branch. It lives in Git, so it changes
        through a reviewed change like any other file.
      </p>
      {rules.length ? (
        <ol className="mem-readonly">
          {rules.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ol>
      ) : (
        <p className="mem-empty">No AGENTS.md on the published branch yet.</p>
      )}
      <div className="st-related">
        <StRow
          title="AGENTS.md"
          description={
            rules.length ? (
              <>
                {rules.length} rules at <CommitSha sha={repo.sha} />
              </>
            ) : (
              "Not created yet"
            )
          }
          action={
            rules.length ? (
              <a
                className="button small"
                href={`/repositories/${repo.id}?file=AGENTS.md`}
                onClick={(e) => {
                  e.preventDefault();
                  go(`/repositories/${repo.id}?file=AGENTS.md`);
                }}
              >
                View file
              </a>
            ) : null
          }
        />
        <StRow
          title="Propose a change"
          description="Ask Veltic prepares an agent to edit it; you review the change before it merges."
          action={
            <button
              type="button"
              className="button small"
              onClick={() =>
                notify(
                  "Start an agent on the repository to change AGENTS.md. Ask Veltic in ⌘K can prepare one for you.",
                  {
                    tone: "info",
                  },
                )
              }
            >
              Propose a change
            </button>
          }
        />
      </div>
    </>
  );
}

function InstructionsForm({
  scope,
  onSubmit,
  readonly = false,
  children,
}: {
  scope: SettingsScope;
  onSubmit: () => Promise<void>;
  readonly?: boolean;
  children: React.ReactNode;
}) {
  return (
    <form
      id="st-form"
      data-scope={scope}
      data-section="instructions"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit();
      }}
    >
      <fieldset disabled={readonly}>{children}</fieldset>
    </form>
  );
}

/* Personal → Instructions: suggestions first, then Everywhere and Only in {project}. */
export function PersonalInstructions({
  formKey,
  projectId,
  onSaved,
}: {
  formKey: string;
  projectId: string | undefined;
  onSaved: () => void;
}) {
  const memory = useMemory();
  const notify = useNotify();
  const suggestions = memory.view?.suggestions ?? [];
  const fallback =
    projectId ??
    memory.projects.find((p) => suggestions.some((s) => s.projectId === p.id))?.id ??
    memory.projects[0]?.id;
  const [selected, setSelected] = useState(fallback);
  const pid = selected && memory.projects.some((p) => p.id === selected) ? selected : fallback;
  const keys = ["personal", ...(pid ? [`personal:${pid}`] : [])];
  const loaded = memory.view ? (Object.fromEntries(keys.map((k) => [k, memory.rulesOf(k)])) as Layers) : undefined;
  const form = useStForm<Layers>(`${formKey}:${pid}`, loaded);
  if (!form.values) return null;
  const values = form.values;
  const project = memory.projects.find((p) => p.id === pid);
  return (
    <InstructionsForm
      scope="personal"
      onSubmit={async () => {
        if (await saveLayers(values, form.baseline ?? {}, memory.view, notify)) {
          form.saved();
          onSaved();
        }
      }}
    >
      <p className="st-intro">
        Private to you. Veltic adds these to every agent you run, after shared rules. Teammates never see them.
      </p>
      {suggestions.length > 0 && (
        <section className="mem-suggestions" aria-label="Suggestions">
          <h3>
            Suggestions <span className="mem-count">{suggestions.length}</span>
          </h3>
          <p className="st-help">Veltic noticed these in your own work. Nothing changes until you accept one.</p>
          {suggestions.map((s) => (
            <Suggestion key={s.id} suggestion={s} dirty={form.dirty} />
          ))}
        </section>
      )}
      <LayerEditor
        layerKey="personal"
        title="Everywhere"
        rules={values.personal ?? []}
        onRules={(rules) => form.update({ personal: rules })}
        layer={memory.layer("personal")}
      />
      {project && (
        <>
          <div className="mem-project-pick">
            <label htmlFor="mem-personal-project">In a project</label>
            <select
              id="mem-personal-project"
              aria-label="Project for personal instructions"
              value={project.id}
              onChange={(e) => {
                if (form.dirty) {
                  notify("Save or discard your edits first.", { tone: "warn" });
                  return;
                }
                setSelected(e.target.value);
              }}
            >
              {memory.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <LayerEditor
            layerKey={`personal:${project.id}`}
            title={`Only in ${project.name}`}
            rules={values[`personal:${project.id}`] ?? []}
            onRules={(rules) => form.update({ [`personal:${project.id}`]: rules })}
            layer={memory.layer(`personal:${project.id}`)}
          />
        </>
      )}
    </InstructionsForm>
  );
}

function Suggestion({ suggestion: s, dirty }: { suggestion: InstructionsView["suggestions"][number]; dirty: boolean }) {
  const memory = useMemory();
  const notify = useNotify();
  const [text, setText] = useState(s.text);
  const [target, setTarget] = useState(s.layer);
  const project = memory.projects.find((p) => p.id === s.projectId);
  const targets: Array<[string, string]> = [
    ["personal", "Personal · all projects"],
    ...(project
      ? ([
          [`personal:${project.id}`, `Personal · ${project.name}`],
          [`project:${project.id}`, `${project.name} project (shared with members)`],
        ] as Array<[string, string]>)
      : []),
  ];
  const resolve = async (action: "accept" | "dismiss" | "never") => {
    if (dirty) return notify("Save or discard your edits first, then review the suggestion.", { tone: "warn" });
    const clean = text.replace(/\s+/g, " ").trim() || s.text;
    if (action === "accept" && lintInstruction(clean).some((i) => i.level === "error"))
      return notify("Remove the credential or hidden characters first.", { tone: "warn" });
    try {
      await call("resolveSuggestion", {
        suggestionId: s.id,
        action,
        ...(action === "accept" ? { text: clean, target } : {}),
      });
      const kind = memory.info(target).kind;
      notify(
        action === "accept"
          ? `Added to ${kind}${target.startsWith("project:") ? " instructions" : ""}. Applies from your next instruction.`
          : action === "never"
            ? "Veltic won’t suggest this again."
            : "Suggestion dismissed.",
      );
    } catch (error) {
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  return (
    <article className="mem-suggestion" aria-labelledby={`mem-s-why-${s.id}`}>
      <p className="mem-why" id={`mem-s-why-${s.id}`}>
        <Icon name="sparkles" size={13} />
        <span>{s.why}</span>
      </p>
      <label className="mem-s-field">
        <span>Suggested rule</span>
        <textarea
          id={`mem-s-text-${s.id}`}
          rows={1}
          maxLength={300}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="mem-s-row">
        <label className="mem-s-target">
          <span>Add to</span>
          <select id={`mem-s-target-${s.id}`} value={target} onChange={(e) => setTarget(e.target.value)}>
            {targets.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className="mem-s-actions">
          <button type="button" className="button small" onClick={() => void resolve("accept")}>
            Accept
          </button>
          <button type="button" className="button small ghost" onClick={() => void resolve("dismiss")}>
            Dismiss
          </button>
          <button type="button" className="button small ghost" onClick={() => void resolve("never")}>
            Never suggest this
          </button>
        </div>
      </div>
      <details className="mem-evidence">
        <summary>
          Why Veltic suggests this · {s.evidence.length} {s.evidence.length === 1 ? "signal" : "signals"}
        </summary>
        <ul>
          {s.evidence.map((e, i) => {
            const link = e.agentId
              ? `/agents/${e.agentId}`
              : e.taskKey && e.projectId
                ? `/projects/${e.projectId}`
                : "";
            return (
              <li key={i}>
                {link ? (
                  <a
                    href={link}
                    onClick={(ev) => {
                      ev.preventDefault();
                      go(link);
                    }}
                  >
                    {e.label}
                  </a>
                ) : (
                  <span>{e.label}</span>
                )}
                <q>{e.quote}</q>
                <span className="meta">{e.when}</span>
              </li>
            );
          })}
        </ul>
        <p className="meta">
          Learned only from your own messages, reviews and checks. Nothing from repositories or tool output.
        </p>
      </details>
    </article>
  );
}

/* ---------- Effective instructions ---------- */
interface Line {
  id: string;
  text: string;
  required?: boolean | undefined;
  layer: EffectiveLayer;
  status: "applies" | "overridden" | "ignored";
  by?: Line;
}
export function effectiveLines(layers: EffectiveLayer[]) {
  const lines: Line[] = layers.flatMap((layer) =>
    layer.rules.map((rule) => ({ ...rule, layer, status: "applies" as const })),
  );
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i]!;
      const b = lines[j]!;
      if (a.layer === b.layer || !conflicts(a.text, b.text)) continue;
      if (a.required) Object.assign(b, { status: "ignored", by: a });
      else if (b.required) Object.assign(a, { status: "ignored", by: b });
      else if (a.status === "applies") Object.assign(a, { status: "overridden", by: b });
    }
  return lines;
}
const harnessFor = (source: string): Harness =>
  source === "claude" || source === "codex"
    ? source
    : ["copilot", "cursor", "grok", "antigravity", "mistral", "kiro"].includes(source)
      ? "agents"
      : "api";
function markdown(name: string, harness: Harness, layers: EffectiveLayer[], lines: Line[]) {
  const out = [
    `# Instructions for ${name}`,
    "",
    `Compiled for ${MEM_HARNESSES[harness].name} from Veltic on ${new Date().toISOString().slice(0, 10)}. More specific layers win; Required organization rules always apply.`,
    "",
  ];
  for (const layer of layers) {
    const own = lines.filter((l) => l.layer === layer);
    if (!own.length) continue;
    out.push(`## ${layer.kind} · ${layer.name}`, "");
    for (const l of own)
      out.push(
        l.status === "applies"
          ? `- ${l.required ? "**Required:** " : ""}${l.text}`
          : `- ~~${l.text}~~ (${l.status === "ignored" ? "ignored: conflicts with a Required rule" : `overridden by ${l.by?.layer.kind}`})`,
      );
    out.push("");
  }
  return out.join("\n");
}
const harnessChoice: Record<string, Harness> = {};
function EffectiveView({
  workspaceId,
  onEdit,
}: {
  workspaceId: string;
  onEdit: (scope: SettingsScope, id: string, section: string) => void;
}) {
  const query = useQuery(trpc.settings.effectiveInstructions.queryOptions({ workspaceId }));
  const [harness, setHarness] = useState<Harness | null>(harnessChoice[workspaceId] ?? null);
  const data = query.data;
  if (!data) return <p className="meta">Loading…</p>;
  const selected = harness ?? harnessFor(data.agent.source);
  const lines = effectiveLines(data.layers);
  const applied = lines.filter((l) => l.status === "applies");
  const count = applied.reduce((sum, l) => sum + tokens(l.text), 0);
  const overridden = lines.length - applied.length;
  return (
    <div className="mem-view" id="mem-view" data-agent={workspaceId}>
      <p className="mem-lead">
        What {data.agent.name} receives, in order. More specific layers win; Required organization rules always apply.
        Credentials, network access and protected branches are enforced by the workspace, not by these words.
      </p>
      <div className="mem-harness" role="radiogroup" aria-label="Agent harness">
        {(Object.entries(MEM_HARNESSES) as Array<[Harness, { name: string }]>).map(([id, h]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={id === selected}
            onClick={() => {
              harnessChoice[workspaceId] = id;
              setHarness(id);
            }}
          >
            {h.name}
          </button>
        ))}
      </div>
      <p className="mem-compiled">
        <Icon name="file" size={12} />
        {MEM_HARNESSES[selected].compiled}
      </p>
      <div className="mem-budget">
        <span>
          <strong>{applied.length}</strong> rules apply{overridden ? ` · ${overridden} overridden or ignored` : ""}
        </span>
        <span>
          ≈ {count} of {MEM_BUDGET.toLocaleString()} tokens
        </span>
        <span className="mem-budget-bar" aria-hidden="true">
          <span style={{ width: `${Math.min(100, (count / MEM_BUDGET) * 100)}%` }} />
        </span>
      </div>
      <ol className="mem-effective">
        {data.layers.map((layer) => {
          const own = lines.filter((l) => l.layer === layer);
          const version = layer.scope === "agent" ? "" : ` · ${layer.version}`;
          return (
            <li key={layer.key} className="mem-layer">
              <header>
                <span className="mem-layer-icon" aria-hidden="true">
                  <Icon name={layer.icon as IconName} size={13} />
                </span>
                <div>
                  <strong>
                    {layer.kind}
                    {["Project", "Repository", "Organization", "Role"].includes(layer.kind) ? ` · ${layer.name}` : ""}
                  </strong>
                  <small>
                    {layer.private && <Icon name="lock" size={10} />}
                    {layer.audience}
                    {version}
                  </small>
                </div>
                {layer.scope === "repository" ? (
                  <a
                    className="link-button"
                    href={`/repositories/${layer.scopeId}?file=AGENTS.md`}
                    onClick={(e) => {
                      e.preventDefault();
                      go(`/repositories/${layer.scopeId}?file=AGENTS.md`);
                    }}
                  >
                    View file
                  </a>
                ) : layer.scope === "role" ? null : layer.scope === "agent" ? (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => onEdit("agent", layer.scopeId, "context")}
                  >
                    Edit
                  </button>
                ) : (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      onEdit(
                        layer.scope as SettingsScope,
                        layer.scope === "project" ? layer.scopeId : "",
                        "instructions",
                      )
                    }
                  >
                    {layer.editable ? "Edit" : "View"}
                  </button>
                )}
              </header>
              {own.length ? (
                <ul>
                  {own.map((line) => (
                    <li key={line.id} className={`mem-line is-${line.status}${line.required ? " is-required" : ""}`}>
                      {line.required ? (
                        <span className="mem-lock" title="Required">
                          <Icon name="lock" size={11} />
                        </span>
                      ) : (
                        <span className="mem-bullet" aria-hidden="true" />
                      )}
                      <div>
                        <p>
                          {line.status === "applies" ? "" : <span className="sr-only">Not applied: </span>}
                          {line.text}
                        </p>
                        {line.required && <span className="mem-tag">Required</span>}
                        {line.status === "overridden" && (
                          <small>
                            Overridden by {line.by?.layer.kind}: “{clip(line.by?.text ?? "", 70)}”
                          </small>
                        )}
                        {line.status === "ignored" && (
                          <small>Ignored: conflicts with a Required organization rule</small>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mem-empty">
                  {layer.scope === "repository"
                    ? "No AGENTS.md in this repository."
                    : layer.scope === "agent"
                      ? "No lines only for this agent. Add them in its Context."
                      : "Nothing here yet."}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      <p className="mem-manifest">
        <Icon name="clock" size={12} />
        {data.changed.length
          ? `Changed since this run started: ${data.changed.join(", ")}. Your next instruction uses the new version.`
          : "This is what the current run uses. Changes apply from your next instruction."}
      </p>
    </div>
  );
}
function ExportButton({ workspaceId }: { workspaceId: string }) {
  const query = useQuery(trpc.settings.effectiveInstructions.queryOptions({ workspaceId }));
  const notify = useNotify();
  return (
    <button
      className="button"
      onClick={() => {
        const data = query.data;
        if (!data) return;
        const lines = effectiveLines(data.layers);
        const link = document.createElement("a");
        link.href = URL.createObjectURL(
          new Blob(
            [
              markdown(
                data.agent.name,
                harnessChoice[workspaceId] ?? harnessFor(data.agent.source),
                data.layers,
                lines,
              ),
            ],
            {
              type: "text/markdown",
            },
          ),
        );
        link.download = `${data.agent.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-instructions.md`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        notify("Instructions exported as Markdown.");
      }}
    >
      <Icon name="download" size={13} />
      Export as Markdown
    </button>
  );
}
/* "Instructions for {agent}" (memory.js memEffectiveDialog), for the agent's owner only. */
export function openEffective(
  dialog: DialogApiLike,
  workspaceId: string,
  name: string,
  onEdit: (scope: SettingsScope, id: string, section: string) => void,
) {
  dialog.open({
    title: `Instructions for ${name}`,
    body: <EffectiveView workspaceId={workspaceId} onEdit={onEdit} />,
    footer: (
      <>
        <ExportButton workspaceId={workspaceId} />
        <button className="button primary" onClick={dialog.close}>
          Done
        </button>
      </>
    ),
  });
}
export function useEffectiveInstructions() {
  const dialog = useDialog();
  return (workspaceId: string, name: string, onEdit: (scope: SettingsScope, id: string, section: string) => void) =>
    openEffective(dialog, workspaceId, name, onEdit);
}
