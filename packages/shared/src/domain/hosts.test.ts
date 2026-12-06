import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  decodeHostFrame,
  encodeHostFrame,
  hostEnrollInput,
  hostEnrollResult,
  hostMessage,
  hostResults,
  serverMessage,
} from "./hosts.ts";

/* The fixtures are the contract apps/host's Rust types are tested against too. */
const dir = new URL("../../fixtures/host-protocol/", import.meta.url);
const fixtures = readdirSync(dir).filter((f) => f.endsWith(".json"));
const schemaFor = (file: string) =>
  file.startsWith("enroll-input")
    ? hostEnrollInput
    : file.startsWith("enroll-result")
      ? hostEnrollResult
      : file.startsWith("host-")
        ? hostMessage
        : serverMessage;

describe("host protocol fixtures", () => {
  it.each(fixtures)("%s matches the schema", (file) => {
    const value: unknown = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
    expect(schemaFor(file).safeParse(value).error).toBeUndefined();
  });

  it("a successful start answers with a workspace", () => {
    const reply = hostMessage.parse(JSON.parse(readFileSync(new URL("host-response-ok.json", dir), "utf8")));
    expect(reply.type === "response" && hostResults["workspace.start"].safeParse(reply.result).success).toBe(true);
  });

  it("binary frames carry the stream id ahead of the payload", () => {
    const frame = encodeHostFrame(0x01020304, new Uint8Array([9, 8, 7]));
    expect([...frame]).toEqual([1, 2, 3, 4, 9, 8, 7]);
    const { stream, payload } = decodeHostFrame(frame.subarray(0));
    expect(stream).toBe(0x01020304);
    expect([...payload]).toEqual([9, 8, 7]);
  });
});
