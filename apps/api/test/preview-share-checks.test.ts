import { expect, it } from "vitest";
import { cachedShareCheck, forgetShareChecks, SHARE_CHECK_TTL_MS } from "../src/preview-share-checks.ts";

/* Live link checks are shared for a few seconds per grant and viewer, and revocation
   clears them at once. */
it("reuses a check within its lifetime, per grant and viewer, until the link is revoked", async () => {
  let loads = 0;
  const load = async () => ++loads;
  const now = Date.now();
  expect(await cachedShareCheck("grant-a", "", load, now)).toBe(1);
  expect(await cachedShareCheck("grant-a", "", load, now + 1000)).toBe(1);
  expect(await cachedShareCheck("grant-a", "user-1", load, now + 1000)).toBe(2);
  expect(await cachedShareCheck("grant-b", "", load, now + 1000)).toBe(3);
  expect(await cachedShareCheck("grant-a", "", load, now + SHARE_CHECK_TTL_MS)).toBe(4);
  forgetShareChecks("grant-a");
  expect(await cachedShareCheck("grant-a", "", load, now + SHARE_CHECK_TTL_MS)).toBe(5);
  expect(await cachedShareCheck("grant-a", "user-1", load, now + SHARE_CHECK_TTL_MS)).toBe(6);
  expect(await cachedShareCheck("grant-b", "", load, now + 1000)).toBe(3);
});

it("doesn't keep a failed check", async () => {
  let loads = 0;
  const failing = () => (++loads === 1 ? Promise.reject(new Error("database unavailable")) : Promise.resolve(loads));
  await expect(cachedShareCheck("grant-c", "", failing)).rejects.toThrow("database unavailable");
  await new Promise((resolve) => setImmediate(resolve));
  expect(await cachedShareCheck("grant-c", "", failing)).toBe(2);
});
