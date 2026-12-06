/* Binary bytes stay encoded only in JSON caches and travel as ordinary blobs in Git. */
export const BINARY_FILE_PREFIX = "\u0001veltic:base64:";
export const BINARY_FILE_MAX_BYTES = 10_000_000;
export const BINARY_PREVIEW_MAX_BYTES = 500_000;
export const encodeBinaryFile = (base64: string) => `${BINARY_FILE_PREFIX}${base64}`;
export const decodeBinaryFile = (content: string) =>
  content.startsWith(BINARY_FILE_PREFIX) ? content.slice(BINARY_FILE_PREFIX.length) : null;
export const isBinaryFile = (content: string) => content.startsWith(BINARY_FILE_PREFIX);

const imageTypes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  ico: "image/x-icon",
};

export function binaryFile(content: string, file: string) {
  const base64 = decodeBinaryFile(content);
  const extension = file.split(".").pop()?.toLowerCase() ?? "";
  if (base64 === null && extension !== "svg") return null;
  const mime = imageTypes[extension] ?? null;
  const size =
    base64 === null
      ? new TextEncoder().encode(content).length
      : Math.floor((base64.length * 3) / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
  const preview =
    mime && size <= BINARY_PREVIEW_MAX_BYTES
      ? base64 === null
        ? `data:${mime},${encodeURIComponent(content)}`
        : `data:${mime};base64,${base64}`
      : null;
  return { size, mime, preview };
}
