import { SOURCES } from "@veltic/shared";
import { usePrefs } from "../../lib/prefs.ts";
import { connection, price } from "../agents/start/choices.ts";
import { ModelPicker } from "../agents/start/model-picker.tsx";
import { useProviderKeys } from "../settings/provider-keys.tsx";

/* New project uses the same served-model and credential states as Start agent. */
export const ModelField = ModelPicker;
export const modelPrice = price;
export const sourceName = (source: string) => SOURCES[source]?.name ?? "Veltic AI";
export function useConnections() {
  const prefs = usePrefs();
  const keys = useProviderKeys();
  return {
    status: (source: string) =>
      keys.data?.availableProviders.some((provider) => provider === source)
        ? "connected"
        : connection(prefs, source).status,
    label: (source: string) => connection(prefs, source).label,
  };
}
