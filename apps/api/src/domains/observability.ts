import { schema } from "@veltic/db";
import { contracts, isVelticError, staleRevision, VelticError, type OperationContract } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { op, type Op, type OpCtx } from "../op.ts";
import {
  decryptObservabilityHeaders,
  encryptObservabilityHeaders,
  notifyObservabilityChanged,
  observabilityConfig,
  observabilityView,
  recordObservabilityExport,
  sendObservabilityTest,
} from "../observability-store.ts";
import { asMutation, asQuery, t } from "../procedures.ts";
import { validateTelemetryEndpoint } from "../telemetry-endpoint.ts";

import { takeLimit } from "../signin-auth.ts";

const { observabilitySettings } = schema;
function observabilityOp<C extends OperationContract>(contract: C, run: Op<C>["run"]): Op<C> {
  const operation = op(contract, run);
  return {
    ...operation,
    afterCommit: (ctx) => {
      if (contract.name === "observability.update" || contract.name === "observability.disable")
        notifyObservabilityChanged(ctx.accountId);
    },
    run: async (ctx, input) => {
      try {
        return await operation.run(ctx, input);
      } catch (error) {
        if (isVelticError(error)) throw error;
        // oxlint-disable-next-line preserve-caught-error -- Database errors may contain encrypted header parameters.
        throw new Error("Observability settings are unavailable. Check the encryption key and database, then retry.");
      }
    },
  };
}
async function getSettings(ctx: OpCtx) {
  const [row] = await ctx.db
    .select()
    .from(observabilitySettings)
    .where(eq(observabilitySettings.accountId, ctx.accountId));
  return row;
}
async function lockSettings(ctx: OpCtx, expectedRevision: number) {
  await ctx.db.insert(observabilitySettings).values({ accountId: ctx.accountId }).onConflictDoNothing();
  const [row] = await ctx.db
    .select()
    .from(observabilitySettings)
    .where(eq(observabilitySettings.accountId, ctx.accountId))
    .for("update");
  if (!row || row.revision !== expectedRevision) throw staleRevision("Observability settings");
  return row;
}
export const observabilityOps = {
  observabilityGet: observabilityOp(contracts.observabilityGet, async (ctx) =>
    observabilityView(await getSettings(ctx)),
  ),
  observabilityUpdate: observabilityOp(contracts.observabilityUpdate, async (ctx, input) => {
    await validateTelemetryEndpoint(input.endpoint);
    const row = await lockSettings(ctx, input.expectedRevision);
    const sameOrigin = row.endpoint && new URL(row.endpoint).origin === new URL(input.endpoint).origin;
    const previous = sameOrigin ? decryptObservabilityHeaders(row) : {};
    const headers: Record<string, string> = {};
    for (const header of input.headers) {
      const value = header.value ?? previous[header.name];
      if (value === undefined)
        throw new VelticError(
          "BAD_REQUEST",
          sameOrigin ? "Enter a value for each new header." : "Re-enter header values for the new endpoint",
        );
      headers[header.name] = value;
    }
    const [saved] = await ctx.db
      .update(observabilitySettings)
      .set({
        enabled: true,
        endpoint: input.endpoint,
        protocol: input.protocol,
        headerNames: Object.keys(headers),
        encryptedHeaders: encryptObservabilityHeaders(ctx.accountId, headers),
        captureContent: input.captureContent,
        revision: row.revision + 1,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(observabilitySettings.accountId, ctx.accountId))
      .returning();
    return observabilityView(saved);
  }),
  observabilityDisable: observabilityOp(contracts.observabilityDisable, async (ctx, input) => {
    const row = await lockSettings(ctx, input.expectedRevision);
    const [saved] = await ctx.db
      .update(observabilitySettings)
      .set({
        enabled: false,
        encryptedHeaders: null,
        headerNames: [],
        captureContent: false,
        revision: row.revision + 1,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(observabilitySettings.accountId, ctx.accountId))
      .returning();
    return observabilityView(saved);
  }),
  observabilityTest: observabilityOp(contracts.observabilityTest, async (ctx, input) => {
    const row = await lockSettings(ctx, input.expectedRevision);
    const config = observabilityConfig(row);
    if (!config) throw new VelticError("BAD_REQUEST", "Save an endpoint before sending a test trace.");
    await validateTelemetryEndpoint(config.endpoint);
    if (!(await takeLimit(ctx.db, `observability-test:${ctx.accountId}`, 5, 60_000)))
      throw new VelticError("BAD_REQUEST", "Send at most 5 test traces per minute per organization.");
    const result = await sendObservabilityTest(config);
    await recordObservabilityExport(ctx.db, ctx.accountId, {
      revision: row.revision,
      spanCount: result.delivered ? 1 : 0,
      ...(result.error ? { error: result.error } : {}),
    });
    return result;
  }),
};
export const observabilityRouter = t.router({
  get: asQuery(observabilityOps.observabilityGet),
  update: asMutation(observabilityOps.observabilityUpdate),
  disable: asMutation(observabilityOps.observabilityDisable),
  test: asMutation(observabilityOps.observabilityTest),
});
