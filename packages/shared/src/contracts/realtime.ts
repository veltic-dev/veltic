import { eventInput, scopeEvent } from "../domain/realtime.ts";

/* Realtime: streaming contracts share the registry without pretending to be queries. */
export const realtimeContracts = {
  events: {
    name: "realtime.events",
    kind: "subscription",
    method: "GET",
    path: "/events",
    summary: "Follow authorized project, private workspace or personal account changes",
    input: eventInput,
    output: scopeEvent,
  },
} as const;
