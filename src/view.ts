import { ItemView, Notice, TAbstractFile, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { DB, MemoryStore, PROP } from "./store";
import { renderThumbnail } from "./scrapbook/render";
import { ScrapbookEntry, ScrapbookStore } from "./scrapbook/store";
import { append, button, field, iconButton, node } from "./ui/components";
import { FilterField, FilterForm, buildFilterForm } from "./ui/filterForm";
import { newScrapbookCard, scrapbookCard } from "./ui/scrapbooks";
import { changeBinding, deleteScrapbook } from "./scrapbook/actions";
import { buildMemoryForm } from "./ui/memoryForm";
import { MemoryReader, matches, memoryRecord, scrapbookRecord } from "./search";
import { RecallScreen } from "./recall/recall";
import { openProfile } from "./ui/profile";
import { BookshelfScreen } from "./bookshelf/shelf";
import { BookViewer } from "./bookshelf/viewer";
import { BookshelfStore } from "./bookshelf/store";

/** The UI is kept separate from the existing memory storage format. */
export const MEMORY_LANE_VIEW = "icif-memory-lane";

type FilterKey = "keyword" | "from" | "to" | "people" | "places" | "tags" | "feelings";
import type { ListKey } from "./search";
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
  private newScrapbookScreen?: HTMLElement;
  private shelfScroller?: HTMLElement;
  private shelf?: HTMLElement;
  private pickBar?: HTMLElement;
  private pickCount?: HTMLElement;
  private scrapbookGrid?: HTMLElement;
  private scrapbookTimer = 0;
  /** Submitted scrapbook filters, or undefined when showing all scrapbooks. */
  private scrapbookQuery?: Record<string, string>;
  private scrapbookVersion = 0;
  /**
   * Set while choosing memories for a new scrapbook, or for an existing one
   * (`target`; its current memories are `existing`), paths in click order.
   */
  private picking?: { title: string; selected: string[]; target?: TFile; existing?: Set<string> };
  private pickCreate?: HTMLButtonElement;
  private pickHint?: HTMLElement;
  private cached: MemoryResult[] = [];
  private searchSubmitted = false;
  private searchVersion = 0;
  private refreshTimer = 0;
  private recall?: RecallScreen;
  private bookshelf?: BookshelfScreen;
  private viewer?: BookViewer;
  private shelves?: BookshelfStore;
  private recallTimer = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private store: MemoryStore,
    private openMemory: (file: TFile) => void,
    private scrapbooks: ScrapbookStore,
    private openScrapbook: (file: TFile) => void,
    /** Hand memories picked for an existing scrapbook back to its editor. */
    private addToScrapbook: (file: TFile, paths: string[]) => void,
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
    this.newScrapbookScreen = this.makeNewScrapbookScreen();
    this.searchScreen.hidden = true;
    this.scrapbooksScreen.hidden = true;
    this.newScrapbookScreen.hidden = true;
    append(this.root, this.createScreen, this.searchScreen, this.scrapbooksScreen, this.newScrapbookScreen);
    content.appendChild(this.root);
    void this.renderScrapbooks();

    const onChange = (file: TAbstractFile): void => {
      if (file.path.startsWith(`${DB}/`)) { this.refreshIfSearching(); this.refreshRecall(); }
      if (this.scrapbooks.isScrapbookPath(file.path)) this.refreshScrapbooks();
    };
    // The book being read was deleted elsewhere: back to the shelf.
    this.registerEvent(this.app.vault.on("delete", (file) => {
      const open = this.viewer?.file?.path;
      if (open && (open === file.path || open.startsWith(`${file.path}/`)) && this.viewer && !this.viewer.el.hidden) {
        this.showBookshelf();
      }
    }));
    this.registerEvent(this.app.vault.on("create", onChange));
    this.registerEvent(this.app.vault.on("delete", onChange));
    this.registerEvent(this.app.vault.on("rename", onChange));
    this.registerEvent(this.app.metadataCache.on("changed", onChange));
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (this.scrapbooks.isScrapbookPath(file.path)) this.refreshScrapbooks();
    }));
    // A book's music stops while this tab is hidden behind another one.
    const audible = (): void => this.viewer?.setAudible(this.containerEl.isShown());
    this.registerEvent(this.app.workspace.on("layout-change", audible));
    this.registerEvent(this.app.workspace.on("active-leaf-change", audible));
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.refreshTimer);
    window.clearTimeout(this.scrapbookTimer);
    window.clearTimeout(this.recallTimer);
    this.recall?.destroy();
    this.recall = undefined;
    this.bookshelf?.destroy();
    this.bookshelf = undefined;
    this.viewer?.destroy();
    this.viewer = undefined;
    ++this.searchVersion;
    this.root?.remove();
    this.root = undefined;
  }

  private refreshRecall(): void {
    if (!this.recall || this.recall.el.hidden) return;
    window.clearTimeout(this.recallTimer);
    this.recallTimer = window.setTimeout(() => void this.recall?.refresh(), 300);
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
    // Mirrored corner buttons: query on the left (over the filters), add on
    // the right (over the memory list).
    const query = iconButton("search", "Query memories", () => this.showQuery());
    const newMemory = iconButton("plus", "Add a new memory", () => this.showCreate());
    append(top, query, headline, newMemory);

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
    append(layout, filters, this.resultsWindow);
    append(screen, top, layout, this.makeScrapbookShelf(), this.makePickBar());
    return screen;
  }

  /** The search fields shared by the memory and scrapbook searches. */
  private filterFields(): FilterField[] {
    const list = (key: ListKey, label: string, placeholder: string): FilterField =>
      ({ key, label, placeholder, type: "text", multi: true, suggest: () => this.store.knownValues(LIST_PROP[key]) });
    return [
      {
        // No suggestions: keyword is free text.
        key: "keyword", label: "keyword", placeholder: "a word, a feeling, a title", type: "search",
      },
      { key: "from", label: "from", type: "date" },
      { key: "to", label: "to", type: "date" },
      list("people", "people", "who was there?"),
      list("places", "places", "where were you?"),
      list("feelings", "feelings", "how did it feel?"),
      list("tags", "tags", "any labels?"),
    ];
  }

  // ---- Scrapbooks ---------------------------------------------------------

  /** Bottom row of the search page: new + scrapbooks, with a fixed "see all" button. */
  private makeScrapbookShelf(): HTMLElement {
    const shelf = node("section", "ml-shelf");
    const label = node("h2", "ml-shelf__label", "scrapbooks");
    const row = node("div", "ml-shelf__row");
    this.shelfScroller = node("div", "ml-shelf__scroller");
    // Outside the scroller, so it stays put while the row scrolls.
    const seeAll = iconButton("layout-grid", "See all scrapbooks", () => this.showScrapbooks());
    seeAll.classList.add("ml-shelf__all");
    seeAll.appendChild(node("span", "ml-shelf__all-text", "all"));
    const bookshelf = iconButton("library", "Bookshelf", () => this.showBookshelf());
    bookshelf.classList.add("ml-shelf__all");
    bookshelf.appendChild(node("span", "ml-shelf__all-text", "shelf"));
    const buttons = node("div", "ml-shelf__buttons");
    append(buttons, seeAll, bookshelf);
    append(row, this.shelfScroller, buttons);
    append(shelf, label, row);
    this.shelf = shelf;
    return shelf;
  }

  /** Replaces the shelf while picking memories for a new scrapbook. */
  private makePickBar(): HTMLElement {
    const bar = node("section", "ml-pick-bar");
    bar.hidden = true;
    const text = node("div", "ml-pick-bar__text");
    this.pickCount = node("span", "ml-pick-bar__count");
    this.pickHint = node("span", "ml-pick-bar__hint", "click memories to add or remove them");
    append(text, this.pickCount, this.pickHint);
    const cancel = button("cancel", "quiet", () => {
      // Adding to an existing scrapbook: cancel goes back to its editor.
      const target = this.picking?.target;
      this.stopPicking();
      if (target) this.openScrapbook(target);
    });
    const create = button("create scrapbook", "primary", () => void this.createPickedScrapbook());
    create.classList.add("ml-pick-bar__create");
    this.pickCreate = create;
    const actions = node("div", "ml-pick-bar__actions");
    append(actions, cancel, create);
    append(bar, text, actions);
    this.pickBar = bar;
    return bar;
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
      onSubmit: (values) => { this.scrapbookQuery = values; void this.renderScrapbooks(); },
      onClear: () => { this.scrapbookQuery = undefined; void this.renderScrapbooks(); },
    });

    this.scrapbookGrid = node("div", "ml-scrapbook-grid");
    const results = node("div", "ml-results-window");
    results.appendChild(this.scrapbookGrid);

    const layout = node("div", "ml-search-layout");
    append(layout, this.scrapbookFilters.form, results);
    append(screen, top, layout);
    return screen;
  }

  /** Step 1 of a new scrapbook: name it. Step 2 picks memories on the search page. */
  private makeNewScrapbookScreen(): HTMLElement {
    const screen = node("section", "ml-create-screen ml-new-scrapbook-screen");
    const shell = node("div", "ml-create-shell");
    const header = node("header", "ml-create-heading");
    const heading = node("h1", "ml-display", "new scrapbook");
    heading.id = `ml-heading-${++headingIds}`;
    screen.setAttribute("aria-labelledby", heading.id);
    const back = iconButton("arrow-left", "Back to find a memory", () => this.returnToSearch());
    back.classList.add("ml-back-button");
    append(header, back, heading);

    const form = node("form", "ml-create-form ml-new-scrapbook-form");
    const title = field("title", { placeholder: "name this scrapbook", required: true });
    title.root.classList.add("ml-form-full");
    const actions = node("div", "ml-create-actions ml-form-full");
    const next = button("add memories", "primary");
    next.type = "submit";
    actions.appendChild(next);
    append(form, title.root, actions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const name = title.input.value.trim();
      if (!name) { new Notice("Give the scrapbook a title first."); title.input.focus(); return; }
      form.reset();
      this.startPicking(name);
    });
    this.focusScrapbookTitle = () => title.input.focus();

    append(shell, header, form);
    screen.appendChild(shell);
    return screen;
  }

  private focusScrapbookTitle?: () => void;

  showNewScrapbook(): void {
    this.stopPicking();
    this.showScreen(this.newScrapbookScreen);
    this.focusScrapbookTitle?.();
  }

  /** From a scrapbook's editor: pick more memories for it on the search page. */
  startAddingTo(file: TFile, title: string, existing: string[]): void {
    this.stopPicking();
    this.startPicking(title, { target: file, existing: new Set(existing) });
  }

  private startPicking(title: string, add?: { target: TFile; existing: Set<string> }): void {
    this.picking = { title, selected: [], ...add };
    if (this.pickCreate) this.pickCreate.textContent = add ? "add to scrapbook" : "create scrapbook";
    if (this.pickHint) {
      this.pickHint.textContent = add
        ? "click memories to add them. Ones already in it are marked."
        : "click memories to add or remove them";
    }
    this.showScreen(this.searchScreen);
    this.root?.classList.add("is-picking");
    if (this.shelf) this.shelf.hidden = true;
    if (this.pickBar) this.pickBar.hidden = false;
    this.updatePickBar();
    void this.renderResults();
  }

  private stopPicking(): void {
    if (!this.picking) return;
    this.picking = undefined;
    this.root?.classList.remove("is-picking");
    if (this.shelf) this.shelf.hidden = false;
    if (this.pickBar) this.pickBar.hidden = true;
    this.resultsWindow?.querySelectorAll(".is-picked, .is-included").forEach((el) => el.classList.remove("is-picked", "is-included"));
  }

  private togglePicked(path: string): void {
    if (!this.picking || this.picking.existing?.has(path)) return;
    const selected = this.picking.selected;
    const index = selected.indexOf(path);
    if (index >= 0) selected.splice(index, 1); else selected.push(path);
    const picked = index < 0;
    this.resultsWindow?.querySelectorAll<HTMLElement>(".ml-memory-card").forEach((card) => {
      if (card.dataset.path === path) card.classList.toggle("is-picked", picked);
    });
    this.updatePickBar();
  }

  private updatePickBar(): void {
    if (!this.picking || !this.pickCount) return;
    const n = this.picking.selected.length;
    const what = this.picking.target ? (n === 1 ? "new memory" : "new memories") : (n === 1 ? "memory" : "memories");
    this.pickCount.textContent = `${this.picking.title}: ${n} ${what} selected`;
  }

  private async createPickedScrapbook(): Promise<void> {
    if (!this.picking) return;
    const { title, selected, target } = this.picking;
    if (selected.length === 0) { new Notice("Pick at least one memory first."); return; }
    if (target) {
      this.stopPicking();
      this.addToScrapbook(target, [...selected]);
      return;
    }
    try {
      const file = await this.scrapbooks.create(title, [...selected]);
      this.stopPicking();
      this.openScrapbook(file);
    } catch (error) {
      console.error("in case i forget: couldn't create scrapbook", error);
      new Notice(`Couldn't create scrapbook: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private refreshScrapbooks(): void {
    window.clearTimeout(this.scrapbookTimer);
    this.scrapbookTimer = window.setTimeout(() => {
      void this.renderScrapbooks();
      if (this.bookshelf && !this.bookshelf.el.hidden) void this.bookshelf.refresh();
    }, 400);
  }

  /**
   * Fill the shelf (always every scrapbook) and the all-scrapbooks grid
   * (filtered when a scrapbook search has been submitted).
   */
  private async renderScrapbooks(): Promise<void> {
    const version = ++this.scrapbookVersion;
    const entries = await this.scrapbooks.list();
    const query = this.scrapbookQuery;
    let shown = entries;
    if (query) {
      // Build each scrapbook's combined record from its memories (each memory read once).
      const reader = new MemoryReader(this.store, (path) => {
        const file = this.app.vault.getAbstractFileByPath(path);
        return file instanceof TFile ? file : null;
      });
      const records = await Promise.all(entries.map(async (entry) =>
        scrapbookRecord(entry.data, await reader.readAll(entry.data.memories))));
      shown = entries.filter((_, i) => matches(records[i], query));
    }
    if (version !== this.scrapbookVersion) return; // a newer render started meanwhile

    // `onSearchPage`: the row on "let's find a memory", which has no hover trash button.
    const card = (entry: ScrapbookEntry, width: number, onSearchPage = false): HTMLElement =>
      scrapbookCard(entry.data.book?.title ?? entry.data.title, renderThumbnail(this.app, entry.data.pages[0], width),
        // A bound book opens to be read; a draft opens in the editor.
        () => entry.data.book ? this.showBook(entry.file) : this.openScrapbook(entry.file),
        {
          onDelete: () => void deleteScrapbook(this.app, this.scrapbooks, entry.file),
          noDeleteButton: onSearchPage,
          menu: (menu) => {
            if (entry.data.book) menu.addItem((item) => item.setTitle("Read").setIcon("book-open").onClick(() => this.showBook(entry.file)));
            menu.addItem((item) => item.setTitle("Edit pages").setIcon("pencil").onClick(() => this.openScrapbook(entry.file)));
            if (entry.data.book) {
              menu.addItem((item) => item.setTitle("Edit binding").setIcon("palette")
                .onClick(() => void changeBinding(this.app, this.scrapbooks, entry.file)));
            }
          },
        });
    if (this.shelfScroller) {
      this.shelfScroller.replaceChildren(newScrapbookCard(() => this.showNewScrapbook()));
      for (const entry of entries) this.shelfScroller.appendChild(card(entry, 158, true));
    }
    if (this.scrapbookGrid) {
      this.scrapbookGrid.replaceChildren();
      if (!query) this.scrapbookGrid.appendChild(newScrapbookCard(() => this.showNewScrapbook()));
      for (const entry of shown) this.scrapbookGrid.appendChild(card(entry, 198));
      if (query && shown.length === 0) {
        this.scrapbookGrid.appendChild(node("p", "ml-status ml-scrapbook-grid__empty",
          entries.length ? "no scrapbooks match these filters." : "no scrapbooks yet."));
      }
    }
  }

  private showScreen(screen: HTMLElement | undefined): void {
    for (const s of [this.createScreen, this.searchScreen, this.scrapbooksScreen, this.newScrapbookScreen,
      this.recall?.el, this.bookshelf?.el, this.viewer?.el]) {
      if (s) s.hidden = s !== screen;
    }
    this.recall?.setActive(!!screen && screen === this.recall.el);
    this.bookshelf?.setActive(!!screen && screen === this.bookshelf.el);
    this.viewer?.setActive(!!screen && screen === this.viewer.el);
  }

  showScrapbooks(): void {
    this.stopPicking();
    this.showScreen(this.scrapbooksScreen);
  }

  /** Called by the plugin's New memory command, no modal overlays required. */
  /** The bookshelf; `placing` starts placing that book right away. */
  showBookshelf(placing?: TFile): void {
    this.stopPicking();
    if (!this.bookshelf) {
      this.shelves ??= new BookshelfStore(this.app);
      this.bookshelf = new BookshelfScreen({
        app: this.app, store: this.store, scrapbooks: this.scrapbooks, shelves: this.shelves,
        openBook: (file) => this.showBook(file),
        onBack: () => this.returnToSearch(),
      });
      this.bookshelf.el.hidden = true;
      this.root?.appendChild(this.bookshelf.el);
    }
    this.showScreen(this.bookshelf.el);
    void this.bookshelf.show(placing);
  }

  /** Read a bound book. */
  showBook(file: TFile): void {
    this.stopPicking();
    if (!this.viewer) {
      this.viewer = new BookViewer({
        app: this.app, scrapbooks: this.scrapbooks, store: this.store,
        onBack: () => this.showBookshelf(),
        edit: (book) => this.openScrapbook(book),
        move: (book) => this.showBookshelf(book),
      });
      this.viewer.el.hidden = true;
      this.root?.appendChild(this.viewer.el);
    }
    this.showScreen(this.viewer.el);
    void this.viewer.open(file);
  }

  showProfile(name: string): void {
    if (this.root) void openProfile(this.app, this.store, name, this.root);
  }

  /** Recall: timeline, people graph and places map. */
  showQuery(): void {
    this.stopPicking();
    if (!this.recall) {
      this.recall = new RecallScreen(
        { app: this.app, store: this.store, openMemory: this.openMemory, showProfile: (name) => this.showProfile(name) },
        () => this.returnToSearch(),
      );
      this.recall.el.hidden = true;
      this.root?.appendChild(this.recall.el);
    }
    this.showScreen(this.recall.el);
  }

  showCreate(): void {
    this.stopPicking();
    this.showScreen(this.createScreen);
    this.focusTitle?.();
  }

  /** Show the search page, keeping any filters and results already on it. */
  returnToSearch(): void {
    if (!this.searchScreen?.hidden) return;
    if (this.createScreen?.hidden === false) { this.showSearch(); return; }
    this.stopPicking();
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
    return matches(memoryRecord(memory), this.filters);
  }

  private async renderResults(): Promise<void> {
    if (!this.resultsWindow) return;
    const version = ++this.searchVersion;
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
      this.resultsWindow.appendChild(this.makeMemoryStack(sorted));
    } catch (error) {
      if (version !== this.searchVersion || !this.resultsWindow) return;
      console.error("in case i forget: memory search error", error);
      this.resultsWindow.replaceChildren(node("p", "ml-status", "Couldn't read your memories."));
    }
  }

  private makeMemoryStack(records: MemoryResult[]): HTMLDivElement {
    const stack = node("div", "ml-memory-stack");
    for (const record of records) stack.appendChild(this.makeMemoryCard(record));
    return stack;
  }

  private makeMemoryCard(record: MemoryResult): HTMLDivElement {
    // Not a <button>: Obsidian styles every button with a fixed height,
    // nowrap text and centered flex, which collapses the card layout.
    const card = node("div", "ml-memory-card");
    card.dataset.path = record.file.path;
    if (this.picking?.selected.includes(record.file.path)) card.classList.add("is-picked");
    if (this.picking?.existing?.has(record.file.path)) card.classList.add("is-included");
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
    for (const person of record.people) {
      // A person's name opens their profile card (not the memory).
      const chip = node("span", "ml-chip ml-chip--person is-link", person);
      chip.addEventListener("click", (e) => { e.stopPropagation(); this.showProfile(person); });
      chip.addEventListener("keydown", (e) => e.stopPropagation());
      chips.appendChild(chip);
    }
    for (const place of record.places) chips.appendChild(node("span", "ml-chip ml-chip--place", place));
    for (const feeling of record.feelings) chips.appendChild(node("span", "ml-chip ml-chip--feeling", feeling));
    for (const tag of record.tags) chips.appendChild(node("span", "ml-chip ml-chip--tag", `#${tag.replace(/^#/, "")}`));
    if (chips.childElementCount) body.appendChild(chips);
    card.appendChild(body);
    const check = node("span", "ml-memory-card__check");
    setIcon(check, "check");
    card.appendChild(check);
    const open = (): void => {
      if (this.picking) this.togglePicked(record.file.path);
      else this.openMemory(record.file);
    };
    card.addEventListener("click", open);
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
    });
    return card;
  }
}
