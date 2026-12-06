/* The agent coordinator: private agent workspaces, their simulated engine (MODEL_MODE=mock),
   lifecycle, cooperation between one owner's agents and app links. Every operation is scoped
   to the caller as owner; another developer's workspace is NOT_FOUND. */
export { changes, changedFiles, events, get, listMine } from "./queries.ts";
export { start } from "./start.ts";
// BYOK
export { requireAgentModel } from "./model-choice.ts";
// Workspace file storage
export { compactWorkspaceFiles } from "./file-store.ts";
export { backfillWorkspaceFiles } from "./file-backfill.ts";
/* cleanup area */
export { backfillComputeTargets, resolveLegacyTarget } from "./compute-target.ts";
export { applyAppSetup } from "./setup.ts";
/* Preview services */
export { startService } from "./services.ts";
export {
  addTerminal,
  closeTerminal,
  discard,
  markCaughtUp,
  markSeen,
  pause,
  remove,
  resume,
  runCommand,
  setAiAccess,
  setLimit,
  setProcess,
  startAfterStopping,
  startWorkspace,
  stop,
} from "./lifecycle.ts";
export { capacityView, type CapacitySources } from "./capacity.ts";
export {
  answer,
  answerSecretQuestion,
  build,
  cancelQueued,
  editPlan,
  fix,
  interrupt,
  planRevision,
  recover,
  rerunChecks,
  restoreCheckpoint,
  runQueued,
  saveCheckpoint,
  saveContext,
  send,
  sendFeedback,
  setMode,
} from "./work.ts";
export { acceptHandoff, connect, disconnect, handoffs, sendHandoff } from "./collab.ts";
export {
  feedback,
  grants,
  linkToken,
  pin,
  previewState,
  revoke,
  setLinkOptions,
  share,
  /* cleanup area */
  shareWorkspace,
  writeAppData,
  type PreviewQuery,
  issueSharePass,
  liveShareTarget,
  readSharePass,
  type SharePass,
  type ShareTarget,
} from "./preview.ts";
export {
  lastVisits,
  wakeForVisit,
  wakeState,
  WAKE_COOLDOWN_MS,
  WAKE_REFUSED_COOLDOWN_MS,
  WAKE_WARMUP_MS,
  type WakeOutcome,
} from "./preview-wake.ts";
export { previewAssets } from "./assets.ts";
export { notes, removeNote, saveNote } from "./continuity.ts";
export { runStep, STEP_DELAY } from "./engine.ts";
export { startLiveRunner, stopIfIdle, stopLiveWorkspace, destroySandboxes, touchSandbox } from "./live/runner.ts";
// Sandbox durability
export { backupWorkspace, restoreWorkspaceData } from "./live/durability.ts";
export { failureText, hasRawDetail } from "./live/failure-text.ts";
export { liveMode } from "./live/messages.ts";
export type { IntegrationBrokerFactory, LiveIntegrationBroker, LiveIntegrationServer } from "./live/integrations.ts";
export { budgetStopReason, canSpend, recordSpend, type Spend } from "./live/spend.ts";
// Model resilience
export { modelProgress, workspaceBackupModel } from "./live/model-status.ts";
export {
  livePreview,
  readTicket,
  issueTicket,
  previewOrigin,
  ticketExpiry,
  type PreviewTicket,
} from "./live/preview.ts";
export { liveShot } from "./live/shots.ts";
export { cliSignIn } from "./live/cli/signin.ts";
export { CliRun, pollSignIn } from "./live/cli/run.ts";
export { upload } from "./uploads.ts";
export { nativeState, nativeScreenshot, nativeBuild, simulator, runNativeBuild } from "./native.ts";
export { SCENARIOS, scenarioFor } from "./scenarios.ts";

// Secrets delivery
export { deliverWorkspaceSecrets } from "./live/secrets.ts";

// Workspace files
export { listFiles, readFile } from "./files.ts";

export { workspaceViewBody } from "./workspace-view.ts";

// Optional execution telemetry
export {
  setAgentTelemetry,
  withAgentWorkspaceTelemetry,
  type AgentTelemetry,
  type AgentTelemetryScope,
  type AgentTelemetrySpan,
} from "./telemetry.ts";
