// Small pictures for the photo tiles on the patient card, made here in the browser: the server has no image library.
// Whatever goes wrong, the photo is uploaded and the card shows the original.
import { api } from "./api.ts";

/** Pixels: the tiles are square, 128 to about 260 CSS pixels wide. */
const SIDE = 384;
/** Photos up to this size are shown as they are; the server refuses a bigger thumbnail. */
export const MAX_THUMBNAIL_BYTES = 128 * 1024;
/** The next photo does not wait longer than this for the thumbnail of the one just sent. */
const PATIENCE_MS = 10_000;

/** GIFs are left alone: they may be animated. */
export const needsThumbnail = (type: string, size: number) =>
  size > MAX_THUMBNAIL_BYTES && /^image\/(png|jpeg|webp)$/.test(type);

/** The middle square of the photo as a JPEG, as the tile crops it; null when it needs none or cannot be made. */
export async function makeThumbnail(file: File): Promise<Blob | null> {
  if (!needsThumbnail(file.type, file.size)) return null;
  let url: string | undefined;
  try {
    url = URL.createObjectURL(file);
    // An <img> is drawn the right way up (EXIF); decode() keeps the work off the main thread.
    const img = new Image();
    img.src = url;
    await img.decode();
    const { naturalWidth: w, naturalHeight: h } = img;
    const side = Math.min(SIDE, w, h);
    const scale = side / Math.min(w, h);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, side, side);
    // Privacy settings can make a canvas read back as noise or one colour: no thumbnail then.
    if (ctx.getImageData(0, 0, 16, 16).data.some((v) => v !== 255)) return null;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, (side - w * scale) / 2, (side - h * scale) / 2, w * scale, h * scale);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.8));
    return blob && blob.type === "image/jpeg" && blob.size <= MAX_THUMBNAIL_BYTES ? blob : null;
  } catch {
    return null;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

/** Stores the thumbnail of a photo just added. Never fails and never holds up the upload for long. */
export async function storeThumbnail(
  patientId: number,
  attachmentId: number,
  making: Promise<Blob | null>,
  store = api.addThumbnail,
  patience = PATIENCE_MS,
): Promise<void> {
  const stored = making.then((thumbnail) => thumbnail && store(patientId, attachmentId, thumbnail)).catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([stored, new Promise((done) => (timer = setTimeout(done, patience)))]);
  clearTimeout(timer);
}
