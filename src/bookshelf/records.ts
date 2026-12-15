import { App, Notice, TFile } from "obsidian";
import closedArt from "../../assets/closedrecordplayer.png";
import openArt from "../../assets/openrecordplayer.png";
import { MemoryStore } from "../store";
import { muteButton } from "../music/player";
import { append, button, node } from "../ui/components";
import { RECORD_PLAYER } from "./layout";

/**
 * The record player on the bookshelf's bottom row. Hovering opens its lid;
 * clicking shows the records, one per memory with a downloaded song, each
 * labelled with the memory's title. Choosing one plays that whole song, and
 * the lid stays open until it ends (or is stopped, or the bookshelf is left).
 *
 * The records are a grid for now. Another way to browse them (a record box
 * to flip through) would only need to replace `openCrate`: everything it
 * uses is `RecordInfo` and `play`.
 */

export interface RecordInfo {
  memory: TFile;
  title: string;
  date: string;
  song: TFile;
}

export interface RecordPlayerContext {
  app: App;
  store: MemoryStore;
  /** Opens the bookshelf's overlay card (closing any other) and returns it. */
  openOverlay: (className: string) => HTMLElement;
  closeOverlay: () => void;
  /** True while a book is being placed: the player does nothing then. */
  busy: () => boolean;
}

export class RecordPlayer {
  /** Kept across renders of the bookshelf, so the lid stays open while playing. */
  readonly el: HTMLElement;
  private audio?: HTMLAudioElement;
  private playing?: RecordInfo;

  constructor(private ctx: RecordPlayerContext) {
    this.el = node("div", "bk-record-player");
    this.el.style.left = `${RECORD_PLAYER.x}%`;
    this.el.style.width = `${RECORD_PLAYER.w}%`;
    this.el.tabIndex = 0;
    this.el.setAttribute("role", "button");
    const closed = node("img", "bk-record-player__art bk-record-player__art--closed");
    closed.src = closedArt;
    closed.alt = "";
    const open = node("img", "bk-record-player__art bk-record-player__art--open");
    open.src = openArt;
    open.alt = "";
    append(this.el, closed, open, node("span", "ml-sr-only", "record player"));
    const activate = (): void => { if (!ctx.busy()) void this.openCrate(); };
    this.el.addEventListener("click", activate);
    this.el.addEventListener("keydown", (e) => { if (e.key === "Enter") activate(); });
  }

  /** Every memory with a downloaded song, newest first. */
  private async records(): Promise<RecordInfo[]> {
    const memories = await Promise.all(this.ctx.store.memoryFiles().map((f) => this.ctx.store.read(f)));
    return memories
      .filter((m) => m.song?.file)
      .map((m) => ({ memory: m.file, title: m.title, date: m.date, song: m.song!.file! }))
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  private async openCrate(): Promise<void> {
    const card = this.ctx.openOverlay("bk-records");
    card.appendChild(node("h2", "bk-overlay__title", "records"));

    if (this.playing) {
      const now = node("div", "bk-records__now");
      const stop = button("stop", "outline", () => { this.stop(); this.ctx.closeOverlay(); });
      append(now,
        node("span", "bk-records__now-label", "now playing"),
        node("span", "bk-records__now-title", this.playing.title),
        muteButton(this.ctx.store.songs, (muted) => { if (this.audio) this.audio.muted = muted; }),
        stop);
      card.appendChild(now);
    }

    const search = node("input", "ml-field__input");
    search.type = "search";
    search.placeholder = "search memories";
    search.setAttribute("autocomplete", "off");
    const grid = node("div", "bk-records__grid");
    grid.appendChild(node("p", "ml-status", "finding your records…"));
    append(card, search, grid);
    window.setTimeout(() => search.focus(), 30);

    const all = await this.records();
    // The overlay may have been closed (or replaced) while reading.
    if (!card.isConnected) return;

    const draw = (): void => {
      const words = search.value.toLocaleLowerCase().split(/\s+/).filter(Boolean);
      const shown = all.filter((r) => words.every((w) => r.title.toLocaleLowerCase().includes(w)));
      grid.replaceChildren();
      if (!shown.length) {
        grid.appendChild(node("p", "ml-status", all.length
          ? "no memories match."
          : "no records yet. Give a memory a song and it will show up here."));
        return;
      }
      for (const record of shown) grid.appendChild(this.recordEl(record));
    };
    search.addEventListener("input", draw);
    draw();
  }

  private recordEl(record: RecordInfo): HTMLElement {
    const item = node("div", "bk-records__item");
    item.tabIndex = 0;
    item.setAttribute("role", "button");
    item.setAttribute("aria-label", `Play the song for “${record.title}”`);
    item.title = record.title;
    if (this.playing?.memory.path === record.memory.path) item.classList.add("is-playing");
    item.appendChild(recordDisc(record.title));
    const choose = (): void => {
      this.play(record);
      this.ctx.closeOverlay();
    };
    item.addEventListener("click", choose);
    item.addEventListener("keydown", (e) => { if (e.key === "Enter") choose(); });
    return item;
  }

  /** Play a record's whole song from the top; the lid stays open until it ends. */
  play(record: RecordInfo): void {
    this.stop();
    const audio = new Audio(this.ctx.app.vault.getResourcePath(record.song));
    audio.muted = this.ctx.store.songs.muted;
    audio.addEventListener("ended", () => { if (this.audio === audio) this.stop(); });
    audio.addEventListener("error", () => {
      if (this.audio !== audio) return;
      this.stop();
      new Notice(`Couldn't play the song for “${record.title}”.`);
    });
    this.audio = audio;
    this.playing = record;
    this.el.classList.add("is-playing");
    void audio.play().catch((error: unknown) => {
      // Stopped before it started: nothing to say.
      if (this.audio !== audio || (error instanceof DOMException && error.name === "AbortError")) return;
      console.error("in case i forget: couldn't play record", error);
      this.stop();
    });
  }

  stop(): void {
    const audio = this.audio;
    this.audio = undefined;
    this.playing = undefined;
    this.el.classList.remove("is-playing");
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
  }
}

/**
 * A black record with a hole in the middle and the title written around it,
 * following the grooves. Long titles get smaller type so they fit one turn.
 */
export function recordDisc(title: string): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const el = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  };
  const svg = el("svg", { viewBox: "0 0 100 100", class: "bk-record" });
  svg.setAttribute("aria-hidden", "true");
  // The disc, with a real hole (even-odd fill) so the card shows through.
  svg.appendChild(el("path", {
    class: "bk-record__vinyl",
    "fill-rule": "evenodd",
    d: "M50 2a48 48 0 1 0 0.001 0Z M50 44a6 6 0 1 0 0.001 0Z",
  }));
  for (const r of [44, 39, 25, 20]) svg.appendChild(el("circle", { class: "bk-record__groove", cx: 50, cy: 50, r }));
  svg.appendChild(el("circle", { class: "bk-record__shine", cx: 50, cy: 50, r: 34 }));

  // Text runs clockwise along a circle from the bottom, so its middle (where
  // it's centred) is at the top and reads upright.
  const R = 31;
  const id = `bk-record-path-${Math.random().toString(36).slice(2, 10)}`;
  const defs = el("defs", {});
  defs.appendChild(el("path", { id, d: `M50 ${50 + R}a${R} ${R} 0 1 1 0.001 0` }));
  svg.appendChild(defs);
  const text = title.trim() || "untitled";
  const circumference = 2 * Math.PI * R;
  // EB Garamond is roughly half an em per character.
  const size = Math.max(4, Math.min(9, (circumference * 0.92) / (text.length * 0.5)));
  const label = el("text", { class: "bk-record__label", "font-size": size.toFixed(2) });
  const path = el("textPath", { href: `#${id}`, startOffset: "50%", "text-anchor": "middle" });
  path.textContent = text;
  label.appendChild(path);
  svg.appendChild(label);
  return svg;
}
