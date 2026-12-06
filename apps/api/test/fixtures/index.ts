// Rubric checks
import { rubricFixtures } from "./rubrics.ts";
// Access tokens
import { accessTokenFixtures } from "./access-tokens.ts";
// Native sign-in
import { nativeSigninFixtures } from "./native-signin.ts";
// Observability
import { observabilityFixtures } from "./observability.ts";
// Secrets
import { secretFixtures } from "./secrets.ts";
// Desks
import { deskFixtures } from "./desks.ts";
// Realtime
import { realtimeFixtures } from "./realtime.ts";
// Product loop
import { productFixtures } from "./product.ts";
// Collaboration and invitations
import { collaborationFixtures } from "./collaboration.ts";
import { invitationFixtures } from "./invitations.ts";
// Teams
import { teamFixtures } from "./teams.ts";
import { accountFixtures } from "./account.ts";
import { agentFixtures } from "./agents.ts";
import { askFixtures } from "./ask.ts";
import { boardFixtures } from "./board.ts";
import type { FixtureEnv } from "./env.ts";
import { projectFixtures } from "./projects.ts";
import { repoFixtures } from "./repos.ts";
import { settingsFixtures } from "./settings.ts";
import { hostFixtures } from "./hosts.ts";
/* integrations area */
import { integrationFixtures } from "./integrations.ts";
// Sentry
import { sentryFixtures } from "./sentry.ts";
// GitHub App
import { githubAppFixtures } from "./github-app.ts";
// Instance
import { instanceFixtures } from "./instance.ts";
// GitHub review bots
import { reviewBotFixtures } from "./review-bots.ts";

// Hosted Git
import { gitFixtures } from "./git.ts";
// Sandbox safety and durability
import { sandboxFixtures } from "./sandboxes.ts";
// Sign-in
import { signinFixtures } from "./signin.ts";
// Desk delivery
import { deskDeliveryFixtures } from "./desk-delivery.ts";
// Usage
import { usageFixtures } from "./usage.ts";

/* Every area's fixtures. Each area owns its file; add a new area here. */
export async function loadFixtures(env: FixtureEnv) {
  const all = await Promise.all(
    [
      // Rubric checks
      rubricFixtures,
      // Access tokens
      accessTokenFixtures,
      // Native sign-in
      nativeSigninFixtures,
      // Observability
      observabilityFixtures,
      // Secrets
      secretFixtures,
      // Desks
      deskFixtures,
      // Sign-in
      signinFixtures,
      // Desk delivery
      deskDeliveryFixtures,
      // Realtime
      realtimeFixtures,
      // Sandbox safety and durability
      sandboxFixtures,
      // Product loop
      productFixtures,
      // Teams
      teamFixtures,
      collaborationFixtures,
      invitationFixtures,
      accountFixtures,
      projectFixtures,
      repoFixtures,
      boardFixtures,
      agentFixtures,
      settingsFixtures,
      askFixtures,
      hostFixtures,
      /* integrations area */
      integrationFixtures,
      // Sentry
      sentryFixtures,
      // GitHub App
      githubAppFixtures,
      // Instance
      instanceFixtures,
      reviewBotFixtures,
      // Hosted Git
      gitFixtures,
      // Usage
      usageFixtures,
    ].map((f) => f(env)),
  );
  return Object.assign({}, ...all) as Record<string, Record<string, unknown>>;
}
export { loadIds } from "./env.ts";
