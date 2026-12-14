import { App, TFile, addIcon, setIcon } from "obsidian";
import { node } from "../ui/components";
import { SNIPPET_SECONDS, SongService } from "./songs";
import { DB, MemoryStore } from "../store";
import type { Page } from "../scrapbook/model";

/** Plays one song's 30-second snippet from `start`, looping. */
export class SnippetPlayer {
  readonly audio: HTMLAudioElement;
  private wanted = false;

  constructor(app: App, songs: SongService, file: TFile, private start: number) {
    this.audio = new Audio(app.vault.getResourcePath(file));
    this.audio.preload = "auto";
    this.audio.muted = songs.muted;
    this.audio.addEventListener("loadedmetadata", () => {
      // A start past the end (shorter song than when it was chosen): from the top.
      if (this.start >= this.audio.duration) this.start = 0;
      this.audio.currentTime = this.start;
    });
    this.audio.addEventListener("timeupdate", () => {
      if (this.audio.currentTime >= this.start + SNIPPET_SECONDS) this.audio.currentTime = this.start;
    });
    this.audio.addEventListener("ended", () => {
      this.audio.currentTime = this.start;
      if (this.wanted) void this.audio.play().catch(() => {});
    });
  }

  setStart(start: number): void {
    this.start = start;
    this.audio.currentTime = start;
  }

  play(): void {
    this.wanted = true;
    // Autoplay can be refused; the page still works without sound.
    void this.audio.play().catch(() => {});
  }

  pause(): void {
    this.wanted = false;
    this.audio.pause();
  }

  destroy(): void {
    this.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
  }
}

/**
 * Plays whole songs one after another, shuffled, looping the list.
 * `setSongs` with the same songs (in any order) keeps the current one going.
 */
export class Playlist {
  private audio = new Audio();
  private queue: TFile[] = [];
  private songs: TFile[] = [];
  private at = 0;
  private wanted = false;

  constructor(private app: App, private service: SongService) {
    this.audio.addEventListener("ended", () => this.next());
    this.audio.addEventListener("error", () => { if (this.audio.getAttribute("src")) this.next(); });
  }

  set muted(value: boolean) { this.audio.muted = value; }

  setSongs(files: TFile[]): void {
    const key = (list: TFile[]): string => list.map((f) => f.path).sort().join("\n");
    if (key(files) === key(this.songs) && this.queue.length) {
      if (this.wanted) this.resume();
      return;
    }
    this.songs = files;
    this.queue = shuffle(files);
    this.at = 0;
    this.load();
  }

  play(): void {
    this.wanted = true;
    this.resume();
  }

  pause(): void {
    this.wanted = false;
    this.audio.pause();
  }

  destroy(): void {
    this.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
  }

  private resume(): void {
    if (!this.queue.length) return;
    this.audio.muted = this.service.muted;
    void this.audio.play().catch(() => {});
  }

  private next(): void {
    if (!this.queue.length) return;
    this.at++;
    if (this.at >= this.queue.length) {
      this.queue = shuffle(this.songs);
      this.at = 0;
    }
    this.load();
  }

  private load(): void {
    const file = this.queue[this.at];
    if (!file) {
      this.audio.pause();
      this.audio.removeAttribute("src");
      this.audio.load();
      return;
    }
    this.audio.src = this.app.vault.getResourcePath(file);
    if (this.wanted) this.resume();
  }
}

/**
 * Music for a scrapbook page (book viewer and editor): the whole songs of
 * the memories whose photos are on the page, shuffled. Only photos count:
 * a memory listed in the scrapbook but not pictured on the page isn't played.
 */
export class PageMusic {
  private playlist: Playlist;
  /** Bumped on every page change, so a slow read of songs can't land late. */
  private version = 0;
  private notesKey: string | null = null;

  constructor(private app: App, private store: MemoryStore) {
    this.playlist = new Playlist(app, store.songs);
  }

  set muted(value: boolean) { this.playlist.muted = value; }

  /** The page now shown (undefined = a cover, or nothing: silence). Cheap when nothing changed. */
  showPage(page: Page | undefined): void {
    const notes = memoryNotesOn(page);
    const key = notes.join("\n");
    // Same memories pictured: keep the current song going.
    if (key === this.notesKey) return;
    this.notesKey = key;
    void this.load(notes);
  }

  /** A memory's song may have finished downloading: look again. */
  refresh(): void {
    if (this.notesKey === null) return;
    void this.load(this.notesKey ? this.notesKey.split("\n") : []);
  }

  play(): void { this.playlist.play(); }
  pause(): void { this.playlist.pause(); }
  destroy(): void { this.playlist.destroy(); }

  private async load(notes: string[]): Promise<void> {
    const mine = ++this.version;
    const songs: TFile[] = [];
    for (const path of notes) {
      const note = this.app.vault.getAbstractFileByPath(path);
      if (!(note instanceof TFile)) continue;
      const song = (await this.store.read(note)).song?.file;
      if (song) songs.push(song);
    }
    if (mine === this.version) this.playlist.setSongs(songs);
  }
}

/** Vault paths of the memory notes whose photos are on a page, sorted. */
function memoryNotesOn(page: Page | undefined): string[] {
  const notes = new Set<string>();
  const folder = new RegExp(`^${DB}/(icif\\d{6})/`);
  for (const element of page?.elements ?? []) {
    if (element.type !== "photo") continue;
    const match = folder.exec(element.src);
    if (match) notes.add(`${DB}/${match[1]}/${match[1]}.md`);
  }
  return [...notes].sort();
}

function shuffle<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * "Choose the part that plays": a track with two bars marking off a shaded
 * section. Registered once, as the icon "icif-snippet" (100×100 viewBox).
 */
export function registerSnippetIcon(): void {
  addIcon("icif-snippet", `
    <rect x="34" y="30" width="32" height="40" rx="3" fill="currentColor" opacity="0.25"/>
    <line x1="8" y1="50" x2="92" y2="50" stroke="currentColor" stroke-width="8" stroke-linecap="round"/>
    <line x1="34" y1="22" x2="34" y2="78" stroke="currentColor" stroke-width="8" stroke-linecap="round"/>
    <line x1="66" y1="22" x2="66" y2="78" stroke="currentColor" stroke-width="8" stroke-linecap="round"/>`);
}

/** Speaker button that toggles (and remembers) mute; `apply` sets it on the audio. */
export function muteButton(songs: SongService, apply: (muted: boolean) => void): HTMLButtonElement {
  const element = node("button", "ml-icon-button ml-mute-button");
  element.type = "button";
  const draw = (): void => {
    element.replaceChildren();
    setIcon(element, songs.muted ? "volume-x" : "volume-2");
    element.appendChild(node("span", "ml-sr-only", songs.muted ? "Unmute song" : "Mute song"));
    element.classList.toggle("is-muted", songs.muted);
  };
  element.addEventListener("click", () => {
    songs.muted = !songs.muted;
    apply(songs.muted);
    draw();
  });
  draw();
  return element;
}
