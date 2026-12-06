import type { SecureContext } from "node:tls";
export interface CaMaterial {
  cert: string;
  key: string;
}
export function createCa(now?: number): CaMaterial;
export function loadOrCreateCa(stateDir: string, now?: number): CaMaterial;
export function createIssuer(
  ca: CaMaterial,
  options?: { now?: () => number },
): {
  caCert: string;
  certFor(host: string): string;
  contextFor(host: string): SecureContext;
};
