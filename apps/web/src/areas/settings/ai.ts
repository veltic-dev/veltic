import { useQuery } from "@tanstack/react-query";
import {
  COMPANIES,
  RETIRED_SOURCES,
  SOURCES,
  modelAllowed,
  modelInfo,
  sourceIds,
  type AiConnection,
  type ModelPolicy,
  type Prefs,
} from "@veltic/shared";
import { queryClient, trpc } from "../../lib/api.ts";
import { liveMode, workspaceSignIn } from "../../lib/runtime.ts";

/* Personal AI connections, defaults and model lookups (mockups-mvp/providers.js and models.js).
   Coding-tool connection metadata lives in preferences; provider keys are stored separately. */
export const company = (id: string) => COMPANIES[id] ?? { name: id };
export const known = (source: string) => source in SOURCES;
export function sourceSpec(source: string) {
  const spec = SOURCES[source];
  if (spec) return { ...spec, retired: false };
  const retired = RETIRED_SOURCES[source];
  return {
    name: retired?.[0] ?? "Unavailable source",
    kind: "retired" as const,
    company: "",
    models: [] as string[],
    billing: "No longer offered",
    detail: `${retired?.[1] ?? "Choose another source;"} Nothing switches to paid AI automatically.`,
    retired: true,
    plan: undefined,
    tier: undefined,
    tool: undefined,
    sample: undefined,
    hosted: undefined,
  };
}
export const hosted = (source: string) => SOURCES[source]?.hosted !== false;
export const dollars = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
export function price(model: string) {
  const p = modelInfo(model).price;
  return p ? `${dollars(p[0] ?? 0)} · ${dollars(p[1] ?? 0)}` : "";
}
export const labCount = (models: string[]) => new Set(models.map((m) => modelInfo(m).lab)).size;
export const connectionsOf = (prefs: Prefs) => (prefs.aiConnections ?? {}) as Record<string, AiConnection>;
export function connectionStatus(prefs: Prefs, source: string) {
  if (source === "veltic") return "connected";
  if (!known(source)) return "retired";
  if (workspaceSignIn(source)) return "workspace";
  if (SOURCES[source]?.kind === "api") {
    const available = queryClient.getQueryData(trpc.settings.providerKeys.queryKey({}))?.availableProviders;
    if (available) return available.some((provider) => provider === source) ? "connected" : "disconnected";
  }
  if (liveMode() && SOURCES[source]?.kind !== "api") return "disconnected";
  return connectionsOf(prefs)[source]?.status ?? "disconnected";
}
export const STATUS_LABEL: Record<string, string> = {
  connected: "Connected",
  workspace: "Sign in inside the workspace",
  quota: "Allowance reached",
  expired: "Sign-in needed",
  disconnected: "Not connected",
  retired: "No longer offered",
  pending: "Connecting",
};
export const statusLabel = (prefs: Prefs, source: string) =>
  STATUS_LABEL[connectionStatus(prefs, source)] ?? "Not connected";
export function modelFor(source: string, preferred: string, policy: ModelPolicy) {
  const models = SOURCES[source]?.models ?? [];
  const allowed = models.filter((m) => modelAllowed(source, m, policy));
  return allowed.includes(preferred)
    ? preferred
    : (allowed[0] ?? (models.includes(preferred) ? preferred : (models[0] ?? preferred)));
}
/* Your saved default, else Veltic AI with the project's default model. A default that is no
   longer offered or allowed selects nothing, so the choice waits for you. */
export function defaultChoice(prefs: Prefs, policy: ModelPolicy, projectModel: string) {
  const preferred = prefs.aiDefault ?? null;
  const saved =
    liveMode() &&
    preferred?.source !== "veltic" &&
    SOURCES[preferred?.source ?? ""]?.kind !== "api" &&
    !workspaceSignIn(preferred?.source ?? "")
      ? null
      : preferred;
  const source = saved?.source ?? "veltic";
  if (!known(source) || (saved && !modelAllowed(source, saved.model, policy))) return { source: "", model: "" };
  const model = modelFor(source, saved?.model ?? projectModel, policy);
  if (modelAllowed(source, model, policy)) return { source, model };
  const plan = [...sourceIds("tool"), ...sourceIds("api")].find(
    (id) =>
      connectionStatus(prefs, id) === "connected" &&
      (SOURCES[id]?.models ?? []).some((m) => modelAllowed(id, m, policy)),
  );
  return plan ? { source: plan, model: modelFor(plan, projectModel, policy) } : { source: "", model: "" };
}
export function blockedDefault(prefs: Prefs, policy: ModelPolicy) {
  const saved = prefs.aiDefault ?? null;
  return saved && known(saved.source) && !modelAllowed(saved.source, saved.model, policy) ? saved : null;
}
/* Realtime keeps preferences fresh while a sign-in or sample key connects. */
export function usePrefsWhilePending() {
  const me = useQuery(trpc.account.me.queryOptions({}));
  return (me.data?.prefs ?? {}) as Prefs;
}
