import { z } from "zod";

export const deskDeliverySeverity = z.enum(["p0", "p1", "p2", "p3"]);
export const notificationChannelKind = z.enum([
  "in_app",
  "email",
  "webhook",
  "web_push",
  "slack_dm",
  "telegram",
  "discord",
]);
export const deskWebhookUrl = z
  .url("Use an https address.")
  .max(2000)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && (!url.port || url.port === "443");
  }, "Use an https address.")
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const host = new URL(value).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return !(
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      /^(?:127|10|0)\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) ||
      host === "::1" ||
      /^(?:fc|fd|fe80):/.test(host)
    );
  }, "Use a public address; local and private networks aren't reachable.");
export const notificationChannelConfig = z.object({ url: deskWebhookUrl.optional() }).strict();
export const chatChannelKind = z.enum(["telegram", "discord", "slack_dm"]);
export const chatCredential = z.string().trim().min(1).max(2000);
export const pushSubscription = z.object({
  endpoint: deskWebhookUrl.refine((value) => {
    if (!URL.canParse(value)) return false;
    const host = new URL(value).hostname.toLowerCase();
    return ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"].includes(host) ||
      (host.endsWith(".push.apple.com") && host !== "push.apple.com") ||
      (host.endsWith(".notify.windows.com") && host !== "notify.windows.com");
  }, "Use a supported browser push service."),
  keys: z.object({
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/, "Invalid browser public key."),
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/, "Invalid browser authentication key."),
  }),
});
export const notificationEventKind = z.enum(["answers", "blockers", "reviews", "completion", "finding", "brief"]);
export const notificationKindChoices = z.object({
  email: z.boolean(),
  webhook: z.boolean(),
  web_push: z.boolean().optional(),
  telegram: z.boolean().optional(),
  discord: z.boolean().optional(),
  slack_dm: z.boolean().optional(),
});
export const notificationChannelDefinition = z
  .object({
    kind: notificationChannelKind,
    name: z.string().trim().min(1).max(100),
    enabled: z.boolean(),
    config: notificationChannelConfig,
  })
  .refine((value) => (value.kind === "webhook" ? Boolean(value.config.url) : !value.config.url), {
    message: "Only webhook channels use a URL, and a webhook URL is required.",
    path: ["config"],
  });
export const notificationChannel = notificationChannelDefinition.safeExtend({
  id: z.uuid(),
  projectId: z.uuid().nullable().optional(),
  details: z.boolean().optional(),
  secretSaved: z.boolean().optional(),
  botName: z.string().optional(),
  linked: z.boolean().optional(),
  revision: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM in 24-hour time.");
export const deskDigestSettings = z.object({
  // Morning brief and Notifications: these settings belong to the recipient.
  digestDays: z.enum(["every_day", "weekdays"]).optional(),
  skipEmpty: z.boolean().optional(),
  urgentDuringQuiet: z.boolean().optional(),
  privatePreview: z.boolean().optional(),
  deskOverrides: z.record(z.uuid(), z.enum(["default", "urgent", "high", "every", "nothing"])).optional(),
  kinds: z.partialRecord(notificationEventKind, notificationKindChoices).optional(),
  timeZone: z
    .string()
    .max(100)
    .refine((zone) => {
      try {
        return Boolean(new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone);
      } catch {
        return false;
      }
    }, "Choose a valid time zone."),
  digestTime: clockTime.nullable(),
  quietHours: z
    .object({ start: clockTime, end: clockTime })
    .refine((value) => value.start !== value.end, {
      message: "Quiet hours must have different start and end times.",
    })
    .nullable(),
});
export const deskDigestPreferences = deskDigestSettings.extend({ revision: z.number().int().nonnegative() });
export const deskDeliveryPayload = z.strictObject({
  kind: notificationEventKind.optional(),
  workspaceId: z.uuid().optional(),
  questionSeq: z.number().int().positive().optional(),
  taskId: z.uuid().optional(),
  shared: z.boolean().optional(),
  deskName: z.string().max(200),
  product: z.string().max(200),
  title: z.string().max(500),
  severity: deskDeliverySeverity,
  link: z
    .string()
    .max(2000)
    .refine(
      (value) => {
        if (!value.startsWith("/") || value.startsWith("//") || /[\\\s\p{Cc}]/u.test(value)) return false;
        const base = "https://veltic.invalid";
        return new URL(value, base).origin === base;
      },
      "Use an in-app path.",
    ),
});
export const deskInboxEntry = z.object({
  id: z.uuid(),
  deliveryId: z.uuid(),
  deskId: z.uuid(),
  runId: z.uuid(),
  payload: deskDeliveryPayload,
  readAt: z.string().nullable(),
  revision: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export const deskDeliveryRecord = z.object({
  id: z.uuid(),
  deskId: z.uuid().nullable(),
  runId: z.uuid().nullable(),
  channelId: z.uuid(),
  payload: deskDeliveryPayload,
  status: z.enum(["pending", "succeeded", "failed", "cancelled"]),
  attempts: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  nextAttemptAt: z.string(),
  completedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type DeskDeliveryPayload = z.infer<typeof deskDeliveryPayload>;
export type DeskDigestSettings = z.infer<typeof deskDigestSettings>;
export type NotificationChannelConfig = z.infer<typeof notificationChannelConfig>;
