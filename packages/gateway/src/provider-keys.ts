import { type KeyProvider, providerRoute } from "./proxy.ts";
import { requestUpstream } from "./request.ts";
import { providerErrorMessage } from "./resilience.ts";

/* Control-plane checks share the gateway's connection deadlines and credential boundary.
   Listing models makes no inference call and creates no billable token reservation. */
export async function checkProviderKey(provider: KeyProvider, key: string): Promise<{ ok: boolean; message: string }> {
  const route = providerRoute(provider, "Key check", "", { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  const path =
    provider === "google" ? "/v1beta/models?pageSize=1" : provider === "openrouter" ? "/v1/key" : "/v1/models";
  const headers: Record<string, string> =
    provider === "anthropic"
      ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
      : provider === "google"
        ? { "x-goog-api-key": key }
        : { authorization: `Bearer ${key}` };
  try {
    const { response } = await requestUpstream(
      `${route.upstream}${path}`,
      { method: "GET", headers },
      {
        firstByteTimeoutMs: 10_000,
        totalTimeoutMs: 15_000,
      },
    );
    void response.body?.cancel().catch(() => {});
    return response.ok
      ? { ok: true, message: "OK" }
      : { ok: false, message: providerErrorMessage(provider, response.status) };
  } catch {
    return { ok: false, message: "The provider could not be reached. Try again later." };
  }
}
