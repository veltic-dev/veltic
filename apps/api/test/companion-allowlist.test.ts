import { contracts } from "@veltic/shared";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { companionOperations } from "../src/authorization.ts";

/* iPhone sessions may call only the companion's operations. Every /v1 path the app's client
   uses must map to an allowed operation, so tightening the allowlist never breaks the app. */
const sources = path.resolve(import.meta.dirname, "../../ios/VelticKit/Sources");

async function swiftFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory()
        ? swiftFiles(path.join(dir, entry.name))
        : Promise.resolve(entry.name.endsWith(".swift") ? [path.join(dir, entry.name)] : []),
    ),
  );
  return nested.flat();
}

const template = (route: string) => route.replace(/\\\([^)]*\)\)?|:[A-Za-z]+/g, "{}").replace(/\/+$/, "");

it("allows every /v1 operation the iPhone app calls", async () => {
  const files = await swiftFiles(sources);
  const used = new Set<string>();
  for (const file of files) {
    const text = await readFile(file, "utf8");
    for (const match of text.matchAll(/"\/v1(\/[^"]*)"/g)) used.add(template(match[1]!));
  }
  expect(used.size).toBeGreaterThan(10);
  const byPath = new Map<string, string[]>();
  for (const contract of Object.values(contracts)) {
    const route = (contract as { path?: string }).path;
    if (!route) continue;
    const key = template(route);
    byPath.set(key, [...(byPath.get(key) ?? []), contract.name]);
  }
  const missing = [...used]
    .filter((route) => route !== "/events")
    .filter((route) => !(byPath.get(route) ?? []).some((name) => companionOperations.has(name)));
  expect(missing).toEqual([]);
});
