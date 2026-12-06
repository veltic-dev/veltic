import { schedule, type Db, type Executor } from "@veltic/db";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { integrationInboundEvents, integrationInstalls, obj, sampleAllowed } from "./core.ts";
import { INBOUND_JOB } from "./process.ts";
import { providerById } from "./providers.ts";

/* Signed webhook ingress. Verifies the provider's signature (and timestamp window
   or JWT expiry), deduplicates on the provider's delivery id, acknowledges fast
   and writes a jobs row; all processing happens in the job. Raw bodies are needed
   for HMAC verification, so the route parses the body as text itself. Only sample
   installs receive these simulated deliveries, whose signing keys are public test
   constants, so live mode refuses them; credential connections have no inbound route. */

export interface IngestResult {
  accepted: boolean;
  duplicate: boolean;
  deliveryId: string;
  reason?: string;
}

export async function ingestDelivery(
  db: Executor,
  input: { provider: string; installId: string; headers: Record<string, string | undefined>; rawBody: string; now?: Date },
): Promise<IngestResult> {
  const provider = providerById(input.provider);
  if (!provider) return { accepted: false, duplicate: false, deliveryId: "", reason: "unknown_provider" };
  const [install] = await db
    .select()
    .from(integrationInstalls)
    .where(eq(integrationInstalls.id, input.installId));
  if (!install || install.provider !== input.provider || !install.sample || !sampleAllowed())
    return { accepted: false, duplicate: false, deliveryId: "", reason: "unknown_install" };
  try {
    provider.verifyWebhook({ headers: input.headers, rawBody: input.rawBody, now: input.now ?? new Date() });
  } catch (error) {
    return {
      accepted: false,
      duplicate: false,
      deliveryId: "",
      reason: error instanceof Error && error.message.includes("stale") ? "stale_timestamp" : "bad_signature",
    };
  }
  let body: Record<string, unknown>;
  try {
    body = obj(JSON.parse(input.rawBody));
  } catch {
    return { accepted: false, duplicate: false, deliveryId: "", reason: "bad_body" };
  }
  const deliveryId = provider.deliveryId(input.headers, body);
  if (!deliveryId) return { accepted: false, duplicate: false, deliveryId: "", reason: "no_delivery_id" };
  const [row] = await db
    .insert(integrationInboundEvents)
    .values({
      accountId: install.accountId,
      installId: install.id,
      provider: install.provider,
      deliveryId,
      payload: body,
      status: "received",
    })
    .onConflictDoNothing()
    .returning({ id: integrationInboundEvents.id });
  if (!row) return { accepted: true, duplicate: true, deliveryId };
  await schedule(db, {
    accountId: install.accountId,
    kind: INBOUND_JOB,
    payload: { inboundId: row.id },
  });
  return { accepted: true, duplicate: false, deliveryId };
}

export function registerIntegrationHooks(app: FastifyInstance, db: Db) {
  void app.register(async (hooks) => {
    /* Signature checks need the exact bytes, so this scope keeps JSON as text. */
    hooks.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) => done(null, body));
    hooks.post("/hooks/:provider/:installId", async (request, reply) => {
      const params = request.params as { provider: string; installId: string };
      const rawBody = typeof request.body === "string" ? request.body : JSON.stringify(request.body ?? {});
      const headers: Record<string, string | undefined> = {};
      for (const [key, value] of Object.entries(request.headers)) headers[key.toLowerCase()] = Array.isArray(value) ? value[0] : value;
      const result = await db.transaction((tx) =>
        ingestDelivery(tx, { provider: params.provider, installId: params.installId, headers, rawBody }),
      );
      if (!result.accepted) {
        const status = result.reason === "unknown_install" || result.reason === "unknown_provider" ? 404 : 401;
        return reply.status(status).send({ ok: false, reason: result.reason });
      }
      return reply.status(200).send({ ok: true, duplicate: result.duplicate });
    });
  });
}
