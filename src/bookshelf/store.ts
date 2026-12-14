import { App, TFile, TFolder } from "obsidian";
import { BOOK_COLORS } from "./layout";

/**
 * Per-bookshelf settings (the books themselves record their own spot):
 *
 * icif/bookshelf.json
 * { "version": 1, "shelves": [ { "frameColor": "#B78E25", "framePhoto": "icif/db/icif000001/icif000001-1.jpeg" } ] }
 *
 * shelves[i] belongs to bookshelf i; missing entries use the defaults.
 */

export const BOOKSHELF_PATH = "icif/bookshelf.json";

export interface ShelfSettings {
  frameColor: string;
  framePhoto?: string;
}

const DEFAULT: ShelfSettings = { frameColor: BOOK_COLORS[1] };

export class BookshelfStore {
  private shelves: ShelfSettings[] = [];
  private loading?: Promise<void>;

  constructor(private app: App) {}

  ready(): Promise<void> {
    if (!this.loading) this.loading = this.read();
    return this.loading;
  }

  invalidate(): void {
    this.loading = undefined;
  }

  get(shelf: number): ShelfSettings {
    return { ...DEFAULT, ...(this.shelves[shelf] ?? {}) };
  }

  async set(shelf: number, settings: Partial<ShelfSettings>): Promise<void> {
    await this.ready();
    while (this.shelves.length <= shelf) this.shelves.push({ ...DEFAULT });
    this.shelves[shelf] = { ...this.get(shelf), ...settings };
    const text = `${JSON.stringify({ version: 1, shelves: this.shelves }, null, 2)}\n`;
    const file = this.app.vault.getAbstractFileByPath(BOOKSHELF_PATH);
    if (file instanceof TFile) await this.app.vault.modify(file, text);
    else {
      const root = BOOKSHELF_PATH.split("/")[0];
      if (!(this.app.vault.getAbstractFileByPath(root) instanceof TFolder)) await this.app.vault.createFolder(root);
      await this.app.vault.create(BOOKSHELF_PATH, text);
    }
  }

  private async read(): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(BOOKSHELF_PATH);
    this.shelves = [];
    if (!(file instanceof TFile)) return;
    try {
      const data = JSON.parse(await this.app.vault.read(file)) as { shelves?: ShelfSettings[] };
      if (Array.isArray(data.shelves)) this.shelves = data.shelves.map((s) => ({ ...DEFAULT, ...s }));
    } catch (error) {
      console.error(`in case i forget: couldn't read ${BOOKSHELF_PATH}`, error);
    }
  }
}
