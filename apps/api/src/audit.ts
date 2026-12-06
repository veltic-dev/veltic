import { schema, type Executor } from "@veltic/db";
import type { OperationContract } from "@veltic/shared";
import { and, eq } from "drizzle-orm";

/* Fail closed for legacy ledger rows and private operations, including account prefs. */
export async function auditScope(
  db: Executor,
  accountId: string,
  contract: OperationContract,
  input: Record<string, unknown>,
) {
  // Desks: shared configuration changes are visible without exposing private desk work.
  if (contract.name.startsWith("desks.")) {
    if (
      ![
        "create",
        "update",
        "promote",
        "rollback",
        "pause",
        "resume",
        "delete",
        "deliveryRules",
        "approveImprovement",
        "improvementSchedule",
      ].includes(contract.name.slice(6))
    )
      return { scope: "owner" as const, projectId: null };
    let scope = input.scope;
    let projectId = typeof input.projectId === "string" ? input.projectId : null;
    if (typeof input.deskId === "string") {
      const [desk] = await db
        .select({ scope: schema.productAgents.scope, projectId: schema.productAgents.projectId })
        .from(schema.productAgents)
        .where(and(eq(schema.productAgents.accountId, accountId), eq(schema.productAgents.id, input.deskId)));
      scope = desk?.scope;
      projectId = desk?.projectId ?? null;
    }
    return {
      scope:
        scope === "organization"
          ? ("account" as const)
          : scope === "project"
            ? ("project" as const)
            : ("owner" as const),
      projectId,
    };
  }
  // Secrets: only names and scopes enter ledger results; input values are never stored.
  if (contract.name.startsWith("secrets.")) {
    if (contract.name === "secrets.answer") return { scope: "owner" as const, projectId: null };
    let secretScope = input.scope;
    let projectId = typeof input.projectId === "string" ? input.projectId : null;
    if (typeof input.id === "string") {
      const [row] = await db
        .select({ scope: schema.secrets.scope, projectId: schema.secrets.projectId })
        .from(schema.secrets)
        .where(and(eq(schema.secrets.accountId, accountId), eq(schema.secrets.id, input.id)));
      secretScope = row?.scope;
      projectId = row?.projectId ?? null;
    }
    return {
      scope:
        secretScope === "organization"
          ? ("account" as const)
          : secretScope === "project"
            ? ("project" as const)
            : ("owner" as const),
      projectId,
    };
  }
  if (contract.name === "settings.saveInstructions" && input.layer === "organization")
    return { scope: "account" as const, projectId: null };
  const publicSettings =
    (contract.name === "settings.saveInstructions" && input.layer === "project") ||
    (contract.name === "settings.saveRole" && typeof input.projectId === "string");
  const privateWorkspaceAction = ["board.prepareAuthor", "board.reconcile"].includes(contract.name);
  const accountAction =
    // Organization network administration.
    contract.name === "sandboxes.setPolicy" ||
    /^(teams\.|invitations\.)/.test(contract.name) ||
    ["settings.updateOrgSettings", "settings.inviteMember", "settings.cancelInvitation", "projects.create"].includes(
      contract.name,
    );
  if (accountAction && contract.scope === "account") return { scope: "account" as const, projectId: null };
  const intentionalShare = [
    "board.shareChanges",
    "agents.shareApp",
    "agents.revokeAppLink",
    "agents.pinAppLink",
    "agents.setAppLinkOptions",
  ].includes(contract.name);
  const sharedAction =
    publicSettings ||
    intentionalShare ||
    (contract.scope === "project" &&
      !privateWorkspaceAction &&
      /^(board\.|repos\.|integrations\.|projectAgents\.|suggestions\.|product\.|teams\.setProjectMember$)/.test(
        contract.name,
      )) ||
    ["settings.updateProjectSettings", "settings.updateRepoSettings", "projects.startBuilding"].includes(contract.name);
  const scope = sharedAction ? ("project" as const) : ("owner" as const);
  if (typeof input.projectId === "string") return { scope, projectId: input.projectId };
  // Automation scheduler
  if (typeof input.automationId === "string") {
    const [row] = await db
      .select({ projectId: schema.agentWorkspaces.projectId })
      .from(schema.automations)
      .innerJoin(
        schema.agentWorkspaces,
        and(
          eq(schema.agentWorkspaces.id, schema.automations.workspaceId),
          eq(schema.agentWorkspaces.accountId, schema.automations.accountId),
        ),
      )
      .where(and(eq(schema.automations.id, input.automationId), eq(schema.automations.accountId, accountId)));
    return { scope, projectId: row?.projectId ?? null };
  }
  const lookups = contract.name.startsWith("product.")
    ? ([
        // Product loop
        ["agentId", schema.productAgents],
        ["suggestionId", schema.productSuggestions],
        ["shotId", schema.productShots],
      ] as const)
    : ([
        ["taskId", schema.tasks],
        ["shareId", schema.sharedChanges],
        ["repoId", schema.repositories],
        ["workspaceId", schema.agentWorkspaces],
        ["grantId", schema.previewGrants],
        ["roleId", schema.roles],
        ["noteId", schema.agentNotes],
        // Integrations
        ["installId", schema.integrationInstalls],
      ] as const);
  for (const [key, table] of lookups) {
    if (typeof input[key] !== "string") continue;
    const [row] = await db
      .select({ projectId: table.projectId })
      .from(table)
      .where(and(eq(table.id, input[key]), eq(table.accountId, accountId)));
    if (row) return { scope, projectId: row.projectId };
  }
  return { scope: "owner" as const, projectId: null };
}
