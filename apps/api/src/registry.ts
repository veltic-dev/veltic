// Rubric checks
import { rubricOps } from "./domains/rubrics.ts";
// Instance
import { computeOps } from "./domains/compute.ts";
import { instanceOps } from "./domains/instance.ts";
// Access tokens
import { accessTokenOps } from "./domains/access-tokens.ts";
// Companion
import { companionOps } from "./domains/companion.ts";
// Native sign-in
import { sessionOps } from "./domains/sessions.ts";
// Observability
import { observabilityOps } from "./domains/observability.ts";
// Secrets
import { secretOps } from "./domains/secrets.ts";
// Desks
import { deskOps } from "./domains/desks.ts";
import { deskDeliveryOps } from "./domains/desk-delivery.ts";
// Product loop
import { productOps } from "./domains/product.ts";
// Invitations
import { invitationOps } from "./domains/invitations.ts";
// Invitations
export {
  invitationPublicContracts as publicInvitationContracts,
  invitationSessionContracts as sessionInvitationContracts,
} from "@veltic/shared";
// Collaboration
import { collaborationOps } from "./domains/collaboration.ts";
// Teams
import { teamOps } from "./domains/teams.ts";
import { accountOps } from "./domains/account.ts";
import { agentOps } from "./domains/agents.ts";
import { askOps } from "./domains/ask.ts";
import { boardOps } from "./domains/board.ts";
import { projectOps } from "./domains/projects.ts";
import { repoOps } from "./domains/repos.ts";
import { settingsOps } from "./domains/settings.ts";
import { hostOps } from "./domains/hosts.ts";
/* integrations area */
import { integrationOps } from "./domains/integrations.ts";
// Sentry
import { sentryOps } from "./domains/sentry.ts";
// GitHub App
import { githubAppOps } from "./domains/github-app.ts";
// GitHub review bots
import { reviewBotOps } from "./domains/review-bots.ts";
import type { Op } from "./op.ts";
// Sign-in
import { signinOps } from "./domains/signin.ts";
export { signinPublicContracts as publicAuthContracts } from "@veltic/shared";

// Hosted Git
import { gitOps } from "./domains/git.ts";
// Sandbox safety and durability
import { sandboxOps } from "./domains/sandboxes.ts";
// Usage
import { usageOps } from "./domains/usage.ts";

/* Every area's operations. The tRPC router and the /v1 routes are generated from these,
   and a test checks both expose exactly the registry. Add a new area's ops here. */
// Teams
const teamOperations: Op[] = [teamOps, invitationOps, collaborationOps].flatMap((ops) => Object.values(ops) as Op[]);
export const allOps: Op[] = [
  // Compute
  computeOps,
  // Instance
  instanceOps,
  // Rubric checks
  rubricOps,
  // Access tokens
  accessTokenOps,
  // Companion
  companionOps,
  // Native sign-in
  sessionOps,
  // Observability
  observabilityOps,
  // Secrets
  secretOps,
  // Desks
  deskOps,
  deskDeliveryOps,
  // Sign-in
  signinOps,
  // Sandbox safety and durability
  sandboxOps,
  productOps,
  accountOps,
  projectOps,
  repoOps,
  boardOps,
  agentOps,
  settingsOps,
  askOps,
  hostOps,
  /* integrations area */
  integrationOps,
  // Sentry
  sentryOps,
  // GitHub App
  githubAppOps,
  reviewBotOps,
  gitOps,
  // Usage
  usageOps,
]
  .flatMap((ops) => Object.values(ops) as Op[])
  .concat(teamOperations);
export type { Op, OpCtx, OpInput } from "./op.ts";

// Realtime
export { realtimeSubscriptions as allSubscriptions } from "./domains/realtime.ts";
