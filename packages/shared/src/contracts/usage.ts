import { z } from "zod";
import { organizationUsage } from "../domain/usage.ts";
import { query } from "./helpers.ts";

export const usageContracts = {
  organizationUsage: query({
    name: "usage.organization",
    path: "/organization/usage",
    scope: "account",
    summary: "This month's metered organization totals, harness-reported tokens and compute by placement",
    input: z.object({}),
    output: organizationUsage,
  }),
};
