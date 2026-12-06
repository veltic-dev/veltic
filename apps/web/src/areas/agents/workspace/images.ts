import { MESSAGE_IMAGES } from "@veltic/shared";

/* Images for the next message: pasted, dropped or attached in the composer, scaled down here
   so a phone photo doesn't upload megabytes the model would shrink anyway. */
export type ImageType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";
export interface PendingImage {
  key: string;
  name: string;
  type: ImageType;
  data: string;
  src: string;
}
export { MESSAGE_IMAGES };
const TYPES = new Set<string>(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_SIDE = 2000;
const KEEP_BYTES = 1_500_000;

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("The image couldn't be read."));
    reader.readAsDataURL(blob);
  });
const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The image couldn't be encoded."))), type, quality),
  );

export const isImage = (file: File) => file.type.startsWith("image/");

/* Small images keep their format, so UI screenshots stay crisp; larger ones are scaled to
   2000px on the long side, as PNG when that stays small, else JPEG. */
export async function prepareImage(file: File): Promise<PendingImage> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  let blob: Blob = file;
  if (scale < 1 || file.size > KEEP_BYTES || !TYPES.has(file.type)) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const png = file.type === "image/png" ? await toBlob(canvas, "image/png") : null;
    blob = png && png.size <= KEEP_BYTES ? png : await toBlob(canvas, "image/jpeg", 0.88);
  }
  bitmap.close();
  const src = await dataUrl(blob);
  const type = blob.type as ImageType;
  const ext = type.split("/")[1] === "jpeg" ? "jpg" : type.split("/")[1];
  const name = file.name && file.name !== "image.png" ? file.name : `pasted-image.${ext}`;
  return { key: crypto.randomUUID(), name, type, data: src.slice(src.indexOf(",") + 1), src };
}
