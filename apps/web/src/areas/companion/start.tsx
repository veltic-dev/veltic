import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { startAgentInput } from "@veltic/shared";
import { useRef, useState } from "react";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { LimitInput } from "../../lib/limit-input.tsx";
import { usePrefs } from "../../lib/prefs.ts";
import { useProjects } from "../../lib/session.ts";
import { refreshWorkspace } from "../agents/hooks.ts";
import { agentDefaults, defaultChoice, hosted, RUN_KINDS, type Choice } from "../agents/start/choices.ts";
import { ModelPicker } from "../agents/start/model-picker.tsx";
import { PromptField } from "../agents/start/prompt-field.tsx";
import { useHosts } from "../settings/host-compute.tsx";
import { refreshHome } from "./data.ts";
import { usePhoneSearch } from "./shell.tsx";
import { haptic, Sheet } from "./ui.tsx";

export function StartSheet({ close }: { close: () => void }) {
  const projects = useProjects();
  const prefs = usePrefs();
  const { search } = usePhoneSearch();
  const navigate = useNavigate();
  const [projectId, setProjectId] = useState(search.project ?? "");
  const available =
    projects.data?.filter((project) => !["viewer", "guest"].includes(project.currentRole ?? "viewer")) ?? [];
  const project = available.find((item) => item.id === (projectId || available[0]?.id));
  const pid = project?.id ?? "";
  const policy = useQuery(trpc.settings.orgPolicy.queryOptions({}));
  const repos = useQuery({ ...trpc.repos.list.queryOptions({ projectId: pid }), enabled: Boolean(pid) });
  const tasks = useQuery({ ...trpc.board.listTasks.queryOptions({ projectId: pid }), enabled: Boolean(pid) });
  const hosts = useHosts();
  const [taskId, setTaskId] = useState(search.task ?? "");
  const task = tasks.data?.find((item) => item.id === taskId);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [picked, setPicked] = useState<Choice | null>(null);
  const choice = picked ?? defaultChoice(prefs, project);
  const defaults = agentDefaults(project);
  const [limit, setLimit] = useState<string | null>(null);
  const [target, setTarget] = useState("managed");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef({ signature: "", key: idempotencyKey() });
  const promptValue = prompt ?? (task ? `${task.title}\n\n${task.description}`.trim() : "");
  const allowed = policy.data?.compute.allowed ?? [];
  const selectedHost = hosts.data?.find((host) => host.id === target);
  const targetAvailable =
    target === "managed"
      ? allowed.includes("managed") && hosted(choice.source)
      : allowed.includes("machine") && selectedHost?.status === "online";
  const submit = async () => {
    if (busy) return;
    if (!targetAvailable) {
      setError(`This place is no longer available. Choose an online device or ${RUN_KINDS.managed.name}.`);
      return;
    }
    const data = {
      projectId: pid,
      ...(task ? { taskId: task.id } : {}),
      name: (task?.title ?? promptValue.split(/[\n.!?]/)[0] ?? "New agent").slice(0, 70),
      prompt: promptValue,
      source: choice.source,
      model: choice.model,
      repoIds: (repos.data ?? [])
        .filter((repo) => !task?.repos.length || task.repos.includes(repo.slug))
        .map((repo) => repo.id),
      workMode: defaults.mode,
      limit: Number(limit ?? defaults.limit),
      target: target === "managed" ? "managed" : "machine",
      ...(target !== "managed" ? { hostId: target } : {}),
    };
    const parsed = startAgentInput.safeParse(data);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the fields and try again.");
      return;
    }
    const signature = JSON.stringify(parsed.data);
    if (request.current.signature !== signature) request.current = { signature, key: idempotencyKey() };
    setBusy(true);
    setError("");
    try {
      const workspace = await trpcClient.agents.start.mutate({ ...parsed.data, idempotencyKey: request.current.key });
      refreshWorkspace(workspace.id);
      void refreshHome();
      haptic();
      await navigate({ to: "/m/agents/$workspaceId", params: { workspaceId: workspace.id }, search: {} });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title="Start an agent" close={close}>
      <form
        className="cp-start-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span>Project</span>
          <select
            data-autofocus
            value={pid}
            onChange={(event) => {
              setProjectId(event.target.value);
              setTaskId("");
              setPrompt(null);
            }}
            required
          >
            {!available.length && <option value="">No projects available</option>}
            {available.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Task (optional)</span>
          <select
            value={taskId}
            onChange={(event) => {
              setTaskId(event.target.value);
              setPrompt(null);
            }}
          >
            <option value="">No task</option>
            {tasks.data?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.key} · {item.title}
              </option>
            ))}
          </select>
        </label>
        <PromptField value={promptValue} onChange={setPrompt} rows={5} />
        <ModelPicker phone value={choice} onChange={setPicked} />
        <fieldset className="cp-targets">
          <legend>Where should this run?</legend>
          {Object.entries(RUN_KINDS).map(([kind, details]) => (
            <label key={kind} className="cp-target">
              <input
                type="radio"
                name="target"
                value={kind}
                checked={target === kind}
                onChange={() => setTarget(kind)}
                disabled={kind !== "managed" || !allowed.includes("managed") || !hosted(choice.source)}
              />
              <span>
                <strong>{details.name}</strong>
                <small>
                  {kind === "managed"
                    ? !hosted(choice.source)
                      ? "This model needs your own compute"
                      : details.copy
                    : "Connect on a computer"}
                </small>
              </span>
            </label>
          ))}
          {hosts.data
            ?.filter((host) => host.status !== "revoked")
            .map((host) => (
              <label className="cp-target" key={host.id}>
                <input
                  type="radio"
                  name="target"
                  value={host.id}
                  checked={target === host.id}
                  onChange={() => setTarget(host.id)}
                  disabled={host.status !== "online" || !allowed.includes("machine")}
                />
                <span>
                  <strong>{host.name}</strong>
                  <small>{host.status === "online" ? host.os : host.status}</small>
                </span>
              </label>
            ))}
          {hosts.error && (
            <p role="alert">
              Could not load your devices.{" "}
              <button type="button" className="link-button" onClick={() => void hosts.refetch()}>
                Try again
              </button>
            </p>
          )}
        </fieldset>
        <label className="field">
          <span>Spending limit</span>
          <LimitInput value={limit ?? defaults.limit} onChange={setLimit} />
        </label>
        <p className="cp-help">The agent pauses at this limit. Your files stay.</p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button
          className="button primary cp-wide"
          disabled={busy || !pid || !repos.data?.length || !policy.data || !targetAvailable}
        >
          {busy ? "Starting…" : "Start agent"}
        </button>
      </form>
    </Sheet>
  );
}
