import { LimitInput } from "../../lib/limit-input.tsx";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  nextColor,
  isCodingCli,
  agentModel,
  NP_ORDER,
  NP_PRESETS,
  npGithub,
  npGuessIcon,
  npGuessName,
  npRepositoryProjectName,
  npGuessPreset,
  SOURCES,
  type NpPresetId,
  type Project,
} from "@veltic/shared";
import { useRef, useState } from "react";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { money } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { usePrefs } from "../../lib/prefs.ts";
import { useMe, useProjects } from "../../lib/session.ts";
import { liveMode, useLiveMode, workspaceSignIn } from "../../lib/runtime.ts";
import { computeLine, computeName, useComputeProfile } from "../settings/compute-data.ts";
import { useNotify } from "../../lib/toast.tsx";
import { MAC } from "../../shell/palette-trigger.tsx";
import { IdentityGlyph, IdentityPicker, type Identity } from "./identity-picker.tsx";
import { ModelField, sourceName, useConnections } from "./model-field.tsx";
import { defaultChoice, useChoiceData } from "../agents/start/choices.ts";
import { signal } from "../settings/signal.ts";
import { providerName } from "../settings/provider-keys.tsx";
import { GitHubRepositoryPicker } from "../github/repository-picker.tsx";

/* New project (mockups-mvp/entry.js): one prompt-first form with starter ideas, four
   starting points, a suggested name and identity, and a one-line summary of the defaults.
   Members, secrets, runners and models aren't asked first. Create lands on the new board
   with the guided first run on top. */
type Choice = { source: string; model: string };
const ORG_MODEL = "DeepSeek V4.1 Flash";
const modelFor = (source: string, preferred: string) => {
  const models = SOURCES[source]?.models ?? [];
  return models.includes(preferred) ? preferred : (models[0] ?? preferred);
};

/* A connected subscription beats metered AI unless you saved a default for new agents. In
   live mode the configured keys decide, exactly as in Start agent. */
function useDefaultChoice(): Choice {
  const prefs = usePrefs();
  const connections = useConnections();
  useChoiceData();
  const saved = prefs.aiDefault;
  if (liveMode()) return defaultChoice(prefs);
  if (saved?.source && SOURCES[saved.source])
    return { source: saved.source, model: modelFor(saved.source, saved.model) };
  const plan = Object.keys(SOURCES).find(
    (id) => SOURCES[id]!.kind === "tool" && SOURCES[id]!.hosted !== false && connections.status(id) === "connected",
  );
  return plan ? { source: plan, model: modelFor(plan, ORG_MODEL) } : { source: "veltic", model: ORG_MODEL };
}

function advancedNote(source: string, connected: boolean, liveCli: boolean) {
  if (!source) return "Choose a model for the first agent. Nothing switches to paid AI on its own.";
  const name = sourceName(source);
  if (workspaceSignIn(source))
    return `Sign in on first run. ${name} opens its official CLI sign-in inside the new workspace.`;
  if (SOURCES[source]?.hosted === false)
    return `${name} runs on compute you control. The workspace still starts here; the agent waits until you choose one of your machines or another model.`;
  if (liveCli) return `Sign in on first run. ${name} opens its official CLI sign-in in the workspace.`;
  if (!connected)
    return `${name} isn’t connected. The workspace still starts; the agent waits until you connect it. Nothing switches to paid AI.`;
  if (source === "veltic")
    return "Veltic AI counts toward the spending limit. Workspace compute is metered separately.";
  return "Your provider bills model use. Model usage and Veltic compute count toward this workspace’s limit.";
}

type CreatingState = ReturnType<typeof signal<string>>;
function NewProjectForm({
  onCreated,
  pending,
}: {
  pending: CreatingState;
  onCreated: (result: { project: Project; workspaceId: string }) => void;
}) {
  const creating = pending.use();
  const projects = useProjects();
  const live = useLiveMode();
  const compute = useComputeProfile().data;
  const notify = useNotify();
  const connections = useConnections();
  const defaults = useDefaultChoice();
  const prompt = useRef<HTMLTextAreaElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const remoteInput = useRef<HTMLInputElement>(null);
  const glyph = useRef<HTMLButtonElement>(null);
  const busy = useRef(false);
  const requestKey = useRef({ input: "", key: "" });
  const [text, setText] = useState("");
  const [preset, setPreset] = useState<NpPresetId>("fullstack");
  const [suggested, setSuggested] = useState<NpPresetId | null>(null);
  const [touched, setTouched] = useState({ preset: false, name: false, identity: false });
  const [name, setName] = useState("");
  const [hint, setHint] = useState(false);
  const [remotes, setRemotes] = useState<string[]>([]);
  const [identity, setIdentity] = useState<Identity>(() => ({
    icon: "",
    color: nextColor((projects.data ?? []).map((p) => p.color)),
    image: "",
  }));
  const [picker, setPicker] = useState<HTMLElement | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [limit, setLimit] = useState(10);
  const [advanced, setAdvanced] = useState(false);
  const current = choice ?? defaults;
  const connected = connections.status(current.source) === "connected";
  const liveCli = useMe().data?.runtime?.mode === "live" && isCodingCli(current.source);
  const spec = NP_PRESETS[preset];

  const suggest = (next: { name?: string; preset?: NpPresetId; icon?: string }) => {
    if (next.name && !touched.name) {
      setName(next.name);
      setHint(true);
    }
    if (next.preset) {
      setSuggested(next.preset);
      if (!touched.preset) setPreset(next.preset);
    }
    if (next.icon !== undefined && !touched.identity) setIdentity((v) => ({ ...v, icon: next.icon ?? "" }));
  };
  const promptChanged = (value: string) => {
    setText(value);
    const found = npGithub(value);
    if (found && !remotes.length) setRemotes([found]);
    const trimmed = value.trim();
    if (!trimmed) return;
    suggest({
      name: remotes.length ? npRepositoryProjectName(remotes) : npGuessName(trimmed, found),
      preset: found ? "repo" : npGuessPreset(trimmed),
      icon: npGuessIcon(trimmed),
    });
  };

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy.current) return;
    const fields = [prompt.current, remoteInput.current, nameInput.current];
    for (const f of fields) f?.setCustomValidity("");
    const trimmed = text.trim();
    const selectedRemotes = remotes;
    const repoName = selectedRemotes[0] ?? "";
    if (preset === "repo" && !selectedRemotes.length) {
      notify("Choose at least one GitHub repository to import.");
      remoteInput.current?.focus();
      return;
    }
    let finalName = name.trim();
    if (!finalName) {
      finalName = preset === "repo" ? npRepositoryProjectName(selectedRemotes) : npGuessName(trimmed, repoName);
      if (finalName && nameInput.current) {
        /* The field must hold the guess before its validity is read. */
        nameInput.current.value = finalName;
        setName(finalName);
      }
    }
    if (preset !== "repo" && trimmed.length < 3)
      prompt.current?.setCustomValidity("Describe what you want to build, in a sentence or two.");
    if (preset === "repo" && selectedRemotes.some((remote) => !npGithub(remote))) {
      remoteInput.current?.setCustomValidity(
        "Enter GitHub repositories as owner/repository or github.com links, separated by commas.",
      );
      remoteInput.current?.reportValidity();
      remoteInput.current?.focus();
      return;
    }
    if (!finalName) nameInput.current?.setCustomValidity("Give the project a name.");
    const invalid = fields.find((f) => f && !f.checkValidity());
    if (invalid) {
      invalid.reportValidity();
      invalid.focus();
      return;
    }
    if (!current.source) {
      setAdvanced(true);
      notify("Choose a model for the first agent.");
      return;
    }
    if (SOURCES[current.source]?.kind !== "tool" && !agentModel(current.source, current.model)) {
      setAdvanced(true);
      notify(`${current.model} is not available through ${sourceName(current.source)}. Choose an available model.`, {
        tone: "warn",
      });
      return;
    }
    if (SOURCES[current.source]?.kind === "api" && !connected) {
      setAdvanced(true);
      notify(`Add your ${providerName(current.source)} key in Personal → API keys.`, { tone: "warn" });
      return;
    }
    busy.current = true;
    setPicker(null);
    pending.set(finalName);
    try {
      const input = {
        name: finalName,
        prompt: trimmed,
        preset,
        remotes: preset === "repo" ? selectedRemotes : [],
        icon: identity.image ? "" : identity.icon,
        color: identity.color,
        image: identity.image,
        source: current.source,
        model: current.model,
        target: "managed",
        limit,
      };
      const fingerprint = JSON.stringify(input);
      if (requestKey.current.input !== fingerprint) requestKey.current = { input: fingerprint, key: idempotencyKey() };
      const result = await trpcClient.projects.create.mutate({ ...input, idempotencyKey: requestKey.current.key });
      onCreated(result);
    } catch (error) {
      notify(error instanceof Error ? error.message : "The project wasn’t created. Try again.", { tone: "warn" });
    } finally {
      busy.current = false;
      pending.set("");
    }
  };

  return (
    <form
      id="np-form"
      className="np"
      noValidate
      aria-busy={Boolean(creating)}
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void submit();
        }
      }}
    >
      <fieldset className="np-lock" disabled={Boolean(creating)}>
        <div className="np-hero">
          <label className="np-question" htmlFor="np-prompt">
            What do you want to build?
          </label>
          <div className="np-prompt-box">
            <textarea
              ref={(el) => {
                prompt.current = el;
                el?.setAttribute("autofocus", "");
              }}
              id="np-prompt"
              name="prompt"
              rows={3}
              maxLength={1500}
              placeholder={spec.placeholder}
              aria-describedby="np-analysis"
              value={text}
              onChange={(e) => {
                e.target.setCustomValidity("");
                promptChanged(e.target.value);
              }}
            />
            <div className="np-prompt-foot">
              <span className="np-analysis" id="np-analysis" aria-live="polite" />
              <span className="np-submit-hint" aria-hidden="true">
                <kbd>{MAC ? "⌘" : "Ctrl"}</kbd>
                <kbd>Enter</kbd> to create
              </span>
            </div>
          </div>
          <div className="np-starters" id="np-starters" aria-label="Starter ideas" hidden={Boolean(text.trim())}>
            {spec.starters.map((s) => (
              <button
                key={s}
                type="button"
                className="np-starter"
                onClick={() => {
                  promptChanged(s);
                  prompt.current?.focus();
                }}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
        <fieldset className="np-presets">
          <legend className="np-legend">Start as</legend>
          <div className="np-preset-grid" id="np-presets">
            {NP_ORDER.map((id) => {
              const p = NP_PRESETS[id];
              return (
                <label key={id} className={`np-preset ${id === preset ? "selected" : ""}`}>
                  <input
                    type="radio"
                    name="preset"
                    value={id}
                    checked={id === preset}
                    onChange={() => {
                      setPreset(id);
                      setTouched((t) => ({ ...t, preset: true }));
                    }}
                  />
                  <span className={`np-preset-icon ${id}`} aria-hidden="true">
                    <Icon name={p.icon} size={16} />
                  </span>
                  <span className="np-preset-copy">
                    <strong>{p.name}</strong>
                    <small>{p.blurb}</small>
                  </span>
                  {suggested === id && !p.recommended ? (
                    <span className="np-tag suggested">
                      <Icon name="sparkles" size={11} />
                      Suggested
                    </span>
                  ) : p.recommended ? (
                    <span className="np-tag">Recommended</span>
                  ) : null}
                </label>
              );
            })}
          </div>
          <p className="np-preset-detail" id="np-detail">
            {spec.detail}
          </p>
        </fieldset>
        <div className="np-repo" id="np-repo" hidden={preset !== "repo"}>
          {preset === "repo" && (
            <GitHubRepositoryPicker
              inputRef={remoteInput}
              value={remotes}
              live={live}
              onChange={(value) => {
                setRemotes(value);
                const suggestion = npRepositoryProjectName(value.filter((item) => npGithub(item)));
                if (suggestion) suggest({ name: suggestion });
              }}
            />
          )}
        </div>
        <div className="np-identity">
          <button
            ref={glyph}
            type="button"
            className="np-glyph id-trigger"
            aria-haspopup="dialog"
            aria-expanded={Boolean(picker)}
            aria-label="Project icon and colour"
            onClick={() => setPicker((p) => (p ? null : glyph.current))}
          >
            <IdentityGlyph value={identity} name={name || "N"} />
            <span className="id-trigger-edit" aria-hidden="true">
              <Icon name="edit" size={10} />
            </span>
          </button>
          <label className="field np-name-field">
            <span className="np-name-head">
              <span id="np-name-label">Project name</span>
              <span className="np-suggested" id="np-name-hint" hidden={!hint}>
                <Icon name="sparkles" size={11} />
                Suggested
              </span>
            </span>
            <input
              ref={nameInput}
              name="name"
              id="np-name"
              required
              maxLength={40}
              autoComplete="off"
              aria-labelledby="np-name-label"
              placeholder="Name it, or let Veltic suggest one"
              value={name}
              onChange={(e) => {
                e.target.setCustomValidity("");
                setName(e.target.value);
                setHint(false);
                setTouched((t) => ({ ...t, name: true }));
              }}
            />
          </label>
        </div>
        <IdentityPicker
          anchor={picker}
          value={identity}
          name={name}
          onChange={(next) => {
            setIdentity(next);
            setTouched((t) => ({ ...t, identity: true }));
          }}
          onClosed={() => setPicker(null)}
        />
        <div className="np-summary">
          <div className="np-summary-items" id="np-summary">
            <span>
              <Icon name="cpu" size={13} />
              {computeName(compute)}
            </span>
            <span>
              <Icon name="sparkles" size={13} />
              {current.source ? `${current.model} · ${sourceName(current.source)}` : "Choose a model"}
              {current.source && !connected && (
                <>
                  {" "}
                  <em className="np-warn">
                    {workspaceSignIn(current.source) ? "sign-in inside workspace" : "not connected"}
                  </em>
                </>
              )}
            </span>
            <span>
              <Icon name="dollar" size={13} />
              {money(limit)} limit
            </span>
            <span>
              <Icon name="lock" size={13} />
              Private
            </span>
          </div>
          <button
            type="button"
            className="np-change"
            aria-expanded={advanced}
            aria-controls="np-advanced"
            onClick={() => setAdvanced((a) => !a)}
          >
            {advanced ? "Done" : "Change"}
          </button>
        </div>
        <div className="np-advanced" id="np-advanced" hidden={!advanced}>
          <div className="np-advanced-model">
            <ModelField value={current} onChange={setChoice} label="Model for the first agent" />
          </div>
          <div className="np-advanced-grid">
            <label className="field">
              <span>Runs on</span>
              <select name="target" id="np-target" defaultValue="managed" aria-describedby="np-target-note">
                <option value="managed">{computeName(compute)}</option>
              </select>
              <small className="meta" id="np-target-note">
                {computeLine(compute)}
              </small>
            </label>
            <label className="field">
              <span>Spending limit</span>
              <LimitInput value={limit} onChange={(v) => setLimit(Number(v))} />
            </label>
          </div>
          <p className="meta np-advanced-note" id="np-advanced-note">
            {advancedNote(current.source, connected, liveCli)}
            {SOURCES[current.source]?.kind !== "tool" && !agentModel(current.source, current.model) && (
              <>
                {" "}
                {current.model} is not available through {sourceName(current.source)}. Choose an available model.
              </>
            )}
          </p>
        </div>
      </fieldset>
    </form>
  );
}

/* Imported projects open their board progress; other starting points open the private
   first-run workspace (mockups-mvp/entry.js). */
function remember(queryClient: QueryClient, project: Project) {
  queryClient.setQueryData(trpc.projects.list.queryKey({}), (all) =>
    all && !all.some((p) => p.id === project.id) ? [...all, project] : all,
  );
  void queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() });
  void queryClient.invalidateQueries({ queryKey: trpc.agents.pathKey() });
}

export function useNewProjectDialog() {
  const dialog = useDialog();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return () => {
    const pending = signal("");
    dialog.open({
      title: "New project",
      className: "np-dialog",
      body: (
        <NewProjectForm
          pending={pending}
          onCreated={({ project, workspaceId }) => {
            remember(queryClient, project);
            dialog.close();
            if (project.import) void navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
            else void navigate({ to: "/agents/$agentId", params: { agentId: workspaceId } });
          }}
        />
      ),
      footer: <NewProjectFooter pending={pending} close={dialog.close} />,
    });
  };
}
function NewProjectFooter({ pending, close }: { pending: CreatingState; close: () => void }) {
  const name = pending.use();
  return (
    <>
      <span className="sr-only" role="status">
        {name ? `Creating ${name}…` : ""}
      </span>
      <span className="np-foot-note">
        <Icon name="lock" size={12} />
        Only you, until you invite people
      </span>
      <button className="button" disabled={Boolean(name)} onClick={close}>
        Cancel
      </button>
      <button className="button primary" type="submit" form="np-form" id="np-submit" disabled={Boolean(name)}>
        {name && <span className="boot-spinner" aria-hidden="true" />}
        {name ? `Creating ${name}…` : "Create project"}
      </button>
    </>
  );
}
