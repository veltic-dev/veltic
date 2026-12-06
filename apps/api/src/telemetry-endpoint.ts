import { lookup } from "node:dns/promises";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { isIP } from "node:net";
import { VelticError } from "@veltic/shared";
import { isPublicWebhookAddress } from "./domains/desk-delivery/webhook.ts";

type Address = { address: string; family: number };
type Resolver = (hostname: string) => Promise<Address[]>;
const resolve: Resolver = (hostname) => lookup(hostname, { all: true });
const refused = (message: string): never => {
  throw new VelticError("BAD_REQUEST", message);
};

export async function telemetryTarget(value: string, env = process.env, dns: Resolver = resolve, operator = false) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refused("Enter a valid collector URL.");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const local = ["localhost", "127.0.0.1", "::1"].includes(hostname);
  if (url.username || url.password || url.hash)
    return refused("Keep credentials in headers and remove the URL fragment.");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local && env.NODE_ENV !== "production"))
    return refused("Use HTTPS for the collector. HTTP is allowed only for localhost in development.");
  let addresses: Address[];
  try {
    addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await dns(hostname);
  } catch {
    return refused("The collector hostname could not be resolved.");
  }
  const allowed = (address: string) =>
    (operator &&
      (env.OTEL_ALLOW_PRIVATE_ENDPOINTS === "1" ||
        (local && env.NODE_ENV !== "production" && ["127.0.0.1", "::1"].includes(address)))) ||
    isPublicWebhookAddress(address);
  if (!addresses.length || addresses.some(({ address }) => !allowed(address)))
    return refused("The collector must resolve to public internet addresses.");
  return { url, target: addresses[0]! };
}

export async function validateTelemetryEndpoint(value: string): Promise<void> {
  await telemetryTarget(value);
}

// Every new socket resolves again and pins the validated address, closing the DNS rebinding gap.
export const telemetryAgent =
  (endpoint: string, env = process.env, operator = false) =>
  async (protocol: string) => {
    const Agent = protocol === "https:" ? HttpsAgent : HttpAgent;
    return new Agent({
      keepAlive: false,
      lookup: (_hostname, options, callback) => {
        void telemetryTarget(endpoint, env, resolve, operator).then(
          ({ target }) => {
            if (typeof options === "object" && options.all)
              (callback as unknown as (error: null, addresses: Address[]) => void)(null, [target]);
            else callback(null, target.address, target.family);
          },
          () => callback(new Error("Collector connection refused by endpoint policy."), "", 4),
        );
      },
    });
  };
