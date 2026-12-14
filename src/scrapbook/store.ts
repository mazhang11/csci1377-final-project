import { App, TFile, TFolder } from "obsidian";
import { ROOT, SCRAPBOOKS } from "../store";
import { Book, ScrapbookData, blankPage } from "./model";
import { StickerStore } from "../stickers/store";

const ID_PATTERN = /^icifsb(\d{6})$/;

export interface ScrapbookEntry {
  file: TFile;
  data: ScrapbookData;
}

/** Reads and writes scrapbook JSON files under icif/scrapbooks/. */
export class ScrapbookStore {
  /** The sticker catalogue shared by every scrapbook. */
  readonly stickers: StickerStore;

  constructor(private app: App) {
    this.stickers = new StickerStore(app);
  }

  isScrapbookPath(path: string): boolean {
    return path.startsWith(`${SCRAPBOOKS}/`);
  }

  /** All scrapbooks, newest first. Unreadable files are skipped (and logged). */
  async list(): Promise<ScrapbookEntry[]> {
    const folder = this.app.vault.getAbstractFileByPath(SCRAPBOOKS);
    if (!(folder instanceof TFolder)) return [];
    const entries: ScrapbookEntry[] = [];
    for (const child of folder.children) {
      if (!(child instanceof TFolder) || !ID_PATTERN.test(child.name)) continue;
      const file = this.app.vault.getAbstractFileByPath(`${child.path}/${child.name}.json`);
      if (!(file instanceof TFile)) continue;
      try {
        entries.push({ file, data: await this.read(file) });
      } catch (error) {
        console.error(`in case i forget: couldn't read scrapbook ${file.path}`, error);
      }
    }
    return entries.sort((a, b) => b.data.created.localeCompare(a.data.created));
  }

  async read(file: TFile): Promise<ScrapbookData> {
    const data = JSON.parse(await this.app.vault.read(file)) as ScrapbookData;
    if (!Array.isArray(data.pages) || data.pages.length === 0) data.pages = [blankPage()];
    if (!Array.isArray(data.memories)) data.memories = [];
    return data;
  }

  /**
   * Save the pages, title and memories. The `book` field is left as it is on
   * disk: it's only changed through setBook, so an open editor's autosave
   * can't undo a book being moved on the shelf meanwhile.
   */
  async save(file: TFile, data: ScrapbookData): Promise<void> {
    await this.app.vault.process(file, (text) => {
      let book: Book | undefined;
      try { book = (JSON.parse(text) as ScrapbookData).book; } catch { /* unreadable: keep none */ }
      const out: ScrapbookData = { ...data };
      if (book) out.book = book; else delete out.book;
      return JSON.stringify(out, null, 2);
    });
  }

  /** Bind, move or unbind (undefined) a book. */
  async setBook(file: TFile, book: Book | undefined): Promise<void> {
    await this.app.vault.process(file, (text) => {
      const data = JSON.parse(text) as ScrapbookData;
      if (book) data.book = book; else delete data.book;
      return JSON.stringify(data, null, 2);
    });
  }

  /**
   * Rename a scrapbook. A bound book's title is the scrapbook's name, so it
   * changes too.
   */
  async rename(file: TFile, title: string): Promise<void> {
    await this.app.vault.process(file, (text) => {
      const data = JSON.parse(text) as ScrapbookData;
      data.title = title;
      if (data.book) data.book = { ...data.book, title };
      return JSON.stringify(data, null, 2);
    });
  }

  /** New binding (title, font, colours) for a bound book; the scrapbook takes its title. */
  async rebind(file: TFile, book: Book): Promise<void> {
    await this.app.vault.process(file, (text) => {
      const data = JSON.parse(text) as ScrapbookData;
      data.title = book.title;
      data.book = book;
      return JSON.stringify(data, null, 2);
    });
  }

  /**
   * Delete a scrapbook: its folder goes to the trash (per the user's
   * "deleted files" setting). Memories and their photos are untouched.
   */
  async remove(file: TFile): Promise<void> {
    const folder = file.parent;
    const target = folder && folder.path !== SCRAPBOOKS && ID_PATTERN.test(folder.name) ? folder : file;
    await this.app.fileManager.trashFile(target);
  }

  async create(title: string, memories: string[]): Promise<TFile> {
    for (const path of [ROOT, SCRAPBOOKS]) {
      if (!this.app.vault.getAbstractFileByPath(path)) await this.app.vault.createFolder(path);
    }
    const id = this.nextId();
    const dir = `${SCRAPBOOKS}/${id}`;
    await this.app.vault.createFolder(dir);
    const data: ScrapbookData = {
      version: 1,
      title: title.trim(),
      created: new Date().toISOString(),
      memories,
      pages: [blankPage()],
    };
    return this.app.vault.create(`${dir}/${id}.json`, JSON.stringify(data, null, 2));
  }

  /** Highest existing ID + 1, so deleted IDs are never reused. */
  private nextId(): string {
    let max = 0;
    const folder = this.app.vault.getAbstractFileByPath(SCRAPBOOKS);
    if (folder instanceof TFolder) {
      for (const child of folder.children) {
        const match = child instanceof TFolder ? ID_PATTERN.exec(child.name) : null;
        if (match) max = Math.max(max, parseInt(match[1], 10));
      }
    }
    return `icifsb${String(max + 1).padStart(6, "0")}`;
  }
}
