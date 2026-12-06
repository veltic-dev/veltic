/* Builds veltic-hostd and the veltic-host CLI and stages them where Tauri's
   bundler expects external binaries, so they land inside the bundle next to
   the app (Contents/MacOS on a Mac, /usr/bin in the deb, beside the exe on
   Windows). They ship as placed binaries only: the app never runs them as
   sidecars, the LaunchAgent (or systemd, or the startup entry) owns hostd's
   life and the CLI is for the user. Tauri passes the triple it is building
   for in TAURI_ENV_TARGET_TRIPLE, so `tauri build --target ...` stages the
   matching binaries. */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspace = path.join(appDir, "..");
const profile = process.env.TAURI_ENV_DEBUG ? "debug" : "release";
const hostTriple = spawnSync("rustc", ["-vV"], { encoding: "utf8" }).stdout.match(/host: (\S+)/)[1];
const triple = process.env.TAURI_ENV_TARGET_TRIPLE || process.env.TARGET || hostTriple;
const crossTarget = triple === hostTriple ? null : triple;
const binaries = [
  { pkg: "veltic-hostd", bin: "veltic-hostd" },
  { pkg: "veltic-host-cli", bin: "veltic-host" },
];

const args = ["build", "--manifest-path", path.join(workspace, "Cargo.toml")];
for (const { pkg, bin } of binaries) args.push("-p", pkg, "--bin", bin);
if (profile === "release") args.push("--release");
if (crossTarget) args.push("--target", crossTarget);
const build = spawnSync("cargo", args, { stdio: "inherit" });
if (build.status !== 0) process.exit(build.status || 1);

const exe = triple.includes("windows") ? ".exe" : "";
const outDir = path.join(workspace, "target", ...(crossTarget ? [crossTarget] : []), profile);
const destDir = path.join(appDir, "src-tauri", "binaries");
mkdirSync(destDir, { recursive: true });
for (const { bin } of binaries) {
  const dest = path.join(destDir, `${bin}-${triple}${exe}`);
  copyFileSync(path.join(outDir, `${bin}${exe}`), dest);
  console.warn(`staged ${dest}`);
}
