import { z } from "zod";
import { builtInCompute, infrastructureView } from "../domain/compute.ts";
import { query } from "./helpers.ts";

export const computeContracts = {
  computeProfile: query({
    name: "compute.profile",
    path: "/compute",
    summary: "This instance's built-in execution target: driver, operator, cost basis and isolation",
    scope: "account",
    input: z.object({}),
    output: builtInCompute,
  }),
  computeInfrastructure: query({
    name: "compute.infrastructure",
    path: "/compute/infrastructure",
    summary: "Control plane, runner health, your devices and your workspaces by placement (content-free)",
    scope: "account",
    input: z.object({}),
    output: infrastructureView,
  }),
};
