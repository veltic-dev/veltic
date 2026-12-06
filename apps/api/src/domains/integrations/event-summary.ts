export function inboundSummary(kind: string) {
  const labels: Record<string, string> = {
    delegated: "Received a delegated issue",
    mentioned: "Received a mention",
    assigned: "Received an assigned issue",
    stop: "Received a stop request",
    button: "Received a review response",
    confirm: "Received a confirmation",
    page_shared: "Received a shared page",
    shared: "Received a sharing request",
  };
  return labels[kind] ?? "Received an event";
}

export function outboundSummary(dedupeKey: string, taskKey: string | null) {
  const task = taskKey ? ` on ${taskKey}` : "";
  if (/^(?:auth|button-auth|confirm-auth):/.test(dedupeKey)) return "Requested an account link";
  if (dedupeKey.startsWith("link:")) return `Linked the source issue to ${taskKey ?? "its task"}`;
  if (dedupeKey.startsWith("notify:")) return `Posted ${taskKey ?? "a task"} to the channel`;
  if (dedupeKey.startsWith("confirm:")) return `Requested confirmation${task}`;
  if (dedupeKey.endsWith(":review")) return taskKey ? `Linked review to ${taskKey}` : "Linked a review";
  if (dedupeKey.startsWith("started:")) return `Started work${task}`;
  if (dedupeKey.startsWith("plan:") || dedupeKey.endsWith(":status")) return `Posted progress${task}`;
  return `Posted an update${task}`;
}
