import { CODING_CLIS, isCodingCli } from "./domain/agents.ts";
import type { Prefs } from "./domain/prefs.ts";
import { SOURCES } from "./catalog/models.ts";
import { modelAllowed, type ModelPolicy } from "./domain/settings.ts";
import { agentModel } from "./catalog/agent-models.ts";
import { SOURCE_DEFAULT_MODELS } from "./catalog/internal-models.ts";

/* What can run on a live server: the member's usable provider keys (personal, or enabled
   organization keys) and whether the operator configured a managed Fireworks key. */
export interface ModelAvailability {
  managed: boolean;
  providers: readonly string[];
}
/* Official CLIs sign in inside the workspace; Veltic's own agent needs a key for the
   model's provider (Veltic AI runs on Fireworks). */
export function sourceRunnable(source: string, model: string, available: ModelAvailability) {
  if (isCodingCli(source)) return SOURCES[source]?.models.includes(model) ?? false;
  const selected = agentModel(source, model);
  if (!selected) return false;
  return selected.provider === "fireworks"
    ? available.managed || available.providers.includes("fireworks")
    : available.providers.includes(selected.provider);
}
const LIVE_ORDER = ["veltic", "anthropic", "openai", "openrouter", "google", ...CODING_CLIS];

function liveChoice(prefs: Prefs, projectModel: string, policy: ModelPolicy | undefined, available: ModelAvailability) {
  const runnable = (id: string, model: string) =>
    Object.hasOwn(SOURCES, id) && modelAllowed(id, model, policy) && sourceRunnable(id, model, available);
  const preferred = prefs.aiDefault;
  if (preferred?.source) {
    const model =
      preferred.model || (SOURCES[preferred.source]?.models.find((m) => runnable(preferred.source, m)) ?? "");
    return runnable(preferred.source, model) ? { source: preferred.source, model } : { source: "", model: "" };
  }
  const serving = LIVE_ORDER.find((id) => projectModel && runnable(id, projectModel));
  if (serving) return { source: serving, model: projectModel };
  for (const id of LIVE_ORDER) {
    const wanted = SOURCE_DEFAULT_MODELS[id];
    const model = wanted && runnable(id, wanted) ? wanted : SOURCES[id]?.models.find((m) => runnable(id, m));
    if (model) return { source: id, model };
  }
  return { source: "", model: "" };
}

/* Shared by the web and API so an external client gets the owner's normal model choice.
   With availability in live mode, the default is the first choice that can run with the
   configured keys; a saved default that cannot run is never replaced silently. */
export function defaultAgentChoice(
  prefs: Prefs,
  projectModel: string,
  policy?: ModelPolicy,
  live = false,
  available?: ModelAvailability,
) {
  if (live && available) return liveChoice(prefs, projectModel, policy, available);
  const preferred = prefs.aiDefault;
  const source = preferred?.source || "veltic";
  const allowed = (id: string, model: string) =>
    modelAllowed(id, model, policy) && (!live || isCodingCli(id) || Boolean(agentModel(id, model)));
  const modelFor = (id: string, wanted: string) => {
    const models = SOURCES[id]?.models ?? [];
    const usable = models.filter((model) => allowed(id, model));
    return usable.includes(wanted) ? wanted : (usable[0] ?? (models.includes(wanted) ? wanted : (models[0] ?? wanted)));
  };
  if (!Object.hasOwn(SOURCES, source) || (preferred && !allowed(source, preferred.model)))
    return { source: "", model: "" };
  if (live && !preferred && projectModel && !allowed(source, projectModel)) return { source: "", model: "" };
  const model = modelFor(source, preferred?.model || projectModel);
  if (allowed(source, model)) return { source, model };
  const candidates = ["tool", "api"].flatMap((kind) => Object.keys(SOURCES).filter((id) => SOURCES[id]!.kind === kind));
  const fallback = candidates.find(
    (id) =>
      !live &&
      (prefs.aiConnections?.[id] as { status?: string } | undefined)?.status === "connected" &&
      SOURCES[id]!.models.some((m) => allowed(id, m)),
  );
  return fallback ? { source: fallback, model: modelFor(fallback, projectModel) } : { source: "", model: "" };
}
