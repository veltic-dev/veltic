import { describe, expect, it } from "vitest";
import { assertSecretFreeReview } from "./secrets.ts";
import { encodeBinaryFile } from "@veltic/shared";

const secret = { name: "DATABASE_URL", value: "postgres://example.test/private-database", mode: "app" };
const change = { repo: "app", file: "config.ts", base: "", content: "export const configured = true;" };

describe("review secret protection", () => {
  it("refuses secrets in additions, removed lines, and redacted working files", () => {
    for (const value of [secret.value, `[secret:${secret.name}]`]) {
      expect(() => assertSecretFreeReview([{ ...change, content: value }], [secret])).toThrow(
        /app\/config.ts.*DATABASE_URL/,
      );
      expect(() => assertSecretFreeReview([{ ...change, base: value }], [secret])).toThrow(/DATABASE_URL/);
      expect(() => assertSecretFreeReview([{ ...change, file: `${value}.txt` }], [secret])).toThrow(/DATABASE_URL/);
    }
  });

  it("refuses managed environment files and short app values while allowing ordinary configuration", () => {
    expect(() => assertSecretFreeReview([{ ...change, file: "nested/.env.local" }], [])).toThrow(
      /local secrets stay private/,
    );
    expect(() => assertSecretFreeReview([{ ...change, content: "tiny" }], [{ ...secret, value: "tiny" }])).toThrow(
      /DATABASE_URL/,
    );
    expect(() => assertSecretFreeReview([change], [secret])).not.toThrow();
  });

  it("rejects secrets inside binary bytes before publishing their encoded cache", () => {
    const content = encodeBinaryFile(Buffer.from(`\0${secret.value}\0`).toString("base64"));
    expect(() => assertSecretFreeReview([{ ...change, file: "data.bin", content }], [secret])).toThrow(/DATABASE_URL/);
  });
});
