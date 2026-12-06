import type { ModelAvailability } from "@veltic/shared";
import { queryClient, trpc } from "./api.ts";
import { useMe } from "./session.ts";

export const serverRuntime = () => queryClient.getQueryData(trpc.account.me.queryKey({}))?.runtime;
export const liveMode = () => serverRuntime()?.mode === "live";
export const workspaceSignIn = (source: string) => liveMode() && Boolean(serverRuntime()?.codingTools.includes(source));
/* What can run on a live server: the operator's managed Fireworks key and the member's
   usable provider keys. Undefined in mock mode and until the keys have loaded. */
export function modelAvailability(): ModelAvailability | undefined {
  if (!liveMode()) return undefined;
  const keys = queryClient.getQueryData(trpc.settings.providerKeys.queryKey({}));
  return keys ? { managed: Boolean(serverRuntime()?.managedModels), providers: keys.availableProviders } : undefined;
}
export const velticAiAvailable = () => {
  const available = modelAvailability();
  return !available || available.managed || available.providers.includes("fireworks");
};
export const useLiveMode = () => useMe().data?.runtime?.mode === "live";
export const servedModel = (source: string) => (source === "veltic" && liveMode() ? serverRuntime() : undefined);
export function servedModelNote(source: string) {
  const runtime = servedModel(source);
  return runtime
    ? `Served by ${runtime.model} · $${runtime.inputPrice} input / $${runtime.outputPrice} output per M tokens`
    : "";
}
