import { telemetryStage, telemetryTool } from "../../telemetry.ts";
import { createHash } from "node:crypto";
import type { ProductFinding } from "@veltic/shared";
import type { PublishedRepository } from "./runners.ts";

export type SecurityEcosystem = "npm" | "PyPI" | "crates.io" | "Go";
export interface SecurityDependency {
  repositoryId: string;
  path: string;
  ecosystem: SecurityEcosystem;
  name: string;
  version: string;
  installScript?: boolean;
}
export interface OsvAffected {
  package?: { ecosystem?: string; name?: string };
  severity?: Array<{ type: string; score: string }>;
  ranges?: Array<{
    type: string;
    events: Array<{ introduced?: string; fixed?: string; last_affected?: string; limit?: string }>;
  }>;
  versions?: string[];
  database_specific?: Record<string, unknown>;
  ecosystem_specific?: Record<string, unknown>;
}
export interface OsvAdvisory {
  id: string;
  modified?: string;
  withdrawn?: string;
  aliases?: string[];
  summary?: string;
  details?: string;
  severity?: Array<{ type: string; score: string }>;
  affected?: OsvAffected[];
  database_specific?: Record<string, unknown>;
}
export interface OsvQuery {
  package: { ecosystem: SecurityEcosystem; name: string };
  version: string;
  page_token?: string;
}
export interface OsvBatchResult {
  vulns?: Array<{ id: string; modified?: string }>;
  next_page_token?: string;
}
export interface NpmVersionMetadata {
  publishedAt?: string;
  hasInstallScript?: boolean;
}
export interface SecurityClients {
  queryBatch(queries: OsvQuery[]): Promise<{ results: OsvBatchResult[] }>;
  getAdvisory(id: string): Promise<OsvAdvisory>;
  npmVersion?(name: string, version: string): Promise<NpmVersionMetadata>;
}
export type SecurityFinding = ProductFinding & {
  projectId: string;
  security: {
    kind: "advisory" | "install-script" | "recent-version" | "similar-name" | "secret";
    package?: string;
    ecosystem?: SecurityEcosystem;
    versions?: string[];
    advisoryId?: string;
    aliases?: string[];
    fixedVersions?: string[];
    affectedRanges?: OsvAffected["ranges"];
    locations?: Array<{ repositoryId: string; path: string; line?: number }>;
  };
};
export interface SecurityDeskInput {
  projectId: string;
  repositories: PublishedRepository[];
  previous?: Record<string, unknown>;
  now?: Date;
  live?: boolean;
  clients?: SecurityClients;
  onInput?: (record: SecurityDeskResult["inputs"][number]) => Promise<void>;
}
export interface SecurityDeskResult {
  findings: SecurityFinding[];
  inputs: Array<{ kind: string; key: string; data: unknown }>;
  memory: Array<{ key: string; value: unknown }>;
  summary: string;
  costUsd: number;
}

const MAX_FILE_BYTES = 2_000_000;
const MAX_DEPENDENCIES = 20_000;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
const unquote = (value: string) => value.trim().replace(/^["']|["']$/g, "");
const dependencyKey = (d: Pick<SecurityDependency, "ecosystem" | "name" | "version">) =>
  `${d.ecosystem}:${d.name}@${d.version}`;
const packageKey = (d: Pick<SecurityDependency, "ecosystem" | "name">) => `${d.ecosystem}:${d.name}`;
const memoryKey = (projectId: string) => `security:${projectId}:state`;
const isLockfile = (path: string) =>
  /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lock|Cargo\.lock|go\.sum|requirements[^/]*\.txt|poetry\.lock|uv\.lock)$/.test(
    path,
  );

function packageVersion(value: string): { name: string; version: string } | null {
  const cleaned = unquote(value)
    .replace(/^\//, "")
    .replace(/\([^)]*\)/g, "");
  const match = /^(.*?)(?:@|\/)(\d[^\s/:]*)$/.exec(cleaned);
  if (!match?.[1] || !match[2]) return null;
  return { name: match[1], version: match[2] };
}

function parseJsonComments(text: string): unknown {
  let cleaned = "";
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      cleaned += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') {
      quoted = true;
      cleaned += char;
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index++;
      cleaned += "\n";
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index++;
      index++;
      cleaned += " ";
      continue;
    }
    if (char === "," && /^\s*[}\]]/.test(text.slice(index + 1))) continue;
    cleaned += char;
  }
  return JSON.parse(cleaned) as unknown;
}

function parsePackageLock(text: string, add: (name: string, version: string, installScript?: boolean) => void) {
  const json = object(JSON.parse(text));
  for (const [path, raw] of Object.entries(object(json.packages))) {
    if (!path.includes("node_modules/")) continue;
    const entry = object(raw);
    const name = typeof entry.name === "string" ? entry.name : path.split("node_modules/").at(-1)!;
    if (typeof entry.version === "string" && !entry.link) add(name, entry.version, entry.hasInstallScript === true);
  }
  const walk = (dependencies: unknown, depth = 0) => {
    if (depth > 30) throw new Error("Dependency nesting exceeded the security scan limit.");
    for (const [name, raw] of Object.entries(object(dependencies))) {
      const entry = object(raw);
      if (typeof entry.version === "string") add(name, entry.version, entry.hasInstallScript === true);
      walk(entry.dependencies, depth + 1);
    }
  };
  walk(json.dependencies);
}

function parsePnpm(text: string, add: (name: string, version: string, installScript?: boolean) => void) {
  let inPackages = false;
  let current: { name: string; version: string } | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (/^\S/.test(line)) {
      inPackages = false;
      current = null;
    }
    if (!inPackages) continue;
    const header = /^ {2}(\S.*):\s*(?:\{\})?\s*$/.exec(line);
    if (header) {
      current = packageVersion(header[1]!);
      if (current) add(current.name, current.version);
    }
    if (current && /^ {4}(?:requiresBuild|hasInstallScript): true\s*$/.test(line))
      add(current.name, current.version, true);
  }
}

function parseYarn(text: string, add: (name: string, version: string) => void) {
  let names: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\S.*:\s*$/.test(line) && !line.startsWith("#")) {
      names = line
        .slice(0, -1)
        .split(/,\s*/)
        .flatMap((selector) => {
          const value = unquote(selector);
          const separator = value.lastIndexOf("@");
          return separator > 0 ? [value.slice(0, separator)] : [];
        });
    }
    const version = /^ {2}version(?::)?\s+["']?([^"'\s]+)/.exec(line)?.[1];
    if (version) for (const name of names) add(name, version);
  }
}

function parseToml(text: string, ecosystem: SecurityEcosystem, add: (name: string, version: string) => void) {
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const name = /^name\s*=\s*["']([^"']+)["']/m.exec(block)?.[1];
    const version = /^version\s*=\s*["']([^"']+)["']/m.exec(block)?.[1];
    if (!name || !version) continue;
    const source = /^source\s*=\s*(.+)$/m.exec(block)?.[1];
    if (ecosystem === "crates.io" && (!source || !source.includes("registry+"))) continue;
    if (ecosystem === "PyPI" && source && !/registry\s*=/.test(source)) continue;
    const poetrySource = block.split(/^\[package\.source\]\s*$/m)[1]?.split(/^\[/m)[0];
    if (ecosystem === "PyPI" && poetrySource) {
      const sourceType = /^type\s*=\s*["']([^"']+)["']/m.exec(poetrySource)?.[1];
      if (!sourceType || !["legacy", "index"].includes(sourceType)) continue;
    }
    add(name, version);
  }
}

/** Parses pinned, registry-resolved versions only. Unsupported selectors are skipped, never guessed. */
export function parseSecurityDependencies(repository: PublishedRepository): SecurityDependency[] {
  const dependencies = new Map<string, SecurityDependency>();
  for (const [path, text] of Object.entries(repository.files).sort(([a], [b]) => a.localeCompare(b))) {
    if (!isLockfile(path)) continue;
    if (Buffer.byteLength(text) > MAX_FILE_BYTES)
      throw new Error(`Lockfile ${path} exceeded the security scan size limit.`);
    const ecosystem: SecurityEcosystem = path.endsWith("Cargo.lock")
      ? "crates.io"
      : path.endsWith("go.sum")
        ? "Go"
        : /(?:requirements[^/]*\.txt|poetry\.lock|uv\.lock)$/.test(path)
          ? "PyPI"
          : "npm";
    const add = (rawName: string, rawVersion: string, installScript = false) => {
      const name = ecosystem === "PyPI" ? rawName.toLowerCase().replace(/[-_.]+/g, "-") : rawName;
      const version = ecosystem === "Go" ? rawVersion.replace(/^v/, "") : rawVersion;
      if (!/^[\w@./+-]{1,250}$/.test(name) || !/^[0-9][\w.+!-]{0,150}$/.test(version)) return;
      const entry: SecurityDependency = {
        repositoryId: repository.id,
        path,
        ecosystem,
        name,
        version,
        ...(installScript ? { installScript: true } : {}),
      };
      const key = `${path}:${dependencyKey(entry)}`;
      if (dependencies.get(key)?.installScript) entry.installScript = true;
      dependencies.set(key, entry);
      if (dependencies.size > MAX_DEPENDENCIES) throw new Error("Dependency count exceeded the security scan limit.");
    };
    try {
      if (path.endsWith("package-lock.json")) parsePackageLock(text, add);
      else if (path.endsWith("pnpm-lock.yaml")) parsePnpm(text, add);
      else if (path.endsWith("yarn.lock")) parseYarn(text, add);
      else if (path.endsWith("bun.lock")) {
        const json = object(parseJsonComments(text));
        for (const raw of Object.values(object(json.packages))) {
          if (!Array.isArray(raw) || typeof raw[0] !== "string") continue;
          const entry = packageVersion(raw[0]);
          if (entry) add(entry.name, entry.version, object(raw[2]).hasInstallScript === true);
        }
      } else if (path.endsWith("Cargo.lock")) parseToml(text, ecosystem, add);
      else if (path.endsWith("poetry.lock") || path.endsWith("uv.lock")) parseToml(text, ecosystem, add);
      else if (path.endsWith("go.sum")) {
        for (const line of text.split(/\r?\n/)) {
          const match = /^(\S+)\s+(v\S+?)(?:\/go\.mod)?\s+h1:/.exec(line);
          if (match) add(match[1]!, match[2]!);
        }
      } else {
        for (const line of text.split(/\r?\n/)) {
          const match = /^\s*([\w.-]+)(?:\[[\w,.-]+\])?\s*==\s*([^\s;#\\]+)(?:\s|;|#|\\|$)/.exec(line);
          if (match) add(match[1]!, match[2]!);
        }
      }
    } catch {
      // Parser errors can echo credential values from malformed lockfiles.
      throw new Error(`Could not scan ${path}: invalid or unsupported lockfile.`);
    }
  }
  return [...dependencies.values()];
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error(`Security source returned HTTP ${response.status}.`);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Security source returned no body.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 4_000_000) throw new Error("Security source exceeded the response size limit.");
      chunks.push(chunk.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** Fixed service origins, bounded bodies and no redirects prevent repository-controlled requests. */
export function createSecurityClients(request: typeof fetch = fetch): SecurityClients {
  const json = (url: string, init: RequestInit = {}) =>
    request(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: { "User-Agent": "veltic-research", accept: "application/json", ...init.headers },
    }).then(readJson);
  return {
    async queryBatch(queries) {
      const data = object(
        await json("https://api.osv.dev/v1/querybatch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ queries }),
        }),
      );
      if (!Array.isArray(data.results) || data.results.length !== queries.length)
        throw new Error("OSV returned an incomplete batch result.");
      return { results: data.results as OsvBatchResult[] };
    },
    async getAdvisory(id) {
      const data = object(await json(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`));
      if (data.id !== id) throw new Error("OSV returned a mismatched advisory.");
      return data as unknown as OsvAdvisory;
    },
    async npmVersion(name, version) {
      const data = object(await json(`https://registry.npmjs.org/${encodeURIComponent(name)}`));
      const info = object(object(data.versions)[version]);
      const scripts = object(info.scripts);
      const publishedAt = object(data.time)[version];
      return {
        ...(typeof publishedAt === "string" ? { publishedAt } : {}),
        hasInstallScript: ["preinstall", "install", "postinstall"].some((key) => typeof scripts[key] === "string"),
      };
    },
  };
}

const MOCK_CLIENTS: SecurityClients = {
  queryBatch: async (queries) => ({ results: queries.map(() => ({})) }),
  getAdvisory: async () => {
    throw new Error("No mock advisory was requested.");
  },
};

function cvss3(vector: string): number | null {
  if (!/^CVSS:3\.[01]\//.test(vector)) return null;
  const metrics = Object.fromEntries(
    vector
      .split("/")
      .slice(1)
      .map((part) => part.split(":")),
  );
  const weight = (key: string, values: Record<string, number>) => values[metrics[key] ?? ""];
  const av = weight("AV", { N: 0.85, A: 0.62, L: 0.55, P: 0.2 });
  const ac = weight("AC", { L: 0.77, H: 0.44 });
  const pr = weight("PR", metrics.S === "C" ? { N: 0.85, L: 0.68, H: 0.5 } : { N: 0.85, L: 0.62, H: 0.27 });
  const ui = weight("UI", { N: 0.85, R: 0.62 });
  const effects = ["C", "I", "A"].map((key) => weight(key, { H: 0.56, L: 0.22, N: 0 }));
  if ([av, ac, pr, ui, ...effects].some((value) => value === undefined) || !["C", "U"].includes(metrics.S ?? ""))
    return null;
  const iss = 1 - effects.reduce<number>((value, effect) => value * (1 - effect!), 1);
  const impact = metrics.S === "C" ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  if (impact <= 0) return 0;
  const base = impact + 8.22 * av! * ac! * pr! * ui!;
  return Math.ceil(Math.min(10, metrics.S === "C" ? 1.08 * base : base) * 10 - 1e-8) / 10;
}

function severity(advisory: OsvAdvisory, affected: OsvAffected[]): ProductFinding["severity"] {
  if (advisory.id.startsWith("MAL-")) return "p0";
  const labels = [
    advisory.database_specific,
    ...affected.flatMap((a) => [a.database_specific, a.ecosystem_specific]),
  ].flatMap((value) => (typeof value?.severity === "string" ? [value.severity.toUpperCase()] : []));
  const ranks: Record<string, number> = { CRITICAL: 4, HIGH: 3, MODERATE: 2, MEDIUM: 2, LOW: 1 };
  let rank = Math.max(0, ...labels.map((label) => ranks[label] ?? 0));
  for (const entry of [...(advisory.severity ?? []), ...affected.flatMap((a) => a.severity ?? [])]) {
    const score = /^\d+(?:\.\d+)?$/.test(entry.score) ? Number(entry.score) : cvss3(entry.score);
    if (score !== null && score >= 0 && score <= 10)
      rank = Math.max(rank, score >= 9 ? 4 : score >= 7 ? 3 : score >= 4 ? 2 : 1);
  }
  return rank >= 4 ? "p0" : rank === 3 ? "p1" : rank === 1 ? "p3" : "p2";
}

function newerFixedVersions(fixed: string[], current: string): string[] {
  const tuple = (version: string) => /^(?:v)?(\d+)\.(\d+)\.(\d+)(?:\+[^-]*)?$/.exec(version)?.slice(1).map(Number);
  const currentTuple = tuple(current);
  return fixed.filter((version) => {
    const fixedTuple = tuple(version);
    if (!currentTuple || !fixedTuple) return true;
    for (let index = 0; index < 3; index++) {
      if (fixedTuple[index] !== currentTuple[index]) return fixedTuple[index]! > currentTuple[index]!;
    }
    return false;
  });
}

function oneEditAway(left: string, right: string): boolean {
  if (left === right || Math.abs(left.length - right.length) > 1) return false;
  if (left.length === right.length) return [...left].filter((c, i) => c !== right[i]).length === 1;
  const [shorter, longer] = left.length < right.length ? [left, right] : [right, left];
  let i = 0;
  while (i < shorter.length && shorter[i] === longer[i]) i++;
  return shorter.slice(i) === longer.slice(i + 1);
}
const TOP_PACKAGES = [
  "react",
  "react-dom",
  "lodash",
  "express",
  "axios",
  "typescript",
  "vite",
  "next",
  "zod",
  "chalk",
  "debug",
  "commander",
  "requests",
  "urllib3",
  "django",
  "flask",
  "numpy",
  "pandas",
  "pytest",
];
const entropy = (value: string) => {
  const counts = new Map<string, number>();
  for (const c of value) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts.values()].reduce((sum, count) => sum - (count / value.length) * Math.log2(count / value.length), 0);
};

function secretKinds(line: string): string[] {
  const found: string[] = [];
  if (/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/.test(line)) found.push("AWS access key");
  if (/\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{50,255})\b/.test(line)) found.push("GitHub token");
  if (/\bsk_live_[A-Za-z0-9]{20,255}\b/.test(line)) found.push("Stripe live key");
  if (/-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/.test(line)) found.push("private key header");
  const generic = /\b[A-Z][A-Z0-9_]*_KEY\s*=\s*["']?([A-Za-z0-9+/=_-]{24,255})/g;
  for (const match of line.matchAll(generic)) {
    const value = match[1]!;
    if (entropy(value) >= 4.1 && /[a-z]/.test(value) && /[A-Z]/.test(value) && /\d/.test(value)) {
      found.push("high-entropy key assignment");
      break;
    }
  }
  return found;
}

function codeEvidence(repository: PublishedRepository, path: string, note: string): ProductFinding["evidence"][number] {
  return {
    kind: "code",
    path: `${repository.slug}/${path}`.slice(0, 500),
    note: `${note} Published revision ${repository.sha}.`.slice(0, 2000),
  };
}

export async function runSecurityDesk(input: SecurityDeskInput): Promise<SecurityDeskResult> {
  const live = input.live ?? process.env.MODEL_MODE === "live";
  const clients = input.clients ?? (live ? createSecurityClients() : MOCK_CLIENTS);
  const now = input.now ?? new Date(live ? Date.now() : "2026-01-01T00:00:00Z");
  const oldState = object(input.previous?.[memoryKey(input.projectId)]);
  const previousDependencies = new Set(strings(oldState.dependencies));
  const previousFindings = object(oldState.findings);
  const result: SecurityDeskResult = { findings: [], inputs: [], memory: [], summary: "", costUsd: 0 };
  const record = async (entry: SecurityDeskResult["inputs"][number]) => {
    result.inputs.push(entry);
    await input.onInput?.(entry);
  };
  const dependencies = input.repositories.flatMap(parseSecurityDependencies);
  if (dependencies.length > MAX_DEPENDENCIES) throw new Error("Dependency count exceeded the security scan limit.");
  const repositories = new Map(input.repositories.map((repo) => [repo.id, repo]));
  const currentStates: Record<string, string> = {};
  const candidates = new Map<string, SecurityFinding>();
  const add = (identity: string, finding: Omit<SecurityFinding, "fingerprint" | "projectId">, state: unknown) => {
    const fingerprint = hash(`security:${input.projectId}:${identity}`);
    currentStates[fingerprint] = hash(JSON.stringify(state));
    const existing = candidates.get(fingerprint);
    if (existing) {
      existing.security.versions = [
        ...new Set([...(existing.security.versions ?? []), ...(finding.security.versions ?? [])]),
      ].sort();
      existing.security.locations = [...(existing.security.locations ?? []), ...(finding.security.locations ?? [])];
      existing.evidence = [...existing.evidence, ...finding.evidence].slice(0, 30);
      return;
    }
    candidates.set(fingerprint, { ...finding, fingerprint, projectId: input.projectId });
  };
  const skippedFiles: string[] = [];
  for (const repository of input.repositories) {
    for (const [path, text] of Object.entries(repository.files).sort(([a], [b]) => a.localeCompare(b))) {
      await record({
        kind: "file_hash",
        key: `${repository.id}:${path}`,
        data: { repositoryId: repository.id, path, sha: repository.sha, sha256: hash(text) },
      });
      if (Buffer.byteLength(text) > MAX_FILE_BYTES || text.includes("\0")) {
        skippedFiles.push(`${repository.slug}/${path}`);
        continue;
      }
      for (const [index, line] of text.split(/\r?\n/).entries()) {
        const kinds = secretKinds(line);
        if (!kinds.length) continue;
        for (const kind of kinds)
          add(
            `secret:${repository.id}:${path}:${index + 1}:${kind}`,
            {
              title: `Possible ${kind} in published code`.slice(0, 100),
              problem: `The published tree contains a possible ${kind} at ${repository.slug}/${path}:${index + 1}. The value is redacted.`,
              evidence: [codeEvidence(repository, path, `Line ${index + 1}: ${kind} pattern matched. Value redacted.`)],
              severity: "p1",
              confidence: kind === "high-entropy key assignment" ? 0.8 : 0.98,
              proposedChange:
                "Revoke or rotate the credential, remove it from the published tree and review its use. Removing a file does not revoke a credential.",
              predictedMetric: "No credential patterns in the published tree.",
              security: { kind: "secret", locations: [{ repositoryId: repository.id, path, line: index + 1 }] },
            },
            { kind },
          );
      }
    }
  }
  await record({ kind: "dependencies", key: input.projectId, data: dependencies });
  const uniqueDependencies = [
    ...new Map(dependencies.map((dependency) => [dependencyKey(dependency), dependency])).values(),
  ];
  const advisoryCache = new Map<string, OsvAdvisory>();
  const matchingAdvisories = new Map<string, string[]>();
  const metadataCache = new Map<string, NpmVersionMetadata>();
  const unavailableMetadata = new Set<string>();
  for (let offset = 0; offset < uniqueDependencies.length; offset += 100) {
    let pending = uniqueDependencies.slice(offset, offset + 100).map((dependency) => ({
      key: dependencyKey(dependency),
      query: {
        package: { ecosystem: dependency.ecosystem, name: dependency.name },
        version: dependency.version,
      } as OsvQuery,
    }));
    for (let page = 0; pending.length; page++) {
      if (page >= 10) throw new Error("OSV pagination exceeded the security scan limit.");
      const queries = pending.map((entry) => entry.query);
      const response = await telemetryStage("search", () => telemetryTool("osv", () => clients.queryBatch(queries)));
      if (response.results.length !== pending.length) throw new Error("OSV returned an incomplete batch result.");
      await record({ kind: "osv_batch", key: `${offset}:${page}`, data: { queries, results: response.results } });
      const next: typeof pending = [];
      for (const [index, entry] of pending.entries()) {
        const responseEntry = response.results[index]!;
        const ids = responseEntry.vulns?.map((vulnerability) => vulnerability.id) ?? [];
        matchingAdvisories.set(entry.key, [...new Set([...(matchingAdvisories.get(entry.key) ?? []), ...ids])]);
        if (responseEntry.next_page_token)
          next.push({ ...entry, query: { ...entry.query, page_token: responseEntry.next_page_token } });
      }
      pending = next;
    }
  }
  for (const dependency of dependencies) {
    const repository = repositories.get(dependency.repositoryId)!;
    for (const id of matchingAdvisories.get(dependencyKey(dependency)) ?? []) {
      if (!advisoryCache.has(id)) {
        const advisory = await telemetryStage("fetch", () => telemetryTool("osv", () => clients.getAdvisory(id)));
        if (advisory.id !== id) throw new Error("OSV returned a mismatched advisory.");
        advisoryCache.set(id, advisory);
        await record({ kind: "advisory", key: id, data: advisory });
      }
      const advisory = advisoryCache.get(id)!;
      if (advisory.withdrawn) continue;
      const affected = (advisory.affected ?? []).filter(
        (entry) => entry.package?.name === dependency.name && entry.package.ecosystem === dependency.ecosystem,
      );
      if (advisory.affected?.length && !affected.length) continue;
      const fixedVersions = [
        ...new Set(
          affected
            .flatMap((entry) => entry.ranges ?? [])
            .flatMap((range) => range.events.flatMap((event) => (event.fixed ? [event.fixed] : []))),
        ),
      ].sort();
      const upgradeVersions = newerFixedVersions(fixedVersions, dependency.version);
      const level = severity(advisory, affected);
      const url = `https://osv.dev/vulnerability/${encodeURIComponent(id)}`;
      add(
        `${packageKey(dependency)}:${id}`,
        {
          title: (id.startsWith("MAL-") ? `Malicious package ${dependency.name}` : `${dependency.name}: ${id}`).slice(
            0,
            100,
          ),
          problem:
            `${dependency.name}@${dependency.version} in the published tree matches ${id}${id.startsWith("MAL-") ? ", a malicious-package advisory" : ""}. ${advisory.summary ?? "OSV reports this pinned version as affected."}`.slice(
              0,
              3000,
            ),
          evidence: [
            codeEvidence(repository, dependency.path, `Pinned ${dependency.name}@${dependency.version}.`),
            {
              kind: "url",
              url,
              note: "OSV querybatch matched the pinned version; the advisory details were retrieved from OSV.",
            },
          ],
          severity: level,
          confidence: 0.99,
          proposedChange: upgradeVersions.length
            ? `Upgrade ${dependency.name} to a fixed version (${upgradeVersions.join(", ")}) compatible with the dependency graph, regenerate the lockfile and run checks.`.slice(
                0,
                3000,
              )
            : `Remove or replace ${dependency.name}, or apply the advisory's mitigation; OSV lists no confirmed newer fixed version for this package.`,
          predictedMetric: "The pinned dependency no longer matches this advisory.",
          security: {
            kind: "advisory",
            package: dependency.name,
            ecosystem: dependency.ecosystem,
            versions: [dependency.version],
            advisoryId: id,
            aliases: advisory.aliases ?? [],
            fixedVersions,
            affectedRanges: affected.flatMap((entry) => entry.ranges ?? []),
            locations: [{ repositoryId: repository.id, path: dependency.path }],
          },
        },
        { severity: level, fixedVersions },
      );
    }
    if (previousDependencies.has(`${dependency.repositoryId}:${dependency.path}:${dependencyKey(dependency)}`))
      continue;
    const key = dependencyKey(dependency);
    if (dependency.ecosystem === "npm" && clients.npmVersion && !metadataCache.has(key)) {
      try {
        const metadata = await telemetryStage("fetch", () =>
          telemetryTool("npm", () => clients.npmVersion!(dependency.name, dependency.version)),
        );
        metadataCache.set(key, metadata);
        await record({ kind: "package_metadata", key, data: metadata });
      } catch {
        metadataCache.set(key, {});
        unavailableMetadata.add(key);
      }
    }
    const metadata = metadataCache.get(key) ?? {};
    const base = {
      confidence: 0.85,
      predictedMetric: "New or changed dependencies have a reviewed provenance and install behavior.",
      evidence: [
        codeEvidence(
          repository,
          dependency.path,
          `New or changed pinned dependency ${dependency.name}@${dependency.version}.`,
        ),
      ],
    };
    const security = {
      package: dependency.name,
      ecosystem: dependency.ecosystem,
      versions: [dependency.version],
      locations: [{ repositoryId: repository.id, path: dependency.path }],
    };
    if (dependency.installScript || metadata.hasInstallScript)
      add(
        `install-script:${dependencyKey(dependency)}`,
        {
          ...base,
          title: `Review ${dependency.name} install scripts`.slice(0, 100),
          severity: "p2",
          problem: `The new or changed dependency ${dependency.name}@${dependency.version} declares an install script. This is a supply-chain review signal, not proof of malicious behavior.`,
          proposedChange:
            "Review package provenance and install scripts before allowing lifecycle scripts in the build.",
          security: { ...security, kind: "install-script" },
        },
        { version: dependency.version },
      );
    const age = metadata.publishedAt ? now.getTime() - new Date(metadata.publishedAt).getTime() : NaN;
    if (age >= 0 && age < 72 * 60 * 60 * 1000)
      add(
        `recent-version:${dependencyKey(dependency)}`,
        {
          ...base,
          title: `Review newly published ${dependency.name}`.slice(0, 100),
          severity: "p3",
          problem: `${dependency.name}@${dependency.version} was published under 72 hours before this run (${metadata.publishedAt}).`,
          proposedChange:
            "Review the release provenance and changelog, or wait for the package's release age policy before adopting it.",
          security: { ...security, kind: "recent-version" },
        },
        { version: dependency.version },
      );
    const similar = !TOP_PACKAGES.includes(dependency.name)
      ? TOP_PACKAGES.find((name) => oneEditAway(dependency.name, name))
      : undefined;
    if (similar)
      add(
        `similar-name:${dependencyKey(dependency)}`,
        {
          ...base,
          confidence: 0.75,
          title: `Check ${dependency.name} package identity`.slice(0, 100),
          severity: "p2",
          problem: `The new or changed package name ${dependency.name} is one edit away from ${similar}. This may be intentional; verify its identity.`,
          proposedChange: `Check whether ${dependency.name} is the intended package, verify its publisher and compare it with ${similar}.`,
          security: { ...security, kind: "similar-name" },
        },
        { version: dependency.version },
      );
  }
  result.findings = [...candidates.values()].filter(
    (finding) => previousFindings[finding.fingerprint] !== currentStates[finding.fingerprint],
  );
  result.memory.push({
    key: memoryKey(input.projectId),
    value: {
      dependencies: dependencies.map(
        (dependency) => `${dependency.repositoryId}:${dependency.path}:${dependencyKey(dependency)}`,
      ),
      findings: { ...previousFindings, ...currentStates },
      activeFingerprints: Object.keys(currentStates),
    },
  });
  if (skippedFiles.length)
    await record({
      kind: "scan_limits",
      key: input.projectId,
      data: { skippedFiles, reason: "binary or over 2 MB" },
    });
  if (unavailableMetadata.size)
    await record({
      kind: "metadata_unavailable",
      key: input.projectId,
      data: { packages: [...unavailableMetadata] },
    });
  result.summary = `Checked ${input.repositories.length} published repositories, ${uniqueDependencies.length} pinned dependencies and ${advisoryCache.size} advisory records. ${result.findings.length ? `${result.findings.length} new or updated findings.` : "Nothing new."}${skippedFiles.length ? ` Secret scanning skipped ${skippedFiles.length} binary or oversized files.` : ""}${unavailableMetadata.size ? ` Registry metadata was unavailable for ${unavailableMetadata.size} dependencies; release-age and registry install-script heuristics were incomplete.` : ""}${!live && !input.clients ? " Mock advisory source; no network requests." : ""}`;
  return result;
}
