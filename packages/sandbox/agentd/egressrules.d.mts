export interface EgressTarget {
  host: string;
  port: number;
  protocol: string;
  privateNetwork: boolean;
}
export const DEFAULT_ALLOWED_HOSTS: readonly string[];
export function normalizeHost(raw: string): string;
export function compilePolicy(input?: {
  allowedHosts?: string[];
  controlPlaneOrigins?: string[];
}): Map<string, EgressTarget>;
export function organizationDefaults(input?: { organizationAllowedHosts?: string[]; controlPlaneOrigins?: string[] }): {
  allowedHosts: string[];
  organizationAllowedHosts: string[];
  controlPlaneOrigins: string[];
};
export function allowedTarget(
  targets: Map<string, EgressTarget>,
  host: string,
  port: number,
  protocol: string,
): EgressTarget | null;
export function publicAddress(address: string): boolean;
export function nftRules(uid?: number, proxyAddress?: string | null): string;
export interface FirewallDestination {
  address?: string;
  protocol: string;
  port?: number;
}
export function createFirewallCollector(): (table: unknown) => Array<FirewallDestination & { count: number }>;
