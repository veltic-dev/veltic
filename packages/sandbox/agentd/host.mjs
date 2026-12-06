import { spawn } from "node:child_process";
import { access, mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const shellQuote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
export const ptyCommand = (command, platform = process.platform) =>
  platform === "darwin"
    ? `script -q /dev/null /bin/bash -c ${shellQuote(command)}`
    : `script -qfec ${shellQuote(command)} /dev/null`;

export async function executable(name, env = process.env) {
  const dirs = [env.VELTIC_TOOLS_DIR, ...(env.PATH ?? "").split(path.delimiter)].filter(Boolean);
  for (const dir of dirs) {
    const file = path.join(dir, name);
    if (
      await access(file, 1).then(
        () => true,
        () => false,
      )
    )
      return file;
  }
  return null;
}

/* Keep native shell commands on the same workspace-owned devices as the Apple tools. */
export async function prepareHostEnvironment(root, env = process.env, platform = process.platform) {
  const temp = path.join(root, ".veltic/tmp");
  await mkdir(temp, { recursive: true, mode: 0o700 });
  for (const key of ["TMPDIR", "TMP", "TEMP"]) env[key] = temp;
  const appleEnv = { ...env };
  if (platform !== "darwin") return appleEnv;
  const bin = path.join(root, ".veltic/bin");
  await mkdir(bin, { recursive: true });
  for (const tool of ["xcodebuild", "xcrun", "simctl"])
    await writeFile(
      path.join(bin, tool),
      `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(fileURLToPath(import.meta.url))} apple-tool ${tool === "simctl" ? "xcrun simctl" : tool} "$@"\n`,
      { mode: 0o755 },
    );
  env.PATH = `${bin}${path.delimiter}${env.PATH ?? ""}`;
  return appleEnv;
}

async function appleTool(tool, args) {
  const payload = JSON.stringify({ tool, args });
  const prepared = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath: process.env.VELTIC_AGENTD_SOCKET,
        path: "/apple/tool",
        method: "POST",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if ((res.statusCode ?? 500) >= 400)
              reject(new Error(data.error ?? "Could not select a workspace simulator."));
            else resolve(data);
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(210_000, () => req.destroy(new Error("Selecting a workspace simulator timed out.")));
    req.end(payload);
  });
  if (prepared.stdout !== undefined) {
    process.stdout.write(prepared.stdout);
    return;
  }
  const child = spawn(prepared.bin, prepared.args, { env: process.env, stdio: "inherit" });
  child.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.on("close", (code) => {
    process.exitCode = code ?? 1;
  });
}

if (process.argv[2] === "apple-tool" && path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url))
  await appleTool(process.argv[3], process.argv.slice(4)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
