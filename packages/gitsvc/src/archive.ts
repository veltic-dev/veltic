import { decodeBinaryFile } from "@veltic/shared";

/* A minimal ustar archive (mockups-mvp/environment.js envTar), so an export downloads as
   a .tar any tool can extract. */
export function tar(files: Record<string, string>) {
  const chunks: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const base64 = decodeBinaryFile(content);
    const bytes = base64 === null ? Buffer.from(content, "utf8") : Buffer.from(base64, "base64");
    const header = Buffer.alloc(512);
    const write = (offset: number, text: string, max: number) =>
      Buffer.from(text, "utf8").subarray(0, max).copy(header, offset);
    const slash = name.lastIndexOf("/");
    if (Buffer.byteLength(name) > 100 && slash > 0) {
      write(0, name.slice(slash + 1), 100);
      write(345, name.slice(0, slash), 155);
    } else write(0, name, 100);
    write(100, "0000644\0", 8);
    write(108, "0000000\0", 8);
    write(116, "0000000\0", 8);
    write(124, `${bytes.length.toString(8).padStart(11, "0")}\0`, 12);
    write(136, "00000000000\0", 12);
    write(148, "        ", 8);
    write(156, "0", 1);
    write(257, "ustar\0", 6);
    write(263, "00", 2);
    const sum = header.reduce((total, b) => total + b, 0);
    write(148, `${sum.toString(8).padStart(6, "0")}\0 `, 8);
    chunks.push(header, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}
