import { expect, it } from "vitest";
import { binaryFile, BINARY_PREVIEW_MAX_BYTES, encodeBinaryFile } from "./files.ts";

it("reports binary sizes and previews only supported images within the preview cap", () => {
  const small = Buffer.from([137, 80, 78, 71, 0, 255]);
  const content = encodeBinaryFile(small.toString("base64"));
  expect(binaryFile(content, "icon.png")).toEqual({
    size: small.length,
    mime: "image/png",
    preview: `data:image/png;base64,${small.toString("base64")}`,
  });
  expect(binaryFile(content, "data.bin")).toEqual({ size: small.length, mime: null, preview: null });
  expect(
    binaryFile(encodeBinaryFile(Buffer.alloc(BINARY_PREVIEW_MAX_BYTES + 1).toString("base64")), "big.jpg"),
  ).toEqual({ size: BINARY_PREVIEW_MAX_BYTES + 1, mime: "image/jpeg", preview: null });
  expect(binaryFile("export const text = true", "source.ts")).toBeNull();
  expect(binaryFile("<svg xmlns='http://www.w3.org/2000/svg'/>", "icon.svg")?.preview).toMatch(
    /^data:image\/svg\+xml,/,
  );
});
