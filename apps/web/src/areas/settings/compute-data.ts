import { useQuery } from "@tanstack/react-query";
import { ROLE_TARGETS, type BuiltInCompute } from "@veltic/shared";
import { queryClient, trpc } from "../../lib/api.ts";

/* This server's built-in execution target as it is really configured: its driver, operator,
   cost basis and isolation. Every compute label reads from here, never from fixed copy. */
export const useComputeProfile = () => useQuery({ ...trpc.compute.profile.queryOptions({}), staleTime: 60_000 });
export const useInfrastructure = () => useQuery(trpc.compute.infrastructure.queryOptions({}));
export const cachedComputeProfile = () => queryClient.getQueryData(trpc.compute.profile.queryKey({}));

/* Until the profile arrives, a neutral name that claims nothing about operator or price. */
export const computeName = (compute: BuiltInCompute | undefined) => compute?.name ?? "This server's sandboxes";
export const computeLine = (compute: BuiltInCompute | undefined) =>
  compute ? `${compute.location} · ${compute.cost.label}` : "Checking this server's compute…";
export const chargesCompute = (compute: BuiltInCompute | undefined) =>
  compute?.cost.basis === "veltic" || compute?.cost.basis === "simulated";
/* Where a role runs, with the built-in target named as this server really configures it. */
export const roleTargets = (compute: BuiltInCompute | undefined): Record<string, string> => ({
  ...ROLE_TARGETS,
  managed: computeName(compute),
});
