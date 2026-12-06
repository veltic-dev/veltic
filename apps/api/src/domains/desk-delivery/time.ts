import type { DeskDigestSettings } from "../../../../../packages/shared/src/domain/desk-delivery.ts";

export const DEFAULT_DIGEST_SETTINGS: DeskDigestSettings = { timeZone: "UTC", digestTime: null, quietHours: null };
const inQuietHours = (time: string, quiet: DeskDigestSettings["quietHours"]) =>
  quiet &&
  (quiet.start < quiet.end ? time >= quiet.start && time < quiet.end : time >= quiet.start || time < quiet.end);

/* Urgent items bypass the daily digest, but every severity respects quiet hours. Calendar
   minutes are checked in the chosen zone so DST overlaps do not duplicate deliveries. */
export function nextDeskDeliveryAt(now: Date, settings: DeskDigestSettings, severity: string) {
  // Morning brief: urgent bypass is an explicit personal preference.
  if (severity === "p0" && settings.urgentDuringQuiet) return new Date(now);
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: settings.timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const local = (date: Date) => {
    const parts = Object.fromEntries(format.formatToParts(date).map((part) => [part.type, part.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
  };
  let candidate = new Date(now);
  const digest = settings.digestTime && !["p0", "p1"].includes(severity);
  const start = local(candidate);
  if (digest && start.time !== settings.digestTime) {
    const targetDate = start.time < settings.digestTime! ? start.date : null;
    candidate = new Date(Math.floor(candidate.getTime() / 60_000) * 60_000 + 60_000);
    for (let minute = 0; minute < 3 * 24 * 60; minute++) {
      const current = local(candidate);
      if ((targetDate ? current.date >= targetDate : current.date > start.date) && current.time >= settings.digestTime!)
        break;
      candidate = new Date(candidate.getTime() + 60_000);
    }
  }
  for (let minute = 0; minute < 2 * 24 * 60 && inQuietHours(local(candidate).time, settings.quietHours); minute++)
    candidate = new Date(Math.floor(candidate.getTime() / 60_000) * 60_000 + 60_000);
  if (digest && settings.digestDays === "weekdays") {
    const weekday = new Intl.DateTimeFormat("en", { timeZone: settings.timeZone, weekday: "short" });
    while (["Sat", "Sun"].includes(weekday.format(candidate))) candidate = new Date(candidate.getTime() + 60_000);
    return nextDeskDeliveryAt(candidate, { ...settings, digestDays: "every_day" }, severity);
  }
  return candidate;
}
