// Rubric checks
import { rubricRouter } from "./domains/rubrics.ts";
// Access tokens
import { accessTokensRouter } from "./domains/access-tokens.ts";
// Companion
import { companionRouter } from "./domains/companion.ts";
// Native sign-in
import { sessionsRouter } from "./domains/sessions.ts";
// Observability
import { observabilityRouter } from "./domains/observability.ts";
// Secrets
import { secretsRouter } from "./domains/secrets.ts";
// Instance
import { computeRouter } from "./domains/compute.ts";
import { instanceRouter } from "./domains/instance.ts";
// Desks
import { deskRouter } from "./domains/desks.ts";
import { deskDeliveryRouter } from "./domains/desk-delivery.ts";
// Realtime
import { realtimeRouter } from "./domains/realtime.ts";
// Product loop
import { productRouter } from "./domains/product.ts";
// Invitations
import { invitationsRouter } from "./domains/invitations.ts";
// Collaboration
import { collaborationRouter } from "./domains/collaboration.ts";
// Teams
import { teamsRouter } from "./domains/teams.ts";
import { accountRouter } from "./domains/account.ts";
import { agentsRouter } from "./domains/agents.ts";
import { askRouter } from "./domains/ask.ts";
import { boardRouter } from "./domains/board.ts";
import { projectsRouter } from "./domains/projects.ts";
import { reposRouter } from "./domains/repos.ts";
import { settingsRouter } from "./domains/settings.ts";
import { hostsRouter } from "./domains/hosts.ts";
/* integrations area */
import { integrationsRouter } from "./domains/integrations.ts";
// Sentry
import { sentryRouter } from "./domains/sentry.ts";
// GitHub App
import { githubAppRouter } from "./domains/github-app.ts";
// GitHub review bots
import { reviewBotsRouter } from "./domains/review-bots.ts";
import { t } from "./procedures.ts";
// Sign-in
import { signinRouter } from "./domains/signin.ts";

// Hosted Git
import { gitRouter } from "./domains/git.ts";
// Sandbox safety and durability
import { sandboxesRouter } from "./domains/sandboxes.ts";
// Usage
import { usageRouter } from "./domains/usage.ts";
// Self-host bootstrap
import { setupRouter } from "./domains/setup.ts";

/* One sub-router per area, keyed by the first segment of its contracts' names. */
export const appRouter = t.router({
  // Self-host bootstrap
  setup: setupRouter,
  // Compute
  compute: computeRouter,
  // Instance
  instance: instanceRouter,
  // Rubric checks
  rubrics: rubricRouter,
  // Access tokens
  accessTokens: accessTokensRouter,
  // Companion
  companion: companionRouter,
  // Native sign-in
  sessions: sessionsRouter,
  // Observability
  observability: observabilityRouter,
  // Secrets
  secrets: secretsRouter,
  // Desks
  desks: deskRouter,
  deskDelivery: deskDeliveryRouter,
  // Sign-in
  signin: signinRouter,
  // Realtime
  realtime: realtimeRouter,
  // Sandbox safety and durability
  sandboxes: sandboxesRouter,
  // Product loop
  product: productRouter,
  // Teams
  teams: teamsRouter,
  // Collaboration
  collaboration: collaborationRouter,
  // Invitations
  invitations: invitationsRouter,
  account: accountRouter,
  projects: projectsRouter,
  repos: reposRouter,
  board: boardRouter,
  agents: agentsRouter,
  settings: settingsRouter,
  ask: askRouter,
  hosts: hostsRouter,
  /* integrations area */
  integrations: integrationsRouter,
  // Sentry
  sentrySetup: sentryRouter,
  // GitHub App
  githubApp: githubAppRouter,
  reviewBots: reviewBotsRouter,
  // Hosted Git
  git: gitRouter,
  // Usage
  usage: usageRouter,
});
export type AppRouter = typeof appRouter;
export { createTrpcContext } from "./procedures.ts";
