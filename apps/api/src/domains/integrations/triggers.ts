import type { Executor } from "@veltic/db";
import { fireTrigger } from "../automation-scheduler.ts";

export interface IntegrationTrigger {
  accountId: string;
  kind: string;
  sourceEventId: string;
  provider: string;
  installId: string;
  projectId: string;
  taskId: string | null;
}

export async function emitIntegrationTrigger(db: Executor, trigger: IntegrationTrigger): Promise<string> {
  await fireTrigger(db, {
    accountId: trigger.accountId,
    kind: trigger.kind,
    sourceEventId: trigger.sourceEventId,
    projectId: trigger.projectId,
    variables: {
      "integration.provider": trigger.provider,
      "integration.installId": trigger.installId,
      "integration.taskId": trigger.taskId ?? "",
    },
  });
  return "fired";
}
