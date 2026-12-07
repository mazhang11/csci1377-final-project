import { ItemView, Notice, TAbstractFile, TFile, WorkspaceLeaf } from "obsidian";
import { DB, MemoryStore, PROP } from "./store";
import { append, iconButton, node } from "./ui/components";
import { FilterField, FilterForm, buildFilterForm } from "./ui/filterForm";
import { PLACEHOLDER_SCRAPBOOKS, newScrapbookCard, scrapbookCard } from "./ui/scrapbooks";
import { buildMemoryForm, splitValues } from "./ui/memoryForm";

/** The UI is kept separate from the existing memory storage format. */
export const MEMORY_LANE_VIEW = "icif-memory-lane";

type FilterKey = "keyword" | "from" | "to" | "people" | "places" | "tags" | "feelings";
type ListKey = "people" | "places" | "tags" | "feelings";
const LIST_PROP: Record<ListKey, string> = {
  people: PROP.people, places: PROP.places, tags: PROP.tags, feelings: PROP.feelings,
};
type Filters = Record<FilterKey, string>;
interface MemoryResult {
  file: TFile;
  title: string;
  date: string;
  people: string[];
  places: string[];
  tags: string[];
  feelings: string[];
  notes: string;
  photo?: TFile;
}

const blankFilters = (): Filters => ({ keyword: "", from: "", to: "", people: "", places: "", tags: "", feelings: "" });
const normalize = (value: string): string => value.toLocaleLowerCase().trim();
/** Flatten a memory's notes into a one-paragraph excerpt for the cards. */
export function notesExcerpt(notes: string): string {
  return notes
    .replace(/!\[\[([^\]]+)\]\]/g, "") // don't render image embed syntax in an excerpt
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\s*\r?\n\s*/g, " ")
    .trim();
}

let headingIds = 0;

export class MemoryLaneView extends ItemView {
  private root?: HTMLDivElement;
  private createScreen?: HTMLElement;
  private searchScreen?: HTMLElement;
  private resultsWindow?: HTMLDivElement;
  private focusTitle?: () => void;
  private filters = blankFilters();
  private memoryFilters?: FilterForm;
  private scrapbookFilters?: FilterForm;
  private scrapbooksScreen?: HTMLElement;
  private cached: MemoryResult[] = [];
  private searchSubmitted = false;
  private searchVersion = 0;
  private scrollFrame = 0;
  private lastFrame = 0;
  private paused = false;
  private scrollPosition = 0;
  private refreshTimer = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private store: MemoryStore,
    private openMemory: (file: TFile) => void,
  ) { super(leaf); }

  getViewType(): string { return MEMORY_LANE_VIEW; }
  getDisplayText(): string { return "in case i forget"; }
  getIcon(): string { return "book-heart"; }

  async onOpen(): Promise<void> {
    const content = this.containerEl.children[1] as HTMLElement;
    content.replaceChildren();
    this.root = node("div", "ml-root");
    this.createScreen = this.makeCreateScreen();
    this.searchScreen = this.makeSearchScreen();
    this.scrapbooksScreen = this.makeScrapbooksScreen();
    this.searchScreen.hidden = true;
    this.scrapbooksScreen.hidden = true;
    append(this.root, this.createScreen, this.searchScreen, this.scrapbooksScreen);
    content.appendChild(this.root);

    const onChange = (file: TAbstractFile): void => {
      if (file.path.startsWith(`${DB}/`)) this.refreshIfSearching();
    };
    this.registerEvent(this.app.vault.on("create", onChange));
    this.registerEvent(this.app.vault.on("delete", onChange));
    this.registerEvent(this.app.vault.on("rename", onChange));
    this.registerEvent(this.app.metadataCache.on("changed", onChange));
  }

  async onClose(): Promise<void> {
    this.stopCarousel();
    window.clearTimeout(this.refreshTimer);
    ++this.searchVersion;
    this.root?.remove();
    this.root = undefined;
  }

  /** Debounced: one save fires several vault/metadata events in a row. */
  private refreshIfSearching(): void {
    if (this.searchScreen?.hidden) return;
    window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => void this.renderResults(), 300);
  }

  /** Default landing page: no modal, no extra copy, just the memory editor. */
  private makeCreateScreen(): HTMLElement {
    const screen = node("section", "ml-create-screen");
    const shell = node("div", "ml-create-shell");
    const header = node("header", "ml-create-heading");
    const heading = node("h1", "ml-display", "in case i forget");
    heading.id = `ml-heading-${++headingIds}`;
    screen.setAttribute("aria-labelledby", heading.id);
    const book = iconButton("book-open", "Find a memory", () => this.showSearch());
    book.classList.add("ml-book-button");
    append(header, heading, book);

    const { form, focus } = buildMemoryForm(this.app, this.store, {
      submitLabel: "save memory",
      resetAfterSubmit: true,
      onSubmit: async (values) => {
        await this.store.create({ ...values, photos: values.newPhotos });
        new Notice("Memory saved ♡");
      },
    });
    this.focusTitle = focus;

    append(shell, header, form);
    screen.appendChild(shell);
    return screen;
  }

  private makeSearchScreen(): HTMLElement {
    const screen = node("section", "ml-search-screen");
    const top = node("header", "ml-search-heading");
    const headline = node("h1", "ml-display", "let's find a memory");
    headline.id = `ml-heading-${++headingIds}`;
    screen.setAttribute("aria-labelledby", headline.id);
    const newMemory = iconButton("plus", "Add a new memory", () => this.showCreate());
    // Empty first column keeps the heading centred now that there's no back button.
    append(top, node("span"), headline, newMemory);

    const layout = node("div", "ml-search-layout");
    this.memoryFilters = buildFilterForm(this.filterFields(), {
      submitLabel: "find memories",
      onSubmit: (values) => {
        this.filters = { ...blankFilters(), ...values };
        this.searchSubmitted = true;
        void this.renderResults();
      },
      onClear: () => {
        this.filters = blankFilters();
        this.searchSubmitted = false;
        void this.renderResults();
      },
    });
    const filters = this.memoryFilters.form;

    this.resultsWindow = node("div", "ml-results-window");
    this.resultsWindow.addEventListener("mouseenter", () => { this.paused = true; });
    this.resultsWindow.addEventListener("mouseleave", () => {
      this.scrollPosition = this.resultsWindow?.scrollTop ?? 0;
      this.paused = false;
    });
    this.resultsWindow.addEventListener("focusin", () => { this.paused = true; });
    this.resultsWindow.addEventListener("focusout", () => {
      this.scrollPosition = this.resultsWindow?.scrollTop ?? 0;
      this.paused = false;
    });
    this.resultsWindow.addEventListener("touchstart", () => { this.paused = true; }, { passive: true });
    append(layout, filters, this.resultsWindow);
    append(screen, top, layout, this.makeScrapbookShelf());
    return screen;
  }

  /** The search fields shared by the memory and scrapbook searches. */
  private filterFields(): FilterField[] {
    const list = (key: ListKey, label: string, placeholder: string): FilterField =>
      ({ key, label, placeholder, type: "text", multi: true, suggest: () => this.store.knownValues(LIST_PROP[key]) });
    return [
      {
        key: "keyword", label: "keyword", placeholder: "a word, a feeling, a title", type: "search",
        suggest: () => [...this.cached.map((m) => m.title),
          ...this.store.knownValues(PROP.people), ...this.store.knownValues(PROP.places),
          ...this.store.knownValues(PROP.tags), ...this.store.knownValues(PROP.feelings)],
      },
      { key: "from", label: "from", type: "date" },
      { key: "to", label: "to", type: "date" },
      list("people", "people", "who was there?"),
      list("places", "places", "where were you?"),
      list("feelings", "feelings", "how did it feel?"),
      list("tags", "tags", "any labels?"),
    ];
  }

  // ---- Scrapbooks (UI only for now) ----------------------------------------

  /** Placeholder action until scrapbooks exist. */
  private scrapbooksComingSoon(): void {
    new Notice("Scrapbooks are coming soon.");
  }

  /** Bottom row of the search page: new + scrapbooks, with a fixed "see all" button. */
  private makeScrapbookShelf(): HTMLElement {
    const shelf = node("section", "ml-shelf");
    const label = node("h2", "ml-shelf__label", "scrapbooks");
    const row = node("div", "ml-shelf__row");
    const scroller = node("div", "ml-shelf__scroller");
    scroller.appendChild(newScrapbookCard(() => this.scrapbooksComingSoon()));
    for (const scrapbook of PLACEHOLDER_SCRAPBOOKS) {
      scroller.appendChild(scrapbookCard(scrapbook, () => this.scrapbooksComingSoon()));
    }
    // Outside the scroller, so it stays put while the row scrolls.
    const seeAll = iconButton("layout-grid", "See all scrapbooks", () => this.showScrapbooks());
    seeAll.classList.add("ml-shelf__all");
    seeAll.appendChild(node("span", "ml-shelf__all-text", "all"));
    append(row, scroller, seeAll);
    append(shelf, label, row);
    return shelf;
  }

  /** Full-page scrapbook browser: same filters as memories, plus a memories field. */
  private makeScrapbooksScreen(): HTMLElement {
    const screen = node("section", "ml-search-screen ml-scrapbooks-screen");
    const top = node("header", "ml-search-heading");
    const headline = node("h1", "ml-display", "all scrapbooks");
    headline.id = `ml-heading-${++headingIds}`;
    screen.setAttribute("aria-labelledby", headline.id);
    const back = iconButton("arrow-left", "Back to find a memory", () => this.returnToSearch());
    append(top, back, headline, node("span"));

    const fields = this.filterFields();
    fields.splice(1, 0, {
      key: "memories", label: "memories", placeholder: "which memories are in it?", type: "text",
      multi: true, suggest: () => this.store.knownValues(PROP.title),
    });
    this.scrapbookFilters = buildFilterForm(fields, {
      submitLabel: "find scrapbooks",
      onSubmit: () => this.scrapbooksComingSoon(),
      onClear: () => {},
    });

    const grid = node("div", "ml-scrapbook-grid");
    grid.appendChild(newScrapbookCard(() => this.scrapbooksComingSoon()));
    for (const scrapbook of PLACEHOLDER_SCRAPBOOKS) {
      grid.appendChild(scrapbookCard(scrapbook, () => this.scrapbooksComingSoon()));
    }
    const results = node("div", "ml-results-window");
    results.appendChild(grid);

    const layout = node("div", "ml-search-layout");
    append(layout, this.scrapbookFilters.form, results);
    append(screen, top, layout);
    return screen;
  }

  private showScreen(screen: HTMLElement | undefined): void {
    for (const s of [this.createScreen, this.searchScreen, this.scrapbooksScreen]) {
      if (s) s.hidden = s !== screen;
    }
  }

  showScrapbooks(): void {
    this.stopCarousel();
    this.showScreen(this.scrapbooksScreen);
  }

  /** Called by the plugin's New memory command, no modal overlays required. */
  showCreate(): void {
    this.stopCarousel();
    this.showScreen(this.createScreen);
    this.focusTitle?.();
  }

  /** Show the search page, keeping any filters and results already on it. */
  returnToSearch(): void {
    if (!this.searchScreen?.hidden) return;
    if (this.createScreen?.hidden === false) { this.showSearch(); return; }
    // Coming back from another search-side page (e.g. all scrapbooks): keep filters.
    this.showScreen(this.searchScreen);
    void this.renderResults();
  }

  showSearch(): void {
    this.showScreen(this.searchScreen);
    this.searchSubmitted = false;
    this.filters = blankFilters();
    this.memoryFilters?.clear();
    void this.renderResults();
  }

  private async readMemory(file: TFile): Promise<MemoryResult> {
    const memory = await this.store.read(file);
    return { ...memory, notes: notesExcerpt(memory.notes), photo: memory.photos[0] };
  }

  private passes(memory: MemoryResult): boolean {
    const f = this.filters;
    if (f.from && (!memory.date || memory.date < f.from)) return false;
    if (f.to && (!memory.date || memory.date > f.to)) return false;
    for (const key of Object.keys(LIST_PROP) as ListKey[]) {
      const hay = memory[key].map(normalize);
      for (const term of splitValues(f[key]).map(normalize)) {
        if (!hay.some((entry) => entry.includes(term))) return false;
      }
    }
    const haystack = normalize([memory.title, memory.date, memory.notes,
      ...memory.people, ...memory.places, ...memory.tags, ...memory.feelings].join(" "));
    return normalize(f.keyword).split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
  }

  private async renderResults(): Promise<void> {
    if (!this.resultsWindow) return;
    const version = ++this.searchVersion;
    this.stopCarousel();
    this.resultsWindow.replaceChildren(node("p", "ml-status", "finding your memories..."));
    try {
      const files = this.store.memoryFiles();
      const records = await Promise.all(files.map((file) => this.readMemory(file)));
      if (version !== this.searchVersion || !this.resultsWindow) return;
      this.cached = records;
      const sorted = records
        .filter((record) => !this.searchSubmitted || this.passes(record))
        .sort((a, b) => b.date.localeCompare(a.date) || b.file.stat.mtime - a.file.stat.mtime);
      this.resultsWindow.replaceChildren();
      this.resultsWindow.scrollTop = 0;
      if (sorted.length === 0) {
        this.resultsWindow.appendChild(node("p", "ml-status", records.length
          ? "no memories match these filters."
          : "your memories will appear here once you've saved one."));
        return;
      }
      const first = this.makeMemoryStack(sorted);
      const track = node("div", "ml-loop-track");
      track.appendChild(first);
      this.resultsWindow.appendChild(track);
      // Loop only when one copy of the list overflows the window. Otherwise the
      // extra copies needed for a seamless loop would be visible as duplicates.
      const cycle = first.offsetHeight;
      if (!this.searchSubmitted && cycle > this.resultsWindow.clientHeight) {
        let copies = 1;
        while (copies < 12 && (copies < 2 || track.scrollHeight < cycle + this.resultsWindow.clientHeight)) {
          track.appendChild(this.makeMemoryStack(sorted, true));
          copies++;
        }
        this.startCarousel();
      }
    } catch (error) {
      if (version !== this.searchVersion || !this.resultsWindow) return;
      console.error("in case i forget: memory search error", error);
      this.resultsWindow.replaceChildren(node("p", "ml-status", "Couldn't read your memories."));
    }
  }

  private makeMemoryStack(records: MemoryResult[], duplicate = false): HTMLDivElement {
    const stack = node("div", "ml-memory-stack");
    if (duplicate) stack.setAttribute("aria-hidden", "true");
    for (const record of records) {
      const card = this.makeMemoryCard(record);
      if (duplicate) card.tabIndex = -1;
      stack.appendChild(card);
    }
    return stack;
  }

  private makeMemoryCard(record: MemoryResult): HTMLDivElement {
    // Not a <button>: Obsidian styles every button with a fixed height,
    // nowrap text and centered flex, which collapses the card layout.
    const card = node("div", "ml-memory-card");
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    if (record.photo) {
      const image = node("img", "ml-memory-image");
      image.src = this.app.vault.getResourcePath(record.photo);
      image.alt = "";
      image.loading = "lazy";
      card.appendChild(image);
    }
    const body = node("div", "ml-memory-body");
    body.appendChild(node("span", "ml-memory-date", record.date || "undated"));
    body.appendChild(node("h3", "ml-memory-title", record.title));
    if (record.notes) body.appendChild(node("p", "ml-memory-notes", record.notes.slice(0, 280)));
    const chips = node("div", "ml-memory-chips");
    for (const person of record.people) chips.appendChild(node("span", "ml-chip ml-chip--person", person));
    for (const place of record.places) chips.appendChild(node("span", "ml-chip ml-chip--place", place));
    for (const feeling of record.feelings) chips.appendChild(node("span", "ml-chip ml-chip--feeling", feeling));
    for (const tag of record.tags) chips.appendChild(node("span", "ml-chip ml-chip--tag", `#${tag.replace(/^#/, "")}`));
    if (chips.childElementCount) body.appendChild(chips);
    card.appendChild(body);
    const open = (): void => this.openMemory(record.file);
    card.addEventListener("click", open);
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
    });
    return card;
  }

  /** Gentle automatic vertical motion only while browsing, never after search. */
  private startCarousel(): void {
    if (!this.resultsWindow || this.searchSubmitted || this.searchScreen?.hidden) return;
    const results = this.resultsWindow;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    this.lastFrame = 0;
    this.scrollPosition = results.scrollTop;
    const frame = (time: number): void => {
      if (!this.resultsWindow || this.searchSubmitted || this.searchScreen?.hidden) return;
      const delta = this.lastFrame ? Math.min(time - this.lastFrame, 48) : 0;
      this.lastFrame = time;
      if (!this.paused) {
        const track = results.firstElementChild as HTMLElement | null;
        const first = track?.firstElementChild as HTMLElement | null;
        const cycle = first?.offsetHeight ?? 0;
        if (cycle > 0) {
          // Each group has matching bottom padding, so wrapping is not visible.
          // Accumulate fractional pixels; Chromium can round tiny scrollTop
          // assignments to zero if we only add 0.2px every frame.
          this.scrollPosition += (delta * 16) / 1000;
          if (this.scrollPosition >= cycle) this.scrollPosition -= cycle;
          results.scrollTop = this.scrollPosition;
        }
      }
      this.scrollFrame = window.requestAnimationFrame(frame);
    };
    this.scrollFrame = window.requestAnimationFrame(frame);
  }

  private stopCarousel(): void {
    if (this.scrollFrame) window.cancelAnimationFrame(this.scrollFrame);
    this.scrollFrame = 0;
    this.lastFrame = 0;
    this.scrollPosition = 0;
  }
}
