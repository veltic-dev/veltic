import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { AGENTD_VERSION } from "./agentd.ts";
import { promisify } from "node:util";

/* The sandbox image (images/sandbox): tagged by the hash of its build inputs, built on first use
   (locally for Docker sandboxes, on Fly's remote builder for Fly's registry), so every sandbox
   starts with the same tools and a changed Dockerfile reaches new and restarted sandboxes.
   SANDBOX_IMAGE overrides it. */
const CONTEXT = new URL("../../../", import.meta.url).pathname;
const DOCKERFILE = "images/sandbox/Dockerfile";
export const SANDBOX_IMAGE_TAG = createHash("sha256")
  .update(readFileSync(path.join(CONTEXT, DOCKERFILE)))
  .update(readFileSync(path.join(CONTEXT, "images/sandbox/muse")))
  .update(AGENTD_VERSION)
  .digest("hex")
  .slice(0, 12);
export const localSandboxImage = `veltic-sandbox:${SANDBOX_IMAGE_TAG}`;
export const flySandboxImage = (app: string) => `registry.fly.io/${app}:sandbox-${SANDBOX_IMAGE_TAG}`;

const run = promisify(execFile);
const docker = (args: string[], options: { env?: NodeJS.ProcessEnv; timeout?: number } = {}) =>
  run("docker", args, { timeout: options.timeout ?? 120_000, maxBuffer: 20_000_000, env: options.env ?? process.env });

/* Streams long docker commands to the log instead of buffering them. */
function dockerStream(args: string[], log: (line: string) => void, env: NodeJS.ProcessEnv = process.env) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("docker", args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    const take = (chunk: Buffer) => {
      tail = (tail + chunk.toString()).slice(-2000);
      for (const line of chunk.toString().split("\n"))
        if (/^(Step|#\d+ \[|Successfully|pushed|digest)/.test(line)) log(line);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`docker ${args[0]} failed (${code}): ${tail.slice(-500)}`)),
    );
  });
}

let local: Promise<string> | null = null;
/* Builds the image once if this machine doesn't have it. */
export function ensureLocalImage(log: (line: string) => void = () => undefined) {
  local ??= (async () => {
    const present = await docker(["image", "inspect", localSandboxImage]).then(
      () => true,
      () => false,
    );
    if (!present) {
      log(`Building the sandbox image ${localSandboxImage}; the first build takes a few minutes.`);
      await dockerStream(["build", "-f", path.join(CONTEXT, DOCKERFILE), "-t", localSandboxImage, CONTEXT], log);
    }
    return localSandboxImage;
  })().catch((error: unknown) => {
    local = null;
    throw error;
  });
  return local;
}

/* Builds on Fly's remote builder with the developer's own flyctl login, so nothing large is
   uploaded from this machine. */
async function buildOnFly(app: string, log: (line: string) => void) {
  log(`Building ${flySandboxImage(app)} on Fly's remote builder.`);
  const env = { ...process.env };
  delete env.FLY_API_TOKEN;
  delete env.FLY_ACCESS_TOKEN;
  await run(
    "flyctl",
    [
      "deploy",
      "--build-only",
      "--push",
      "--remote-only",
      "-a",
      app,
      "--image-label",
      `sandbox-${SANDBOX_IMAGE_TAG}`,
      "--dockerfile",
      DOCKERFILE,
    ],
    { cwd: CONTEXT, env, timeout: 30 * 60_000, maxBuffer: 50_000_000 },
  );
}

const pushed = new Map<string, Promise<string>>();
/* Makes sure the Fly app's registry has the image: built remotely, or pushed from this machine
   when flyctl can't. The registry login for a push lives in a temporary Docker config, never
   the user's own. */
export function ensureFlyImage(app: string, token: string, log: (line: string) => void = () => undefined) {
  const image = flySandboxImage(app);
  const existing = pushed.get(image);
  if (existing) return existing;
  const job = (async () => {
    const manifest = await fetch(`https://registry.fly.io/v2/${app}/manifests/sandbox-${SANDBOX_IMAGE_TAG}`, {
      method: "HEAD",
      headers: {
        authorization: `Basic ${Buffer.from(`x:${token}`).toString("base64")}`,
        accept: "application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json",
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (manifest.ok) return image;
    try {
      await buildOnFly(app, log);
      return image;
    } catch (error) {
      log(`The remote build failed, so the image is pushed from here: ${String(error).slice(0, 300)}`);
    }
    await ensureLocalImage(log);
    const config = await mkdtemp(path.join(tmpdir(), "veltic-docker-"));
    const env = { ...process.env, DOCKER_CONFIG: config };
    try {
      await new Promise<void>((resolve, reject) => {
        const login = spawn("docker", ["login", "registry.fly.io", "-u", "x", "--password-stdin"], {
          env,
          stdio: ["pipe", "ignore", "pipe"],
        });
        let error = "";
        login.stderr.on("data", (d: Buffer) => (error += d.toString()));
        login.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`docker login failed: ${error}`))));
        login.stdin.end(token);
      });
      await docker(["tag", localSandboxImage, image], { env });
      log(`Pushing ${image} to Fly's registry.`);
      await dockerStream(["push", image], log, env);
      return image;
    } finally {
      await rm(config, { recursive: true, force: true });
    }
  })().catch((error: unknown) => {
    pushed.delete(image);
    throw error;
  });
  pushed.set(image, job);
  return job;
}

/* Called when the API starts, so the first sandbox doesn't wait for a build. */
export function prepareSandboxImage(env = process.env, log: (line: string) => void = () => undefined) {
  if (env.SANDBOX_DRIVER === "runner") return Promise.resolve(env.SANDBOX_IMAGE ?? "runner-managed");
  if (env.SANDBOX_IMAGE) return Promise.resolve(env.SANDBOX_IMAGE);
  if (env.SANDBOX_DRIVER === "fly" && env.FLY_SANDBOX_APP && env.FLY_API_TOKEN)
    return ensureFlyImage(env.FLY_SANDBOX_APP, env.FLY_API_TOKEN, log);
  return ensureLocalImage(log);
}
