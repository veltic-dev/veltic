import { LimitInput } from "../../lib/limit-input.tsx";
import { useEffect, useRef, useState } from "react";
import { AU_PER_RUN, contracts, productAgentSettings, type ProductAgentSettings } from "@veltic/shared";
import { isCode } from "../../lib/api.ts";
import { money } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useMe, useProject } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { tz } from "../settings/automations.tsx";
import { StField, useStForm } from "../settings/parts.tsx";
import { draftStore, setStatus, useSettingsState } from "../settings/store.ts";
import { useRealtimeScopes } from "../realtime/data.ts";
import {
  idempotencyKey,
  useCreateProductAgent,
  useDeleteProductAgent,
  useForgetProductMemory,
  useProductMemory,
  useProductRuns,
  useProductScorecard,
  useProductSuggestions,
  useProjectAgents,
  useRunProductAgent,
  useUpdateProductAgent,
  useProposeProductJourneys,
  type ProjectAgent,
  type ProductRun,
} from "./data.ts";
import { AGENT_KINDS, dateLabel, DAYS } from "./presentation.tsx";
import { selectProjectAgent, useProjectAgentSelection } from "./settings-state.ts";
import { useOpenSuggestion } from "./suggestion.tsx";

const selectionKey = (userId: string | undefined, projectId: string) => `${userId}:${projectId}`;
const nextLabel = (agent: ProjectAgent) => {
  if (agent.status === "paused" || !agent.nextRunAt) return "No runs while paused";
  const days = Math.max(0, Math.ceil((new Date(agent.nextRunAt).getTime() - Date.now()) / 86400_000));
  return days === 0 ? "next today" : days === 1 ? "next tomorrow" : `next in ${days} days`;
};
function AgentState({ agent }: { agent: ProjectAgent }) {
  return (
    <span className={`product-agent-state ${agent.status}`}>
      <span className="dot" />
      {agent.status === "active" ? "Active" : agent.status === "throttled" ? "Slowed down" : "Paused"}
      {agent.pauseReason && (
        <small>
          {agent.status === "throttled" ? "Few suggestions were used, so it runs every 2 weeks." : agent.pauseReason}
        </small>
      )}
    </span>
  );
}
function AgentRow({ agent, onOpen }: { agent: ProjectAgent; onOpen: () => void }) {
  const score = useProductScorecard(agent.id);
  const spent = score.data?.monthlySpentUsd ?? 0;
  const reserved = score.data?.monthlyReservedUsd ?? 0;
  return (
    <li className="product-agent-row">
      <div className="product-agent-summary">
        <Icon name={AGENT_KINDS[agent.kind].icon} size={18} />
        <div>
          <button type="button" className="product-agent-name" data-product-agent={agent.id} onClick={onOpen}>
            {agent.name}
          </button>
        </div>
        <Icon name="chevronR" size={14} />
      </div>
      <div className="product-agent-cadence">
        <p className="meta">
          {agent.settings.cadence === "weekly"
            ? `Weekly on ${DAYS[agent.settings.dayOfWeek ?? 1]}`
            : agent.settings.cadence === "daily"
              ? "Daily"
              : "Hourly"}{" "}
          · {nextLabel(agent)}
        </p>
        <AgentState agent={agent} />
      </div>
      {score.isError ? (
        <p className="meta" role="alert">
          Spend could not load.{" "}
          <button className="link-button" onClick={() => void score.refetch()}>
            Try again
          </button>
        </p>
      ) : score.isPending ? (
        <p className="meta" role="status">
          Loading spend…
        </p>
      ) : (
        <>
          <div
            className="au-budget-bar"
            role="img"
            aria-label={`${money(spent)} spent, ${money(reserved)} reserved, of ${money(agent.settings.monthlyCap)} this month`}
          >
            <span style={{ width: `${Math.min(100, ((spent + reserved) / agent.settings.monthlyCap) * 100)}%` }} />
          </div>
          <p className="product-agent-usage">
            <span>
              {money(spent)} of {money(agent.settings.monthlyCap)} this month
              {reserved > 0 && ` · ${money(reserved)} reserved`}
            </span>
            <span>
              {score.data.suggestions} suggestions · {score.data.actedOn} used
            </span>
          </p>
        </>
      )}
    </li>
  );
}

export function ProjectAgentsSettings({ projectId }: { projectId: string }) {
  useRealtimeScopes(projectId);
  const me = useMe().data;
  const project = useProject(projectId);
  const key = selectionKey(me?.userId, projectId);
  const selection = useProjectAgentSelection(key);
  const agents = useProjectAgents(projectId);
  const admin = project?.currentRole === "admin";
  const agent = agents.data?.find((a) => a.id === selection.agentId);
  if (agents.isPending)
    return (
      <p className="meta" role="status">
        Loading project agents…
      </p>
    );
  if (agents.isError)
    return (
      <div role="alert">
        <p>Project agents could not load.</p>
        <button className="button small" onClick={() => void agents.refetch()}>
          Try again
        </button>
      </div>
    );
  const back = () => {
    selectProjectAgent({ key });
    setStatus("");
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(
          selection.agentId ? `[data-product-agent="${selection.agentId}"]` : "[data-product-add]",
        )
        ?.focus(),
    );
  };
  return (
    <div className="product-agents-settings">
      {!admin && (
        <p className="notice">
          <Icon name="lock" size={13} />
          Admins manage project agents.
        </p>
      )}
      {selection.agentId || selection.kind ? (
        <>
          <button type="button" className="link-button product-back" onClick={back}>
            <Icon name="chevronR" size={12} />
            Back to agents
          </button>
          {selection.agentId && !agent ? (
            <p className="notice">This agent is no longer available.</p>
          ) : (
            <AgentDetail
              key={selection.agentId ?? selection.kind}
              projectId={projectId}
              agent={agent}
              kind={agent?.kind ?? selection.kind!}
              admin={admin}
              selectionKey={key}
            />
          )}
        </>
      ) : (
        <>
          <div className="product-section-heading">
            <h3>Project agents</h3>
            {admin && (
              <button
                type="button"
                className="button small"
                data-product-add
                onClick={() => selectProjectAgent({ key, kind: "walkthrough" })}
              >
                <Icon name="plus" size={13} />
                Add agent
              </button>
            )}
          </div>
          <p className="st-intro">
            Shared agents use the published app and repositories. Their runs, memory and spend are visible to project
            members.
          </p>
          {agents.data.length ? (
            <ul className="product-agent-list" aria-label="Project agents">
              {agents.data.map((a) => (
                <AgentRow key={a.id} agent={a} onOpen={() => selectProjectAgent({ key, agentId: a.id })} />
              ))}
            </ul>
          ) : (
            <div className="product-agents-empty">
              <Icon name="eye" size={25} />
              <h3>A fresh look at your product</h3>
              <p>Add a project agent to bring evidence-backed suggestions to your board.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

type Draft = { name: string; settings: ProductAgentSettings; revision: number };
function AgentDetail({
  projectId,
  agent,
  kind,
  admin,
  selectionKey: key,
}: {
  projectId: string;
  agent?: ProjectAgent | undefined;
  kind: ProjectAgent["kind"];
  admin: boolean;
  selectionKey: string;
}) {
  const formKey = `product-agent:${key}:${agent?.id ?? kind}`;
  useEffect(() => {
    document.querySelector<HTMLElement>(".product-back")?.focus({ preventScroll: true });
  }, []);
  const initial = {
    name: agent?.name ?? AGENT_KINDS[kind].name,
    settings: {
      dayOfWeek: 1,
      time: "09:00",
      onRelease: false,
      ...(agent?.settings ?? productAgentSettings.parse({ timezone: tz() })),
    },
    revision: agent?.revision ?? 0,
  };
  const form = useStForm<Draft>(formKey, initial);
  const values = form.values ?? initial;
  const create = useCreateProductAgent();
  const update = useUpdateProductAgent();
  const agents = useProjectAgents(projectId);
  const notify = useNotify();
  const busy = create.isPending || update.isPending;
  const [failure, setFailure] = useState("");
  const set = (patch: Partial<ProductAgentSettings>) => form.update({ settings: { ...values.settings, ...patch } });
  const submit = async () => {
    if (!admin || busy) return;
    setFailure("");
    if (kind === "competitors" && !values.settings.competitorUrls.length) {
      setFailure("Add at least one page to watch.");
      return;
    }
    if (kind === "market" && !values.settings.marketTopics.length) {
      setFailure("Add at least one topic.");
      return;
    }
    const common = { name: values.name, settings: values.settings, idempotencyKey: idempotencyKey() };
    const input = agent
      ? {
          ...common,
          agentId: agent.id,
          expectedRevision: values.revision,
          status: agent.status === "paused" ? ("paused" as const) : ("active" as const),
          reason: agent.pauseReason ?? "",
        }
      : { ...common, projectId, kind };
    const parsed = (agent ? contracts.updateProductAgent.input : contracts.createProductAgent.input).safeParse(input);
    if (!parsed.success) {
      setFailure(parsed.error.issues[0]?.message ?? "Check the agent settings.");
      return;
    }
    setStatus("Saving…");
    try {
      const next = agent
        ? await update.mutateAsync(contracts.updateProductAgent.input.parse(input))
        : await create.mutateAsync(contracts.createProductAgent.input.parse(input));
      form.saved({ name: next.name, settings: next.settings, revision: next.revision });
      selectProjectAgent({ key, agentId: next.id });
      notify(agent ? "Project agent saved." : "Project agent added.");
    } catch (error) {
      if (isCode(error, "PRECONDITION_FAILED")) {
        draftStore.clear(formKey);
        const latest = (await agents.refetch()).data?.find((row) => row.id === agent?.id);
        if (latest) form.saved({ name: latest.name, settings: latest.settings, revision: latest.revision });
        setFailure("Someone changed this agent first. The latest version is shown.");
      } else setFailure(error instanceof Error ? error.message : "The agent was not saved. Try again.");
      setStatus("");
    }
  };
  return (
    <>
      {!agent && (
        <fieldset className="product-kind-picker">
          <legend>Add agent</legend>
          {Object.entries(AGENT_KINDS).map(([id, item]) => (
            <label key={id} className="check-option product-kind-option">
              <input
                type="radio"
                name="product-kind"
                checked={id === kind}
                onChange={() => selectProjectAgent({ key, kind: id as ProjectAgent["kind"] })}
              />
              <Icon name={item.icon} size={18} />
              <span>
                <strong>{item.name}</strong>
                <span>{item.description}</span>
                <small>{item.needs}</small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {agent && (
        <div className="product-section-heading">
          <h3>{agent.name}</h3>
          <AgentState agent={agent} />
        </div>
      )}
      <form
        id="st-product-agent-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={!admin || busy}>
          <StField label="Name">
            <input
              value={values.name}
              maxLength={100}
              required
              onChange={(e) => form.update({ name: e.target.value })}
            />
          </StField>
          <div className="st-form-grid">
            <StField label="Cadence">
              <select
                value={values.settings.cadence}
                onChange={(e) => set({ cadence: e.target.value as ProductAgentSettings["cadence"] })}
              >
                {values.settings.cadence === "hourly" && <option value="hourly">Hourly</option>}
                <option value="weekly">Weekly</option>
                <option value="daily">Daily</option>
              </select>
            </StField>
            {values.settings.cadence === "weekly" && (
              <StField label="Day">
                <select
                  value={values.settings.dayOfWeek ?? 1}
                  onChange={(e) => set({ dayOfWeek: Number(e.target.value) })}
                >
                  {DAYS.map((day, i) => (
                    <option key={day} value={i}>
                      {day}
                    </option>
                  ))}
                </select>
              </StField>
            )}
            <StField
              label="Time"
              after={<small className="st-inherited-value">Times in {values.settings.timezone}</small>}
            >
              <input
                type="time"
                required
                value={values.settings.time ?? "09:00"}
                onChange={(e) => set({ time: e.target.value })}
              />
            </StField>
          </div>
          {kind === "walkthrough" && (
            <>
              <label className="check-option">
                <input type="checkbox" checked={values.settings.onRelease ?? false} disabled />
                <span>
                  On each release tag<small>Release tags are not connected yet.</small>
                </span>
              </label>
            </>
          )}
          <div className="st-form-grid">
            <StField label="Each run stops at">
              <LimitInput
                label="Each run stops at"
                value={values.settings.perRun}
                onChange={(amount) => set({ perRun: Number(amount) })}
                max={100}
                options={AU_PER_RUN}
              />
            </StField>
            <StField label="Each month pauses at">
              <LimitInput
                label="Each month pauses at"
                value={values.settings.monthlyCap}
                onChange={(v) => set({ monthlyCap: Number(v) })}
                max={10000}
              />
            </StField>
          </div>
          {kind === "walkthrough" ? (
            <Journeys projectId={projectId} agent={agent} settings={values.settings} onChange={set} />
          ) : kind === "competitors" ? (
            <Pages settings={values.settings} onChange={set} />
          ) : (
            <Topics settings={values.settings} onChange={set} />
          )}
        </fieldset>
        {failure && (
          <p className="notice warn" role="alert">
            {failure}
          </p>
        )}
      </form>
      {agent && (
        <>
          <Memory agent={agent} admin={admin} />
          <RecentRuns agent={agent} projectId={projectId} />
        </>
      )}
      <p className="meta product-shared-note">
        <Icon name="users" size={12} />
        Project budget · Veltic AI · Published code only
      </p>
    </>
  );
}

function Journeys({
  projectId,
  agent,
  settings,
  onChange,
}: {
  projectId: string;
  agent?: ProjectAgent | undefined;
  settings: ProductAgentSettings;
  onChange: (patch: Partial<ProductAgentSettings>) => void;
}) {
  const propose = useProposeProductJourneys();
  const project = useProject(projectId);
  const [failure, setFailure] = useState("");
  const latestChange = useRef(onChange);
  useEffect(() => {
    latestChange.current = onChange;
  }, [onChange]);
  return (
    <section className="product-section">
      <div className="product-section-heading">
        <h3>Journeys</h3>
        <button
          className="button small"
          type="button"
          onClick={async () => {
            setFailure("");
            try {
              const result = await propose.mutateAsync({
                ...(agent
                  ? { agentId: agent.id, expectedRevision: agent.revision }
                  : { projectId, expectedRevision: project?.revision ?? 0 }),
                idempotencyKey: idempotencyKey(),
              });
              latestChange.current({ journeys: result.journeys });
            } catch (error) {
              setFailure(error instanceof Error ? error.message : "Journeys could not be proposed. Try again.");
            }
          }}
          disabled={propose.isPending}
        >
          {propose.isPending ? "Reading the app…" : "Propose from my app"}
        </button>
      </div>
      {failure && (
        <p className="notice warn" role="alert">
          {failure}
        </p>
      )}
      <p className="st-help">Start with a proposed journey, then edit the steps for your app.</p>
      <div className="product-personas" role="group" aria-label="Personas">
        {["Phone 390 px", "Keyboard only"].map((persona) => (
          <button
            className="filter-chip"
            type="button"
            key={persona}
            aria-pressed={settings.personas.includes(persona)}
            onClick={() =>
              onChange({
                personas: settings.personas.includes(persona)
                  ? settings.personas.filter((p) => p !== persona)
                  : [...settings.personas, persona],
              })
            }
          >
            {persona}
          </button>
        ))}
      </div>
      {settings.journeys.map((journey, index) => (
        <div className="product-journey" key={index} role="group" aria-label={`Journey ${index + 1}`}>
          <div className="product-journey-heading">
            <label className="field">
              <input
                aria-label={`Journey ${index + 1} name`}
                placeholder="Journey name"
                required
                maxLength={100}
                value={journey.name}
                onChange={(e) =>
                  onChange({
                    journeys: settings.journeys.map((j, i) => (i === index ? { ...j, name: e.target.value } : j)),
                  })
                }
              />
            </label>
            <label className="field">
              <input
                aria-label={`Journey ${index + 1} starting path`}
                placeholder="Starting path"
                className="mono"
                required
                pattern="/.*"
                value={journey.path}
                maxLength={500}
                onChange={(e) =>
                  onChange({
                    journeys: settings.journeys.map((j, i) => (i === index ? { ...j, path: e.target.value } : j)),
                  })
                }
              />
            </label>
            <button
              className="icon-button"
              type="button"
              aria-label={`Remove journey ${index + 1}`}
              onClick={() => onChange({ journeys: settings.journeys.filter((_, i) => i !== index) })}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
          <ol className="product-journey-steps" aria-label={`Steps for journey ${index + 1}`}>
            {journey.steps.map((step, stepIndex) => (
              <li key={stepIndex}>
                <div className="product-journey-step">
                  <label className="field">
                    <input
                      aria-label={`Journey ${index + 1} step ${stepIndex + 1}`}
                      placeholder="What should the person do?"
                      required
                      maxLength={500}
                      value={step}
                      onChange={(e) =>
                        onChange({
                          journeys: settings.journeys.map((j, i) =>
                            i === index
                              ? { ...j, steps: j.steps.map((s, n) => (n === stepIndex ? e.target.value : s)) }
                              : j,
                          ),
                        })
                      }
                    />
                  </label>
                  <button
                    className="icon-button"
                    type="button"
                    aria-label={`Remove journey ${index + 1} step ${stepIndex + 1}`}
                    onClick={() =>
                      onChange({
                        journeys: settings.journeys.map((j, i) =>
                          i === index ? { ...j, steps: j.steps.filter((_, n) => n !== stepIndex) } : j,
                        ),
                      })
                    }
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
              </li>
            ))}
          </ol>
          <button
            className="button small ghost"
            type="button"
            aria-label={`Add step to journey ${index + 1}`}
            disabled={journey.steps.length >= 20}
            onClick={() =>
              onChange({
                journeys: settings.journeys.map((j, i) => (i === index ? { ...j, steps: [...j.steps, ""] } : j)),
              })
            }
          >
            <Icon name="plus" size={12} />
            Add step
          </button>
        </div>
      ))}
      {!settings.journeys.length && (
        <p className="meta">No journeys yet. Add the steps people take through your app.</p>
      )}
      <button
        className="button small"
        type="button"
        disabled={settings.journeys.length >= 10}
        onClick={() => onChange({ journeys: [...settings.journeys, { name: "", path: "/", steps: [] }] })}
      >
        <Icon name="plus" size={12} />
        Add journey
      </button>
    </section>
  );
}
function Pages({
  settings,
  onChange,
}: {
  settings: ProductAgentSettings;
  onChange: (patch: Partial<ProductAgentSettings>) => void;
}) {
  return (
    <section className="product-section">
      <h3>Pages to watch</h3>
      {settings.competitorUrls.map((url, i) => (
        <div className="product-url-row" key={i}>
          <StField label={`Page URL ${i + 1}`}>
            <input
              type="url"
              required
              value={url}
              maxLength={2000}
              placeholder="https://example.com/changelog"
              onChange={(e) =>
                onChange({ competitorUrls: settings.competitorUrls.map((u, n) => (n === i ? e.target.value : u)) })
              }
            />
          </StField>
          <button
            className="icon-button"
            type="button"
            aria-label={`Remove page ${i + 1}`}
            onClick={() => onChange({ competitorUrls: settings.competitorUrls.filter((_, n) => n !== i) })}
          >
            <Icon name="trash" size={14} />
          </button>
        </div>
      ))}
      <button
        className="button small"
        type="button"
        disabled={settings.competitorUrls.length >= 10}
        onClick={() => onChange({ competitorUrls: [...settings.competitorUrls, ""] })}
      >
        <Icon name="plus" size={12} />
        Add page
      </button>
    </section>
  );
}
function Topics({
  settings,
  onChange,
}: {
  settings: ProductAgentSettings;
  onChange: (patch: Partial<ProductAgentSettings>) => void;
}) {
  const [topic, setTopic] = useState("");
  const add = () => {
    if (!topic.trim() || settings.marketTopics.length >= 10) return;
    onChange({ marketTopics: [...new Set([...settings.marketTopics, topic.trim()])] });
    setTopic("");
  };
  return (
    <section className="product-section">
      <h3>Topics</h3>
      <div className="product-topic-chips">
        {settings.marketTopics.map((t) => (
          <span className="product-tag" key={t}>
            {t}
            <button
              className="icon-button"
              type="button"
              aria-label={`Remove topic ${t}`}
              onClick={() => onChange({ marketTopics: settings.marketTopics.filter((p) => p !== t) })}
            >
              <Icon name="close" size={12} />
            </button>
          </span>
        ))}
      </div>
      <div className="product-url-row">
        <StField label="Add a topic">
          <input
            maxLength={200}
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
          />
        </StField>
        <button
          type="button"
          className="button small"
          disabled={!topic.trim() || settings.marketTopics.length >= 10}
          onClick={add}
        >
          Add topic
        </button>
      </div>
    </section>
  );
}

function Memory({ agent, admin }: { agent: ProjectAgent; admin: boolean }) {
  const memory = useProductMemory(agent.id);
  const forget = useForgetProductMemory();
  const notify = useNotify();
  const entries = memory.data?.filter((m) => m.key.startsWith("rejected:")) ?? [];
  return (
    <details className="rv-disclosure product-memory">
      <summary>Memory{entries.length ? ` (${entries.length})` : ""}</summary>
      <p className="st-help">Rejected ideas and the reasons this agent remembers.</p>
      {memory.isPending ? (
        <p role="status" className="meta">
          Loading memory…
        </p>
      ) : memory.isError ? (
        <p role="alert">
          Memory could not load.{" "}
          <button className="link-button" onClick={() => void memory.refetch()}>
            Try again
          </button>
        </p>
      ) : entries.length ? (
        <ul>
          {entries.map((entry) => {
            const value = entry.value as { title?: string; reason?: string; revisitCondition?: string };
            return (
              <li key={entry.id}>
                <div>
                  <strong>{value.title ?? entry.key.slice(9).replaceAll("-", " ")}</strong>
                  <p>{value.reason ?? "Rejected idea"}</p>
                  {value.revisitCondition && <small>Bring it back if {value.revisitCondition}</small>}
                </div>
                {admin && (
                  <button
                    className="button small ghost"
                    disabled={forget.isPending}
                    onClick={async () => {
                      try {
                        await forget.mutateAsync({
                          agentId: agent.id,
                          memoryId: entry.id,
                          expectedRevision: agent.revision,
                          idempotencyKey: idempotencyKey(),
                        });
                        notify("Idea forgotten. It can be suggested again.");
                      } catch (error) {
                        notify(
                          isCode(error, "PRECONDITION_FAILED")
                            ? "This agent changed. Try again with the latest version."
                            : error instanceof Error
                              ? error.message
                              : "Memory was not changed.",
                          { tone: "warn" },
                        );
                      }
                    }}
                  >
                    Forget
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="meta">No rejected ideas yet.</p>
      )}
    </details>
  );
}
function RecentRuns({ agent, projectId }: { agent: ProjectAgent; projectId: string }) {
  const runs = useProductRuns(agent.id);
  const suggestions = useProductSuggestions(projectId);
  const open = useOpenSuggestion(projectId);
  const [view, setView] = useState<ProductRun | null>(null);
  const visible = (suggestions.data ?? []).filter((s) => view?.suggestionIds.includes(s.id));
  return (
    <section className="product-section">
      <h3>Recent runs</h3>
      {runs.isPending ? (
        <p className="meta" role="status">
          Loading runs…
        </p>
      ) : runs.isError ? (
        <p role="alert">
          Runs could not load.{" "}
          <button className="link-button" onClick={() => void runs.refetch()}>
            Try again
          </button>
        </p>
      ) : !runs.data.length ? (
        <p className="meta">No runs yet. Run this agent to check your product.</p>
      ) : (
        <ol className="product-run-list">
          {runs.data.map((run) => (
            <li key={run.id}>
              <div>
                <strong>{dateLabel(run.scheduledFor)}</strong>
                <p className="meta">
                  {run.summary || run.status} · {run.suggestionIds.length} suggestions
                </p>
              </div>
              <span
                className={`product-tag ${run.status === "succeeded" ? "healthy" : run.status === "failed" || run.status === "uncertain" ? "warn" : ""}`}
              >
                {run.status === "succeeded"
                  ? "Completed"
                  : run.status === "running"
                    ? "Running"
                    : run.status === "queued"
                      ? "Queued"
                      : run.status}
              </span>
              <span className="mono">{money(run.costUsd)}</span>
              <button
                type="button"
                className="link-button"
                onClick={() => setView(run)}
                disabled={!run.suggestionIds.length}
              >
                View suggestions
              </button>
            </li>
          ))}
        </ol>
      )}
      {view && (
        <div className="product-run-suggestions">
          <div className="product-section-heading">
            <h4>Suggestions · {dateLabel(view.scheduledFor)}</h4>
            <button className="icon-button" aria-label="Close run suggestions" onClick={() => setView(null)}>
              <Icon name="close" size={13} />
            </button>
          </div>
          {suggestions.isPending ? (
            <p className="meta" role="status">
              Loading suggestions…
            </p>
          ) : suggestions.isError ? (
            <p role="alert">
              Suggestions could not load.{" "}
              <button type="button" className="link-button" onClick={() => void suggestions.refetch()}>
                Try again
              </button>
            </p>
          ) : !visible.length ? (
            <p className="meta">No suggestions from this run.</p>
          ) : (
            visible.map((row) => (
              <button key={row.id} className="link-button" onClick={() => void open(row.id)}>
                {row.title}
                <Icon name="chevronR" size={12} />
              </button>
            ))
          )}
        </div>
      )}
    </section>
  );
}

export function ProjectAgentFooter({ projectId }: { projectId: string }) {
  const me = useMe().data;
  const project = useProject(projectId);
  const key = selectionKey(me?.userId, projectId);
  const selection = useProjectAgentSelection(key);
  const agents = useProjectAgents(projectId);
  const agent = agents.data?.find((a) => a.id === selection.agentId);
  const { status } = useSettingsState();
  const run = useRunProductAgent();
  const update = useUpdateProductAgent();
  const remove = useDeleteProductAgent();
  const notify = useNotify();
  const keepButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const wasDeleting = useRef(false);
  useEffect(() => {
    if (selection.deleting) keepButton.current?.focus();
    else if (wasDeleting.current)
      (deleteButton.current ?? document.querySelector<HTMLElement>("[data-product-add]"))?.focus();
    wasDeleting.current = selection.deleting === true;
  }, [selection.deleting]);
  if (project?.currentRole !== "admin" || (!agent && !selection.kind)) return null;
  const busy = run.isPending || update.isPending || remove.isPending || status === "Saving…";
  const fail = (error: unknown) => {
    void agents.refetch();
    notify(
      isCode(error, "PRECONDITION_FAILED")
        ? "Someone changed this agent first. The latest version is shown."
        : error instanceof Error
          ? error.message
          : "The change was not saved.",
      { tone: "warn" },
    );
  };
  return (
    <div className="product-agent-footer" key={selection.deleting ? "confirm" : "actions"}>
      {selection.deleting && agent ? (
        <>
          <span>Delete {agent.name}? Suggestions and tasks stay.</span>
          <button
            type="button"
            ref={keepButton}
            className="button"
            onClick={() => selectProjectAgent({ key, agentId: agent.id })}
          >
            Keep agent
          </button>
          <button
            className="button danger"
            type="button"
            disabled={busy}
            onClick={async () => {
              try {
                await remove.mutateAsync({
                  agentId: agent.id,
                  expectedRevision: agent.revision,
                  idempotencyKey: idempotencyKey(),
                });
                selectProjectAgent({ key });
                notify("Project agent deleted. Suggestions and tasks stay.");
              } catch (error) {
                fail(error);
              }
            }}
          >
            {remove.isPending ? "Deleting…" : "Delete agent"}
          </button>
        </>
      ) : (
        <>
          {agent && (
            <>
              <button
                className="button danger ghost product-delete"
                type="button"
                ref={deleteButton}
                aria-label="Delete project agent"
                disabled={busy}
                onClick={() => selectProjectAgent({ key, agentId: agent.id, deleting: true })}
              >
                <Icon name="trash" size={13} />
                Delete
              </button>
              <button
                className="button"
                type="button"
                disabled={busy || agent.status === "paused"}
                onClick={async () => {
                  try {
                    await run.mutateAsync({
                      agentId: agent.id,
                      expectedRevision: agent.revision,
                      idempotencyKey: idempotencyKey(),
                    });
                    notify("Project-agent run queued.");
                  } catch (error) {
                    fail(error);
                  }
                }}
              >
                {run.isPending ? "Queuing…" : "Run now"}
              </button>
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={async () => {
                  try {
                    await update.mutateAsync({
                      agentId: agent.id,
                      name: agent.name,
                      settings: agent.settings,
                      status: agent.status === "paused" ? "active" : "paused",
                      reason: "Paused by an Admin",
                      expectedRevision: agent.revision,
                      idempotencyKey: idempotencyKey(),
                    });
                    notify(agent.status === "paused" ? "Project agent resumed." : "Project agent paused.");
                  } catch (error) {
                    fail(error);
                  }
                }}
              >
                {agent.status === "paused" ? "Resume" : "Pause"}
              </button>
            </>
          )}
          <button className="button primary" form="st-product-agent-form" type="submit" disabled={busy}>
            {status === "Saving…" ? "Saving…" : agent ? "Save changes" : "Add agent"}
          </button>
        </>
      )}
    </div>
  );
}
