import { encodeBinaryFile } from "@veltic/shared";
import { expect, it } from "vitest";
import { tar } from "./archive.ts";

it("exports binary bytes and correct tar sizes alongside text files", () => {
  const bytes = Buffer.from([0, 255, 128, 1, 10]);
  const archive = tar({ "image.bin": encodeBinaryFile(bytes.toString("base64")), "README.md": "hello\n" });
  expect(archive.subarray(0, 9).toString()).toBe("image.bin");
  expect(parseInt(archive.subarray(124, 135).toString(), 8)).toBe(bytes.length);
  expect(archive.subarray(512, 512 + bytes.length)).toEqual(bytes);
  expect(archive.subarray(1024, 1033).toString()).toBe("README.md");
  expect(parseInt(archive.subarray(1148, 1159).toString(), 8)).toBe(6);
  expect(archive.subarray(1536, 1542).toString()).toBe("hello\n");
});
