import { App, Notice, TFile } from "obsidian";
import { MemoryStore, PROP } from "../store";
import { ScrapbookEntry, ScrapbookStore } from "../scrapbook/store";
import { thumbnailUrl } from "../scrapbook/thumbs";
import { append, iconButton, node } from "../ui/components";
import { BookshelfStore } from "./store";
import { BOOK_COLORS, FRAME, SLOTS, Slot } from "./layout";
import { bookSpine, pileIcon } from "./book";
import { applyShelf, frameArt, frameKey, frameOpening, withArt } from "./art";
import { RecordPlayer } from "./records";

/**
 * The bookshelf: two shelves of bound scrapbooks (each on a brown shelf) and a
 * picture frame, with a record player at the left of the bottom shelf
 * (see records.ts). When every spot on the last bookshelf is taken a new,
 * empty one follows; small arrows at the sides move between them.
 *
 * Placing a book (after binding, from the pile, or "move"): every empty spot
 * shows its outline, glowing on hover; click one to put the book there.
 */

export interface BookshelfContext {
  app: App;
  store: MemoryStore;
  scrapbooks: ScrapbookStore;
  shelves: BookshelfStore;
  openBook: (file: TFile) => void;
  onBack: () => void;
}

type BoundEntry = ScrapbookEntry & { data: { book: NonNullable<ScrapbookEntry["data"]["book"]> } };

const isBound = (entry: ScrapbookEntry): entry is BoundEntry => !!entry.data.book;

export class BookshelfScreen {
  readonly el: HTMLElement;
  private room: HTMLElement;
  private banner: HTMLElement;
  private pileButton: HTMLElement;
  private pileCount: HTMLElement;
  private books: BoundEntry[] = [];
  private shelfIndex = 0;
  private placing?: BoundEntry;
  private version = 0;
  private overlay?: HTMLElement;
  private recordPlayer: RecordPlayer;
  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.overlay) { e.stopPropagation(); this.closeOverlay(); }
    else if (e.key === "Escape" && this.placing) { e.stopPropagation(); this.stopPlacing(); }
  };

  constructor(private ctx: BookshelfContext) {
    this.el = node("section", "bk-screen");
    const header = node("header", "ml-search-heading bk-header");
    const back = iconButton("arrow-left", "Back to find a memory", () => ctx.onBack());
    this.pileButton = node("div", "bk-pile-button");
    this.pileButton.tabIndex = 0;
    this.pileButton.setAttribute("role", "button");
    this.pileCount = node("span", "bk-pile-button__count");
    append(this.pileButton, pileIcon(), this.pileCount, node("span", "ml-sr-only", "unsorted pile"));
    // While a book is being placed, the pile is a drop target: send it there.
    const pileAction = (): void => { if (this.placing) void this.putInPile(); else this.openPile(); };
    this.pileButton.addEventListener("click", pileAction);
    this.pileButton.addEventListener("keydown", (e) => { if (e.key === "Enter") pileAction(); });
    append(header, back, node("h1", "ml-display", "bookshelf"), this.pileButton);

    this.banner = node("div", "bk-banner");
    this.banner.hidden = true;
    this.room = node("div", "bk-room");
    append(this.el, header, this.banner, this.room);

    this.recordPlayer = new RecordPlayer({
      app: ctx.app,
      store: ctx.store,
      openOverlay: (className) => this.openOverlay(className),
      closeOverlay: () => this.closeOverlay(),
      busy: () => !!this.placing,
    });
  }

  setActive(active: boolean): void {
    if (active) document.addEventListener("keydown", this.onKey, true);
    else {
      document.removeEventListener("keydown", this.onKey, true);
      this.closeOverlay();
      // Leaving the bookshelf stops the record.
      this.recordPlayer.stop();
    }
  }

  destroy(): void {
    this.setActive(false);
  }

  /** Show the shelf; optionally start placing a book right away. */
  async show(placing?: TFile): Promise<void> {
    await this.refresh();
    if (placing) {
      const entry = this.books.find((b) => b.file.path === placing.path);
      if (entry) this.startPlacing(entry);
    }
  }

  async refresh(): Promise<void> {
    const version = ++this.version;
    const [entries] = await Promise.all([this.ctx.scrapbooks.list(), this.ctx.shelves.ready()]);
    if (version !== this.version) return;
    this.books = entries.filter(isBound);
    await this.unshelveLost();
    if (version !== this.version) return;
    if (this.placing) this.placing = this.books.find((b) => b.file.path === this.placing!.file.path);
    this.shelfIndex = Math.min(this.shelfIndex, this.shelfCount() - 1);
    this.render();
  }

  /**
   * Books in spots that no longer exist (the bottom row lost its last few to
   * the record player) go back to the pile, and are saved there.
   */
  private async unshelveLost(): Promise<void> {
    const lost = this.books.filter((b) => b.data.book.place && b.data.book.place.slot >= SLOTS.length);
    if (!lost.length) return;
    for (const entry of lost) {
      const book = { ...entry.data.book, place: null };
      entry.data.book = book;
      try {
        await this.ctx.scrapbooks.setBook(entry.file, book);
      } catch (error) {
        console.error("in case i forget: couldn't unshelve book from a removed spot", error);
      }
    }
    new Notice(lost.length === 1
      ? `“${lost[0].data.book.title}” was moved to the unsorted pile to make room for the record player.`
      : `${lost.length} books were moved to the unsorted pile to make room for the record player.`);
  }

  // ---- layout ----

  private occupant(shelf: number, slot: number): BoundEntry | undefined {
    return this.books.find((b) => b.data.book.place?.shelf === shelf && b.data.book.place.slot === slot);
  }

  private isFull(shelf: number): boolean {
    return SLOTS.every((_, i) => this.occupant(shelf, i));
  }

  /** Used bookshelves, plus a fresh one once the last is full. */
  private shelfCount(): number {
    const last = Math.max(0, ...this.books.map((b) => b.data.book.place?.shelf ?? 0));
    return last + 1 + (this.isFull(last) ? 1 : 0);
  }

  private render(): void {
    const pile = this.books.filter((b) => !b.data.book.place);
    this.pileCount.textContent = pile.length ? String(pile.length) : "";
    this.pileCount.hidden = !pile.length;

    this.banner.hidden = !this.placing;
    this.pileButton.classList.toggle("is-target", !!this.placing);
    this.banner.replaceChildren();
    if (this.placing) {
      const cancel = node("span", "ml-multiselect__link", "cancel");
      cancel.addEventListener("click", () => this.stopPlacing());
      append(this.banner,
        node("span", "", `choose a spot for “${this.placing.data.book.title}”, or click the pile to unshelve it`),
        cancel);
    }

    const count = this.shelfCount();
    const index = this.shelfIndex;
    const caseEl = node("div", `bk-case${this.placing ? " is-placing" : ""}`);
    applyShelf(caseEl);
    const rows = [node("div", "bk-row bk-row--top"), node("div", "bk-row bk-row--bottom")];
    append(caseEl, rows[0], node("div", "bk-line bk-line--middle"), rows[1], node("div", "bk-line bk-line--bottom"));

    SLOTS.forEach((slot, i) => {
      const entry = this.occupant(index, i);
      rows[slot.row].appendChild(entry ? this.bookEl(entry, slot) : this.emptySlot(slot, i));
    });
    rows[0].appendChild(this.frameEl(index));
    rows[1].appendChild(this.recordPlayer.el);

    const arrow = (dir: -1 | 1): HTMLElement => {
      const b = iconButton(dir < 0 ? "chevron-left" : "chevron-right", dir < 0 ? "Previous bookshelf" : "Next bookshelf", () => {
        this.shelfIndex = Math.max(0, Math.min(count - 1, this.shelfIndex + dir));
        this.render();
      });
      b.classList.add("bk-arrow", dir < 0 ? "bk-arrow--left" : "bk-arrow--right");
      return b;
    };
    this.room.replaceChildren(caseEl);
    // Arrows only where there's somewhere to go.
    if (index > 0) this.room.appendChild(arrow(-1));
    if (index < count - 1) this.room.appendChild(arrow(1));
    if (count > 1) this.room.appendChild(node("span", "bk-shelf-number", `${index + 1} / ${count}`));
  }

  private place(el: HTMLElement, slot: Pick<Slot, "x" | "w" | "h">): void {
    el.style.left = `${slot.x}%`;
    el.style.width = `${slot.w}%`;
    el.style.height = `${slot.h}%`;
    // Spine text scales with the book's width (container units of the case).
    el.style.setProperty("--w", String(slot.w));
  }

  private bookEl(entry: BoundEntry, slot: Slot): HTMLElement {
    const book = node("div", "bk-book");
    this.place(book, slot);
    book.tabIndex = 0;
    book.setAttribute("role", "button");
    book.appendChild(bookSpine(entry.data.book));
    book.appendChild(node("span", "ml-sr-only", entry.data.book.title));
    if (this.placing?.file.path === entry.file.path) book.classList.add("is-moving");
    const open = (): void => { if (!this.placing) this.ctx.openBook(entry.file); };
    book.addEventListener("click", open);
    book.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
    return book;
  }

  private emptySlot(slot: Slot, index: number): HTMLElement {
    const empty = node("div", "bk-slot");
    this.place(empty, slot);
    if (this.placing) {
      empty.tabIndex = 0;
      empty.setAttribute("role", "button");
      const choose = (): void => void this.putAt(index);
      empty.addEventListener("click", choose);
      empty.addEventListener("keydown", (e) => { if (e.key === "Enter") choose(); });
    }
    return empty;
  }

  // ---- placing ----

  startPlacing(entry: BoundEntry): void {
    this.closeOverlay();
    this.placing = entry;
    // Start on the first bookshelf with room.
    for (let i = 0; i < this.shelfCount(); i++) {
      if (!this.isFull(i)) { this.shelfIndex = i; break; }
    }
    this.render();
  }

  private stopPlacing(): void {
    const entry = this.placing;
    this.placing = undefined;
    this.render();
    if (entry && !entry.data.book.place) new Notice(`“${entry.data.book.title}” is in the unsorted pile.`);
  }

  /** Send the book being placed to the unsorted pile. */
  private async putInPile(): Promise<void> {
    const entry = this.placing;
    if (!entry) return;
    this.placing = undefined;
    const wasShelved = !!entry.data.book.place;
    const book = { ...entry.data.book, place: null };
    entry.data.book = book;
    this.render();
    try {
      if (wasShelved) await this.ctx.scrapbooks.setBook(entry.file, book);
      new Notice(`“${book.title}” is in the unsorted pile.`);
    } catch (error) {
      console.error("in case i forget: couldn't move book to the pile", error);
      new Notice("Couldn't move the book to the pile.");
    }
    await this.refresh();
  }

  private async putAt(slot: number): Promise<void> {
    const entry = this.placing;
    if (!entry) return;
    this.placing = undefined;
    const book = { ...entry.data.book, place: { shelf: this.shelfIndex, slot } };
    entry.data.book = book;
    this.render();
    try {
      await this.ctx.scrapbooks.setBook(entry.file, book);
    } catch (error) {
      console.error("in case i forget: couldn't place book", error);
      new Notice("Couldn't save the book's spot.");
    }
    await this.refresh();
  }

  // ---- picture frame ----

  private frameEl(shelf: number): HTMLElement {
    const settings = this.ctx.shelves.get(shelf);
    const frame = node("div", "bk-frame");
    this.place(frame, FRAME);
    frame.tabIndex = 0;
    frame.setAttribute("role", "button");
    // The photo sits in the drawn frame's opening, under the frame art.
    const photo = node("div", "bk-frame__photo");
    void frameOpening().then((o) => {
      // A little under the frame's inner edge, so no gap shows.
      const tuck = 1.5;
      photo.style.inset = `${o.top - tuck}% ${o.right - tuck}% ${o.bottom - tuck}% ${o.left - tuck}%`;
    });
    const art = node("div", "bk-frame__art");
    withArt(frameKey(settings.frameColor), () => frameArt(settings.frameColor),
      (url) => { art.style.backgroundImage = `url("${url}")`; });
    const file = settings.framePhoto ? this.ctx.app.vault.getAbstractFileByPath(settings.framePhoto) : null;
    if (file instanceof TFile) {
      // The full photo: the frame is large, so a thumbnail would look blurry.
      photo.style.backgroundImage = `url("${this.ctx.app.vault.getResourcePath(file)}")`;
    } else {
      photo.classList.add("is-empty");
      photo.appendChild(node("span", "", "choose a photo"));
    }
    frame.append(photo, art);
    const edit = (): void => { if (!this.placing) void this.openFrameEditor(shelf); };
    frame.addEventListener("click", edit);
    frame.addEventListener("keydown", (e) => { if (e.key === "Enter") edit(); });
    return frame;
  }

  private async openFrameEditor(shelf: number): Promise<void> {
    const card = this.openOverlay("bk-frame-editor");
    const settings = this.ctx.shelves.get(shelf);
    card.appendChild(node("h2", "bk-overlay__title", "picture frame"));

    const colors = node("div", "ml-bind__color-row bk-frame-editor__colors");
    for (const color of BOOK_COLORS) {
      const s = node("div", `ml-bind__swatch${color === settings.frameColor ? " is-active" : ""}`);
      s.style.background = color;
      s.tabIndex = 0;
      s.appendChild(node("span", "ml-sr-only", color));
      s.addEventListener("click", async () => {
        for (const other of Array.from(colors.children)) other.classList.toggle("is-active", other === s);
        await this.ctx.shelves.set(shelf, { frameColor: color });
        this.render();
      });
      colors.appendChild(s);
    }
    const colorField = node("div", "ml-field");
    append(colorField, node("span", "ml-field__label", "frame colour"), colors);

    const grid = node("div", "bk-frame-editor__photos");
    grid.appendChild(node("p", "ml-status", "loading your photos…"));
    const photoField = node("div", "ml-field bk-frame-editor__photo-field");
    append(photoField, node("span", "ml-field__label", "photo from your memories"), grid);
    append(card, colorField, photoField);

    const memories = await Promise.all(this.ctx.store.memoryFiles().map((f) => this.ctx.store.read(f)));
    memories.sort((a, b) => b.date.localeCompare(a.date));
    grid.replaceChildren();
    const photos = memories.flatMap((m) => m.photos.map((p) => ({ memory: m, photo: p })));
    if (!photos.length) grid.appendChild(node("p", "ml-status", "your memories don't have photos yet."));
    for (const { photo } of photos) {
      const tile = node("div", `bk-frame-editor__photo${photo.path === settings.framePhoto ? " is-active" : ""}`);
      tile.tabIndex = 0;
      tile.setAttribute("role", "button");
      void thumbnailUrl(this.ctx.app, photo).then((url) => { tile.style.backgroundImage = `url("${url}")`; });
      tile.addEventListener("click", async () => {
        await this.ctx.shelves.set(shelf, { framePhoto: photo.path });
        this.closeOverlay();
        this.render();
      });
      grid.appendChild(tile);
    }
  }

  // ---- unsorted pile ----

  private openPile(): void {
    if (this.placing) this.stopPlacing();
    const card = this.openOverlay("bk-pile");
    card.appendChild(node("h2", "bk-overlay__title", "unsorted pile"));
    const search = node("input", "ml-field__input");
    search.type = "search";
    search.placeholder = "search titles and memories";
    search.setAttribute("autocomplete", "off");
    const grid = node("div", "bk-pile__grid");
    append(card, search, grid);

    const pile = this.books.filter((b) => !b.data.book.place)
      .sort((a, b) => b.data.book.bound.localeCompare(a.data.book.bound));
    // What a query can match: book and scrapbook titles, and the memories' titles.
    const haystack = new Map(pile.map((entry) => {
      const memoryTitles = entry.data.memories.map((path) => {
        const file = this.ctx.app.vault.getAbstractFileByPath(path);
        const title = file instanceof TFile ? this.ctx.app.metadataCache.getFileCache(file)?.frontmatter?.[PROP.title] : undefined;
        return typeof title === "string" ? title : "";
      });
      return [entry, [entry.data.book.title, entry.data.title, ...memoryTitles].join(" \n ").toLocaleLowerCase()];
    }));

    const draw = (): void => {
      const words = search.value.toLocaleLowerCase().split(/\s+/).filter(Boolean);
      const shown = pile.filter((entry) => words.every((w) => haystack.get(entry)!.includes(w)));
      grid.replaceChildren();
      if (!shown.length) {
        grid.appendChild(node("p", "ml-status", pile.length ? "no books match." : "the pile is empty. Bind a scrapbook to add one."));
        return;
      }
      for (const entry of shown) {
        const item = node("div", "bk-pile__book");
        item.tabIndex = 0;
        item.setAttribute("role", "button");
        const cover = node("div", "bk-pile__cover");
        cover.appendChild(bookSpine(entry.data.book));
        const hover = node("span", "bk-pile__place", "place");
        cover.appendChild(hover);
        append(item, cover, node("span", "bk-pile__title", entry.data.book.title));
        const choose = (): void => this.startPlacing(entry);
        item.addEventListener("click", choose);
        item.addEventListener("keydown", (e) => { if (e.key === "Enter") choose(); });
        grid.appendChild(item);
      }
    };
    search.addEventListener("input", draw);
    draw();
    window.setTimeout(() => search.focus(), 30);
  }

  // ---- overlay ----

  private openOverlay(className: string): HTMLElement {
    this.closeOverlay();
    const overlay = node("div", "bk-overlay");
    const card = node("div", `bk-overlay__card ${className}`);
    const close = iconButton("x", "Close", () => this.closeOverlay());
    close.classList.add("bk-overlay__close");
    card.appendChild(close);
    overlay.appendChild(card);
    overlay.addEventListener("pointerdown", (e) => { if (e.target === overlay) this.closeOverlay(); });
    this.el.appendChild(overlay);
    this.overlay = overlay;
    return card;
  }

  private closeOverlay(): void {
    this.overlay?.remove();
    this.overlay = undefined;
  }
}

