import { useQuery } from "@tanstack/react-query";
import {
  COMPANIES,
  agentModel,
  DEFAULT_AGENT_DEFAULTS,
  defaultAgentChoice,
  modelAllowed,
  idleLabel,
  isCodingCli,
  modelInfo,
  sourceRunnable,
  ROLE_MODEL_MODES,
  ROLE_SKILLS,
  ROLE_TARGETS,
  ROLE_TOOLS,
  ROLE_WORK_MODES,
  SOURCES,
  STARTER_ROLES,
  WORK_MODES,
  type BuiltInCompute,
  type Prefs,
  type Project,
  type Role,
  type Source,
  type SourceKind,
} from "@veltic/shared";
import { queryClient, trpc } from "../../../lib/api.ts";
import {
  liveMode as runtimeLiveMode,
  modelAvailability,
  serverRuntime,
  velticAiAvailable,
  workspaceSignIn,
} from "../../../lib/runtime.ts";
import { cachedComputeProfile, chargesCompute, computeLine, computeName } from "../../settings/compute-data.ts";

/* Where a new agent's role and model come from (mockups-mvp/models.js, providers.js,
   roles.js and settings.js): the catalog, plus the settings area's organization policy and
   defaults and your custom roles. Those are read from the query cache, so these helpers stay
   plain functions; the start dialog calls useChoiceData to fetch them and re-render. */
const policyKey = () => trpc.settings.orgPolicy.queryKey({});
const rolesInput = (projectId?: string) => (projectId ? { projectId } : {});
export function useChoiceData(projectId?: string) {
  useQuery({ ...trpc.settings.orgPolicy.queryOptions({}), staleTime: 30_000 });
  useQuery({ ...trpc.settings.listRoles.queryOptions(rolesInput(projectId)), staleTime: 30_000 });
}
export interface Choice {
  source: string;
  model: string;
}
export interface Connection {
  status: string;
  label?: string;
  connectedAt?: string;
}

const UNAVAILABLE: Source = {
  name: "Unavailable source",
  kind: "api",
  company: "",
  models: [],
  billing: "No longer offered",
  detail: "Choose another source; nothing switches to paid AI automatically.",
};
export const known = (source: string) => Object.hasOwn(SOURCES, source);
export const spec = (source: string): Source => SOURCES[source] ?? UNAVAILABLE;
export const sourceIds = (kind: SourceKind) => Object.keys(SOURCES).filter((id) => SOURCES[id]!.kind === kind);
/* false: the company hasn't confirmed its plan may run on a hosted platform. */
export const hosted = (source: string) => SOURCES[source]?.hosted !== false;
export const company = (id: string) => COMPANIES[id] ?? { name: id };

/* The organization's model policy: kinds of access and labs the owner turned off. */
export const allowed = (source: string, model: string) =>
  modelAllowed(source, model, queryClient.getQueryData(policyKey())?.models);

export function connection(prefs: Prefs, source: string): Connection {
  if (source === "veltic") return { status: velticAiAvailable() ? "connected" : "disconnected" };
  if (!known(source)) return { status: "retired" };
  if (workspaceSignIn(source)) return { status: "workspace", label: "Sign in inside the workspace" };
  if (spec(source).kind === "api") {
    const available = queryClient.getQueryData(trpc.settings.providerKeys.queryKey({}))?.availableProviders;
    if (available) return { status: available.some((provider) => provider === source) ? "connected" : "disconnected" };
  }
  if (runtimeLiveMode() && spec(source).kind !== "api") return { status: "disconnected" };
  return (prefs.aiConnections?.[source] as Connection | undefined) ?? { status: "disconnected" };
}
export const STATUS_LABELS: Record<string, string> = {
  connected: "Connected",
  workspace: "Sign in inside the workspace",
  quota: "Allowance reached",
  expired: "Sign-in needed",
  disconnected: "Not connected",
  retired: "No longer offered",
};
export const statusLabel = (prefs: Prefs, source: string) =>
  STATUS_LABELS[connection(prefs, source).status] ?? "Not connected";

export function modelFor(source: string, preferred: string) {
  const models = SOURCES[source]?.models ?? [];
  const usable = models.filter((m) => allowed(source, m));
  return usable.includes(preferred)
    ? preferred
    : (usable[0] ?? (models.includes(preferred) ? preferred : (models[0] ?? preferred)));
}

/* ---------- Defaults ---------- */
export type AgentDefaults = typeof DEFAULT_AGENT_DEFAULTS;
const orgDefaults = (): AgentDefaults => queryClient.getQueryData(policyKey())?.defaults ?? DEFAULT_AGENT_DEFAULTS;
/* Organization defaults, overridden per field by a project's agent defaults. */
export function agentDefaults(project?: Pick<Project, "settings">): AgentDefaults {
  const org = orgDefaults();
  const overrides = (project?.settings?.agentDefaults ?? {}) as Partial<AgentDefaults>;
  return {
    model: overrides.model || org.model,
    limit: Number(overrides.limit) || org.limit,
    mode: overrides.mode || org.mode,
    idle: overrides.idle || org.idle,
  };
}
export const defaultsLine = (project: Pick<Project, "name" | "settings">) => {
  const d = agentDefaults(project);
  return `${project.name} defaults · ${WORK_MODES[d.mode] ?? d.mode} mode · ${idleLabel(d.idle)}`;
};

/* Shared with external clients so the default model follows the same policy. */
export function defaultChoice(prefs: Prefs, project?: Pick<Project, "settings">): Choice {
  const live = runtimeLiveMode();
  const available = modelAvailability();
  const choice = defaultAgentChoice(
    prefs,
    agentDefaults(project).model,
    queryClient.getQueryData(policyKey())?.models,
    live,
    available ?? (live ? { managed: Boolean(serverRuntime()?.managedModels), providers: [] } : undefined),
  );
  // Until the member's keys load, a CLI fallback is not final: a key may serve the default.
  return live && !available && !prefs.aiDefault?.source && isCodingCli(choice.source)
    ? { source: "", model: "" }
    : choice;
}
export function isDefault(prefs: Prefs, choice: Choice, project?: Pick<Project, "settings">) {
  const d = defaultChoice(prefs, project);
  return Boolean(choice.source) && choice.source === d.source && choice.model === d.model;
}

/* ---------- Prices and labels ---------- */
const dollars = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
export function price(model: string) {
  const p = modelInfo(model).price;
  return p ? `${dollars(p[0]!)} · ${dollars(p[1]!)}` : "";
}
export const labs = (models: string[]) => new Set(models.map((m) => modelInfo(m).lab)).size;
export const markCompany = (choice: Choice) => modelInfo(choice.model).lab || spec(choice.source).company;

/* How a model is reached, under its name on the trigger (mpVia). */
export function via(prefs: Prefs, { source, model }: Choice) {
  if (!known(source)) return `${spec(source).name} · no longer offered`;
  if (workspaceSignIn(source)) return `${spec(source).name} · sign in inside the workspace`;
  if (source === "veltic") return `Veltic AI · ${price(model)} per M tokens`;
  const s = spec(source);
  if (s.kind === "tool") return `${s.name} · ${connection(prefs, source).label || "your subscription"}`;
  return s.name;
}

/* ---------- Picker items ---------- */
export type PickerFilter = "all" | "plans" | "veltic" | "keys";
export const PICKER_FILTERS: Record<PickerFilter, string> = {
  all: "All",
  plans: "Subscriptions",
  veltic: "Veltic AI",
  keys: "API keys",
};
export interface PickerOption extends Choice {
  text: string;
  unavailable?: string;
}
const matches = (text: string, query: string) => {
  const haystack = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
};
export function pickerItems(prefs: Prefs, query: string, filter: PickerFilter, liveMode = false) {
  const status = (id: string) => connection(prefs, id).status;
  const option = (source: string, model: string): PickerOption => {
    const s = SOURCES[source]!;
    const m = modelInfo(model);
    return {
      source,
      model,
      text: [model, company(m.lab).name, s.name, s.plan ?? "", m.note].join(" "),
      ...(s.kind !== "tool" && !agentModel(source, model)
        ? { unavailable: source === "veltic" ? "Not available through Veltic AI" : `Not available through ${s.name}` }
        : {}),
    };
  };
  /* Live mode lists only models the configured keys and official CLIs can run. */
  const available = liveMode ? modelAvailability() : undefined;
  const runnable = (id: string, model: string) => !available || sourceRunnable(id, model, available);
  const from = (ids: string[]) =>
    ids.flatMap((id) =>
      SOURCES[id]!.models.filter((model) => allowed(id, model) && runnable(id, model)).map((model) =>
        option(id, model),
      ),
    );
  const groups = [
    {
      id: "plans",
      label: "Your subscriptions",
      options: from(sourceIds("tool").filter((id) => (liveMode ? isCodingCli(id) : status(id) !== "disconnected"))),
    },
    { id: "veltic", label: "Veltic AI · pay as you go", options: from(["veltic"]) },
    {
      id: "keys",
      label: "Your API keys",
      options: from(sourceIds("api")),
    },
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
        status(id) === "disconnected" &&
        (SOURCES[id]!.kind === "tool" || SOURCES[id]!.models.some((model) => agentModel(id, model))) &&
        SOURCES[id]!.models.some((m) => allowed(id, m)),
    )
    .filter((id) => {
      const s = SOURCES[id]!;
      return matches([s.name, s.plan ?? "", company(s.company).name, ...s.models].join(" "), query);
    });
  return { groups, connect };
}

/* ---------- Suggested model ---------- */
/* A reversible hint from what the agent should work on; it never changes the choice. */
export const TASKS = {
  deep: {
    rule: /\b(refactor|migrat|architect|rewrite|race condition|deadlock|concurren|security|vulnerab|performance|optimi[sz]|flaky|root cause|across the (?:code|app|repo))/i,
    why: "This reads like multi-step work across files",
    gain: "usually needs fewer retries",
  },
  fast: {
    rule: /\b(typo|rename|wording|bump|tweak|small|tiny|colou?r|padding|margin|one[- ]line|lint)/i,
    why: "This reads like a small, contained change",
    gain: "is quicker",
  },
  context: {
    rule: /\b(summari[sz]|document|docs\b|explain|audit|research|investigate|logs?\b|onboard)/i,
    why: "This is mostly reading",
    gain: "reads a whole codebase for a fraction of the cost",
  },
};
export type Task = keyof typeof TASKS;
export function classify(prompt: string): Task | null {
  const text = prompt.trim();
  if (text.length < 12) return null;
  return (Object.keys(TASKS) as Task[]).find((id) => TASKS[id].rule.test(text)) ?? null;
}
function fits(model: string, task: Task, chosen = false) {
  const { tier, long } = modelInfo(model);
  if (task === "context") return Boolean(long) && !["deep", "frontier"].includes(tier);
  return tier === task || (chosen && task === "deep" && tier === "frontier");
}
const outputPrice = (m: string) => modelInfo(m).price?.[1] ?? 0;
export function suggestion(prefs: Prefs, current: Choice, task: Task | null, managed: boolean) {
  if (runtimeLiveMode()) return null;
  if (!task || fits(current.model, task, true)) return null;
  const lab = modelInfo(current.model).lab;
  const usable = (id: string) =>
    known(id) &&
    (id === "veltic" || connection(prefs, id).status === "connected") &&
    (hosted(id) || !managed || id === current.source);
  const sources = [...new Set([current.source, ...sourceIds("tool"), ...sourceIds("api"), "veltic"])].filter(usable);
  for (const source of sources) {
    const candidates = SOURCES[source]!.models.filter((m) => allowed(source, m) && fits(m, task));
    candidates.sort(
      (a, b) =>
        Number(modelInfo(b).lab === lab) - Number(modelInfo(a).lab === lab) ||
        (task === "deep" ? outputPrice(b) - outputPrice(a) : outputPrice(a) - outputPrice(b)),
    );
    if (candidates[0]) {
      const pick = { source, model: candidates[0] };
      const s = SOURCES[source]!;
      const cost =
        source === "veltic"
          ? `Veltic AI · ${price(pick.model)}`
          : s.kind === "tool"
            ? `${s.name} · included in your plan`
            : s.name;
      const ratio =
        current.source === "veltic" && source === "veltic" && outputPrice(current.model)
          ? outputPrice(current.model) / outputPrice(pick.model)
          : 0;
      const gain =
        task === "fast" && ratio >= 2 ? `${TASKS.fast.gain} and about ${Math.round(ratio)}× cheaper` : TASKS[task].gain;
      return { ...pick, why: `${TASKS[task].why}. ${pick.model} ${gain}. ${cost}` };
    }
  }
  return null;
}

/* ---------- Roles ---------- */
const customRoles = (projectId?: string) =>
  queryClient.getQueryData(trpc.settings.listRoles.queryKey(rolesInput(projectId))) ?? [];
/* Your customized Builder becomes your default; a starter you customized steps aside (roDefault). */
export const defaultRole = (projectId?: string): Role =>
  customRoles(projectId).find((r) => r.scope === "personal" && r.from === "starter-builder") ?? STARTER_ROLES[0]!;
/* The roles you can start from in a project (roOptions): your default, your other roles, the
   project's shared roles, then the starters you haven't customized. */
export function roleOptions(projectId?: string): Role[] {
  const custom = customRoles(projectId);
  const mine = custom.filter((r) => r.scope === "personal");
  const copied = new Set(mine.map((r) => r.from).filter(Boolean));
  const fallback = defaultRole(projectId);
  return [
    fallback,
    ...mine.filter((r) => r.id !== fallback.id),
    ...custom.filter((r) => r.scope === "project"),
    ...STARTER_ROLES.slice(1).filter((r) => !copied.has(r.id)),
  ];
}
export const findRole = (id: string | undefined, projectId?: string) => roleOptions(projectId).find((r) => r.id === id);

export interface Resolved extends Choice {
  none?: boolean;
  /* A fixed model the organization turned off: nothing is selected, so the choice waits. */
  blocked?: Choice;
}
/* The model a role starts with: tiers pick the best model you can use, preferring your
   default's source and lab (roResolve). */
export function resolveRole(role: Role, prefs: Prefs, project?: Pick<Project, "settings">, managed = true): Resolved {
  const mode = role.model?.mode ?? "default";
  if (mode === "fixed") {
    const source = (role.model as { source?: string }).source ?? "";
    const model = role.model.id ?? "";
    if (!source || !known(source) || !SOURCES[source]!.models.includes(model))
      return { source: "", model: "", none: true };
    if (!allowed(source, model)) return { source: "", model: "", blocked: { source, model } };
    return { source, model };
  }
  const fallback = defaultChoice(prefs, project);
  if (!ROLE_MODEL_MODES[mode] || mode === "default") return fallback;
  const fitsRole = (m: string) => (mode === "context" ? Boolean(modelInfo(m).long) : modelInfo(m).tier === mode);
  const usable = (id: string) =>
    known(id) && (id === "veltic" || connection(prefs, id).status === "connected") && (hosted(id) || !managed);
  const lab = modelInfo(fallback.model).lab;
  const sources = [...new Set([fallback.source, ...sourceIds("tool"), ...sourceIds("api"), "veltic"])].filter(
    (id) => id && usable(id),
  );
  for (const source of sources) {
    const models = SOURCES[source]!.models.filter((m) => allowed(source, m) && fitsRole(m));
    models.sort(
      (a, b) =>
        Number(modelInfo(b).lab === lab) - Number(modelInfo(a).lab === lab) ||
        (mode === "fast" ? outputPrice(a) - outputPrice(b) : outputPrice(b) - outputPrice(a)),
    );
    if (models[0]) return { source, model: models[0] };
  }
  return { source: "", model: "", none: true };
}
export function roleModelLabel(role: Role) {
  const mode = role.model?.mode ?? "default";
  if (mode !== "fixed") return ROLE_MODEL_MODES[mode] ?? ROLE_MODEL_MODES.default!;
  const source = (role.model as { source?: string }).source;
  return source && role.model.id ? `${role.model.id} · ${spec(source).name}` : "Choose a model";
}
export const roleTools = (role: Role, key: "short" | "name" = "short") =>
  role.tools
    .map((t) => ROLE_TOOLS[t]?.[key])
    .filter(Boolean)
    .join(", ");
export const roleRuleCount = (role: Role) =>
  role.rules.length ? `${role.rules.length} ${role.rules.length === 1 ? "rule" : "rules"}` : "No extra rules";
export const roleSkills = (role: Role) =>
  role.skills
    .map((s) => ROLE_SKILLS[s]?.name)
    .filter(Boolean)
    .join(", ") || "None";
export const roleWorkMode = (role: Role) => ROLE_WORK_MODES[role.mode || ""] ?? "";
export const roleTarget = (role: Role) =>
  role.target === "managed" ? computeName(cachedComputeProfile()) : (ROLE_TARGETS[role.target || ""] ?? "");

/* ---------- Where it runs and what it costs ---------- */
/* The built-in kind's name and copy come from the server's compute profile (driver, operator,
   cost basis); cloud connections exist only as mock-mode concepts. */
export const RUN_KINDS = {
  get managed() {
    const compute = cachedComputeProfile();
    return { name: computeName(compute), icon: "globe", copy: computeLine(compute) } as const;
  },
  cloud: { name: "Your cloud", icon: "building", copy: "Simulated connection flows (mock mode only)" },
  machine: { name: "Your machine", icon: "monitor", copy: "A device you pair with Veltic Host" },
} as const;

/* The What this costs card (prCostMarkup). */
export function costRows(
  choice: Choice,
  limit: number,
  compute: BuiltInCompute | undefined = cachedComputeProfile(),
): Array<[string, string, string]> {
  const s = spec(choice.source);
  const companyName = company(s.company).name;
  const model: [string, string] =
    !choice.source || !known(choice.source)
      ? ["Choose a model", ""]
      : choice.source === "veltic"
        ? [`${price(choice.model)} per M tokens`, "Veltic AI, input · output"]
        : s.kind === "tool"
          ? ["Included in your plan", `${companyName} bills you · plan limits apply`]
          : [`Billed by ${companyName}`, "Your key, at their rates"];
  const veltic = chargesCompute(compute);
  const limitNote =
    s.kind === "tool"
      ? veltic
        ? "Covers Veltic compute and any paid fallback you approve."
        : "Covers any paid fallback you approve."
      : veltic
        ? "Model usage and Veltic compute count toward it. Apps keep running."
        : "Model usage counts toward it. Apps keep running.";
  return [
    ["Model", ...model],
    ["Compute", compute?.cost.label ?? "Checking…", compute ? `${compute.name} · ${compute.cost.note}` : ""],
    ["Limit", `Pauses at $${limit.toFixed(2)}`, limitNote],
  ];
}
