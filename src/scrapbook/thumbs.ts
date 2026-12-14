import { App, TFile } from "obsidian";

/**
 * Small JPEG thumbnails of memory photos, made once and shared by every open
 * scrapbook. Phone photos are often 12+ megapixels; showing them as 70px
 * tiles means the browser decodes the full image the first time a tile
 * becomes visible (e.g. when a memory is expanded), which causes a visible
 * stall. Thumbnails are generated in the background, off the main thread
 * where possible, and keyed by path + modified time so edits invalidate them.
 */

const MAX_SIZE = 320; // px, longest side
const cache = new Map<string, Promise<string>>();

export function thumbnailUrl(app: App, file: TFile): Promise<string> {
  const key = `${file.path}|${file.stat.mtime}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = makeThumbnail(app, file).catch((error) => {
      console.warn(`in case i forget: thumbnail failed for ${file.path}, using the original`, error);
      return app.vault.getResourcePath(file);
    });
    cache.set(key, pending);
  }
  return pending;
}

async function makeThumbnail(app: App, file: TFile): Promise<string> {
  // Read the bytes ourselves: drawing the app:// resource URL onto a canvas
  // would taint it (different origin) and block exporting the thumbnail.
  const bytes = await app.vault.readBinary(file);
  const blob = new Blob([bytes]);
  const full = await createImageBitmap(blob, { imageOrientation: "from-image" } as ImageBitmapOptions);
  const scale = Math.min(1, MAX_SIZE / Math.max(full.width, full.height));
  const width = Math.max(1, Math.round(full.width * scale));
  const height = Math.max(1, Math.round(full.height * scale));
  full.close();
  // Decode again at the small size (the browser can do this off-thread).
  const small = await createImageBitmap(blob, {
    imageOrientation: "from-image", resizeWidth: width, resizeHeight: height, resizeQuality: "medium",
  } as ImageBitmapOptions);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.drawImage(small, 0, 0);
  small.close();
  const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!out) throw new Error("canvas export failed");
  return URL.createObjectURL(out);
}
