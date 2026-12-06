import type { IntegrationProviderId } from "@veltic/shared";
import { request } from "node:https";
import { publicWebhookTarget } from "../../desk-delivery/webhook.ts";
import { fakeProviderResponse } from "./fake.ts";

/* Outbound requests for credential connections. Live mode reaches the provider over
   HTTPS, pinned to an address checked to be public (the same SSRF-safe resolution the
   notification webhooks use), with a timeout and a response size cap. Mock mode
   answers from Veltic's deterministic built-in test provider. INTEGRATIONS_FAKE_ORIGIN
   (tests only) sends every request to a local fake over HTTP instead. */

export interface ProviderRequest {
  provider: IntegrationProviderId;
  url: string;
  method: "GET" | "POST" | "DELETE";
  headers?: Record<string, string>;
  body?: unknown;
}
export interface ProviderResponse {
  status: number;
  data: unknown;
  text: string;
}
export type ProviderHttp = (input: ProviderRequest) => Promise<ProviderResponse>;

const MAX_BYTES = 1_000_000;
const TIMEOUT_MS = 15_000;

const parse = (text: string) => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};

const encode = (input: ProviderRequest) => (input.body === undefined ? undefined : JSON.stringify(input.body));

const liveRequest: ProviderHttp = async (input) => {
  const { url, target } = await publicWebhookTarget(input.url);
  const body = encode(input);
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: input.method,
        timeout: TIMEOUT_MS,
        family: target.family,
        // Pin the validated address; a DNS change cannot redirect this request internally.
        lookup: (_hostname, _options, callback) => callback(null, target.address, target.family),
        headers: {
          accept: "application/json",
          "user-agent": "Veltic-Integrations/1.0",
          ...(body === undefined
            ? {}
            : { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }),
          ...input.headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) response.destroy(new Error("The provider's response was too large."));
          else chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ status: response.statusCode ?? 0, data: parse(text), text: text.slice(0, 2000) });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("The provider did not answer in time.")));
    req.on("error", reject);
    req.end(body);
  });
};

const fakeOriginRequest =
  (origin: string): ProviderHttp =>
  async (input) => {
    const url = new URL(input.url);
    const target = `${origin.replace(/\/$/, "")}/${input.provider}/${url.host}${url.pathname}${url.search}`;
    const body = encode(input);
    const response = await fetch(target, {
      method: input.method,
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...input.headers },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    return { status: response.status, data: parse(text), text: text.slice(0, 2000) };
  };

const mockRequest: ProviderHttp = async (input) => {
  const result = fakeProviderResponse(input);
  const text = typeof result.body === "string" ? result.body : JSON.stringify(result.body);
  return { status: result.status, data: typeof result.body === "string" ? null : result.body, text };
};

/* INTEGRATIONS_FAKE_ORIGIN sends provider requests, credentials included, to a test server
   over plain HTTP. Production refuses it outright rather than quietly ignoring it. */
export const FAKE_ORIGIN_IN_PRODUCTION =
  "INTEGRATIONS_FAKE_ORIGIN is a test setting and is refused in production. Remove it.";
export function providerHttp(env = process.env): ProviderHttp {
  if (env.INTEGRATIONS_FAKE_ORIGIN && env.NODE_ENV === "production") throw new Error(FAKE_ORIGIN_IN_PRODUCTION);
  if (env.INTEGRATIONS_FAKE_ORIGIN) return fakeOriginRequest(env.INTEGRATIONS_FAKE_ORIGIN);
  if (env.MODEL_MODE !== "live") return mockRequest;
  return liveRequest;
}
