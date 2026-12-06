import { isCodingCli, modelInfo, type ModelKeyProvider } from "@veltic/shared";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { queryClient, trpc } from "../../../lib/api.ts";
import { Icon } from "../../../lib/icons.tsx";
import { usePrefs, useUpdatePrefs } from "../../../lib/prefs.ts";
import { useMe } from "../../../lib/session.ts";
import { velticAiAvailable } from "../../../lib/runtime.ts";
import { useNotify } from "../../../lib/toast.tsx";
import { MODEL_KEY_PROVIDERS, ProviderKeyEntry, providerName, useProviderKeys } from "../../settings/provider-keys.tsx";
import {
  company,
  connection,
  hosted,
  known,
  labs,
  markCompany,
  PICKER_FILTERS,
  pickerItems,
  price,
  spec,
  statusLabel,
  via,
  type Choice,
  type PickerFilter,
  type PickerOption,
} from "./choices.ts";

/* The model picker (mockups-mvp/models.js): a trigger showing the lab mark, the model and
   how it's reached, and a searchable popover grouped by Your subscriptions, Veltic AI and
   Your API keys. Connecting a subscription or saving an API key happens in place, so a draft
   survives. Lab marks are tinted letter tiles, not company logos. */

export function LabMark({ lab }: { lab: string }) {
  if (lab === "veltic")
    return (
      <span className="md-mark veltic" aria-hidden="true">
        <img src="/favicon.svg" alt="" />
      </span>
    );
  const c = company(lab) as { name: string; mark?: string; hue?: number };
  return (
    <span
      className={`md-mark ${c.hue === undefined ? "neutral" : ""}`}
      style={{ "--md-hue": c.hue ?? 0 } as React.CSSProperties}
      aria-hidden="true"
    >
      {c.mark ?? "?"}
    </span>
  );
}

/* ---------- Connecting in place ---------- */
let pending: string | null = null;
const listeners = new Set<() => void>();
const setPending = (source: string | null) => {
  pending = source;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
/* The source being connected right now, shown as "Signing in…" wherever it appears. */
export const usePendingConnection = () => useSyncExternalStore(subscribe, () => pending);

export function useConnectInPlace() {
  const update = useUpdatePrefs();
  const notify = useNotify();
  const me = useMe();
  return useCallback(
    (source: string) => {
      if (pending || !known(source) || source === "veltic") return;
      const s = spec(source);
      const api = s.kind === "api";
      if (api) {
        notify(`Add your ${providerName(source)} key in Personal → API keys.`);
        return;
      }
      if (me.data?.runtime?.mode === "live") {
        notify(
          isCodingCli(source)
            ? `Sign in to ${s.name} when you first run an agent. The official CLI opens sign-in in its workspace.`
            : api
              ? "Sample API connections are unavailable in live mode. Configure the model provider on this Veltic installation."
              : `${s.name} sign-in is not available in this installation yet. Choose an available coding tool.`,
        );
        return;
      }
      setPending(source);
      setTimeout(
        () => {
          setPending(null);
          const current = queryClient.getQueryData(trpc.account.me.queryKey({}))?.prefs.aiConnections ?? {};
          update.mutate({
            aiConnections: {
              ...current,
              [source]: {
                status: "connected",
                label: api ? `Sample ${s.name}` : `${me.data?.name ?? "Your"}’s ${s.plan}`,
                connectedAt: new Date().toISOString(),
              },
            },
          });
          notify(
            api
              ? `${s.name} saved. Sample key only; nothing was sent to a provider.`
              : `${s.name} connected. Sample sign-in; no provider was contacted.`,
          );
        },
        api ? 500 : 900,
      );
    },
    [update, notify, me.data?.name, me.data?.runtime?.mode],
  );
}

function TriggerInner({ value }: { value: Choice }) {
  const prefs = usePrefs();
  const liveCli = useMe().data?.runtime?.mode === "live" && isCodingCli(value.source);
  if (!value.source)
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
      <LabMark lab={markCompany(value)} />
      <span className="mp-copy">
        <strong>{value.model}</strong>
        <small>{liveCli ? `${spec(value.source).name} · sign in on first run` : via(prefs, value)}</small>
      </span>
    </>
  );
}

/* A model field: the trigger plus hidden aiSource and model inputs for its form. */
export function ModelPicker({
  value,
  onChange,
  label = "Model",
  allowedSources,
  phone = false,
}: {
  value: Choice;
  onChange: (choice: Choice) => void;
  label?: string;
  allowedSources?: string[];
  phone?: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const closedAt = useRef(0);
  /* The popover lives in the enclosing dialog (or the page), like the mockups' #mp-pop. */
  const [host, setHost] = useState<HTMLElement | null>(null);
  const open = host !== null;
  const setOpen = (next: boolean) =>
    setHost(next ? (trigger.current?.closest<HTMLElement>("dialog") ?? document.body) : null);
  return (
    <div className="mp-field">
      <span className="mp-label" id={`${id}-label`}>
        {label}
      </span>
      <button
        ref={trigger}
        type="button"
        className="mp-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${id}-label ${id}-value`}
        onClick={() => {
          if (open) return setOpen(false);
          if (Date.now() - closedAt.current < 300) return;
          setOpen(true);
        }}
      >
        <span className="mp-trigger-inner" id={`${id}-value`}>
          <TriggerInner value={value} />
        </span>
        <Icon name="chevronD" size={14} />
      </button>
      <input type="hidden" name="aiSource" value={value.source} />
      <input type="hidden" name="model" value={value.model} />
      {host &&
        createPortal(
          <Popover
            trigger={trigger}
            value={value}
            allowedSources={allowedSources}
            phone={phone}
            onPick={(choice) => {
              if (choice.source !== value.source || choice.model !== value.model) onChange(choice);
            }}
            onClose={(light) => {
              if (light) closedAt.current = Date.now();
              setOpen(false);
            }}
          />,
          host,
        )}
    </div>
  );
}

function Popover({
  trigger,
  value,
  onPick,
  onClose,
  allowedSources,
  phone,
}: {
  trigger: React.RefObject<HTMLButtonElement | null>;
  value: Choice;
  onPick: (choice: Choice) => void;
  onClose: (light: boolean) => void;
  allowedSources?: string[] | undefined;
  phone: boolean;
}) {
  const prefs = usePrefs();
  const keys = useProviderKeys(!phone);
  const [addingKey, setAddingKey] = useState<ModelKeyProvider | null>(null);
  const liveMode = useMe().data?.runtime?.mode === "live";
  const busy = usePendingConnection();
  const connect = useConnectInPlace();
  const pop = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const closing = useRef(false);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PickerFilter>("all");
  const items = pickerItems(prefs, query, filter, liveMode);
  const groups = items.groups
    .map((g) => ({
      ...g,
      options: g.options.filter(
        (o) =>
          (!allowedSources || allowedSources.includes(o.source)) &&
          (!phone || spec(o.source).kind !== "api" || connection(prefs, o.source).status === "connected"),
      ),
    }))
    .filter((g) => g.options.length);
  const unconnected = (phone ? [] : items.connect).filter(
    (source) =>
      (!allowedSources || allowedSources.includes(source)) &&
      !keys.data?.availableProviders.includes(source as ModelKeyProvider),
  );
  const flat = groups.flatMap((g) => g.options);
  const current = flat.findIndex((o) => o.source === value.source && o.model === value.model);
  const [active, setActive] = useState(Math.max(0, current));
  const activeIndex = Math.min(Math.max(active, 0), Math.max(flat.length - 1, 0));
  const opening = useRef(true);
  useEffect(() => {
    if (!addingKey) input.current?.focus({ preventScroll: true });
  }, [addingKey]);

  /* Anchored to the trigger's right edge; a bottom sheet on phones (by CSS). */
  useLayoutEffect(() => {
    const el = pop.current;
    if (!el) return;
    const place = () => {
      const box = trigger.current?.getBoundingClientRect();
      if (!box) return;
      for (const key of ["top", "bottom", "left", "width", "maxHeight"] as const) el.style[key] = "";
      if (matchMedia("(max-width: 600px)").matches) return;
      const width = Math.min(460, innerWidth - 16);
      const below = innerHeight - box.bottom - 14;
      const above = box.top - 14;
      const up = below < 380 && above > below;
      el.style.width = `${width}px`;
      el.style.left = `${Math.max(8, Math.min(box.right - width, innerWidth - width - 8))}px`;
      el.style.maxHeight = `${Math.min(540, up ? above : below)}px`;
      if (up) el.style.bottom = `${innerHeight - box.top + 6}px`;
      else el.style.top = `${box.bottom + 6}px`;
    };
    /* Closing for any reason (Escape, a choice, a press outside) returns focus to the
       trigger; a press outside is remembered so the same click doesn't reopen it. */
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState !== "closed") return;
      if (el.contains(document.activeElement) || document.activeElement === document.body)
        trigger.current?.focus({ preventScroll: true });
      onCloseRef.current(!closing.current);
    };
    el.addEventListener("toggle", onToggle);
    if (!el.matches(":popover-open")) el.showPopover();
    place();
    input.current?.focus({ preventScroll: true });
    const onMove = (e: Event) => {
      if (!el.contains(e.target as Node)) place();
    };
    addEventListener("resize", place);
    document.addEventListener("scroll", onMove, true);
    return () => {
      el.removeEventListener("toggle", onToggle);
      removeEventListener("resize", place);
      document.removeEventListener("scroll", onMove, true);
    };
  }, [trigger]);

  /* On open, show the list from the top unless the current model is further down. */
  useEffect(() => {
    const options = [...(body.current?.querySelectorAll<HTMLElement>(".mp-option") ?? [])];
    const option = options[activeIndex];
    if (!option || !body.current) return;
    if (!opening.current) {
      option.scrollIntoView({ block: "nearest" });
      return;
    }
    opening.current = false;
    const offset =
      option.getBoundingClientRect().bottom - body.current.getBoundingClientRect().top + body.current.scrollTop;
    if (offset <= body.current.clientHeight) body.current.scrollTop = 0;
    else option.scrollIntoView({ block: "center" });
  }, [activeIndex]);

  const close = () => {
    closing.current = true;
    if (pop.current?.matches(":popover-open")) pop.current.hidePopover();
  };
  const pick = (choice: Choice) => {
    if (flat.find((option) => option.source === choice.source && option.model === choice.model)?.unavailable) return;
    close();
    onPick(choice);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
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
    if (["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(e.key)) {
      e.preventDefault();
      if (!flat.length) return;
      const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 6, PageUp: -6 }[e.key]!;
      setActive(
        Math.abs(step) === 1
          ? (activeIndex + step + flat.length) % flat.length
          : Math.min(flat.length - 1, Math.max(0, activeIndex + step)),
      );
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const option = flat[activeIndex];
      if (option) pick({ source: option.source, model: option.model });
    }
  };

  let index = 0;
  const optionView = (o: PickerOption) => {
    const i = index++;
    const s = spec(o.source);
    const m = modelInfo(o.model);
    const selected = o.source === value.source && o.model === value.model;
    const hasKey = keys.data?.availableProviders.includes(o.source as ModelKeyProvider);
    const status = hasKey ? "connected" : connection(prefs, o.source).status;
    const meta =
      o.source === "veltic"
        ? `${company(m.lab).name} · ${m.note}`
        : s.kind === "tool"
          ? `${s.name}${hosted(o.source) ? "" : " · your compute only"}`
          : `${s.name} · ${company(m.lab).name}`;
    return (
      <div
        key={`${o.source}:${o.model}`}
        role="option"
        id={`mp-o-${i}`}
        className={`mp-option ${selected ? "is-selected" : ""} ${i === activeIndex ? "is-active" : ""}`}
        aria-selected={selected}
        aria-disabled={Boolean(o.unavailable)}
        data-source={o.source}
        data-model={o.model}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => pick({ source: o.source, model: o.model })}
      >
        <LabMark lab={m.lab} />
        <span className="mp-copy">
          <strong>{o.model}</strong>
          <small>
            {o.unavailable || (s.kind === "api" && !hasKey ? `Needs your ${providerName(o.source)} key` : meta)}
          </small>
        </span>
        {o.unavailable ? (
          <span className="mp-state">Unavailable</span>
        ) : o.source === "veltic" ? (
          <span className="mp-price">{price(o.model)}</span>
        ) : liveMode && isCodingCli(o.source) ? (
          <span className="mp-state">Sign in on first run</span>
        ) : status !== "connected" ? (
          <span className="mp-state warn">{statusLabel(prefs, o.source)}</span>
        ) : (
          <span className="mp-state">{s.kind === "tool" ? "Included" : "Your key"}</span>
        )}
        <span className="mp-check">{selected && <Icon name="check" size={14} />}</span>
      </div>
    );
  };
  const trimmed = query.trim();
  return (
    <div
      ref={pop}
      id="mp-pop"
      className="mp-pop"
      popover="auto"
      role="dialog"
      aria-label="Choose a model"
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && !pop.current?.contains(next) && !next.contains(pop.current) && next !== trigger.current) close();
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
                aria-activedescendant={flat.length ? `mp-o-${activeIndex}` : undefined}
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
              {(Object.keys(PICKER_FILTERS) as PickerFilter[])
                .filter(
                  (f) =>
                    !allowedSources ||
                    f === "all" ||
                    (f === "veltic" && allowedSources.includes("veltic")) ||
                    (f === "keys" && allowedSources.some((s) => s !== "veltic")),
                )
                .map((f) => (
                  <button
                    key={f}
                    type="button"
                    className="mp-filter"
                    aria-pressed={filter === f}
                    onClick={() => {
                      setFilter(f);
                      setActive(0);
                    }}
                  >
                    {PICKER_FILTERS[f]}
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
                  {g.options.map(optionView)}
                </div>
              ))}
            </div>
            {!flat.length && (
              <p className="mp-empty">
                {trimmed
                  ? `No model matches “${trimmed}”.`
                  : filter === "veltic" && liveMode && !velticAiAvailable()
                    ? "Veltic AI needs a Fireworks key on this server. Use an API key or an official CLI instead."
                    : "Nothing here yet."}
                {filter === "keys" || !trimmed ? "" : " An OpenRouter key reaches models beyond this list."}
              </p>
            )}
            {unconnected.length > 0 && (
              <section className="mp-connect" aria-labelledby="mp-connect-h">
                <h3 id="mp-connect-h">
                  {filter === "keys"
                    ? "Add an API key"
                    : filter === "plans"
                      ? "Connect a subscription"
                      : "Connect a subscription or key"}
                </h3>
                <ul>
                  {unconnected.map((source) => {
                    const s = spec(source);
                    const tool = s.kind === "tool";
                    const line = tool
                      ? `${s.tool} · ${s.models.join(", ")}`
                      : source === "openrouter"
                        ? `${s.models.length} models from ${labs(s.models)} labs, one key`
                        : s.models.join(", ");
                    return (
                      <li key={source} className="mp-connect-row">
                        <LabMark lab={s.company} />
                        <span className="mp-copy">
                          <strong>
                            {tool ? s.plan : s.name}
                            {!hosted(source) && <span className="md-tag">Your compute only</span>}
                          </strong>
                          <small>{line}</small>
                        </span>
                        {busy === source ? (
                          <span className="mp-pending" role="status">
                            <span className="boot-spinner" aria-hidden="true" />
                            {tool ? "Signing in…" : "Saving key…"}
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="button small"
                            aria-label={tool ? `Connect ${s.name}` : `Add ${providerName(source)} key`}
                            onClick={() => {
                              if (!tool && MODEL_KEY_PROVIDERS.includes(source as ModelKeyProvider))
                                setAddingKey(source as ModelKeyProvider);
                              else {
                                connect(source);
                                input.current?.focus({ preventScroll: true });
                              }
                            }}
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
            Veltic AI list prices per million tokens, input · output, as of October 2026. Subscriptions follow each
            company’s plan limits.
          </p>
        </>
      )}
    </div>
  );
}
