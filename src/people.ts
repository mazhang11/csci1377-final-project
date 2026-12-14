import { App, TFile, TFolder } from "obsidian";

/**
 * Profiles for the people named in memories. Memories keep only the name
 * (icif_people: ["Jacob"]); this file holds each person's details once:
 *
 * icif/people.json
 * {
 *   "version": 1,
 *   "people": {
 *     "Jacob": { "birthday": "2004-03-02", "note": "met in CS17", "photo": "icif/people/jacob-lx3k2.jpg" }
 *   }
 * }
 *
 * Profile photos are cropped to a square (by the user) and saved in
 * icif/people/, next to the original upload so the crop can be redone.
 * Names are matched case-insensitively.
 */

export const PEOPLE_PATH = "icif/people.json";
export const PEOPLE_DIR = "icif/people";

export interface Profile {
  birthday?: string; // YYYY-MM-DD
  note?: string;
  /** Vault path of the square profile photo. */
  photo?: string;
  /** The full photo it was cropped from, kept so the crop can be redone. */
  original?: string;
}

const keyOf = (name: string): string => name.trim().toLocaleLowerCase();

export class PeopleStore {
  private people = new Map<string, { name: string; profile: Profile }>();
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

  /** Call after ready(). */
  get(name: string): Profile {
    return this.people.get(keyOf(name))?.profile ?? {};
  }

  /** The profile photo, if there is one and it still exists. Call after ready(). */
  photoFile(name: string): TFile | null {
    const path = this.get(name).photo;
    const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
    return file instanceof TFile ? file : null;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The original photo (or, for older profiles, the square one), for re-cropping. Call after ready(). */
  sourceFile(name: string): TFile | null {
    const profile = this.get(name);
    for (const path of [profile.original, profile.photo]) {
      const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
      if (file instanceof TFile) return file;
    }
    return null;
  }

  /**
   * Save details. `photo.square` (the cropped JPEG) replaces the profile
   * picture; `photo.original` (a newly chosen file) replaces the kept original.
   */
  async save(
    name: string,
    details: { birthday?: string; note?: string },
    photo?: { square: Blob; original?: Blob },
  ): Promise<void> {
    await this.ready();
    const previous = this.get(name);
    const profile: Profile = {};
    if (details.birthday) profile.birthday = details.birthday;
    if (details.note?.trim()) profile.note = details.note.trim();
    profile.photo = previous.photo;
    profile.original = previous.original;
    const replaced: Array<string | undefined> = [];
    if (photo) {
      const stamp = Date.now().toString(36);
      profile.photo = await this.writeFile(name, stamp, "jpg", photo.square);
      replaced.push(previous.photo);
      if (photo.original) {
        const ext = /^image\/(png|gif|webp|avif|bmp)/i.exec(photo.original.type)?.[1]?.toLowerCase() ?? "jpg";
        profile.original = await this.writeFile(name, `${stamp}-original`, ext, photo.original);
        replaced.push(previous.original);
      }
    }
    for (const key of ["photo", "original"] as const) if (!profile[key]) delete profile[key];
    const existing = this.people.get(keyOf(name));
    this.people.set(keyOf(name), { name: existing?.name ?? name.trim(), profile });
    await this.write();
    // Old files go to the trash only after the new ones are saved.
    for (const path of replaced) {
      const old = path && path !== profile.original ? this.app.vault.getAbstractFileByPath(path) : null;
      if (old instanceof TFile) await this.app.fileManager.trashFile(old);
    }
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  /** A new name each time, so an old image is never shown from cache. */
  private async writeFile(name: string, suffix: string, ext: string, data: Blob): Promise<string> {
    await this.ensureFolder(PEOPLE_DIR);
    const slug = keyOf(name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "person";
    const path = `${PEOPLE_DIR}/${slug}-${suffix}.${ext}`;
    await this.app.vault.createBinary(path, await data.arrayBuffer());
    return path;
  }

  private async read(): Promise<void> {
    const next = new Map<string, { name: string; profile: Profile }>();
    const file = this.app.vault.getAbstractFileByPath(PEOPLE_PATH);
    if (file instanceof TFile) {
      try {
        const data = JSON.parse(await this.app.vault.read(file)) as { people?: Record<string, Profile> };
        for (const [name, profile] of Object.entries(data.people ?? {})) {
          if (profile && typeof profile === "object") next.set(keyOf(name), { name, profile });
        }
      } catch (error) {
        console.error(`in case i forget: couldn't read ${PEOPLE_PATH}`, error);
      }
    }
    this.people = next;
  }

  private async write(): Promise<void> {
    const people: Record<string, Profile> = {};
    for (const { name, profile } of [...this.people.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      people[name] = profile;
    }
    const text = `${JSON.stringify({ version: 1, people }, null, 2)}\n`;
    const file = this.app.vault.getAbstractFileByPath(PEOPLE_PATH);
    if (file instanceof TFile) await this.app.vault.modify(file, text);
    else {
      await this.ensureFolder(PEOPLE_PATH.split("/")[0]);
      await this.app.vault.create(PEOPLE_PATH, text);
    }
  }

  private async ensureFolder(path: string): Promise<void> {
    if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFolder)) await this.app.vault.createFolder(path);
  }
}
