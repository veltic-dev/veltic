import type { BrowseInput, BrowseResult } from "../src/agentd.ts";
export function browserProxyArgs(env?: NodeJS.ProcessEnv): string[];
export function browserBaseUrl(port: unknown): string;
export function browse(input: BrowseInput): Promise<BrowseResult>;
