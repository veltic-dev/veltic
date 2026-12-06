/* The repositories as the agent's first prompt shows them, from the files Veltic already
   tracks, so a fresh session doesn't spend its first steps listing what Veltic knows.
   Small repositories list every file with its length; larger ones list folders with counts. */
const FILE_LIMIT = 80;
const SCRIPT_KEYS = 8;

const lines = (content: string) => (content ? content.split("\n").length : 0);

function scripts(files: Record<string, string>) {
  try {
    const pkg = JSON.parse(files["package.json"] ?? "") as { scripts?: Record<string, string> };
    const entries = Object.entries(pkg.scripts ?? {}).slice(0, SCRIPT_KEYS);
    return entries.length ? `package.json scripts: ${entries.map(([k, v]) => `${k} (${v})`).join("; ")}` : "";
  } catch {
    return "";
  }
}

function folders(paths: string[]) {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const parts = path.split("/");
    const key = parts.length === 1 ? "." : parts.slice(0, Math.min(2, parts.length - 1)).join("/");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const top = paths.filter((p) => !p.includes("/"));
  return [
    ...top.map((p) => `  ${p}`),
    ...[...counts].filter(([dir]) => dir !== ".").map(([dir, n]) => `  ${dir}/ (${n} file${n === 1 ? "" : "s"})`),
  ];
}

export function repoOutline(
  repos: string[],
  files: Record<string, Record<string, string>>,
  root = "/workspace",
  manifest?: import("@veltic/shared").WorkspaceFileManifest,
) {
  return repos
    .map((repo) => {
      const own = files[repo] ?? {};
      const paths = [...new Set([...Object.keys(own), ...Object.keys(manifest?.[repo] ?? {})])].sort();
      const head = `${root}/${repo}: ${paths.length ? `${paths.length} file${paths.length === 1 ? "" : "s"} tracked` : "empty"}`;
      const body =
        paths.length <= FILE_LIMIT
          ? paths.map(
              (p) =>
                `  ${p} (${manifest?.[repo]?.[p] ? `${manifest[repo]![p]!.size} bytes` : `${lines(own[p] ?? "")} lines`})`,
            )
          : folders(paths);
      return [head, ...body, scripts(own) ? `  ${scripts(own)}` : ""].filter(Boolean).join("\n");
    })
    .join("\n");
}
