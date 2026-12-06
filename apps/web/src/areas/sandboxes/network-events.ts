import { egressHostname, type AgentEvent } from "@veltic/shared";

export function blockedHostname(event: AgentEvent) {
  if (!event.data.egress || event.data.networkError || !event.text.startsWith("blocked: ")) return null;
  const hostname = egressHostname.safeParse(event.text.slice(9).trim());
  return hostname.success ? hostname.data : null;
}

/* Retain the first receipt's position and key while updating its count and latest reason. */
export function groupBlockedEvents(events: AgentEvent[]) {
  const groups = new Map<string, AgentEvent>();
  const result: AgentEvent[] = [];
  for (const event of events) {
    const host = blockedHostname(event);
    if (!host) {
      result.push(event);
      continue;
    }
    const count = typeof event.data.count === "number" ? event.data.count : 1;
    const previous = groups.get(host);
    if (previous) {
      previous.data = { ...previous.data, ...event.data, count: Number(previous.data.count) + count };
      continue;
    }
    const receipt = { ...event, data: { ...event.data, count } };
    groups.set(host, receipt);
    result.push(receipt);
  }
  return result;
}
