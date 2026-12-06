export interface BrokeredSecretInput {
  id: string;
  name: string;
  placeholder: string;
  value: string;
  hosts: string[];
}
export interface ScrubPair {
  from: Buffer;
  to: Buffer;
}
export interface CompiledSecret extends BrokeredSecretInput {
  placeholderBytes: Buffer;
  scrubs: ScrubPair[];
}
export interface SecretUse {
  seq: number;
  at: string;
  secretId: string;
  host: string;
  outcome: "injected" | "blocked";
  count: number;
  reason?: string;
}
export interface RejectedSecret {
  index: number;
  id: string | null;
  error: string;
}
export const NEVER_BROKERED_HOSTS: readonly string[];
export const BODY_INSPECTION_BYTES: number;
export const RESPONSE_SCRUB_BYTES: number;
export function hostMatches(pattern: string, host: string): boolean;
export function neverBrokered(host: string): boolean;
export function normalizeBinding(raw: string): string;
export function partitionSecrets(input: unknown): { secrets: CompiledSecret[]; rejected: RejectedSecret[] };
export function compileSecrets(input: unknown): CompiledSecret[];
export function boundTo(secrets: CompiledSecret[], host: string): CompiledSecret[];
export function anyBound(secrets: CompiledSecret[], host: string): boolean;
export function requestTexts(rawHeaders: string[], url: string): string[];
export function findPlaceholder(
  secrets: CompiledSecret[],
  texts: string[],
  body?: Buffer,
  accept?: (secret: CompiledSecret) => boolean,
): CompiledSecret | undefined;
export function substitute(
  bound: CompiledSecret[],
  rawHeaders: string[],
  url: string,
): { headers: string[]; url: string; used: CompiledSecret[]; echoes: ScrubPair[] };
export function scrubPairs(secrets: CompiledSecret[], extra?: ScrubPair[]): ScrubPair[];
export function scrubText(pairs: ScrubPair[], text: string): string;
export function createScrubber(pairs: ScrubPair[], limit?: number): { push(chunk: Buffer): Buffer; end(): Buffer };
export function createUseLog(options?: {
  windowMs?: number;
  previous?: SecretUse[];
  next?: () => number;
  onRecord?: (event: SecretUse) => void;
}): {
  record(secretId: string, host: string, outcome: "injected" | "blocked", reason?: string): void;
  flush(): void;
  list(after?: number): SecretUse[];
};
