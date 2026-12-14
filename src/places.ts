import { App, TFile, TFolder } from "obsidian";

/**
 * Where each place label is. Memories keep only the label
 * (icif_places: ["Kabob and Curry"]); this one shared file maps each label
 * to its address and coordinates, so a place is set once and fixing it
 * fixes every memory that mentions it.
 *
 * icif/places.json:
 * {
 *   "version": 1,
 *   "places": {
 *     "Kabob and Curry": { "lat": 41.8268, "lng": -71.4025, "address": "261 Thayer St, Providence, RI" }
 *   }
 * }
 *
 * Labels are matched case-insensitively ("home" and "Home" are one place).
 */

export const PLACES_PATH = "icif/places.json";

export interface Place {
  lat: number;
  lng: number;
  address?: string;
}

interface PlacesFile {
  version: 1;
  places: Record<string, Place>;
}

const keyOf = (label: string): string => label.trim().toLocaleLowerCase();

const isPlace = (value: unknown): value is Place => {
  const v = value as Place | null;
  return !!v && typeof v.lat === "number" && typeof v.lng === "number"
    && Number.isFinite(v.lat) && Number.isFinite(v.lng);
};

export class PlaceStore {
  /** key → stored label and place. */
  private places = new Map<string, { label: string; place: Place }>();
  private loading?: Promise<void>;
  private listeners = new Set<() => void>();

  constructor(private app: App) {}

  /** Resolves once the file has been read. Safe to call repeatedly. */
  ready(): Promise<void> {
    if (!this.loading) this.loading = this.read();
    return this.loading;
  }

  /** The file changed outside this class (sync, manual edit): read it again. */
  invalidate(): void {
    this.loading = undefined;
    void this.ready().then(() => this.emit());
  }

  /** Call after ready(). */
  get(label: string): Place | undefined {
    return this.places.get(keyOf(label))?.place;
  }

  labels(): string[] {
    return [...this.places.values()].map((entry) => entry.label);
  }

  all(): Array<{ label: string; place: Place }> {
    return [...this.places.values()];
  }

  async set(label: string, place: Place): Promise<void> {
    await this.ready();
    const clean: Place = { lat: round(place.lat), lng: round(place.lng) };
    if (place.address?.trim()) clean.address = place.address.trim();
    this.places.set(keyOf(label), { label: label.trim(), place: clean });
    await this.write();
    this.emit();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private async read(): Promise<void> {
    const next = new Map<string, { label: string; place: Place }>();
    const file = this.app.vault.getAbstractFileByPath(PLACES_PATH);
    if (file instanceof TFile) {
      try {
        const data = JSON.parse(await this.app.vault.read(file)) as Partial<PlacesFile>;
        for (const [label, place] of Object.entries(data.places ?? {})) {
          if (isPlace(place)) next.set(keyOf(label), { label, place });
        }
      } catch (error) {
        console.error(`in case i forget: couldn't read ${PLACES_PATH}`, error);
      }
    }
    this.places = next;
  }

  private async write(): Promise<void> {
    const places: Record<string, Place> = {};
    const sorted = [...this.places.values()].sort((a, b) => a.label.localeCompare(b.label));
    for (const { label, place } of sorted) places[label] = place;
    const text = `${JSON.stringify({ version: 1, places } satisfies PlacesFile, null, 2)}\n`;
    const file = this.app.vault.getAbstractFileByPath(PLACES_PATH);
    if (file instanceof TFile) {
      await this.app.vault.modify(file, text);
    } else {
      const root = PLACES_PATH.split("/")[0];
      if (!(this.app.vault.getAbstractFileByPath(root) instanceof TFolder)) await this.app.vault.createFolder(root);
      await this.app.vault.create(PLACES_PATH, text);
    }
  }
}

/** ~1 m precision is plenty, and keeps the file readable. */
const round = (n: number): number => Math.round(n * 1e5) / 1e5;
