import type { Agentd } from "@veltic/sandbox";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { gitRoot } from "./storage.ts";

const CHUNK_BYTES = 8_000_000;
const MAX_BYTES = 1024 * 1024 * 1024;
const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
type Client = Pick<Agentd, "exec" | "writeFiles" | "readFile">;
export function dependencyCacheKey(files: Record<string, string>, install: string, runtime = "node24-linux") {
  const hash = createHash("sha256").update(`${runtime}-v1\0${install}\0`);
  for (const name of Object.keys(files)
    .filter((p) =>
      /(^|\/)(package.json|pnpm-lock.yaml|pnpm-workspace.yaml|package-lock.json|npm-shrinkwrap.json|yarn.lock|.yarnrc.yml|.npmrc)$/.test(
        p,
      ),
    )
    .sort())
    hash.update(`${name}\0${files[name]}\0`);
  return hash.digest("hex");
}
const cacheDir = (scope: string, key: string) =>
  path.join(gitRoot(), "check-dependencies", createHash("sha256").update(scope).digest("hex"), key);
export async function restoreDependencies(client: Client, folder: string, scope: string, key: string) {
  const dir = cacheDir(scope, key);
  try {
    const chunks = (await readdir(dir)).filter((p) => /^part-\d{4}$/.test(p)).sort();
    if (!chunks.length || !(await stat(path.join(dir, "complete"))).isFile()) return false;
    for (const name of chunks)
      await client.writeFiles(
        { [`${folder}-cache/${name}`]: (await readFile(path.join(dir, name))).toString("base64") },
        { base64: true },
      );
    const restored = await client.exec(
      `cat ../${quote(`${folder}-cache`)}/part-* | tar -xzf - && rm -rf ../${quote(`${folder}-cache`)}`,
      { cwd: folder, timeoutMs: 120_000 },
    );
    return restored.code === 0;
  } catch {
    return false;
  }
}
export async function cacheDependencies(client: Client, folder: string, scope: string, key: string) {
  const dir = cacheDir(scope, key);
  const temp = `${dir}-${randomUUID()}`;
  try {
    const archived = await client.exec(
      `find . '(' -type d '(' -name node_modules -o -name .yarn ')' -prune -print0 ')' -o '(' -type f '(' -name .pnp.cjs -o -name .pnp.loader.mjs ')' ')' -print0 | tar --null -T - -czf ../${quote(`${folder}-deps.tar.gz`)} && split -b ${CHUNK_BYTES} -d -a 4 ../${quote(`${folder}-deps.tar.gz`)} ../${quote(`${folder}-part-`)} && stat -c %s ../${quote(`${folder}-deps.tar.gz`)}`,
      { cwd: folder, timeoutMs: 120_000 },
    );
    const size = Number(archived.stdout.trim());
    if (archived.code !== 0 || !Number.isSafeInteger(size) || size <= 0 || size > MAX_BYTES) return;
    await mkdir(temp, { recursive: true, mode: 0o700 });
    for (let i = 0; i < Math.ceil(size / CHUNK_BYTES); i++) {
      const name = `part-${String(i).padStart(4, "0")}`;
      const part = await client.readFile(`${folder}-${name}`, { binary: true });
      if (!part.base64) return;
      await writeFile(path.join(temp, name), Buffer.from(part.base64, "base64"), { mode: 0o600 });
    }
    await writeFile(path.join(temp, "complete"), String(size), { mode: 0o600 });
    await mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
    await rename(temp, dir).catch(() => undefined);
    // Keep only three lockfile generations for this private repository cache.
    const entries = await Promise.all(
      (await readdir(path.dirname(dir), { withFileTypes: true }))
        .filter((e) => e.isDirectory() && /^[a-f0-9]{64}$/.test(e.name))
        .map(async (e) => ({ name: e.name, time: (await stat(path.join(path.dirname(dir), e.name))).mtimeMs })),
    );
    for (const entry of entries.sort((a, b) => b.time - a.time).slice(3))
      await rm(path.join(path.dirname(dir), entry.name), { recursive: true, force: true });
  } catch {
    /* A cache failure falls back to a fresh install on the next run. */
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
}
