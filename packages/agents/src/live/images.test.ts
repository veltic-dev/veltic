import { describe, expect, it } from "vitest";
import { IMAGE_REMOVED, pruneEntryImages, pruneImages } from "./images.ts";

const shot = (n: number) => ({
  role: "toolResult",
  content: [
    { type: "text", text: `shot ${n}` },
    { type: "image", data: `img${n}`, mimeType: "image/jpeg" },
  ],
});
const images = (messages: Array<{ content?: unknown }>) =>
  messages.flatMap((m) => (m.content as Array<{ type: string; data?: string }>).filter((b) => b.type === "image"));

describe("pruneImages", () => {
  it("keeps up to five recent screenshots and drops older ones three at a time", () => {
    expect(images(pruneImages([1, 2, 3, 4, 5].map(shot)))).toHaveLength(5);
    const six = pruneImages([1, 2, 3, 4, 5, 6].map(shot));
    expect(images(six).map((b) => b.data)).toEqual(["img4", "img5", "img6"]);
    expect(six[0]!.content).toContainEqual({ type: "text", text: IMAGE_REMOVED });
    expect(images(pruneImages([1, 2, 3, 4, 5, 6, 7, 8].map(shot)))).toHaveLength(5);
  });

  it("leaves the messages alone when nothing is dropped, and never touches other roles", () => {
    const messages = [{ role: "user", content: [{ type: "image", data: "u" }] }, shot(1)];
    expect(pruneImages(messages)).toBe(messages);
  });

  it("prunes stored session entries the same way", () => {
    const entries = [{ type: "session" }, ...[1, 2, 3, 4, 5, 6].map((n) => ({ type: "message", message: shot(n) }))];
    const pruned = pruneEntryImages(entries, 2);
    expect(images(pruned.flatMap((e) => ("message" in e ? [e.message] : [])))).toHaveLength(2);
    expect(pruned[0]).toBe(entries[0]);
  });
});
