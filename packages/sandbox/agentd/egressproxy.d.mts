import type { Server } from "node:http";
import type { LookupAddress } from "node:dns";
import type { CaMaterial } from "./egressca.mjs";
import type { BrokeredSecretInput, RejectedSecret, SecretUse } from "./egresssecrets.mjs";
import type { FirewallDestination } from "./egressrules.mjs";
export interface DeniedEvent {
  seq: number;
  at: string;
  host: string;
  reason: string;
  count?: number;
  kind?: "network-error";
  destination?: FirewallDestination;
}
export interface DnsAddress {
  address: string;
  ttl?: number;
}
export interface DnsOptions {
  /** Injectable /etc/hosts contents; production reads the file once per cache. */
  hostsText?: string;
  lookup?: (host: string, options: { all: true }) => Promise<LookupAddress[]>;
  resolve4?: (host: string, options: { ttl: true }) => Promise<DnsAddress[]>;
  resolve6?: (host: string, options: { ttl: true }) => Promise<DnsAddress[]>;
  dnsTimeoutMs?: number;
  now?: () => number;
}
export interface EgressProxyOptions extends DnsOptions {
  reportToken?: string;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  onDenied?: (event: DeniedEvent) => void;
  onNetworkError?: (event: DeniedEvent) => void;
  previous?: { cursor: number; generation: string; events: DeniedEvent[]; uses?: SecretUse[] };
  /** The secrets broker's CA. Without it every host stays a blind tunnel. */
  ca?: CaMaterial | null;
  /** Extra roots for verifying intercepted upstreams (tests only; production uses Node's defaults). */
  upstreamCa?: string | string[];
  useWindowMs?: number;
  onSecretUse?: (event: SecretUse) => void;
}
export interface EgressProxy {
  server: Server;
  readonly intercepting: boolean;
  caCert: string | null;
  recordDirectDenial(destination: FirewallDestination & { count?: number }): void;
  recordPolicyFailure(): void;
  updatePolicy(policy: { allowedHosts: string[]; controlPlaneOrigins: string[] }): void;
  setSecrets(secrets: BrokeredSecretInput[]): { intercepting: boolean; rejected: RejectedSecret[] };
  events(after?: number): { events: DeniedEvent[]; uses: SecretUse[]; cursor: number; generation: string };
  secretEvents(after?: number): { events: SecretUse[]; cursor: number; generation: string };
  close(): void;
}
export function clientHelloServerName(buffer: Buffer): string | null | undefined;
export function createDnsCache(options?: DnsOptions): (host: string) => Promise<DnsAddress[]>;
export function createEgressProxy(
  policy?: { allowedHosts?: string[]; controlPlaneOrigins?: string[] },
  options?: EgressProxyOptions,
): EgressProxy;
