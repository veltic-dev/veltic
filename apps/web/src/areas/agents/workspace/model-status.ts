import type { LiveState } from "@veltic/shared";

export function modelCallStatus(call: LiveState["modelCall"], now: number) {
  if (!call) return null;
  if (call.phase === "retrying") return "Retrying the model call (1 of 1)";
  if (call.phase === "unavailable") return `Waiting for ${call.model} · ${call.provider} is unavailable`;
  const elapsed = Math.max(0, now - call.startedAt);
  if (elapsed <= 10_000) return null;
  const slow = elapsed >= 45_000 ? ` · slow response from ${call.provider}` : "";
  return `Waiting for ${call.model} · ${Math.floor(elapsed / 1000)} s${slow}`;
}
