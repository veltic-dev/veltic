import { detectAppSetup } from "@veltic/gitsvc";
import type { SavedAppSetup } from "@veltic/shared";
import path from "node:path";

type RepositoryKind = "app" | "library" | "design/mockups" | "docs" | "infrastructure";
type RepositoryInput = { slug: string; files: Record<string, string>; setup?: SavedAppSetup };
export type RepositoryMapEntry = {
  repo: string;
  kinds: RepositoryKind[];
  setup: SavedAppSetup;
  staticDirectories: Array<{ dir: string; entry: string }>;
  serverEntries: Array<{ file: string; command: string; cwd: string; port: number | null }>;
  relationships: Array<{ repo: string; kind: "package" | "workspace" | "api" | "design"; evidence: string }>;
};

function manifest(text: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function staticDirectories(files: Record<string, string>) {
  const directories = new Map<string, string>();
  for (const file of Object.keys(files).sort()) {
    if (!/\.html?$/i.test(file) || /(?:^|\/)(?:node_modules|dist|build|coverage)(?:\/|$)/.test(file)) continue;
    const dir = path.posix.dirname(file);
    if (!directories.has(dir) || path.posix.basename(file) === "index.html") directories.set(dir, file);
  }
  return [...directories].map(([dir, entry]) => ({ dir, entry }));
}

function serverEntries(files: Record<string, string>) {
  return Object.entries(files).flatMap(([file, content]) => {
    if (!/(?:^|\/)(?:server|app|index)\.[cm]?js$/.test(file) || !/\b(?:listen|createServer)\s*\(/.test(content))
      return [];
    const port = content.match(
      /(?:\b(?:PORT|port)\s*=\s*(?:[^\n;]{0,100}?(?:\|\||\?\?)\s*)?|\.listen\(\s*(?:\{\s*port:\s*)?)(\d{2,5})\b/,
    )?.[1];
    return [
      {
        file,
        command: `node ${path.posix.basename(file)}`,
        cwd: path.posix.dirname(file),
        port: port && Number(port) > 0 && Number(port) <= 65535 ? Number(port) : null,
      },
    ];
  });
}

function kindsOf(repo: RepositoryInput, setup: SavedAppSetup): RepositoryKind[] {
  const files = Object.keys(repo.files);
  const pkg = manifest(repo.files["package.json"]);
  const kinds: RepositoryKind[] = [];
  if (setup.processes.length || serverEntries(repo.files).length || files.some((file) => /\.html?$/.test(file)))
    kinds.push("app");
  if (
    files.some((file) => /(?:^|\/)(?:mockups?|designs?|prototypes?)(?:\/|\.|$)/i.test(file)) ||
    /mockups?|design/i.test(repo.slug)
  )
    kinds.push("design/mockups");
  if (pkg.exports || pkg.main || pkg.types || files.some((file) => /^(?:src\/)?(?:lib|library)\//.test(file)))
    kinds.push("library");
  if (
    files.some((file) => /(?:^|\/)docs?\//i.test(file)) ||
    (!kinds.length && files.some((file) => /\.md$/i.test(file)))
  )
    kinds.push("docs");
  if (files.some((file) => /(?:^|\/)(?:Dockerfile|(?:docker-)?compose\.[^/]+|[^/]+\.tf|Chart\.yaml)$/.test(file)))
    kinds.push("infrastructure");
  return kinds.length ? kinds : ["docs"];
}

export function mapRepositories(repositories: RepositoryInput[]): RepositoryMapEntry[] {
  const entries = repositories.map((repo) => {
    const setup = repo.setup ?? detectAppSetup(repo.files);
    return {
      repo: repo.slug,
      kinds: kindsOf(repo, setup),
      setup,
      staticDirectories: staticDirectories(repo.files),
      serverEntries: serverEntries(repo.files),
      relationships: [],
    } satisfies RepositoryMapEntry;
  });
  const packageNames = new Map<string, string>();
  for (const repo of repositories)
    for (const [file, content] of Object.entries(repo.files)) {
      if (path.posix.basename(file) !== "package.json") continue;
      const name = manifest(content).name;
      if (typeof name === "string") packageNames.set(name, repo.slug);
    }
  return entries.map((entry, index) => {
    const source = repositories[index]!;
    const relationships: RepositoryMapEntry["relationships"] = [];
    const add = (relationship: RepositoryMapEntry["relationships"][number]) => {
      if (relationship.repo === entry.repo) return;
      if (relationships.some((existing) => existing.repo === relationship.repo && existing.kind === relationship.kind))
        return;
      relationships.push(relationship);
    };
    for (const [file, content] of Object.entries(source.files)) {
      if (path.posix.basename(file) === "package.json") {
        const pkg = manifest(content);
        for (const key of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
          const dependencies = pkg[key];
          if (!dependencies || typeof dependencies !== "object" || Array.isArray(dependencies)) continue;
          for (const [name, version] of Object.entries(dependencies)) {
            if (typeof version !== "string") continue;
            const linked = /^(?:workspace|link|file):/.test(version);
            const target =
              packageNames.get(name) ??
              (linked ? entries.find((candidate) => version.includes(`/${candidate.repo}`))?.repo : undefined);
            if (target) add({ repo: target, kind: linked ? "workspace" : "package", evidence: `${file}: ${name}` });
          }
        }
      }
      for (const target of entries) {
        if (target.repo === entry.repo) continue;
        if (
          (file === "pnpm-workspace.yaml" ||
            (path.posix.basename(file) === "package.json" && manifest(content).workspaces)) &&
          content.includes(`../${target.repo}`)
        )
          add({ repo: target.repo, kind: "workspace", evidence: `${file}: links the repository as a workspace` });
        const apiHost = new RegExp(
          `https?://${target.repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?::|/|[\\s"'\\x60]|$)`,
        ).test(content);
        const apiPort = target.setup.processes.some((process) => {
          const unique =
            entries.filter((candidate) => candidate.setup.processes.some((p) => p.port === process.port)).length === 1;
          return (
            unique &&
            new RegExp(`https?://(?:localhost|127\\.0\\.0\\.1):${process.port}(?:[/\\s"'\\x60]|$)`).test(content)
          );
        });
        if (apiHost || apiPort)
          add({ repo: target.repo, kind: "api", evidence: `${file}: references this service's URL` });
        const named = new RegExp(
          `(?:^|[^\\w-])${target.repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[^\\w-]|$)`,
          "i",
        ).test(content);
        if (target.kinds.includes("design/mockups") && named && /implement|design|mockup|prototype/i.test(content))
          add({ repo: target.repo, kind: "design", evidence: `${file}: references the design repository` });
      }
    }
    return { ...entry, relationships };
  });
}
