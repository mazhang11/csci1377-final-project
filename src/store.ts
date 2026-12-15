import { App, TFile, TFolder } from "obsidian";
import { PlaceStore } from "./places";
import { PeopleStore } from "./people";
import { SongPick, SongService } from "./music/songs";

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
  song: "icif_song",
  songUrl: "icif_song_url",
  songFile: "icif_song_file",
  songStart: "icif_song_start",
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
  /** A YouTube song; its MP3 is downloaded in the background after saving. */
  song?: SongPick | null;
}

/** A memory's song, as saved in its frontmatter. */
export interface MemorySong extends SongPick {
  /** The downloaded MP3, once it's there. */
  file?: TFile;
  /** Where its 30-second snippet starts, in seconds. */
  start: number;
}

/** A memory as read back from the vault. */
export interface Memory {
  file: TFile;
  title: string;
  date: string;
  people: string[];
  places: string[];
  tags: string[];
  feelings: string[];
  photos: TFile[];
  /** Markdown under the "# Notes" heading, newlines intact. */
  notes: string;
  song?: MemorySong;
}

/** Changes to an existing memory: new photos to add, and which existing photos to keep. */
export interface MemoryUpdate extends Omit<MemoryInput, "photos"> {
  newPhotos: File[];
  keptPhotos: TFile[];
}

const FRONTMATTER = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/** The note body without its frontmatter and the leading "# Notes" heading. */
export function notesBody(markdown: string): string {
  return markdown
    .replace(FRONTMATTER, "")
    .replace(/^\s*#{1,6}\s+Notes[ \t]*(?:\r?\n|$)/i, "")
    .trim();
}

const asList = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value == null ? [] : [value])
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter(Boolean);

const linkTarget = (link: string): string =>
  link.replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim();

export class MemoryStore {
  /** Where each place label is (icif/places.json). */
  readonly places: PlaceStore;
  /** Each person's profile (icif/people.json). */
  readonly people: PeopleStore;
  /** Finding and downloading memories' songs. */
  readonly songs: SongService;

  constructor(private app: App) {
    this.places = new PlaceStore(app);
    this.people = new PeopleStore(app);
    this.songs = new SongService(app);
  }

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
    mtm.setType(PROP.song, "text");
    mtm.setType(PROP.songUrl, "text");
    mtm.setType(PROP.songFile, "text");
    mtm.setType(PROP.songStart, "number");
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

    const photoNames = await this.addPhotos(dir, id, input.photos, 1);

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
      if (input.song) {
        fm[PROP.song] = input.song.title;
        fm[PROP.songUrl] = input.song.url;
        fm[PROP.songStart] = 0;
      }
    });

    if (input.song) void this.songs.download(note, input.song.url);
    return note;
  }

  async read(file: TFile): Promise<Memory> {
    const fm = (this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
    const photos: TFile[] = [];
    for (const link of asList(fm[PROP.photos])) {
      const target = this.app.metadataCache.getFirstLinkpathDest(linkTarget(link), file.path);
      if (target) photos.push(target);
    }
    let song: MemorySong | undefined;
    const songUrl = fm[PROP.songUrl];
    if (typeof songUrl === "string" && songUrl.trim()) {
      const fileLink = fm[PROP.songFile];
      const songFile = typeof fileLink === "string" && fileLink.trim()
        ? this.app.metadataCache.getFirstLinkpathDest(linkTarget(fileLink), file.path)
        : null;
      const start = Number(fm[PROP.songStart]);
      song = {
        title: typeof fm[PROP.song] === "string" && fm[PROP.song] ? (fm[PROP.song] as string) : songUrl,
        url: songUrl.trim(),
        file: songFile ?? undefined,
        start: Number.isFinite(start) && start > 0 ? start : 0,
      };
    }
    return {
      file,
      title: typeof fm[PROP.title] === "string" ? (fm[PROP.title] as string) : file.basename,
      date: typeof fm[PROP.date] === "string" ? (fm[PROP.date] as string) : "",
      people: asList(fm[PROP.people]),
      places: asList(fm[PROP.places]),
      tags: asList(fm[PROP.tags]),
      feelings: asList(fm[PROP.feelings]),
      photos,
      notes: notesBody(await this.app.vault.cachedRead(file)),
      song,
    };
  }

  /**
   * Rewrite a memory: fields, notes and photos. Photos not in keptPhotos are
   * moved to the trash (per the user's "deleted files" setting); new photos
   * continue the folder's numbering so existing names never change.
   */
  async update(file: TFile, input: MemoryUpdate): Promise<void> {
    const current = await this.read(file);
    const dir = file.parent?.path ?? DB;
    const id = file.basename;

    let highest = 0;
    const indexPattern = new RegExp(`^${id}-(\\d+)\\.`);
    for (const child of file.parent?.children ?? []) {
      const match = indexPattern.exec(child.name);
      if (match) highest = Math.max(highest, parseInt(match[1], 10));
    }
    const added = await this.addPhotos(dir, id, input.newPhotos, highest + 1);

    await this.app.vault.process(file, (data) => {
      const frontmatter = FRONTMATTER.exec(data)?.[0] ?? "";
      return `${frontmatter}# Notes\n\n${input.notes.trim()}\n`;
    });
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm[PROP.title] = input.title.trim();
      fm[PROP.date] = input.date;
      fm[PROP.people] = input.people;
      fm[PROP.places] = input.places;
      fm[PROP.tags] = input.tags;
      fm[PROP.feelings] = input.feelings;
      fm[PROP.photos] = [...input.keptPhotos.map((p) => p.name), ...added].map((n) => `[[${n}]]`);
    });

    for (const photo of current.photos) {
      if (!input.keptPhotos.includes(photo)) await this.app.fileManager.trashFile(photo);
    }

    // Song: unchanged (undefined or same URL), removed (null) or replaced.
    if (input.song === undefined || input.song?.url === current.song?.url) return;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      for (const prop of [PROP.song, PROP.songUrl, PROP.songFile, PROP.songStart]) delete fm[prop];
      if (input.song) {
        fm[PROP.song] = input.song.title;
        fm[PROP.songUrl] = input.song.url;
        fm[PROP.songStart] = 0;
      }
    });
    if (current.song?.file) await this.app.fileManager.trashFile(current.song.file);
    if (input.song) void this.songs.download(file, input.song.url);
  }

  /** Save where a memory's 30-second snippet starts. */
  /**
   * Delete a memory: its folder (note, photos, song) goes to the trash, per
   * the user's "deleted files" setting. Scrapbook pages that used its photos
   * then show "photo not found" in their place.
   */
  async remove(file: TFile): Promise<void> {
    const folder = file.parent;
    // Normally each memory has its own folder, icif/db/<id>/; only trash it whole then.
    if (folder && folder.path === `${DB}/${file.basename}`) {
      await this.app.fileManager.trashFile(folder);
      return;
    }
    const memory = await this.read(file);
    for (const photo of memory.photos) await this.app.fileManager.trashFile(photo);
    if (memory.song?.file) await this.app.fileManager.trashFile(memory.song.file);
    await this.app.fileManager.trashFile(file);
  }

  async setSongStart(file: TFile, start: number): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm[PROP.songStart] = Math.max(0, Math.round(start));
    });
  }

  /** Try downloading a memory's song again (after a failure, or if its MP3 went missing). */
  retrySongDownload(memory: Memory): void {
    if (memory.song) void this.songs.download(memory.file, memory.song.url);
  }

  /**
   * Copy picked files into a memory folder as <id>-<n>.<ext>, starting at n = start.
   * The ID prefix keeps names unique vault-wide, so [[wikilinks]] to them
   * always resolve to the right file.
   */
  private async addPhotos(dir: string, id: string, files: File[], start: number): Promise<string[]> {
    const names: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const dot = file.name.lastIndexOf(".");
      const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "jpg";
      const name = `${id}-${start + i}.${ext}`;
      await this.app.vault.createBinary(`${dir}/${name}`, await file.arrayBuffer());
      names.push(name);
    }
    return names;
  }

  private async ensureFolder(path: string): Promise<void> {
    if (!this.app.vault.getAbstractFileByPath(path)) {
      await this.app.vault.createFolder(path);
    }
  }
}
