// Rubric checks
import { rubricContracts } from "./rubrics.ts";
// Compute
import { computeContracts } from "./compute.ts";
// Instance
import { instanceContracts } from "./instance.ts";
export { instanceEmailInput, smtpUrl } from "./instance.ts";
// Access tokens
import { accessTokenContracts } from "./access-tokens.ts";
// Companion
import { companionContracts } from "./companion.ts";
// Native sign-in
import { nativeSigninContracts } from "./native-signin.ts";
export {
  formatDeviceCode,
  deviceUserCode,
  deviceDecision,
  deviceVerification,
  deviceAuthContracts,
  deviceAuthError,
} from "./native-signin.ts";
// Observability
import { observabilityContracts } from "./observability.ts";
// GitHub App
import { githubAppContracts } from "./github-app.ts";
// GitHub review bots
import { reviewBotContracts } from "./review-bots.ts";
// Secrets
import { secretContracts } from "./secrets.ts";
// Desks delivery
import { deskDeliveryContracts } from "./desk-delivery.ts";
// Desks
import { deskContracts } from "./desks.ts";
// Product loop
import { productContracts } from "./product.ts";
// Invitations
import { invitationContracts } from "./invitations.ts";
// Invitations
export { invitationPublicContracts, invitationSessionContracts, type InvitationCredentials } from "./invitations.ts";
// Collaboration
import { collaborationContracts } from "./collaboration.ts";
// Teams
import { teamContracts } from "./teams.ts";
import { accountContracts } from "./account.ts";
import { agentContracts } from "./agents.ts";
import { askContracts } from "./ask.ts";
import { boardContracts } from "./board.ts";
import { projectContracts } from "./projects.ts";
import { repoContracts } from "./repos.ts";
import { settingsContracts } from "./settings.ts";
import { hostContracts } from "./hosts.ts";
/* integrations area */
import { integrationContracts } from "./integrations.ts";
// Sentry
import { sentryContracts } from "./sentry.ts";

// Hosted Git
import { gitContracts } from "./git.ts";
// Sandbox safety and durability
import { sandboxContracts } from "./sandboxes.ts";
// Sign-in
import { signinContracts } from "./signin.ts";
// Usage
import { usageContracts } from "./usage.ts";
export { signinPublicContracts, type RequestSigninInput, type VerifySigninInput } from "./signin.ts";

/* One flat registry of every contract. Each area owns its file; add the new area here. */
export const contracts = {
  // Compute
  ...computeContracts,
  // Instance
  ...instanceContracts,
  // Rubric checks
  ...rubricContracts,
  // Access tokens
  ...accessTokenContracts,
  // Companion
  ...companionContracts,
  // Native sign-in
  ...nativeSigninContracts,
  // Observability
  ...observabilityContracts,
  // GitHub App
  ...githubAppContracts,
  ...reviewBotContracts,
  // Secrets
  ...secretContracts,
  // Desks delivery
  ...deskDeliveryContracts,
  // Desks
  ...deskContracts,
  // Sign-in
  ...signinContracts,
  // Sandbox safety and durability
  ...sandboxContracts,
  // Product loop
  ...productContracts,
  // Invitations
  ...invitationContracts,
  // Collaboration
  ...collaborationContracts,
  // Teams
  ...teamContracts,
  ...accountContracts,
  ...projectContracts,
  ...repoContracts,
  ...boardContracts,
  ...agentContracts,
  ...settingsContracts,
  ...askContracts,
  ...hostContracts,
  /* integrations area */
  ...integrationContracts,
  // Sentry
  ...sentryContracts,
  // Hosted Git
  ...gitContracts,
  // Usage
  ...usageContracts,
};
export type Contracts = typeof contracts;
export * from "./helpers.ts";
export { imageUpload, MESSAGE_IMAGES } from "./agents.ts";

// Realtime
export { realtimeContracts } from "./realtime.ts";

// Self-host bootstrap: pre-account endpoints have their own setup-code authorization.
export { setupPublicContracts, instancePassword } from "./setup.ts";
