import { z } from "zod";
import { secretHosts, secretName, secretFileDelivery } from "./secrets.ts";
import { egressHostname } from "./sandboxes.ts";

/* Secrets area: question payloads contain names and destination hosts only. */
export const secretFoundIn = z.object({
  path: z.string().trim().min(1).max(1000),
  line: z.number().int().positive().optional(),
  kind: z.string().trim().max(80).optional(),
});
export const requestSecretInput = z.object({
  name: secretName,
  delivery: secretFileDelivery.optional(),
  why: z.string().trim().min(1).max(1000),
  hosts: secretHosts.optional(),
  optional: z.boolean().optional(),
  foundIn: z.array(secretFoundIn).max(100).optional(),
  mode: z.enum(["brokered", "app"]).optional(),
  reason: z.string().trim().max(1000).optional(),
});
export type SecretRequest = z.infer<typeof requestSecretInput>;
export const networkRequest = z.object({
  host: egressHostname,
  why: z.string().trim().min(1).max(1000),
  foundIn: z.array(secretFoundIn).max(100).optional(),
});
export type NetworkRequest = z.infer<typeof networkRequest>;
export const requestSecretsInput = z
  .object({
    secrets: z.array(requestSecretInput).max(100).default([]),
    network: z.array(networkRequest).max(100).optional(),
  })
  .refine((input) => input.secrets.length > 0 || Boolean(input.network?.length), "Request keys or network access.");
export type SecretRequestsInput = z.infer<typeof requestSecretsInput>;
export const requestSecretInputJsonSchema = z.toJSONSchema(requestSecretInput, { target: "draft-7" });
export const requestSecretsInputJsonSchema = z.toJSONSchema(requestSecretsInput, { target: "draft-7" });
export const secretQuestionText = (request: SecretRequest | SecretRequest[], network: NetworkRequest[] = []) => {
  const requests = Array.isArray(request) ? request : [request];
  if (network.length)
    return requests.length
      ? `Asked for ${requests.length} ${requests.length === 1 ? "key" : "keys"} and network access`
      : "Asked for network access";
  return requests.length === 1 ? `Add ${requests[0]!.name}: ${requests[0]!.why}` : `Asked for ${requests.length} keys`;
};
export function secretRequestsOf(data: unknown): SecretRequest[] {
  if (!data || typeof data !== "object") return [];
  const value = data as { secret?: unknown; secrets?: unknown };
  const parsed = requestSecretsInput.safeParse({ secrets: value.secrets ?? (value.secret ? [value.secret] : []) });
  return parsed.success ? parsed.data.secrets : [];
}
export function networkRequestsOf(data: unknown): NetworkRequest[] {
  if (!data || typeof data !== "object") return [];
  const parsed = z.array(networkRequest).safeParse((data as { network?: unknown }).network ?? []);
  return parsed.success ? parsed.data : [];
}
export function secretQuestionData(
  request: SecretRequest | SecretRequest[],
  workspaceId: string,
  seq: number,
  network: NetworkRequest[] = [],
) {
  const secrets = requestSecretsInput.parse({ secrets: Array.isArray(request) ? request : [request], network }).secrets;
  const normalized = [
    ...new Map(secrets.map((secret) => [secret.name, { ...secret, hosts: secret.hosts ?? [] }])).values(),
  ];
  return {
    kind: "secret" as const,
    questionId: `${workspaceId}:${seq}`,
    requestRevision: seq,
    secrets: normalized,
    network: [...new Map(network.map((destination) => [destination.host, destination])).values()],
    ...(normalized.length === 1 ? { secret: normalized[0] } : {}),
    options: [],
    live: true,
  };
}
