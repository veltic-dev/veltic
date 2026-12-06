import type { SavedAppSetup } from "@veltic/shared";
import type { Agentd } from "@veltic/sandbox";
import path from "node:path";

const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
const substantive = (command: string) =>
  Boolean(command.trim()) && !/^(?:true|:|exit(?:\s+0)?|(?:echo|printf)\s+[^;&|]*)\s*;?$/.test(command.trim());
const scriptNames = ["typecheck", "lint", "test", "build"];

export function appSetupChecks(files: Record<string, string>, configured: string[] = []) {
  const checks = configured.filter(substantive);
  if (checks.length) return checks;
  const manifests = Object.keys(files)
    .filter((file) => path.posix.basename(file) === "package.json")
    .sort();
  for (const manifest of manifests) {
    let pkg: { scripts?: Record<string, unknown>; packageManager?: string };
    try {
      pkg = JSON.parse(files[manifest]!);
    } catch {
      continue;
    }
    if (!pkg || typeof pkg !== "object") continue;
    const manager =
      (typeof pkg.packageManager === "string" && pkg.packageManager.startsWith("pnpm@")) || "pnpm-lock.yaml" in files
        ? "pnpm"
        : (typeof pkg.packageManager === "string" && pkg.packageManager.startsWith("yarn@")) || "yarn.lock" in files
          ? "yarn"
          : "npm";
    const cwd = path.posix.dirname(manifest);
    const prefix = cwd === "." ? "" : `cd ${quote(cwd)} && `;
    for (const name of scriptNames)
      if (typeof pkg.scripts?.[name] === "string" && substantive(pkg.scripts[name]))
        checks.push(`${prefix}${manager} run ${name}`);
  }
  if (checks.length) return checks.slice(0, 8);
  for (const [file, html] of Object.entries(files)) {
    if (!file.endsWith(".html")) continue;
    const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1]?.trim();
    if (!title) continue;
    const script = `const fs=require("node:fs");const html=fs.readFileSync(${JSON.stringify(file)},"utf8");const title=html.match(/<title\\b[^>]*>([\\s\\S]*?)<\\/title\\s*>/i)?.[1]?.trim();if(title!==${JSON.stringify(title)})throw new Error("Expected page title is missing");`;
    return [`node -e ${quote(script)}`];
  }
  throw new Error(
    "Include at least one meaningful check: an existing test, typecheck, lint or build script, or a static entry file and its expected title.",
  );
}

export async function ensureAppSetupChecks(agentd: Pick<Agentd, "exec">, repo: string, setup: SavedAppSetup) {
  if (setup.checks.some(substantive)) return setup;
  const dirs = [...new Set([".", ...setup.processes.map((process) => process.cwd)])];
  const candidates = [
    "pnpm-lock.yaml",
    "yarn.lock",
    ...dirs.flatMap((dir) =>
      ["package.json", "index.html", "public/index.html", "dist/index.html"].map((file) => path.posix.join(dir, file)),
    ),
  ];
  const script = `const fs=require("node:fs");const files={};for(const file of ${JSON.stringify(candidates)}){try{if(fs.statSync(file).size<=1000000)files[file]=fs.readFileSync(file,"utf8")}catch{}}process.stdout.write(JSON.stringify(files));`;
  const found = await agentd.exec(`node -e ${quote(script)}`, { cwd: repo, timeoutMs: 20_000 });
  if (found.code !== 0 || found.timedOut)
    throw new Error("Could not inspect repository checks. Include at least one meaningful check in app setup.");
  let files: Record<string, string>;
  try {
    files = JSON.parse(found.stdout);
    if (!files || typeof files !== "object" || Object.values(files).some((value) => typeof value !== "string"))
      throw new Error();
  } catch {
    throw new Error("Could not inspect repository checks. Include at least one meaningful check in app setup.");
  }
  return { ...setup, checks: appSetupChecks(files) };
}
