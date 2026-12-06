import { decryptSecret, encryptSecret, schema, type Executor } from "@veltic/db";
import type { ObservabilitySettings, ObservabilityTestResult } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";

const { observabilitySettings } = schema;
export type ObservabilityRow = typeof observabilitySettings.$inferSelect;
export type ObservabilityConfig = {
  accountId: string;
  endpoint: string;
  protocol: "http/json";
  headers: Record<string, string>;
  captureContent: boolean;
  revision: number;
};
type TestSender = (config: ObservabilityConfig) => Promise<ObservabilityTestResult>;
let testSender: TestSender | null = null;
let changedListener: ((accountId: string) => void) | null = null;
export function setObservabilityTestSender(sender: TestSender | null) {
  testSender = sender;
}
export function setObservabilityChangedListener(listener: ((accountId: string) => void) | null) {
  changedListener = listener;
}
export function notifyObservabilityChanged(accountId: string) {
  try {
    changedListener?.(accountId);
  } catch {
    // Exporter reconfiguration never rolls back saved settings.
  }
}
export const observabilityBinding = (accountId: string) => ({ accountId, id: `observability:${accountId}` });
export function encryptObservabilityHeaders(accountId: string, headers: Record<string, string>) {
  return encryptSecret(JSON.stringify(headers), observabilityBinding(accountId));
}
export function decryptObservabilityHeaders(row: ObservabilityRow): Record<string, string> {
  if (!row.encryptedHeaders) return {};
  return JSON.parse(decryptSecret({ ...row.encryptedHeaders, ...observabilityBinding(row.accountId) }));
}
export function observabilityView(row?: ObservabilityRow): ObservabilitySettings {
  return {
    enabled: row?.enabled ?? false,
    endpoint: row?.endpoint ?? null,
    protocol: row?.protocol ?? "http/json",
    headerNames: row?.headerNames ?? [],
    captureContent: row?.captureContent ?? false,
    revision: row?.revision ?? 0,
    status: {
      lastExportAt: row?.lastExportAt?.toISOString() ?? null,
      spanCount: row?.spanCount ?? 0,
      lastError: row?.lastError ?? null,
    },
  };
}
export function observabilityConfig(row: ObservabilityRow): ObservabilityConfig | null {
  if (!row.enabled || !row.endpoint) return null;
  return {
    accountId: row.accountId,
    endpoint: row.endpoint,
    protocol: row.protocol,
    headers: decryptObservabilityHeaders(row),
    captureContent: row.captureContent,
    revision: row.revision,
  };
}
export async function loadObservabilityConfig(db: Executor, accountId: string) {
  const [row] = await db.select().from(observabilitySettings).where(eq(observabilitySettings.accountId, accountId));
  return row ? observabilityConfig(row) : null;
}
export async function listObservabilityConfigs(db: Executor) {
  const rows = await db.select().from(observabilitySettings).where(eq(observabilitySettings.enabled, true));
  return rows.map(observabilityConfig).filter((config): config is ObservabilityConfig => config !== null);
}
export const observabilityExportError = "The collector could not receive telemetry. Check its endpoint and headers.";
export async function recordObservabilityExport(
  db: Executor,
  accountId: string,
  result: { revision: number; spanCount: number; error?: string; exportedAt?: Date },
) {
  await db
    .update(observabilitySettings)
    .set(
      result.error
        ? { lastError: observabilityExportError }
        : {
            lastExportAt: result.exportedAt ?? new Date(),
            spanCount: sql`${observabilitySettings.spanCount} + ${Math.max(0, Math.trunc(result.spanCount))}`,
            lastError: null,
          },
    )
    .where(
      and(
        eq(observabilitySettings.accountId, accountId),
        eq(observabilitySettings.enabled, true),
        eq(observabilitySettings.revision, result.revision),
      ),
    );
}
export async function sendObservabilityTest(config: ObservabilityConfig): Promise<ObservabilityTestResult> {
  const started = performance.now();
  try {
    if (!testSender)
      return { delivered: false, durationMs: 0, error: "Telemetry export is unavailable. Retry shortly." };
    const result = await testSender(config);
    return {
      delivered: result.delivered,
      durationMs: Math.max(0, Math.round(performance.now() - started)),
      error: result.delivered ? null : observabilityExportError,
    };
  } catch {
    return {
      delivered: false,
      durationMs: Math.max(0, Math.round(performance.now() - started)),
      error: observabilityExportError,
    };
  }
}
