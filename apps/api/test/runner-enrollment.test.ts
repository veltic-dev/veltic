import { expect, it } from "vitest";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runnerEnrollmentStore } from "../src/runner/enrollment.ts";
it("persists enrollment with restricted permissions and revokes across restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "runner-enrollment-"));
  try {
    const store = await runnerEnrollmentStore(dir);
    const token = (await readFile(store.file, "utf8")).trim();
    expect(await store.authenticate(token)).toBe(true);
    expect((await stat(store.file)).mode & 0o777).toBe(0o640);
    expect(await (await runnerEnrollmentStore(dir)).authenticate(token)).toBe(true);
    expect(await store.authenticate(`vh_${token.slice(3)}`)).toBe(false);
    await store.revoke();
    expect(await store.authenticate(token)).toBe(false);
    expect(await (await runnerEnrollmentStore(dir)).authenticate(token)).toBe(false);
    await store.rotate();
    expect(await store.authenticate(token)).toBe(false);
    expect(await store.authenticate((await readFile(store.file, "utf8")).trim())).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("recovers one credential change across restart and an interrupted enrollment write", async () => {
  const dir = await mkdtemp(join(tmpdir(), "runner-enrollment-journal-"));
  try {
    const store = await runnerEnrollmentStore(dir);
    const original = await readFile(store.file, "utf8");
    const operation = { revision: 0, id: "a".repeat(64) };
    await store.rotate(operation);
    const replacement = await readFile(store.file, "utf8");
    expect(replacement).not.toBe(original);
    expect((await stat(`${store.file}.change`)).mode & 0o777).toBe(0o640);
    const restarted = await runnerEnrollmentStore(dir);
    await restarted.rotate(operation);
    expect(await readFile(store.file, "utf8")).toBe(replacement);
    await writeFile(store.file, original);
    await restarted.rotate(operation);
    expect(await readFile(store.file, "utf8")).toBe(replacement);
    await restarted.rotate({ revision: 0, id: "b".repeat(64) });
    const latest = await readFile(store.file, "utf8");
    expect(latest).not.toBe(replacement);
    await restarted.rotate(operation);
    expect(await readFile(store.file, "utf8")).toBe(latest);
    await restarted.rotate({ revision: 1, id: "c".repeat(64) });
    expect(await readFile(store.file, "utf8")).not.toBe(latest);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
