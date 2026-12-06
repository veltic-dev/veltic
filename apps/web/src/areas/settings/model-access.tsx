import {
  INTERNAL_MODELS,
  internalModelProvider,
  type InternalModelProvider,
  type ModelKeyProvider,
} from "@veltic/shared";
import { useMe } from "../../lib/session.ts";
import { useProviderKeys } from "./provider-keys.tsx";

/* Which provider serves Ask and Desks on a live server (INTERNAL_MODELS), mirroring the API:
   personal calls may use the member's own keys, shared desks only enabled organization keys.
   undefined while loading or in mock mode; null when no key can serve them. */
export function useInternalModel(scope: "personal" | "shared" = "personal"):
  | { provider: InternalModelProvider; model: string }
  | null
  | undefined {
  const me = useMe();
  const live = me.data?.runtime?.mode === "live";
  const keys = useProviderKeys(live);
  if (!live || !keys.data) return undefined;
  const providers: readonly ModelKeyProvider[] =
    scope === "shared" && keys.data.canManageOrganization
      ? keys.data.organization.filter((key) => key.enabled).map((key) => key.provider)
      : keys.data.availableProviders;
  const provider = internalModelProvider(providers, Boolean(me.data?.runtime?.managedModels));
  return provider ? { provider, model: INTERNAL_MODELS[provider].model } : null;
}

/* Said up front, so nobody finds out from a failed run that a CLI sign-in cannot serve them. */
export function InternalModelNotice({ feature, scope }: { feature: "Ask" | "Desks"; scope?: "personal" | "shared" }) {
  const model = useInternalModel(scope);
  if (model !== null) return null;
  return (
    <p className="notice" role="note" data-internal-model-missing>
      {feature} needs a model API key. Official coding CLIs such as Claude Code and Codex sign in inside each
      agent&apos;s workspace, so Veltic cannot use them for {feature}. Add an Anthropic, OpenAI, OpenRouter or Fireworks
      key in <a href="/settings/organization/models">Organization → Models</a> or{" "}
      <a href="/settings/personal/keys">Personal → API keys</a>.
    </p>
  );
}
