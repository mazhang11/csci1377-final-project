import { App, TFile, TFolder } from "obsidian";

export const ROOT = "icif";
export const DB = `${ROOT}/db`;
export const SCRAPBOOKS = `${ROOT}/scrapbooks`;

const ID_PATTERN = /^icif(\d{6})$/;

/** Frontmatter property names. Prefixed so they never clash with properties used elsewhere in the vault. */
export const PROP = {
  title: "icif_title",
  date: "icif_date",
  people: "icif_people",
  places: "icif_places",
  tags: "icif_tags",
  feelings: "icif_feelings",
  photos: "icif_photos",
} as const;

export interface MemoryInput {
  title: string;
  date: string; // YYYY-MM-DD
  people: string[];
  places: string[];
  tags: string[];
  feelings: string[];
  photos: File[];
  notes: string;
}

export class MemoryStore {
  constructor(private app: App) {}

  /**
   * Pin Obsidian's property types so icif_date gets a date picker and the
   * lists get chip editors. Uses an internal API that isn't in the public
   * typings; if it ever disappears this is a no-op and Obsidian falls back
   * to inferring types.
   */
  registerPropertyTypes(): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mtm = (this.app as any).metadataTypeManager;
    if (typeof mtm?.setType !== "function") return;
    mtm.setType(PROP.title, "text");
    mtm.setType(PROP.date, "date");
    mtm.setType(PROP.people, "multitext");
    mtm.setType(PROP.places, "multitext");
    mtm.setType(PROP.tags, "multitext");
    mtm.setType(PROP.feelings, "multitext");
    mtm.setType(PROP.photos, "multitext");
  }

  /** Next ID = highest existing ID + 1, so deleted IDs are never reused. */
  nextId(): string {
    let max = 0;
    const db = this.app.vault.getAbstractFileByPath(DB);
    if (db instanceof TFolder) {
      for (const child of db.children) {
        if (!(child instanceof TFolder)) continue;
        const match = ID_PATTERN.exec(child.name);
        if (match) max = Math.max(max, parseInt(match[1], 10));
      }
    }
    return `icif${String(max + 1).padStart(6, "0")}`;
  }

  memoryFiles(): TFile[] {
    return this.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(`${DB}/`));
  }

  /** Every distinct value already used for a list property, across all memories. */
  knownValues(prop: string): string[] {
    const values = new Set<string>();
    for (const file of this.memoryFiles()) {
      const raw = this.app.metadataCache.getFileCache(file)?.frontmatter?.[prop];
      const list = Array.isArray(raw) ? raw : [raw];
      for (const v of list) if (typeof v === "string" && v.trim()) values.add(v.trim());
    }
    return [...values].sort((a, b) => a.localeCompare(b));
  }

  async create(input: MemoryInput): Promise<TFile> {
    await this.ensureFolder(ROOT);
    await this.ensureFolder(DB);
    await this.ensureFolder(SCRAPBOOKS);

    const id = this.nextId();
    const dir = `${DB}/${id}`;
    await this.app.vault.createFolder(dir);

    // Photos are renamed <id>-<n>.<ext>; the ID prefix keeps names unique
    // vault-wide, so [[wikilinks]] to them always resolve to the right file.
    const photoNames: string[] = [];
    for (let i = 0; i < input.photos.length; i++) {
      const file = input.photos[i];
      const dot = file.name.lastIndexOf(".");
      const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "jpg";
      const name = `${id}-${i + 1}.${ext}`;
      await this.app.vault.createBinary(`${dir}/${name}`, await file.arrayBuffer());
      photoNames.push(name);
    }

    const body = `# Notes\n\n${input.notes.trim()}\n`;
    const note = await this.app.vault.create(`${dir}/${id}.md`, body);

    // Let Obsidian write the YAML so quoting/escaping is always correct.
    await this.app.fileManager.processFrontMatter(note, (fm) => {
      fm[PROP.title] = input.title.trim();
      fm[PROP.date] = input.date;
      fm[PROP.people] = input.people;
      fm[PROP.places] = input.places;
      fm[PROP.tags] = input.tags;
      fm[PROP.feelings] = input.feelings;
      fm[PROP.photos] = photoNames.map((n) => `[[${n}]]`);
    });

    return note;
  }

  private async ensureFolder(path: string): Promise<void> {
    if (!this.app.vault.getAbstractFileByPath(path)) {
      await this.app.vault.createFolder(path);
    }
  }
}
