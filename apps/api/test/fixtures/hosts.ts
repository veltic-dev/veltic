import { enrollHost } from "../../src/hosts/listener.ts";
import { key, trpc } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const hostFixtures: Fixtures = async ({ app, db, pawel }) => {
  const result = await trpc(app, pawel, "mutation", "hosts.createPairing", { idempotencyKey: key() });
  /* Enrollment is exercised over its listener in hosts.test.ts. Privacy fixtures only need
     an addressed host, created by the same single-use transaction. */
  const code = (result.data as { code: string }).code;
  const host = await enrollHost(db, {
    code,
    name: "Fixture device",
    os: "macos",
    arch: "arm64",
    osVersion: "27.0",
    version: "0.1.0",
  });
  const hostId = host!.hostId;
  return {
    // Hosted Host
    "hosts.connection": {},
    "hosts.createPairing": { idempotencyKey: key() },
    "hosts.list": {},
    "hosts.rename": { hostId, name: "Renamed device", expectedRevision: 0, idempotencyKey: key() },
    "hosts.pause": { hostId, expectedRevision: 0, idempotencyKey: key() },
    "hosts.resume": { hostId, expectedRevision: 0, idempotencyKey: key() },
    "hosts.remove": { hostId, expectedRevision: 0, idempotencyKey: key() },
  };
};
