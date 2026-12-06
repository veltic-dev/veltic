import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cosine, MEMORY_SIMILARITY } from "./memory.ts";

const fixture = JSON.parse(
  readFileSync(new URL("../../../test/fixtures/desks-embeddings.json", import.meta.url), "utf8"),
) as {
  model: string;
  embeddings: number[][];
};

describe("Nomic duplicate threshold calibration", () => {
  it("separates real paraphrase pairs from unrelated findings at the chosen threshold", () => {
    expect(fixture.model).toBe("nomic-ai/nomic-embed-text-v1.5");
    expect(fixture.embeddings.every((vector) => vector.length === 768)).toBe(true);
    for (const [a, b] of [
      [0, 1],
      [2, 3],
      [4, 5],
    ]) {
      expect(cosine(fixture.embeddings[a!]!, fixture.embeddings[b!]!)).toBeGreaterThan(MEMORY_SIMILARITY);
    }
    for (const [a, b] of [
      [0, 2],
      [0, 4],
      [2, 4],
    ]) {
      expect(cosine(fixture.embeddings[a!]!, fixture.embeddings[b!]!)).toBeLessThan(MEMORY_SIMILARITY);
    }
  });
});
