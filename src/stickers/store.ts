import { App, TFile, TFolder } from "obsidian";
import { ROOT } from "../store";

/**
 * The sticker catalogue, shared by every scrapbook. A sticker is a finished,
 * reusable unit: a PNG with its shape and white border already cut in.
 * Pages reference it; they never change it.
 *
 * icif/stickers/stickers.json
 * { "version": 1, "stickers": [ { "id": "lx3k2a", "file": "icif/stickers/sticker-lx3k2a.png", "shape": "star", "created": "…" } ] }
 *
 * Each sticker also keeps what it was made from (the original image, the
 * framing, and for cut-outs the mask), so it can be edited later. Editing
 * writes a new image: pages that already use the sticker keep the old one,
 * and only stickers placed afterwards get the new look.
 *
 * Deleting a sticker removes it from the catalogue (and its source files)
 * but keeps its images, so pages that already use it are unaffected.
 */

export const STICKERS_DIR = `${ROOT}/stickers`;
export const STICKERS_PATH = `${STICKERS_DIR}/stickers.json`;
const SOURCES_DIR = `${STICKERS_DIR}/sources`;

const newId = (): string => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

export type StickerShape = "quad" | "circle" | "star" | "cloud" | "cutout";

/** How a shape sticker was framed, in units of the shape's square. */
export interface StickerFrame {
  quad: Array<[number, number]>;
  ox: number;
  oy: number;
  /** Units per source-image pixel. */
  k: number;
}

export interface Sticker {
  id: string;
  /** The finished PNG new placements use. */
  file: string;
  shape: StickerShape;
  created: string;
  /** The original image, for editing. */
  source?: string;
  /** Framing of a shape sticker, for editing. */
  frame?: StickerFrame;
  /** Cut-out mask (white = kept), for editing. */
  mask?: string;
  /** Border colour (white if missing). */
  outline?: string;
}

export interface StickerDraft {
  png: Blob;
  shape: StickerShape;
  /** A newly chosen original image; omit to keep the current one. */
  source?: Blob;
  frame?: StickerFrame;
  mask?: Blob;
  outline: string;
}

export class StickerStore {
  private stickers: Sticker[] = [];
  private loading?: Promise<void>;
  private listeners = new Set<() => void>();

  constructor(private app: App) {}

  ready(): Promise<void> {
    if (!this.loading) this.loading = this.read();
    return this.loading;
  }

  invalidate(): void {
    this.loading = undefined;
    void this.ready().then(() => this.emit());
  }

  /** Newest first. Call after ready(). Stickers whose image is gone are skipped. */
  list(): Sticker[] {
    return this.stickers
      .filter((s) => this.app.vault.getAbstractFileByPath(s.file) instanceof TFile)
      .sort((a, b) => b.created.localeCompare(a.created));
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Add a new sticker, or (with `id`) give an existing one a new look. */
  async save(draft: StickerDraft, id?: string): Promise<Sticker> {
    await this.ready();
    await this.ensureFolder(STICKERS_DIR);
    const previous = id ? this.stickers.find((s) => s.id === id) : undefined;
    const stickerId = previous?.id ?? newId();
    const stamp = newId();
    const write = async (name: string, data: Blob): Promise<string> => {
      const path = `${STICKERS_DIR}/${name}`;
      await this.app.vault.createBinary(path, await data.arrayBuffer());
      return path;
    };
    const sticker: Sticker = {
      id: stickerId,
      // Always a new file: the old one stays for pages that use it.
      file: await write(`sticker-${stickerId}-${stamp}.png`, draft.png),
      shape: draft.shape,
      outline: draft.outline,
      created: previous?.created ?? new Date().toISOString(),
    };
    const trash: Array<string | undefined> = [];
    if (draft.source) {
      await this.ensureFolder(SOURCES_DIR);
      const ext = /^image\/(png|gif|webp|avif|bmp)/i.exec(draft.source.type)?.[1]?.toLowerCase() ?? "jpg";
      sticker.source = await write(`sources/${stickerId}-${stamp}.${ext}`, draft.source);
      trash.push(previous?.source);
    } else if (previous?.source) {
      sticker.source = previous.source;
    }
    if (draft.shape === "cutout" && draft.mask) {
      await this.ensureFolder(SOURCES_DIR);
      sticker.mask = await write(`sources/${stickerId}-${stamp}-mask.png`, draft.mask);
    }
    if (draft.shape !== "cutout" && draft.frame) sticker.frame = draft.frame;
    trash.push(previous?.mask);

    if (previous) this.stickers = this.stickers.map((s) => (s.id === stickerId ? sticker : s));
    else this.stickers.push(sticker);
    await this.write();
    await this.trash(trash.filter((p) => p && p !== sticker.source && p !== sticker.mask));
    this.emit();
    return sticker;
  }

  /** Remove from the catalogue. Placed copies keep working. */
  async remove(id: string): Promise<void> {
    await this.ready();
    const sticker = this.stickers.find((s) => s.id === id);
    this.stickers = this.stickers.filter((s) => s.id !== id);
    await this.write();
    if (sticker) await this.trash([sticker.source, sticker.mask]);
    this.emit();
  }

  /** Bytes of a vault file, or null if it's gone. */
  async readBinary(path: string | undefined): Promise<ArrayBuffer | null> {
    const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
    return file instanceof TFile ? this.app.vault.readBinary(file) : null;
  }

  private async trash(paths: Array<string | undefined>): Promise<void> {
    for (const path of paths) {
      const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
      if (file instanceof TFile) await this.app.fileManager.trashFile(file);
    }
  }

  private async ensureFolder(dir: string): Promise<void> {
    let path = "";
    for (const part of dir.split("/")) {
      path = path ? `${path}/${part}` : part;
      if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFolder)) await this.app.vault.createFolder(path);
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private async read(): Promise<void> {
    this.stickers = [];
    const file = this.app.vault.getAbstractFileByPath(STICKERS_PATH);
    if (!(file instanceof TFile)) return;
    try {
      const data = JSON.parse(await this.app.vault.read(file)) as { stickers?: Sticker[] };
      if (Array.isArray(data.stickers)) this.stickers = data.stickers.filter((s) => s && typeof s.file === "string");
    } catch (error) {
      console.error(`in case i forget: couldn't read ${STICKERS_PATH}`, error);
    }
  }

  private async write(): Promise<void> {
    const text = `${JSON.stringify({ version: 1, stickers: this.stickers }, null, 2)}\n`;
    const file = this.app.vault.getAbstractFileByPath(STICKERS_PATH);
    if (file instanceof TFile) await this.app.vault.modify(file, text);
    else await this.app.vault.create(STICKERS_PATH, text);
  }
}
