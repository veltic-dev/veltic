import type { EgressPolicy } from "./types.ts";

export {
  DEFAULT_ALLOWED_HOSTS,
  normalizeHost,
  compilePolicy,
  allowedTarget,
  publicAddress,
  nftRules,
} from "../agentd/egressrules.mjs";

export const egressEnvironment = (policy: EgressPolicy = { allowedHosts: [], controlPlaneOrigins: [] }) => ({
  VELTIC_EGRESS_POLICY: JSON.stringify(policy),
});

/* Secrets broker: bindings the egress proxy accepts, for validating before a send. */
export {
  NEVER_BROKERED_HOSTS,
  normalizeBinding as normalizeSecretHost,
  compileSecrets as checkBrokeredSecrets,
} from "../agentd/egresssecrets.mjs";
