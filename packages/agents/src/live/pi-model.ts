import { getModel } from "@earendil-works/pi-ai/compat";
import type { Api, Model } from "@earendil-works/pi-ai";
import { agentModel } from "@veltic/shared";

const catalogModel = getModel as (provider: string, id: string) => Model<Api> | undefined;

export function workspacePiModel(source: string, name: string, gatewayUrl: string) {
  const selected = agentModel(source, name);
  if (!selected) throw new Error(`${name} is not available through this agent's AI source. Choose another model.`);
  const base = catalogModel(selected.provider, selected.id);
  if (!base) throw new Error(`pi doesn't know the model ${selected.id}.`);
  const version =
    selected.api === "google-generative-ai" ? "/v1beta" : selected.api === "anthropic-messages" ? "" : "/v1";
  return { ...base, baseUrl: `${gatewayUrl.replace(/\/$/, "")}/${selected.provider}${version}` };
}
