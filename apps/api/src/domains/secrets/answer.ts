import { answerSecretQuestion } from "@veltic/agents";
import { effectiveSecrets, requireAction, requireOwnWorkspace, resolveSecretRows, schema } from "@veltic/db";
import {
  hostIdOf,
  id,
  notFound,
  networkRequestsOf,
  sandboxEgressPolicy,
  secretHostAllowed,
  secretRequestsOf,
  staleRevision,
  VelticError,
  type WorkspaceBody,
  type contracts,
} from "@veltic/shared";
import { and, desc, eq } from "drizzle-orm";
import type { OpCtx, OpInput } from "../../op.ts";
import { saveSecretItems } from "./save.ts";
import { workspaceStartContext } from "../../agents-start-context.ts";

/* Values stay inside this transaction; answers and the ledger contain metadata only. */
export async function answerSecret(ctx: OpCtx, input: OpInput<typeof contracts.answerSecret>) {
  const match = /^([0-9a-f-]{36}):([1-9][0-9]*)$/i.exec(input.questionId);
  if (!match) throw notFound("Secret request");
  const workspaceId = match[1]!;
  const seq = Number(match[2]);
  if (!id.safeParse(workspaceId).success || !Number.isSafeInteger(seq)) throw notFound("Secret request");
  await requireAction(ctx.db, ctx, "workspace.write", { workspaceId });
  const workspace = await requireOwnWorkspace(ctx.db, ctx, workspaceId, { lock: true });
  const questions = await ctx.db
    .select()
    .from(schema.agentEvents)
    .where(
      and(
        eq(schema.agentEvents.accountId, ctx.accountId),
        eq(schema.agentEvents.workspaceId, workspace.id),
        eq(schema.agentEvents.kind, "question"),
      ),
    )
    .orderBy(desc(schema.agentEvents.seq));
  const question = questions.find((event) => (event.data as Record<string, unknown>)?.kind === "secret");
  if (!question || question.seq !== seq)
    throw new VelticError("STALE_REVISION", "This secret request was already answered or replaced.");
  const data = question.data as Record<string, unknown>;
  const requests = secretRequestsOf(data);
  const networkRequests = networkRequestsOf(data);
  if (!requests.length && !networkRequests.length) throw notFound("Secret request");
  if ((data.requestRevision ?? seq) !== input.expectedRevision)
    throw new VelticError("STALE_REVISION", "This secret request changed. Open the current request.");
  const body = workspace.body as WorkspaceBody;
  if (
    body.answered?.[String(seq)] !== undefined &&
    !body.keysSkipped?.length &&
    !(data.skipped === true && networkRequests.length)
  )
    throw new VelticError("STALE_REVISION", "This secret request was already answered or replaced.");
  if (input.projectId && input.projectId !== workspace.projectId) throw notFound("Project");
  if (input.skip && (input.items?.length || input.network?.length))
    throw new VelticError("BAD_REQUEST", "Save the keys and network access or skip this request.");
  const network = [...new Set(input.network ?? [])];
  if (network.some((host) => !networkRequests.some((request) => request.host === host)))
    throw new VelticError("BAD_REQUEST", "Allow only the hosts named in this request.");
  if (network.length) {
    if (hostIdOf(body))
      throw new VelticError("BAD_REQUEST", "Device workspace network access is managed on its owner's device.");
    if (input.networkExpectedRevision === undefined)
      throw new VelticError("BAD_REQUEST", "Review the latest workspace network settings before allowing hosts.");
    const [organization] = await ctx.db
      .select()
      .from(schema.sandboxPolicies)
      .where(eq(schema.sandboxPolicies.accountId, ctx.accountId));
    if (!sandboxEgressPolicy.parse(organization?.policy ?? {}).allowWorkspaceExtensions)
      throw new VelticError("BAD_REQUEST", "Organization policy does not allow workspace network extensions.");
    const settingsScope = {
      accountId: workspace.accountId,
      ownerUserId: workspace.ownerUserId,
      workspaceId: workspace.id,
    };
    await ctx.db.insert(schema.sandboxWorkspaceSettings).values(settingsScope).onConflictDoNothing();
    const settingsWhere = and(
      eq(schema.sandboxWorkspaceSettings.accountId, settingsScope.accountId),
      eq(schema.sandboxWorkspaceSettings.ownerUserId, settingsScope.ownerUserId),
      eq(schema.sandboxWorkspaceSettings.workspaceId, settingsScope.workspaceId),
    );
    const [settings] = await ctx.db.select().from(schema.sandboxWorkspaceSettings).where(settingsWhere).for("update");
    if (!settings || settings.revision !== input.networkExpectedRevision) throw staleRevision("Sandbox settings");
    const allowances = [...new Set([...settings.allowances, ...network])];
    if (allowances.length > 100)
      throw new VelticError("BAD_REQUEST", "A workspace can have at most 100 additional hosts.");
    await ctx.db
      .update(schema.sandboxWorkspaceSettings)
      .set({ allowances, revision: settings.revision + 1 })
      .where(settingsWhere);
  }
  if (input.items) {
    const names = new Set(requests.map((request) => request.name));
    if (input.items.some((item) => !names.has(item.name)))
      throw new VelticError("BAD_REQUEST", "Save only the keys named in this request.");
    const [organization] = await ctx.db
      .select()
      .from(schema.sandboxPolicies)
      .where(eq(schema.sandboxPolicies.accountId, ctx.accountId));
    const policy = sandboxEgressPolicy.parse(organization?.policy ?? {});
    if (
      input.items.some((item) => item.hosts.some((host) => !secretHostAllowed(policy, input.scope ?? "personal", host)))
    )
      throw new VelticError("BAD_REQUEST", "Your organization allows only the hosts in Organization → Network.");
    await saveSecretItems(
      ctx,
      { scope: input.scope ?? "personal", projectId: workspace.projectId },
      input.items.map((item) => ({
        ...item,
        ...(item.delivery !== undefined
          ? {}
          : { delivery: requests.find((request) => request.name === item.name)?.delivery }),
      })),
    );
  }
  const rows = effectiveSecrets(
    await resolveSecretRows(ctx.db, {
      accountId: ctx.accountId,
      ownerUserId: workspace.ownerUserId,
      projectId: workspace.projectId,
      workspaceId,
    }),
  );
  const secrets = rows.filter((item) => requests.some((request) => request.name === item.name));
  const missing = requests.filter((request) => !secrets.some((secret) => secret.name === request.name));
  if (!input.skip && !input.items && !network.length && missing.some((request) => !request.optional))
    throw new VelticError(
      "BAD_REQUEST",
      `Add ${missing.map((request) => request.name).join(", ")} using the secure fields before continuing.`,
    );
  if (!input.skip && hostIdOf(body)) {
    const brokered = secrets.find((secret) => secret.mode === "brokered");
    if (brokered)
      throw new VelticError(
        "BAD_REQUEST",
        `${brokered.name} is brokered and unavailable on this device. Choose app mode to make it visible to the agent and app.`,
      );
  }
  return answerSecretQuestion(
    { ...ctx, ...workspaceStartContext() },
    {
      workspaceId,
      seq,
      skip: Boolean(input.skip),
      missing,
      network,
      secrets: secrets.map((secret) => ({
        name: secret.name,
        mode: secret.mode as "app" | "brokered",
        hosts: secret.hosts,
        scope: secret.scope,
        projectId: secret.projectId,
      })),
    },
  );
}
