/* When an idle workspace's compute stops: after its idle minutes have passed since the latest
   of the agent's last event, the owner's last use of the sandbox (a start, a page load in
   the preview, a terminal command) and the last page load through an active app link that
   keeps the app running. A start counts, so a workspace started long after its last event
   doesn't stop again a minute later. */
export function idleDue(input: {
  minutes: number | null;
  lastEventAt: number | null;
  activeAt: number | null;
  visitedAt?: number | null;
  now: number;
}) {
  if (!input.minutes) return false;
  const since = Math.max(input.lastEventAt ?? 0, input.activeAt ?? 0, input.visitedAt ?? 0);
  return since > 0 && input.now - since >= input.minutes * 60_000;
}
