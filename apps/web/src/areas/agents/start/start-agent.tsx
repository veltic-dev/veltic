import { PromptField } from "./prompt-field.tsx";
import { LimitInput } from "../../../lib/limit-input.tsx";
import { useQuery } from "@tanstack/react-query";
import {
  agentModel,
  isCodingCli,
  isolationLabel,
  modelInfo,
  SOURCES,
  type Role,
  type TeammateHandoff,
  type ModelKeyProvider,
} from "@veltic/shared";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { idempotencyKey, trpc, trpcClient } from "../../../lib/api.ts";
import { Icon, type IconName } from "../../../lib/icons.tsx";
import { usePrefs, useUpdatePrefs } from "../../../lib/prefs.ts";
import { useMe, useProjects } from "../../../lib/session.ts";
import { useNotify } from "../../../lib/toast.tsx";
import { Glyph } from "../../../lib/ui.tsx";
import { usePrototypeSuggestion } from "../../product/data.ts";
import { useSecretDeviceSummary } from "../../secrets/data.ts";
import { refreshWorkspace } from "../hooks.ts";
import { hostIsolation, hostPlatform, hostStatus, hostTools, useHosts } from "../../settings/host-compute.tsx";
import { computeName, useComputeProfile } from "../../settings/compute-data.ts";
import { AutomationFields, problem, toWhen, valuesOf, whenText } from "../../settings/automations.tsx";
import { useAutomation } from "../../settings/open.tsx";
import { money } from "../util.ts";
import { providerName, useProviderKeys } from "../../settings/provider-keys.tsx";
import {
  agentDefaults,
  classify,
  company,
  connection,
  costRows,
  defaultChoice,
  defaultRole,
  defaultsLine,
  findRole,
  hosted,
  isDefault,
  known,
  resolveRole,
  roleModelLabel,
  roleOptions,
  useChoiceData,
  roleRuleCount,
  roleSkills,
  roleTarget,
  roleTools,
  roleWorkMode,
  RUN_KINDS,
  spec,
  statusLabel,
  suggestion,
  type Choice,
  type Resolved,
  type Task,
} from "./choices.ts";
import { useCollaborationMutation } from "../../teams/data.ts";
import { LabMark, ModelPicker, useConnectInPlace, usePendingConnection } from "./model-picker.tsx";

/* Start an agent (mockups-mvp/app.js newAgent with roles.js, providers.js, compute.js,
   automations.js, settings.js and workflows.js additions): the work on the left; how it
   runs, where, and what it costs on the right. Creates a private workspace and lands in it. */
export interface StartOptions {
  handoff?: TeammateHandoff | undefined;
  projectId?: string | undefined;
  taskId?: string | undefined;
  repoId?: string | undefined;
  productSuggestion?: { id: string; revision: number } | undefined;
  /* Prefills, e.g. "Reconcile in my workspace" from a diverged repository. */
  name?: string | undefined;
  prompt?: string | undefined;
}
interface Hooks {
  onStarted: (workspaceId: string) => void;
  openSettings: (section: "roles" | "compute") => void;
}

const RUN_ICONS: Record<keyof typeof RUN_KINDS, IconName> = { managed: "globe", cloud: "building", machine: "monitor" };

function Warn({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <p className="pr-status warn">
      <Icon name="alert" size={13} />
      <span>{children}</span>
      {action}
    </p>
  );
}

export function StartAgentForm({
  projectId: fixedProject,
  taskId,
  repoId,
  productSuggestion,
  name: initialName,
  prompt: initialPrompt,
  handoff,
  onStarted,
  openSettings,
}: StartOptions & Hooks) {
  const prototype = usePrototypeSuggestion();
  const prefs = usePrefs();
  const keys = useProviderKeys();
  const me = useMe();
  const notify = useNotify();
  const updatePrefs = useUpdatePrefs();
  const startHandoff = useCollaborationMutation("startHandoff");
  const connect = useConnectInPlace();
  const pendingSource = usePendingConnection();
  const projects = useProjects();
  const [projectId, setProjectId] = useState(fixedProject ?? "");
  const project = projects.data?.find((p) => p.id === (projectId || projects.data?.[0]?.id));
  const pid = project?.id ?? "";
  const unavailableSecrets = useSecretDeviceSummary(pid || undefined).data?.unavailableOnDevices;
  useChoiceData(pid || undefined);
  const repos = useQuery({ ...trpc.repos.list.queryOptions({ projectId: pid }), enabled: Boolean(pid) });
  const tasks = useQuery({ ...trpc.board.listTasks.queryOptions({ projectId: pid }), enabled: Boolean(pid && taskId) });
  const mine = useQuery({ ...trpc.agents.listMine.queryOptions({ projectId: pid }), enabled: Boolean(pid) });
  const hosts = useHosts();
  const compute = useComputeProfile().data;
  const policy = useQuery(trpc.settings.orgPolicy.queryOptions({}));
  const task = tasks.data?.find((t) => t.id === taskId);

  const [roleId, setRoleId] = useState(defaultRole().id);
  const [roleDetails, setRoleDetails] = useState(false);
  const [resolved, setResolved] = useState<Resolved | null>(null);
  const [name, setName] = useState(initialName ?? "");
  const [prompt, setPrompt] = useState(initialPrompt ?? "");
  const [selected, setSelected] = useState<string[] | null>(null);
  const [collaborator, setCollaborator] = useState("");
  const [workflow, setWorkflow] = useState("");
  const [picked, setPicked] = useState<Choice | null>(null);
  const [hostId, setHostId] = useState<string | null>(null);
  const [makeDefault, setMakeDefault] = useState(false);
  const [limit, setLimit] = useState<number | null>(null);
  const [when, setWhen] = useState(() => valuesOf(null, true));
  const whenMode = when.mode;
  const manageAutomation = useAutomation();
  const [task4, setTask4] = useState<Task | null>(null);
  const prefilled = useRef(false);
  const busy = useRef(false);
  const startRequest = useRef({ signature: "", key: idempotencyKey() });

  const defaults = agentDefaults(project);
  const role = findRole(roleId, pid) ?? defaultRole();
  const choice = picked ?? defaultChoice(prefs, project);
  const limitValue = limit ?? defaults.limit;
  const selectedHost = hosts.data?.find((host) => host.id === hostId);
  const allowedCompute = policy.data?.compute.allowed ?? ["managed", "cloud", "machine"];
  const devices = hosts.data?.filter((host) => host.status !== "revoked") ?? [];
  const repoIds =
    (handoff
      ? repos.data?.filter((repo) => handoff.changes.some((change) => change.repo === repo.slug)).map((repo) => repo.id)
      : selected) ??
    (repoId
      ? [repoId]
      : task?.repos.length
        ? (repos.data ?? []).filter((r) => task.repos.includes(r.slug)).map((r) => r.id)
        : (repos.data ?? []).map((r) => r.id));

  useEffect(() => {
    if (!task || prefilled.current) return;
    prefilled.current = true;
    setName((n) => n || task.title);
    setPrompt((p) => p || task.description);
  }, [task]);

  /* The suggestion follows what the agent should work on, a moment after typing stops. */
  useEffect(() => {
    const timer = setTimeout(() => setTask4(classify(prompt)), 700);
    return () => clearTimeout(timer);
  }, [prompt]);

  const applyRole = (next: Role) => {
    setRoleId(next.id);
    setRoleDetails(false);
    setLimit(next.limit ?? defaults.limit);
    const res = resolveRole(next, prefs, project);
    setResolved(res);
    setPicked({ source: res.source, model: res.model });
  };
  const changeProject = (id: string) => {
    setProjectId(id);
    setSelected(null);
    setCollaborator("");
    if (!roleOptions(id).some((r) => r.id === roleId)) applyRole(defaultRole());
  };

  const s = spec(choice.source);
  const hasKey = keys.data?.availableProviders.includes(choice.source as ModelKeyProvider) ?? false;
  const status = s.kind === "api" ? (hasKey ? "connected" : "disconnected") : connection(prefs, choice.source).status;
  const unavailable = s.kind !== "tool" && !agentModel(choice.source, choice.model);
  const missingKeyMessage = `Add your ${providerName(choice.source)} key in Personal → API keys.`;
  const liveCli = me.data?.runtime?.mode === "live" && isCodingCli(choice.source);
  const suggested = suggestion(prefs, choice, task4, true);
  const defaultNow = known(choice.source) && isDefault(prefs, choice, project);

  const statusLine = (() => {
    if (!choice.source) return <Warn>Choose a model to start.</Warn>;
    if (!known(choice.source)) return <Warn>{s.name} is no longer offered. Choose another model.</Warn>;
    if (unavailable)
      return (
        <Warn
          action={
            <button
              type="button"
              className="button small"
              onClick={() => setPicked({ source: "veltic", model: "DeepSeek V4.1 Flash" })}
            >
              Use Veltic AI
            </button>
          }
        >
          {choice.model} is not available through {s.name}. Choose an available model.
        </Warn>
      );
    if (s.kind === "api" && !hasKey)
      return (
        <div>
          <Warn>{missingKeyMessage}</Warn>
          <div className="byok-start-actions">
            <a className="button small" href="/settings/personal/keys" target="_blank" rel="noreferrer">
              API keys
              <Icon name="external" size={12} />
            </a>
            <button
              type="button"
              className="button small"
              onClick={() => setPicked({ source: "veltic", model: "DeepSeek V4.1 Flash" })}
            >
              Use Veltic AI
            </button>
          </div>
        </div>
      );
    if (pendingSource === choice.source)
      return (
        <p className="pr-status pending" role="status">
          <span className="boot-spinner" aria-hidden="true" />
          <span>{s.kind === "tool" ? `Signing in to ${s.name}…` : "Saving the sample key…"}</span>
        </p>
      );
    const lines: ReactNode[] = [];
    if (liveCli)
      lines.push(
        <p key="sign-in" className="meta">
          Sign in on first run. {s.name} opens its official sign-in in this workspace.
        </p>,
      );
    else if (status === "disconnected")
      lines.push(
        s.kind === "tool" ? (
          <Warn
            key="connect"
            action={
              <button
                type="button"
                className="button small"
                aria-label={`Connect ${s.name}`}
                onClick={() => connect(choice.source)}
              >
                Connect
              </button>
            }
          >
            {s.name} isn’t connected.
          </Warn>
        ) : (
          <Warn key="connect">{missingKeyMessage}</Warn>
        ),
      );
    else if (status === "workspace")
      lines.push(
        <p className="meta" key="signin">
          Sign in to {s.name} inside the new workspace when it starts.
        </p>,
      );
    else if (status !== "connected")
      lines.push(
        <Warn key="status">
          {s.name}: {statusLabel(prefs, choice.source)}. Wait, reconnect or choose another model. Nothing switches to
          paid AI.
        </Warn>,
      );
    if (s.kind === "tool" && !hosted(choice.source) && !hostId)
      lines.push(
        <Warn key="hosted">
          {s.name} runs on compute you control until {company(s.company).name} confirms hosted use.{" "}
          {compute?.concepts === false ? "Choose one of your paired devices." : "Choose Your cloud or Your machine."}
        </Warn>,
      );
    return lines;
  })();

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy.current || !project) return;
    const warn = (message: string) => notify(message, { tone: "warn" });
    if (!choice.source) return warn("Choose a model for this agent.");
    if (unavailable) return warn(`${choice.model} is not available through ${s.name}. Choose an available model.`);
    if (s.kind === "api" && !hasKey) return warn(missingKeyMessage);
    if (!liveCli && known(choice.source) && choice.source !== "veltic" && status === "disconnected")
      return warn(`Connect ${s.name} first, or choose another model.`);
    if (
      !known(choice.source) ||
      !SOURCES[choice.source]!.models.includes(choice.model) ||
      !["connected", "workspace"].includes(status)
    )
      return warn("Choose an available model and a connected way to run it.");
    if (!hosted(choice.source) && !hostId)
      return warn(
        `${s.name} can’t run on ${computeName(compute)} yet. ${compute?.concepts === false ? "Choose one of your paired devices." : "Choose Your cloud or Your machine."}`,
      );
    if (!allowedCompute.includes(hostId ? "machine" : "managed"))
      return warn("Your organization has turned off that kind of compute. Choose another place to run.");
    if (hostId && (!selectedHost || selectedHost.status !== "online"))
      return warn(
        selectedHost
          ? `${selectedHost.name} is ${selectedHost.status === "paused" ? "paused from hosting" : "offline"}. Choose an online device.`
          : "That device is no longer available. Choose another place to run.",
      );
    if (!repoIds.length) return warn("Choose at least one repository.");
    if (whenMode !== "now") {
      const issue =
        problem(
          when,
          (repos.data ?? []).filter((r) => r.github).map((r) => r.id),
        ) ??
        (prompt.trim().length < 3
          ? ["Describe what each run should do.", "prompt"]
          : prompt.trim().length > 1200
            ? ["Keep what each run should do under 1,200 characters.", "prompt"]
            : null);
      if (issue) {
        document.querySelector<HTMLElement>(`#new-agent-form [name="${issue[1]}"]`)?.focus();
        return warn(issue[0]);
      }
    }
    busy.current = true;
    try {
      const input = {
        projectId: project.id,
        ...(task ? { taskId: task.id } : {}),
        name: name.trim(),
        prompt: prompt.trim(),
        source: choice.source,
        model: choice.model,
        roleId: role.id,
        repoIds,
        workMode: (role.mode || defaults.mode) as "build" | "plan" | "discuss",
        limit: limitValue,
        target: hostId ? ("machine" as const) : ("managed" as const),
        ...(hostId ? { hostId } : {}),
        ...(collaborator ? { collaboratorId: collaborator } : {}),
        ...(workflow ? { workflow: workflow as "signin" | "csv" | "filters" } : {}),
        idempotencyKey: idempotencyKey(),
      };
      const signature = JSON.stringify({ ...input, idempotencyKey: undefined });
      if (startRequest.current.signature !== signature) startRequest.current = { signature, key: idempotencyKey() };
      input.idempotencyKey = startRequest.current.key;
      const {
        projectId: _projectId,
        taskId: _taskId,
        repoIds: _repoIds,
        collaboratorId: _collaboratorId,
        ...agent
      } = input;
      if (whenMode !== "now") {
        const result = await trpcClient.settings.startAutomation.mutate({
          ...input,
          automation: {
            action: when.action,
            when: toWhen(when),
            perRun: when.perRun,
            cap: when.cap,
            report: when.report,
          },
        });
        const repoName = (repos.data ?? []).find((r) => r.id === when.repo)?.name ?? "";
        notify(`Automation created · ${whenText(result.automation.when, repoName)}. No runs until then.`, {
          undo: () => manageAutomation(result.workspace.id),
          undoLabel: "Manage automation",
        });
        if (makeDefault && !defaultNow)
          updatePrefs.mutate({ aiDefault: { source: choice.source, model: choice.model } });
        refreshWorkspace(result.workspace.id);
        onStarted(result.workspace.id);
        return;
      }
      const workspace = handoff
        ? await startHandoff.mutateAsync({
            handoffId: handoff.id,
            expectedRevision: handoff.revision,
            agent,
            idempotencyKey: input.idempotencyKey,
          })
        : productSuggestion
          ? (
              await prototype.mutateAsync({
                ...input,
                suggestionId: productSuggestion.id,
                expectedRevision: productSuggestion.revision,
              })
            ).workspace
          : await trpcClient.agents.start.mutate(input);
      if (makeDefault && !defaultNow) updatePrefs.mutate({ aiDefault: { source: choice.source, model: choice.model } });
      refreshWorkspace(workspace.id);
      onStarted(workspace.id);
    } catch (error) {
      warn(error instanceof Error ? error.message : "The agent couldn’t start. Try again.");
    } finally {
      busy.current = false;
    }
  };

  const others = roleOptions(pid);
  return (
    <form
      id="new-agent-form"
      className="na-form"
      data-task={task?.id ?? ""}
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          e.currentTarget.requestSubmit();
        }
      }}
    >
      {handoff && startHandoff.isPending && (
        <p className="meta" role="status">
          Starting your agent from the published files…
        </p>
      )}
      <div className="na-work">
        {fixedProject && project ? (
          <p className="agent-project-context">
            <Glyph project={project} size="small" />
            <span>{project.name} · private workspace</span>
            <Icon name="lock" size={12} />
          </p>
        ) : (
          <label className="field">
            <span>Project</span>
            <select name="project" id="agent-project" value={pid} onChange={(e) => changeProject(e.target.value)}>
              {(projects.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <fieldset className="ro-start" id="ro-start">
          <legend>Start from</legend>
          <div className="ro-chips">
            {others.map((r) => (
              <label key={r.id} className="ro-chip" title={r.purpose}>
                <input
                  type="radio"
                  name="role"
                  value={r.id}
                  checked={r.id === role.id}
                  onChange={() => applyRole(r)}
                  aria-label={
                    r.scope === "project"
                      ? `${r.name}, shared with ${project?.name ?? "the project"} members`
                      : undefined
                  }
                />
                <Glyph project={{ color: r.color || "violet", icon: r.icon, mark: r.name.charAt(0) }} size="small" />
                <span>{r.name}</span>
                {r.scope === "project" && (
                  <span className="ro-chip-shared" aria-hidden="true">
                    <Icon name="users" size={11} />
                  </span>
                )}
              </label>
            ))}
            <button type="button" className="ro-chip-new" onClick={() => openSettings("roles")}>
              <Icon name="plus" size={12} />
              New role…
            </button>
          </div>
          <div className="ro-summary-slot" aria-live="polite">
            <RoleSummary
              role={role}
              resolved={resolved}
              details={roleDetails}
              onDetails={() => setRoleDetails((o) => !o)}
              onClear={() => applyRole(defaultRole())}
              now={(() => {
                const r = resolveRole(role, prefs, project);
                if (r.blocked) return `${r.blocked.model} is off in ${me.data?.accountName ?? "your organization"}`;
                return r.source ? `${r.model} · ${spec(r.source).name}` : "Nothing you can use fits yet";
              })()}
            />
          </div>
        </fieldset>
        <label className="field">
          <span>Name</span>
          <input
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Build the billing page"
            required
            maxLength={70}
          />
        </label>
        <PromptField
          value={prompt}
          onChange={(next) => {
            setPrompt(next);
            setWhen((w) => (w.promptIsTemplate ? { ...w, promptIsTemplate: false } : w));
          }}
        />
        <div className="field na-repos">
          <span>Repositories</span>
          <div id="agent-repos">
            {repos.data?.length ? (
              repos.data.map((r) => (
                <label key={r.id} className="check-option">
                  <input
                    type="checkbox"
                    name="repos"
                    value={r.id}
                    checked={repoIds.includes(r.id)}
                    disabled={Boolean(handoff)}
                    onChange={(e) =>
                      setSelected(e.target.checked ? [...repoIds, r.id] : repoIds.filter((id) => id !== r.id))
                    }
                  />
                  <span>
                    {r.name}
                    <small>{r.stack}</small>
                  </span>
                </label>
              ))
            ) : repos.isSuccess ? (
              <p>Add a repository to this project first.</p>
            ) : null}
          </div>
        </div>
        <label className="field">
          <span>Connect one of your agents (optional)</span>
          <select
            name="collaborator"
            disabled={Boolean(handoff)}
            id="agent-collaborator"
            value={collaborator}
            onChange={(e) => setCollaborator(e.target.value)}
          >
            <option value="">Work independently</option>
            {(mine.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.model}
              </option>
            ))}
          </select>
        </label>
        <p className="meta na-work-note">
          A connected agent receives the task context and the selected repository scope.
        </p>
        <details className="wf-details">
          <summary>Interactive example (optional)</summary>
          <p>Explore how the agent changes a sample app.</p>
          <label className="field">
            <span>Example workflow</span>
            <select name="workflow" value={workflow} onChange={(e) => setWorkflow(e.target.value)}>
              <option value="">Start with a conversation</option>
              <option value="signin">Email sign-in</option>
              <option value="csv">CSV import</option>
              <option value="filters">Dashboard filters</option>
            </select>
          </label>
        </details>
      </div>
      <section className="na-run" aria-label="How it runs">
        <div className="na-model">
          <ModelPicker value={choice} onChange={setPicked} />
          <div className="pr-model-status" aria-live="polite">
            {statusLine}
          </div>
          <div className="pr-suggest-slot" aria-live="polite">
            {suggested && (
              <div className="pr-suggest">
                <LabMark lab={modelInfo(suggested.model).lab} />
                <p>
                  <span className="pr-suggest-head">
                    <span className="np-tag suggested">
                      <Icon name="sparkles" size={11} />
                      Suggested
                    </span>
                    <strong>{suggested.model}</strong>
                  </span>
                  <small>{suggested.why}</small>
                </p>
                <button
                  type="button"
                  className="button small"
                  aria-label={`Use ${suggested.model}`}
                  onClick={() => setPicked({ source: suggested.source, model: suggested.model })}
                >
                  Use
                </button>
              </div>
            )}
          </div>
          <label className="pr-default-check" hidden={defaultNow || !known(choice.source)}>
            <input
              type="checkbox"
              name="aiDefault"
              checked={makeDefault && !defaultNow}
              onChange={(e) => setMakeDefault(e.target.checked)}
            />
            <span>Make this my default for new agents</span>
          </label>
          <p className="pr-default-note meta" hidden={!defaultNow}>
            <Icon name="check" size={12} />
            Your default for new agents
          </p>
        </div>
        <div className="na-where">
          <fieldset className="cm-run-picker">
            <legend>Where should this run?</legend>
            {(Object.keys(RUN_KINDS) as Array<keyof typeof RUN_KINDS>)
              .filter((kind) => kind !== "cloud" || compute?.concepts !== false)
              .map((kind) => {
                const k = RUN_KINDS[kind];
                const managed = kind === "managed";
                const ownOnly = managed && choice.source && !hosted(choice.source);
                const ready = !compute || ["configured", "connected"].includes(compute.status);
                const available = managed && !ownOnly && ready && allowedCompute.includes("managed");
                return (
                  <div
                    key={kind}
                    className={`cm-run-option ${managed && !hostId ? "is-selected" : ""} ${available ? "" : "is-unavailable"}`}
                    data-kind={kind}
                  >
                    <label className="cm-run-main">
                      <input
                        type="radio"
                        name="executionTarget"
                        value={managed ? "managed" : ""}
                        checked={managed && !hostId}
                        disabled={!available}
                        onChange={() => setHostId(null)}
                      />
                      <span className="cm-kind-mark" aria-hidden="true">
                        <Icon name={RUN_ICONS[kind]} size={15} />
                      </span>
                      <span className="cm-run-copy">
                        <strong>{k.name}</strong>
                        <small>
                          {kind === "machine"
                            ? "Pair a device with Veltic Host"
                            : kind === "cloud"
                              ? "Cloud connection flows are concepts"
                              : k.copy}
                        </small>
                        {managed && compute && compute.mode === "live" && (
                          <small>
                            {compute.operatorLabel} · {isolationLabel(compute.isolation)}
                          </small>
                        )}
                      </span>
                    </label>
                    <span className="cm-run-side">
                      {ownOnly ? (
                        <span className="cm-run-state warn">Not with {s.name}</span>
                      ) : !allowedCompute.includes(kind) ? (
                        <span className="cm-run-state warn">Turned off</span>
                      ) : managed && !ready ? (
                        <span className="cm-run-state offline">
                          {compute?.status === "offline" ? "Runner offline" : "Runner not enrolled"}
                        </span>
                      ) : managed ? (
                        <span className="cm-run-state online ">
                          <Icon name="check" size={12} />
                          {compute?.status === "connected" ? "Connected" : "Online"}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="button small"
                          aria-label={`Connect ${k.name}`}
                          onClick={() => openSettings("compute")}
                        >
                          Connect
                        </button>
                      )}
                    </span>
                  </div>
                );
              })}
            {devices.map((host) => {
              const disabled = host.status !== "online" || !allowedCompute.includes("machine");
              const reason = !allowedCompute.includes("machine")
                ? "Your organization has turned off your machines"
                : host.status === "paused"
                  ? "Hosting is paused. Resume it in Compute."
                  : host.status === "offline"
                    ? "Offline. Open Veltic Host on this device."
                    : hostTools(host);
              return (
                <div
                  key={host.id}
                  className={`cm-run-option cm-host-run ${hostId === host.id ? "is-selected" : ""} ${disabled ? "is-unavailable" : ""}`}
                  data-kind="machine"
                >
                  <label className="cm-run-main">
                    <input
                      type="radio"
                      name="executionTarget"
                      value={host.id}
                      checked={hostId === host.id}
                      disabled={disabled}
                      onChange={() => setHostId(host.id)}
                      aria-describedby={`host-choice-${host.id}`}
                      aria-label={host.name}
                    />
                    <span className="cm-kind-mark" aria-hidden="true">
                      <Icon name="monitor" size={15} />
                    </span>
                    <span className="cm-run-copy">
                      <strong>{host.name}</strong>
                      <small id={`host-choice-${host.id}`}>
                        {hostPlatform(host)} · {reason}
                      </small>
                      <small>{hostIsolation(host)}</small>
                      {unavailableSecrets !== undefined && unavailableSecrets > 0 && (
                        <small>
                          {unavailableSecrets} {unavailableSecrets === 1 ? "secret sent" : "secrets sent"} only to hosts{" "}
                          {unavailableSecrets === 1 ? "isn't" : "aren't"} available on devices yet
                        </small>
                      )}
                    </span>
                  </label>
                  <span className="cm-run-side">
                    <span className={`cm-run-state ${host.status === "paused" ? "offline" : host.status}`}>
                      {hostStatus(host)}
                    </span>
                  </span>
                </div>
              );
            })}
            {hosts.isPending && (
              <p className="meta" role="status">
                Loading your devices…
              </p>
            )}
            {hosts.error && (
              <p className="form-error" role="alert">
                Could not load your devices. Refresh to try again.
              </p>
            )}
            <button
              type="button"
              className="link-button cm-host-refresh"
              disabled={hosts.isFetching}
              onClick={() => void hosts.refetch()}
            >
              {hosts.isFetching ? "Refreshing devices…" : "Refresh devices"}
            </button>
            <p className="meta cm-run-foot">
              {selectedHost
                ? `The workspace will run on ${selectedHost.name}.`
                : `The workspace will run on ${computeName(compute)}.`}{" "}
              Only your own workspaces run on your devices.
            </p>
          </fieldset>
        </div>
        <div className="au-start">
          {!handoff && !productSuggestion && pid && (
            <AutomationFields
              start
              projectId={pid}
              values={{ ...when, prompt }}
              onChange={(next) => {
                setWhen(next);
                if (next.prompt !== prompt) setPrompt(next.prompt);
              }}
            />
          )}
        </div>
        <label className="na-limit">
          <span id="na-limit-label">Spending limit</span>
          <LimitInput value={limitValue} onChange={(v) => setLimit(Number(v))} />
        </label>
        <div className="na-cost" aria-live="polite">
          <h3>What this costs</h3>
          <dl>
            {costRows(choice, limitValue, compute).map(([term, value, note]) => {
              if (hostId && term === "Compute") {
                value = "Your device";
                note = `No Veltic compute charge · ${hostIsolation(selectedHost)}`;
              }
              if (hostId && term === "Limit")
                note = "Model usage counts toward this limit. Device hosting has no Veltic compute charge.";
              return (
                <div key={term}>
                  <dt>{term}</dt>
                  <dd>
                    <strong>{value}</strong>
                    {note && <small>{note}</small>}
                  </dd>
                </div>
              );
            })}
            {whenMode !== "now" && when.action !== "task" && (
              <WhenCosts plan={s.kind === "tool"} perRun={when.perRun} cap={when.cap} />
            )}
          </dl>
        </div>
        {project && <p className="st-default-source meta">{defaultsLine(project)}</p>}
      </section>
    </form>
  );
}

function RoleSummary({
  role,
  resolved,
  details,
  onDetails,
  onClear,
  now,
}: {
  role: Role;
  resolved: Resolved | null;
  details: boolean;
  onDetails: () => void;
  onClear: () => void;
  now: string;
}) {
  const org = useMe().data?.accountName ?? "your organization";
  const warn = resolved?.blocked ? (
    <Warn>
      This role’s model, {resolved.blocked.model} through {spec(resolved.blocked.source).name}, isn’t allowed in {org}.
      Choose a model to continue.
    </Warn>
  ) : resolved?.none ? (
    <Warn>No model you can use fits this role. Choose one to continue.</Warn>
  ) : null;
  const isDefaultRole = role.id === defaultRole().id;
  if (isDefaultRole && role.starter) return warn;
  const bits = [
    roleRuleCount(role),
    roleTools(role),
    role.mode && role.mode !== "build" ? `${roleWorkMode(role)} mode` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const facts: Array<[string, string]> = [
    ["Model", `${roleModelLabel(role)}${role.model?.mode && role.model.mode !== "fixed" ? ` · now ${now}` : ""}`],
    ["Work mode", roleWorkMode(role)],
    ["Spending limit", role.limit ? money(role.limit) : "Project default"],
    ["Runs on", roleTarget(role)],
    ["Tools", roleTools(role, "name") || "None"],
    ["Skills", roleSkills(role)],
  ];
  return (
    <>
      <div className="ro-summary" key={role.id}>
        <p>
          <Glyph project={{ color: role.color || "violet", icon: role.icon, mark: role.name.charAt(0) }} size="small" />
          <span>
            <strong>{role.name}</strong> role · {bits}
          </span>
        </p>
        <div className="ro-summary-actions">
          <button
            type="button"
            className="link-button"
            aria-expanded={details}
            aria-controls="ro-details"
            onClick={onDetails}
          >
            Details
          </button>
          {!isDefaultRole && (
            <button
              type="button"
              className="link-button"
              aria-label={`Clear role and use ${defaultRole().name}`}
              onClick={onClear}
            >
              Clear
            </button>
          )}
        </div>
      </div>
      {warn}
      <div className="ro-details" id="ro-details" hidden={!details}>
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
            {role.rules.map((r) => (
              <li key={r.id}>{r.text}</li>
            ))}
          </ol>
        )}
      </div>
    </>
  );
}

/* ---------- When should it run? (automations.js) ---------- */
function WhenCosts({ plan, perRun, cap }: { plan: boolean; perRun: number; cap: number }) {
  return (
    <>
      <div className="au-cost">
        <dt>Each run</dt>
        <dd>
          <strong>Stops at {money(perRun)}</strong>
          <small>
            {plan ? "Veltic compute; your plan covers the model" : "Model use and compute; work so far is saved"}
          </small>
        </dd>
      </div>
      <div className="au-cost">
        <dt>Each month</dt>
        <dd>
          <strong>Pauses at {money(cap)}</strong>
          <small>The automation pauses; the agent stays</small>
        </dd>
      </div>
    </>
  );
}
