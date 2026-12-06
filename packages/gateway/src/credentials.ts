import { AsyncLocalStorage } from "node:async_hooks";
import { MISSING_INTERNAL_MODEL, type InternalModelProvider } from "@veltic/shared";

export interface GatewayCredential {
  provider: InternalModelProvider;
  key: string;
}
const credentials = new AsyncLocalStorage<{ credential: GatewayCredential | undefined }>();
const normalize = (value: GatewayCredential | string | undefined) =>
  typeof value === "string" ? { provider: "fireworks" as const, key: value } : value;

// The credential follows one authorized call chain, including its retries and tool calls.
// A bare string is a Fireworks key, as before provider choice existed.
export const withGatewayKey = <T>(credential: GatewayCredential | string | undefined, work: () => T): T =>
  credentials.run({ credential: normalize(credential) }, work);
export const scopedGatewayCredential = () => credentials.getStore()?.credential;
export const scopedGatewayKey = () => scopedGatewayCredential()?.key;
/* Without a scoped credential, the operator's managed Fireworks key serves the call. */
export const gatewayCredential = (env = process.env): GatewayCredential | undefined =>
  scopedGatewayCredential() ??
  (env.FIREWORKS_API_KEY ? { provider: "fireworks", key: env.FIREWORKS_API_KEY } : undefined);
export const gatewayKey = (env = process.env) => gatewayCredential(env)?.key;
/* Embeddings use Fireworks. A call scoped to another provider's key never falls back to
   the operator's key. */
export const fireworksKey = (env = process.env) => {
  const scoped = scopedGatewayCredential();
  if (scoped) return scoped.provider === "fireworks" ? scoped.key : undefined;
  return env.FIREWORKS_API_KEY || undefined;
};
export const missingGatewayKey = MISSING_INTERNAL_MODEL;
