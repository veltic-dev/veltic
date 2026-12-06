import { savedAppSetup, type SavedAppSetup } from "@veltic/shared";
import path from "node:path";

const pkgOf = (
  text: string | undefined,
): {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  packageManager?: string;
  workspaces?: unknown;
} => {
  try {
    const parsed = JSON.parse(text ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const record = (value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? (Object.fromEntries(Object.entries(value).filter(([, item]) => typeof item === "string")) as Record<
            string,
            string
          >)
        : {};
    return {
      scripts: record(parsed.scripts),
      dependencies: record(parsed.dependencies),
      devDependencies: record(parsed.devDependencies),
      ...(typeof parsed.packageManager === "string" ? { packageManager: parsed.packageManager } : {}),
      workspaces: parsed.workspaces,
    };
  } catch {
    return {};
  }
};
export function detectAppSetup(files: Record<string, string>): SavedAppSetup {
  const root = pkgOf(files["package.json"]);
  const manager =
    root.packageManager?.split("@")[0] || (files["pnpm-lock.yaml"] ? "pnpm" : files["yarn.lock"] ? "yarn" : "npm");
  const installCommand =
    manager === "pnpm"
      ? files["pnpm-lock.yaml"]
        ? "pnpm install --frozen-lockfile"
        : "pnpm install"
      : manager === "yarn"
        ? root.packageManager?.startsWith("yarn@1.")
          ? "yarn install --frozen-lockfile"
          : "yarn install --immutable"
        : files["package-lock.json"]
          ? "npm ci --no-audit --no-fund"
          : files["package.json"]
            ? "npm install --no-audit --no-fund"
            : "";
  const checks = ["typecheck", "lint", "test"]
    .filter((name) => root.scripts?.[name])
    .map((name) => `${manager} run ${name}`);
  const processes: SavedAppSetup["processes"] = [];
  const monorepo = Boolean(root.workspaces || files["pnpm-workspace.yaml"] || files["turbo.json"]);
  const manifests = Object.keys(files)
    .filter((p) => p.endsWith("/package.json") && !p.includes("node_modules/"))
    .sort();
  const candidates = monorepo ? [...manifests, "package.json"] : ["package.json", ...manifests];
  for (const manifest of candidates) {
    if (manifest === "package.json" && processes.length) continue;
    const pkg = pkgOf(files[manifest]);
    const script = pkg.scripts?.dev ? "dev" : pkg.scripts?.start ? "start" : undefined;
    if (!script || /\b(turbo|lerna)\b/.test(pkg.scripts![script]!)) continue;
    const cwd = path.posix.dirname(manifest);
    const config = Object.entries(files)
      .filter(
        ([p]) => path.posix.dirname(p) === cwd && /^(next|vite|nuxt|webpack).*config\./.test(path.posix.basename(p)),
      )
      .map(([, text]) => text)
      .join("\n");
    const readme = files[cwd === "." ? "README.md" : `${cwd}/README.md`] ?? "";
    const entries = [...pkg.scripts![script]!.matchAll(/(?:^|\s)([\w./-]+\.(?:mjs|cjs|js|ts))(?:\s|$)/g)]
      .map((m) => files[path.posix.join(cwd, m[1]!)] ?? "")
      .join("\n");
    const hints = `${pkg.scripts![script]}\n${config}\n${entries}\n${readme}`;
    const specified = hints.match(
      /(?:(?:--port|-p)(?:=|\s+)|(?:PORT|port)\s*[:=]\s*|process\.env\.PORT\s*(?:\?\?|\|\|)\s*|localhost:)(\d{2,5})/i,
    )?.[1];
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    let port =
      specified && Number(specified) > 0 && Number(specified) <= 65535
        ? Number(specified)
        : deps.vite || /\bvite\b/.test(pkg.scripts![script]!)
          ? 5173
          : 3000;
    while (processes.some((p) => p.port === port)) port = port >= 65535 ? 1024 : port + 1;
    const baseName = (cwd === "." ? "web" : path.posix.basename(cwd)).replace(/[^a-zA-Z0-9_-]/g, "-");
    let name = baseName;
    for (let n = 2; processes.some((p) => p.name === name); n++) name = `${baseName}-${n}`;
    processes.push({ name, command: `${manager} run ${script}`, cwd, port, readinessPath: "/" });
    if (processes.length === 12) break;
  }
  if (!processes.length) {
    const readme = files["README.md"] ?? files["readme.md"] ?? "";
    const command = readme.match(/^(?:\$\s*)?((?:node|python3?|uv run) [\w./-]+(?:\s+--[\w=-]+)*)\s*$/m)?.[1];
    const port = readme.match(/(?:localhost:|--port[=\s]+)(\d{2,5})/)?.[1];
    if (command)
      processes.push({
        name: "web",
        command,
        cwd: ".",
        port: port && Number(port) <= 65535 ? Number(port) : 3000,
        readinessPath: "/",
      });
  }
  if (!processes.length && files.Procfile) {
    for (const line of files.Procfile.split("\n")) {
      const match = line.match(/^([\w-]+):\s*(.+)$/);
      if (match && processes.length < 12)
        processes.push({
          name: match[1]!,
          command: match[2]!,
          cwd: ".",
          port: 3000 + processes.length,
          readinessPath: "/",
        });
    }
  }
  if (!processes.length) {
    const compose = files["compose.yaml"] ?? files["docker-compose.yml"] ?? files["docker-compose.yaml"];
    const port = compose?.match(/["']?(\d{2,5}):\d{2,5}/)?.[1];
    if (compose && port)
      processes.push({ name: "web", command: "docker compose up", cwd: ".", port: Number(port), readinessPath: "/" });
    else if (files.Dockerfile) {
      const exposed = files.Dockerfile.match(/EXPOSE\s+(\d+)/i)?.[1];
      if (exposed)
        processes.push({
          name: "web",
          command: `docker build -t veltic-app . && docker run --rm -p ${exposed}:${exposed} veltic-app`,
          cwd: ".",
          port: Number(exposed),
          readinessPath: "/",
        });
    }
  }
  return savedAppSetup.parse({ installCommand, processes, checks });
}
