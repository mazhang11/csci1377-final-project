import { DEFAULT_FONT } from "../fonts";
import { App, Notice, TFile } from "obsidian";
import { MemoryStore } from "../store";
import { PageMusic, muteButton } from "../music/player";
import { ScrapbookEntry, ScrapbookStore } from "../scrapbook/store";
import { renderThumbnail } from "../scrapbook/render";
import { append, iconButton, node } from "../ui/components";
import { backCover, bookCover } from "./book";
import { changeBinding, deleteScrapbook } from "../scrapbook/actions";

/**
 * Reading a bound book: it opens on the closed front cover; each turn flips
 * the page over its left edge to the next layout, in order, ending on the
 * back cover. Click the right/left half of the book or use ← → to turn.
 * A small icon bar: edit pages (opens the editor), edit binding (title, font,
 * colours), move on the bookshelf, delete, and mute.
 *
 * While a page is open, the whole songs of the memories whose photos are on
 * it play, shuffled; turning to a page with other memories changes them.
 */

export interface BookViewerContext {
  app: App;
  scrapbooks: ScrapbookStore;
  store: MemoryStore;
  onBack: () => void;
  edit: (file: TFile) => void;
  move: (file: TFile) => void;
}

const FLIP_MS = 750;

export class BookViewer {
  readonly el: HTMLElement;
  private titleEl: HTMLElement;
  private stage: HTMLElement;
  private book: HTMLElement;
  private base: HTMLElement;
  private counter: HTMLElement;
  private prevButton: HTMLElement;
  private nextButton: HTMLElement;
  private entry?: ScrapbookEntry;
  /** -1 = front cover, 0…n-1 = pages, n = back cover. */
  private index = -1;
  private flipping = false;
  private resize: ResizeObserver;
  private width = 0;
  private music: PageMusic;
  private songDownloaded = (): void => this.music.refresh();
  private active = false;
  private onKey = (e: KeyboardEvent): void => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === "ArrowRight") { e.preventDefault(); this.turn(1); }
    if (e.key === "ArrowLeft") { e.preventDefault(); this.turn(-1); }
  };

  constructor(private ctx: BookViewerContext) {
    this.el = node("section", "bk-viewer");
    const header = node("header", "bk-viewer__header");
    const back = iconButton("arrow-left", "Back to the bookshelf", () => ctx.onBack());
    this.titleEl = node("h1", "ml-display bk-viewer__title");
    const tools = node("div", "bk-viewer__tools");
    append(tools,
      iconButton("pencil", "Edit pages", () => this.entry && ctx.edit(this.entry.file)),
      iconButton("palette", "Edit binding (title, font, colours)", () => void this.editBinding()),
      iconButton("library", "Move on the bookshelf", () => this.entry && ctx.move(this.entry.file)),
      iconButton("trash-2", "Delete book", () => void this.deleteBook()),
      muteButton(ctx.store.songs, (muted) => { this.music.muted = muted; }));
    append(header, back, this.titleEl, tools);

    this.stage = node("div", "bk-reader");
    this.book = node("div", "bk-reader__book");
    this.base = node("div", "bk-reader__face");
    this.book.appendChild(this.base);
    this.prevButton = iconButton("chevron-left", "Previous page", () => this.turn(-1));
    this.prevButton.classList.add("bk-reader__turn", "bk-reader__turn--prev");
    this.nextButton = iconButton("chevron-right", "Next page", () => this.turn(1));
    this.nextButton.classList.add("bk-reader__turn", "bk-reader__turn--next");
    this.book.addEventListener("click", (e) => {
      const rect = this.book.getBoundingClientRect();
      this.turn(e.clientX < rect.left + rect.width / 3 ? -1 : 1);
    });
    append(this.stage, this.prevButton, this.book, this.nextButton);
    this.counter = node("p", "bk-reader__counter");
    append(this.el, header, this.stage, this.counter);

    this.resize = new ResizeObserver(() => {
      const width = this.book.clientWidth;
      if (width && Math.abs(width - this.width) > 1) { this.width = width; this.draw(); }
    });
    this.resize.observe(this.book);
    this.music = new PageMusic(ctx.app, ctx.store);
    ctx.store.songs.onDownloadEnd.add(this.songDownloaded);
  }

  setActive(active: boolean): void {
    this.active = active;
    if (active) document.addEventListener("keydown", this.onKey);
    else document.removeEventListener("keydown", this.onKey);
    this.setAudible(active);
  }

  /** Pause the music while the book is out of sight (another screen or tab). */
  setAudible(audible: boolean): void {
    if (audible && this.active) this.music.play();
    else this.music.pause();
  }

  destroy(): void {
    this.setActive(false);
    this.resize.disconnect();
    this.music.destroy();
    this.ctx.store.songs.onDownloadEnd.delete(this.songDownloaded);
  }

  async open(file: TFile): Promise<void> {
    try {
      this.entry = { file, data: await this.ctx.scrapbooks.read(file) };
    } catch {
      new Notice("Couldn't open this book.");
      return;
    }
    this.index = -1;
    this.titleEl.textContent = this.entry.data.book?.title ?? this.entry.data.title;
    this.width = this.book.clientWidth;
    this.draw();
  }

  /** The book open now, if any. */
  get file(): TFile | undefined {
    return this.entry?.file;
  }

  private async editBinding(): Promise<void> {
    const file = this.entry?.file;
    if (!file) return;
    if (!await changeBinding(this.ctx.app, this.ctx.scrapbooks, file)) return;
    // Redraw with the new cover and title, on the same page.
    const index = this.index;
    try { this.entry = { file, data: await this.ctx.scrapbooks.read(file) }; } catch { return; }
    this.index = Math.min(index, this.pageCount());
    this.titleEl.textContent = this.entry.data.book?.title ?? this.entry.data.title;
    this.draw();
  }

  private async deleteBook(): Promise<void> {
    const file = this.entry?.file;
    if (!file) return;
    if (await deleteScrapbook(this.ctx.app, this.ctx.scrapbooks, file)) {
      this.entry = undefined;
      this.music.showPage(undefined);
      this.ctx.onBack();
    }
  }

  private pageCount(): number {
    return this.entry?.data.pages.length ?? 0;
  }

  private face(index: number): HTMLElement {
    const data = this.entry!.data;
    const book = data.book ?? { title: data.title, font: DEFAULT_FONT, color: "#528C79", textColor: "#3F380C" };
    if (index < 0) return bookCover(book);
    if (index >= data.pages.length) return backCover(book);
    const page = node("div", "bk-page");
    page.appendChild(renderThumbnail(this.ctx.app, data.pages[index], Math.max(1, this.width)));
    page.appendChild(node("span", "bk-page__number", String(index + 1)));
    return page;
  }

  private draw(): void {
    if (!this.entry) return;
    this.base.replaceChildren(this.face(this.index));
    const n = this.pageCount();
    this.prevButton.classList.toggle("is-hidden", this.index <= -1);
    this.nextButton.classList.toggle("is-hidden", this.index >= n);
    this.book.classList.toggle("is-closed", this.index < 0 || this.index >= n);
    this.counter.textContent = this.index < 0 ? "click to open"
      : this.index >= n ? "the end"
      : `page ${this.index + 1} of ${n}`;
    this.music.showPage(this.entry.data.pages[this.index]);
  }

  /** Flip one page forward (1) or back (-1). */
  private turn(dir: 1 | -1): void {
    if (!this.entry || this.flipping) return;
    const next = this.index + dir;
    if (next < -1 || next > this.pageCount()) return;
    this.flipping = true;

    // The leaf that turns: going forward it's the current page lifting off
    // to the left; going back it's the previous page coming back over.
    const leaf = node("div", "bk-reader__leaf");
    const front = node("div", "bk-reader__leaf-front");
    const back = node("div", "bk-reader__leaf-back");
    front.appendChild(this.face(dir > 0 ? this.index : next));
    leaf.append(front, back);
    const shade = node("div", "bk-reader__shade");
    this.book.append(leaf, shade);
    if (dir > 0) { this.index = next; this.draw(); }

    const frames: Keyframe[] = dir > 0
      ? [{ transform: "perspective(2200px) rotateY(0deg)" }, { transform: "perspective(2200px) rotateY(-180deg)" }]
      : [{ transform: "perspective(2200px) rotateY(-180deg)" }, { transform: "perspective(2200px) rotateY(0deg)" }];
    const animation = leaf.animate(frames, { duration: FLIP_MS, easing: "cubic-bezier(.45,.05,.3,1)" });
    shade.animate([{ opacity: dir > 0 ? 0.35 : 0 }, { opacity: 0.15, offset: 0.5 }, { opacity: dir > 0 ? 0 : 0.35 }], { duration: FLIP_MS });
    animation.onfinish = (): void => {
      if (dir < 0) { this.index = next; this.draw(); }
      leaf.remove();
      shade.remove();
      this.flipping = false;
    };
  }
}
