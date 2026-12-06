import {
  MODELS,
  agentModel,
  type ModelKeyProvider,
  OPEN_POLICY,
  SOURCES,
  SOURCE_KINDS,
  allowedModelCount,
  isCodingCli,
  modelAllowed,
  modelInfo,
  sourceIds,
  type ModelPolicy,
  type SourceKind,
} from "@veltic/shared";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../lib/icons.tsx";
import { useMe } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { workspaceSignIn } from "../../lib/runtime.ts";
import {
  company,
  connectionStatus,
  connectionsOf,
  dollars,
  hosted,
  labCount,
  price,
  sourceSpec,
  statusLabel,
  usePrefsWhilePending,
} from "./ai.ts";
import { call, errorMessage, useOrg, usePolicy } from "./data.ts";
import { MODEL_KEY_PROVIDERS, ProviderKeyEntry, providerName, useProviderKeys } from "./provider-keys.tsx";

/* The model catalog's lab marks, the model picker and the organization's model policy
   (mockups-mvp/models.js). Lab marks are tinted letter tiles, not company logos. */
export function LabMark({ id }: { id: string }) {
  if (id === "veltic")
    return (
      <span className="md-mark veltic" aria-hidden="true">
        <img src="/favicon.svg" alt="" />
      </span>
    );
  const c = company(id);
  return (
    <span
      className={`md-mark ${c.hue === undefined ? "neutral" : ""}`}
      style={{ "--md-hue": c.hue ?? 0 } as CSSProperties}
      aria-hidden="true"
    >
      {c.mark || "?"}
    </span>
  );
}

export function via(source: string, model: string, label?: string) {
  const spec = sourceSpec(source);
  if (spec.retired) return `${spec.name} · no longer offered`;
  if (workspaceSignIn(source)) return `${spec.name} · sign in on first run inside the workspace`;
  if (source === "veltic") return `Veltic AI · ${price(model)} per M tokens`;
  if (spec.kind === "tool") return `${spec.name} · ${label || "your subscription"}`;
  return spec.name;
}
function catalogPrice(model: string) {
  return (modelInfo(model).price ?? []).map(dollars).join(" · ");
}
function TriggerInner({
  source,
  model,
  label,
  catalogOnly,
}: {
  source: string;
  model: string;
  label?: string | undefined;
  catalogOnly?: boolean;
}) {
  if (!source)
    return (
      <>
        <span className="md-mark empty" aria-hidden="true">
          <Icon name="sparkles" size={13} />
        </span>
        <span className="mp-copy">
          <strong>Choose a model</strong>
          <small>Nothing selected yet</small>
        </span>
      </>
    );
  return (
    <>
      <LabMark id={modelInfo(model).lab || sourceSpec(source).company} />
      <span className="mp-copy">
        <strong>{model}</strong>
        <small>{catalogOnly ? `Veltic AI · ${catalogPrice(model)} per M tokens` : via(source, model, label)}</small>
      </span>
    </>
  );
}

const FILTERS = { all: "All", plans: "Subscriptions", veltic: "Veltic AI", keys: "API keys" } as const;
type Filter = keyof typeof FILTERS;
const FILTER_KIND: Record<Exclude<Filter, "all">, SourceKind> = { plans: "tool", veltic: "managed", keys: "api" };
const matches = (text: string, query: string) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => text.toLowerCase().includes(w));

interface Option {
  source: string;
  model: string;
  text: string;
}
function items(query: string, filter: Filter, status: (id: string) => string, policy: ModelPolicy, liveMode: boolean) {
  const option = (source: string, model: string): Option => ({
    source,
    model,
    text: [
      model,
      company(modelInfo(model).lab).name,
      SOURCES[source]?.name,
      SOURCES[source]?.plan,
      modelInfo(model).note,
    ].join(" "),
  });
  const from = (ids: string[]) =>
    ids.flatMap((id) =>
      (SOURCES[id]?.models ?? []).filter((m) => modelAllowed(id, m, policy)).map((m) => option(id, m)),
    );
  const usable = (id: string) => !["disconnected", "pending"].includes(status(id));
  const groups = [
    {
      id: "plans",
      label: "Your subscriptions",
      options: from(sourceIds("tool").filter((id) => (liveMode ? isCodingCli(id) : usable(id)))),
    },
    { id: "veltic", label: "Veltic AI · pay as you go", options: from(["veltic"]) },
    { id: "keys", label: "Your API keys", options: from(sourceIds("api")) },
  ]
    .filter((g) => filter === "all" || g.id === filter)
    .map((g) => ({ ...g, options: g.options.filter((o) => matches(o.text, query)) }))
    .filter((g) => g.options.length);
  const connect = [
    ...(["all", "plans"].includes(filter) ? sourceIds("tool") : []),
    ...(["all", "keys"].includes(filter) ? sourceIds("api") : []),
  ]
    .filter(
      (id) =>
        !(liveMode && isCodingCli(id)) &&
        ["disconnected", "pending"].includes(status(id)) &&
        (SOURCES[id]?.kind === "tool" || SOURCES[id]?.models.some((model) => agentModel(id, model))) &&
        (SOURCES[id]?.models ?? []).some((m) => modelAllowed(id, m, policy)),
    )
    .filter((id) => {
      const s = SOURCES[id];
      return s && matches([s.name, s.plan, company(s.company).name, ...s.models].join(" "), query);
    });
  return { groups, connect };
}

/* The model picker (models.js mpField/mpOpen): a trigger and a searchable popover grouped by how
   each model is reached. Choosing calls onChange; the popover connects plans and saves API keys in
   place so a draft survives. */
export function ModelField({
  source,
  model,
  label = "Model",
  allowedModels,
  onChange,
}: {
  source: string;
  model: string;
  label?: string;
  allowedModels?: readonly string[];
  onChange: (source: string, model: string) => void;
}) {
  const prefs = usePrefsWhilePending();
  const liveCli = useMe().data?.runtime?.mode === "live" && isCodingCli(source);
  const closedAt = useRef(0);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const id = `mp-${useId().replace(/:/g, "")}`;
  return (
    <div className="mp-field">
      <span className="mp-label" id={`${id}-label`}>
        {label}
      </span>
      <button
        type="button"
        className="mp-trigger"
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        aria-labelledby={`${id}-label ${id}-value`}
        onClick={(e) => {
          const target = e.currentTarget;
          if (Date.now() - closedAt.current > 300) setAnchor((a) => (a ? null : target));
        }}
      >
        <span className="mp-trigger-inner" id={`${id}-value`}>
          <TriggerInner
            source={source}
            model={model}
            catalogOnly={Boolean(allowedModels)}
            label={liveCli ? "sign in on first run" : connectionsOf(prefs)[source]?.label}
          />
        </span>
        <Icon name="chevronD" size={14} />
      </button>
      {anchor && (
        <ModelPopover
          trigger={anchor}
          current={{ source, model }}
          allowedModels={allowedModels}
          onPick={(s, m) => {
            setAnchor(null);
            onChange(s, m);
          }}
          onClosed={() => {
            closedAt.current = Date.now();
            setAnchor(null);
          }}
        />
      )}
    </div>
  );
}

function ModelPopover({
  trigger,
  current,
  allowedModels,
  onPick,
  onClosed,
}: {
  trigger: HTMLElement;
  current: { source: string; model: string };
  allowedModels?: readonly string[] | undefined;
  onPick: (source: string, model: string) => void;
  onClosed: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const liveMode = useMe().data?.runtime?.mode === "live";
  const providerKeys = useProviderKeys();
  const [addingKey, setAddingKey] = useState<ModelKeyProvider | null>(null);
  useEffect(() => {
    if (!addingKey) input.current?.focus({ preventScroll: true });
  }, [addingKey]);
  const prefs = usePrefsWhilePending();
  const policy = usePolicy().data?.models ?? OPEN_POLICY;
  const org = useOrg().data;
  const notify = useNotify();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>(allowedModels ? "veltic" : "all");
  const [active, setActive] = useState(-1);
  const [connecting, setConnecting] = useState("");
  const status = (sid: string) =>
    providerKeys.data?.availableProviders.includes(sid as ModelKeyProvider)
      ? "connected"
      : connectionStatus(prefs, sid);
  const available = items(query, filter, status, policy, liveMode);
  const groups = allowedModels
    ? available.groups
        .map((group) => ({
          ...group,
          options: group.options.filter((option) => option.source === "veltic" && allowedModels.includes(option.model)),
        }))
        .filter((group) => group.options.length)
    : available.groups;
  const connect = allowedModels ? [] : available.connect;
  const flat = groups.flatMap((g) => g.options);
  const index =
    active < 0
      ? Math.max(
          0,
          flat.findIndex((o) => o.source === current.source && o.model === current.model),
        )
      : Math.min(active, flat.length - 1);

  useLayoutEffect(() => {
    const pop = ref.current;
    if (!pop) return;
    pop.showPopover();
    const place = () => {
      for (const key of ["top", "bottom", "left", "width", "maxHeight"] as const) pop.style[key] = "";
      if (matchMedia("(max-width: 600px)").matches) return;
      const box = trigger.getBoundingClientRect();
      const width = Math.min(460, innerWidth - 16);
      const below = innerHeight - box.bottom - 14;
      const above = box.top - 14;
      const up = below < 380 && above > below;
      pop.style.width = `${width}px`;
      pop.style.left = `${Math.max(8, Math.min(box.right - width, innerWidth - width - 8))}px`;
      pop.style.maxHeight = `${Math.min(540, up ? above : below)}px`;
      if (up) pop.style.bottom = `${innerHeight - box.top + 6}px`;
      else pop.style.top = `${box.bottom + 6}px`;
    };
    place();
    input.current?.focus({ preventScroll: true });
    const activeEl = pop.querySelector<HTMLElement>(".mp-option.is-active");
    const scroller = body.current;
    if (activeEl && scroller) {
      const offset =
        activeEl.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + scroller.scrollTop;
      if (offset <= scroller.clientHeight) scroller.scrollTop = 0;
      else activeEl.scrollIntoView({ block: "center" });
    }
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
    // Placed when it opens and on resize.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const pop = ref.current;
    if (!pop) return;
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState !== "closed") return;
      if (pop.contains(document.activeElement) || document.activeElement === document.body)
        trigger.focus({ preventScroll: true });
      onClosed();
    };
    pop.addEventListener("toggle", onToggle);
    return () => pop.removeEventListener("toggle", onToggle);
  }, [trigger, onClosed]);
  /* A connection finished while the picker is open: point at its first model. */
  const connectingStatus = connecting ? status(connecting) : "";
  useEffect(() => {
    if (!connecting || connectingStatus !== "connected") return;
    const options = [...(ref.current?.querySelectorAll<HTMLElement>(".mp-option") ?? [])];
    const at = options.findIndex((o) => o.dataset.source === connecting);
    if (at >= 0) setActive(at);
    setConnecting("");
  }, [connecting, connectingStatus]);
  useEffect(() => {
    ref.current?.querySelector(".mp-option.is-active")?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const close = () => ref.current?.hidePopover();
  const pick = (o: Option) => {
    if (!allowedModels && SOURCES[o.source]?.kind !== "tool" && !agentModel(o.source, o.model)) return;
    close();
    onPick(o.source, o.model);
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (addingKey) return setAddingKey(null);
      return close();
    }
    if (e.key === "Tab") {
      const focusable = [...e.currentTarget.querySelectorAll<HTMLElement>("input, button:not([disabled])")];
      const edge = e.shiftKey ? focusable[0] : focusable.at(-1);
      if (e.target === edge) {
        e.preventDefault();
        (e.shiftKey ? focusable.at(-1) : focusable[0])?.focus();
      }
      return;
    }
    if (e.target !== input.current) return;
    const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 6, PageUp: -6 };
    const step = steps[e.key];
    if (step !== undefined) {
      e.preventDefault();
      if (!flat.length) return;
      setActive(
        Math.abs(step) === 1
          ? (index + step + flat.length) % flat.length
          : Math.min(flat.length - 1, Math.max(0, index + step)),
      );
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const o = flat[index];
      if (o) pick(o);
    }
  };
  const connectNow = async (sid: string) => {
    const spec = SOURCES[sid];
    if (!spec) return;
    if (spec.kind === "api" && MODEL_KEY_PROVIDERS.includes(sid as ModelKeyProvider)) {
      setAddingKey(sid as ModelKeyProvider);
      return;
    }
    if (liveMode && spec.kind === "tool") {
      notify(
        isCodingCli(sid)
          ? `Sign in to ${spec.name} when you first run an agent. The official CLI opens sign-in in its workspace.`
          : `${spec.name} sign-in is not available in this installation yet. Choose an available coding tool.`,
      );
      return;
    }
    setConnecting(sid);
    input.current?.focus({ preventScroll: true });
    try {
      await call("connectAi", { source: sid, ...(spec.kind === "api" && spec.sample ? { key: spec.sample } : {}) });
      notify(
        spec.kind === "api"
          ? `${spec.name} saved. Sample key only; nothing was sent to a provider.`
          : `${spec.name} connected. Sample sign-in; no provider was contacted.`,
      );
    } catch (error) {
      setConnecting("");
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  const { allowed, total } = allowedModelCount(policy);
  const kinds = (allowedModels ? ["veltic" as const] : (Object.keys(FILTERS) as Filter[])).filter(
    (f) => f === "all" || !policy.kindsOff.includes(FILTER_KIND[f]),
  );
  let optionIndex = 0;
  return createPortal(
    <div
      ref={ref}
      id="mp-pop"
      className="mp-pop"
      popover="auto"
      role="dialog"
      aria-label="Choose a model"
      onKeyDown={keys}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && !ref.current?.contains(next) && !next.contains(ref.current) && next !== trigger) close();
      }}
    >
      {addingKey ? (
        <ProviderKeyEntry provider={addingKey} onDone={() => setAddingKey(null)} />
      ) : (
        <>
          <div className="mp-head">
            <label className="mp-search">
              <Icon name="search" size={14} />
              <input
                ref={input}
                type="text"
                role="combobox"
                aria-label="Search models"
                aria-expanded="true"
                aria-controls="mp-list"
                aria-autocomplete="list"
                aria-activedescendant={flat[index] ? `mp-o-${index}` : undefined}
                placeholder="Search models, labs or plans"
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActive(0);
                }}
              />
            </label>
            <div className="mp-filters" role="group" aria-label="Show">
              {kinds.map((f) => (
                <button
                  key={f}
                  type="button"
                  className="mp-filter"
                  aria-pressed={f === filter}
                  onClick={() => {
                    setFilter(f);
                    setActive(0);
                  }}
                >
                  {FILTERS[f]}
                </button>
              ))}
            </div>
          </div>
          <div className="mp-body" ref={body}>
            <div id="mp-list" role="listbox" aria-label="Models">
              {groups.map((g) => (
                <div key={g.id} role="group" className="mp-group" aria-labelledby={`mp-g-${g.id}`}>
                  <div className="mp-group-head" id={`mp-g-${g.id}`}>
                    {g.label}
                  </div>
                  {g.options.map((o) => {
                    const i = optionIndex++;
                    const spec = SOURCES[o.source]!;
                    const info = modelInfo(o.model);
                    const selected = o.source === current.source && o.model === current.model;
                    const st = status(o.source);
                    const unavailable = !allowedModels && spec.kind !== "tool" && !agentModel(o.source, o.model);
                    const missingKey =
                      spec.kind === "api" &&
                      !providerKeys.data?.availableProviders.includes(o.source as ModelKeyProvider);
                    const meta =
                      o.source === "veltic"
                        ? `${company(info.lab).name} · ${info.note}`
                        : spec.kind === "tool"
                          ? `${spec.name}${hosted(o.source) ? "" : " · your compute only"}`
                          : `${spec.name} · ${company(info.lab).name}`;
                    return (
                      <div
                        key={`${o.source}:${o.model}`}
                        role="option"
                        id={`mp-o-${i}`}
                        className={`mp-option${selected ? " is-selected" : ""}${i === index ? " is-active" : ""}`}
                        aria-selected={selected}
                        aria-disabled={unavailable}
                        data-source={o.source}
                        data-model={o.model}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pick(o)}
                      >
                        <LabMark id={info.lab} />
                        <span className="mp-copy">
                          <strong>{o.model}</strong>
                          <small>
                            {unavailable
                              ? `Not available through ${spec.name}`
                              : missingKey
                                ? `Needs your ${providerName(o.source)} key`
                                : meta}
                          </small>
                        </span>
                        {unavailable ? (
                          <span className="mp-state">Unavailable</span>
                        ) : o.source === "veltic" ? (
                          <span className="mp-price">{allowedModels ? catalogPrice(o.model) : price(o.model)}</span>
                        ) : liveMode && isCodingCli(o.source) ? (
                          <span className="mp-state">Sign in on first run</span>
                        ) : st !== "connected" ? (
                          <span className="mp-state warn">{statusLabel(prefs, o.source)}</span>
                        ) : spec.kind === "tool" ? (
                          <span className="mp-state">Included</span>
                        ) : (
                          <span className="mp-state">Your key</span>
                        )}
                        <span className="mp-check">{selected && <Icon name="check" size={14} />}</span>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
            {!flat.length && (
              <p className="mp-empty">
                {query.trim() ? `No model matches “${query.trim()}”.` : "Nothing here yet."}
                {filter === "keys" || !query.trim() ? "" : " An OpenRouter key reaches models beyond this list."}
              </p>
            )}
            {connect.length > 0 && (
              <section className="mp-connect" aria-labelledby="mp-connect-h">
                <h3 id="mp-connect-h">
                  {filter === "keys"
                    ? "Add an API key"
                    : filter === "plans"
                      ? "Connect a subscription"
                      : "Connect a subscription or key"}
                </h3>
                <ul>
                  {connect.map((sid) => {
                    const spec = SOURCES[sid]!;
                    const tool = spec.kind === "tool";
                    const line = tool
                      ? `${spec.tool} · ${spec.models.join(", ")}`
                      : sid === "openrouter"
                        ? `${spec.models.length} models from ${labCount(spec.models)} labs, one key`
                        : spec.models.join(", ");
                    return (
                      <li key={sid} className="mp-connect-row">
                        <LabMark id={spec.company} />
                        <span className="mp-copy">
                          <strong>
                            {tool ? spec.plan : spec.name}
                            {!hosted(sid) && <span className="md-tag">Your compute only</span>}
                          </strong>
                          <small>{line}</small>
                        </span>
                        {status(sid) === "pending" ? (
                          <span className="mp-pending" role="status">
                            <span className="boot-spinner" aria-hidden="true" />
                            {tool ? "Signing in…" : "Saving key…"}
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="button small"
                            aria-label={tool ? `Connect ${spec.name}` : `Add ${providerName(sid)} key`}
                            onClick={() => void connectNow(sid)}
                          >
                            {tool ? "Connect" : "Add key"}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </div>
          <p className="mp-foot">
            {allowed < total ? `${org?.name ?? "Your organization"} allows ${allowed} of ${total} models. ` : ""}Veltic
            AI list prices per million tokens, input · output, as of October 2026. Subscriptions follow each company’s
            plan limits.
          </p>
        </>
      )}
    </div>,
    trigger.closest("dialog") ?? document.body,
  );
}

/* ---------- Organization → Models ---------- */
const KIND_ICONS = { tool: "user", managed: "sparkles", api: "key" } as const;
export const LAB_IDS = [...new Set(MODELS.map((m) => m.lab))];
export function policySummary(policy: ModelPolicy) {
  const { allowed, total } = allowedModelCount(policy);
  return allowed === total
    ? `Members can choose all ${total} models.`
    : allowed
      ? `Members can choose ${allowed} of ${total} models.`
      : "Nothing is allowed. Turn on at least one way and one lab.";
}
export function ModelPolicyFields({
  policy,
  owner,
  orgName,
  onChange,
}: {
  policy: ModelPolicy;
  owner: boolean;
  orgName: string;
  onChange: (next: ModelPolicy) => void;
}) {
  const toggle = <T extends string>(list: T[], id: T, on: boolean) =>
    on ? list.filter((x) => x !== id) : [...new Set([...list, id])];
  return (
    <>
      <p className="st-intro">
        Which models agents in {orgName} may use. People still connect their own subscriptions and keys; this decides
        what they can choose.
      </p>
      <fieldset className="cm-policy" disabled={!owner}>
        <legend>Ways to reach a model</legend>
        {(Object.entries(SOURCE_KINDS) as Array<[SourceKind, string[]]>).map(([kind, [name, copy]]) => (
          <label key={kind} className="cm-policy-option">
            <input
              type="checkbox"
              name={`kind-${kind}`}
              checked={!policy.kindsOff.includes(kind)}
              onChange={(e) => onChange({ ...policy, kindsOff: toggle(policy.kindsOff, kind, e.target.checked) })}
            />
            <span className="cm-kind-mark" aria-hidden="true">
              <Icon name={KIND_ICONS[kind]} size={14} />
            </span>
            <span>
              <strong>{name}</strong>
              <small>{copy}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="md-policy-labs" disabled={!owner}>
        <legend>Labs</legend>
        <div className="md-lab-grid">
          {LAB_IDS.map((lab) => (
            <label key={lab} className="md-lab-option">
              <input
                type="checkbox"
                name={`lab-${lab}`}
                checked={!policy.labsOff.includes(lab)}
                onChange={(e) => onChange({ ...policy, labsOff: toggle(policy.labsOff, lab, e.target.checked) })}
              />
              <LabMark id={lab} />
              <span>
                <strong>{company(lab).name}</strong>
                <small>
                  {MODELS.filter((m) => m.lab === lab)
                    .map((m) => m.id)
                    .join(", ")}
                </small>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <p className="md-policy-summary" id="md-policy-summary" aria-live="polite">
        {policySummary(policy)}
      </p>
      <p className="st-help">
        {owner
          ? "Turning something off hides it when anyone chooses a model. Existing agents keep their model until their owner changes it."
          : "The organization owner sets which models are allowed."}{" "}
        Veltic AI sends open-weights models only to providers that don’t keep or train on prompts.
      </p>
    </>
  );
}

/* The signed-in viewer's connection to a source, for rows elsewhere. */
export function useConnection(source: string) {
  const me = useMe();
  return connectionsOf(me.data?.prefs ?? {})[source];
}
