import type { Server } from "node:http";
import type { CaMaterial } from "./egressca.mjs";
import type { EgressProxy, EgressProxyOptions } from "./egressproxy.mjs";
export function createEgressService(
  options: {
    stateDir: string;
    adminToken: string;
    reportToken?: string;
    initialPolicy?: { allowedHosts?: string[]; organizationAllowedHosts?: string[]; controlPlaneOrigins?: string[] };
    ca?: CaMaterial | null;
    agentd: { host: string; port: number };
  } & Pick<EgressProxyOptions, "lookup" | "upstreamCa" | "useWindowMs">,
): { proxy: EgressProxy; admin: Server };
