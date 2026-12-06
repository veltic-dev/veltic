import { describe, expect, it } from "vitest";
import { once } from "node:events";
import { HostStream } from "./host-stream.ts";

const opened = () => {
  const sent: object[] = [];
  let forgotten = 0;
  const stream = new HostStream(
    1,
    (message) => sent.push(message),
    () => {},
    () => forgotten++,
  );
  stream.accept();
  return { stream, sent, forgotten: () => forgotten };
};

describe("HostStream slots", () => {
  it("frees its slot after closing its own side, though the peer never sends close back", async () => {
    const { stream, sent, forgotten } = opened();
    stream.end();
    await once(stream, "close");
    expect(sent).toEqual([{ type: "close", stream: 1 }]);
    expect(forgotten()).toBe(1);
  });

  it("frees its slot after the peer closes, even when nothing reads the remaining data", async () => {
    const { stream, sent, forgotten } = opened();
    stream.receive(Buffer.from("tail"));
    stream.remoteEnd();
    await once(stream, "close");
    expect(forgotten()).toBe(1);
    expect(sent).not.toContainEqual({ type: "close", stream: 1 });
  });
});
