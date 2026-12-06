import type { TaskStatus } from "@veltic/shared";

/* Labels and formats shared with the mockups (mockups-mvp/app.js and lifecycle.js). */
export const statusLabel: Record<string, string> = {
  running: "Working",
  waiting: "Needs your answer",
  paused: "Paused",
  starting: "Starting",
  stopped: "Stopped",
  failed: "Failed",
  done: "Done",
};
export const columns: Array<{ id: TaskStatus; name: string }> = [
  { id: "todo", name: "To do" },
  { id: "doing", name: "In progress" },
  { id: "review", name: "In review" },
  { id: "done", name: "Done" },
];
/* Dollars to the cent. Spend under a cent shows tenths of a cent, as limit notes do (the
   gateway's reserveUsd), so a small spend never reads as $0.00. */
export function money(value: unknown) {
  const amount = Number(value || 0);
  if (amount <= 0 || amount >= 0.01) return `$${amount.toFixed(2)}`;
  if (amount < 0.0001) return "<$0.0001";
  return `$${(Math.floor(amount * 10_000 + 1e-9) / 10_000).toFixed(4)}`;
}
export const shortSha = (sha: string) => sha.slice(0, 7);
export function relativeTime(value: string, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(value)) / 1000));
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h`;
  return new Date(value).toLocaleDateString(
    "en-GB",
    seconds < 604800 ? { weekday: "short" } : { day: "numeric", month: "short" },
  );
}
export function timeUntil(value: string, now = Date.now()) {
  const seconds = Math.max(0, (Date.parse(value) - now) / 1000);
  if (seconds < 60) return "now";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `in ${minutes} min`;
  if (seconds < 172800) return `in ${Math.ceil(minutes / 60)} h`;
  return `in ${plural(Math.ceil(minutes / 1440), "day")}`;
}
export function greeting(name: string, now = new Date()) {
  const h = now.getHours();
  return `${h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"}, ${name}`;
}
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
