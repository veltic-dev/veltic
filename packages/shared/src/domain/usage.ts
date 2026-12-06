import { z } from "zod";

/* Organization usage for billing administrators: totals only, never names of private
   agents, prompts or activity (invariant 4). Dollar figures come only from calls the
   gateway metered; official CLIs report tokens, which their own plans pay for, so they never
   carry a dollar figure (invariant 6). Paid Veltic billing is not connected, so nothing here
   is a Veltic charge. */
export const harnessTokens = z.object({
  input: z.number(),
  output: z.number(),
  cacheRead: z.number(),
});
export type HarnessTokens = z.infer<typeof harnessTokens>;

export const computePlacement = z.object({
  /* The sandbox driver: docker, fly, runner or host. */
  driver: z.string(),
  running: z.number().int(),
  stopped: z.number().int(),
  /* The provider's list price for an hour of the running sandboxes; null where no price is known. */
  hourly: z.number().nullable(),
});
export type ComputePlacement = z.infer<typeof computePlacement>;

export const organizationUsage = z.object({
  month: z.string(),
  /* mock: every amount is simulated by the scripted engine. */
  mode: z.enum(["live", "mock"]),
  selfHost: z.boolean(),
  /* This month's metered dollars, from the spend ledger. */
  metered: z.object({
    total: z.number(),
    agents: z.number(),
    /* Of agents: calls made with members' own provider keys. */
    agentsOwnKeys: z.number(),
    desks: z.number(),
    /* Ask Veltic, rubric checks and agents that were since deleted. */
    other: z.number(),
    includesHistoricalEstimate: z.boolean(),
  }),
  /* Scripted demo agents in a live instance: their amounts are simulated and excluded. */
  simulated: z.number(),
  harness: z.object({
    agents: z.number().int(),
    unmetered: z.number().int(),
    tokens: harnessTokens,
  }),
  compute: z.array(computePlacement),
  /* Spending limits that stop model work when reached. */
  limits: z.object({ members: z.number().int(), teams: z.number().int() }),
});
export type OrganizationUsage = z.infer<typeof organizationUsage>;
