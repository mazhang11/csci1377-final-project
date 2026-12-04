import { ItemView, Notice, TAbstractFile, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { DB, MemoryStore, PROP } from "./store";
import { append, attachAutocomplete, button, field, node } from "./ui/components";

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
const splitValues = (value: string): string[] => value.split(",").map((item) => item.trim()).filter(Boolean);
const normalize = (value: string): string => value.toLocaleLowerCase().trim();
const listFromFrontmatter = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value == null ? [] : [value])
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim()).filter(Boolean);

function today(): string {
  const date = new Date();
  const pad = (number: number): string => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Cached vault reads include YAML frontmatter. Show *only* the user's note body. */
export function notesOnly(markdown: string): string {
  const body = markdown
    .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/, "")
    .replace(/^\s*#{1,6}\s+Notes\s*\r?\n?/i, "")
    .trim();
  return body
    .replace(/!\[\[([^\]]+)\]\]/g, "") // don't render image embed syntax in an excerpt
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\s*\r?\n\s*/g, " ")
    .trim();
}

function iconButton(icon: string, title: string, action: () => void): HTMLButtonElement {
  const element = node("button", "ml-icon-button");
  element.type = "button";
  element.title = title;
  element.setAttribute("aria-label", title);
  setIcon(element, icon);
  element.addEventListener("click", action);
  return element;
}

export class MemoryLaneView extends ItemView {
  private root?: HTMLDivElement;
  private createScreen?: HTMLElement;
  private searchScreen?: HTMLElement;
  private resultsWindow?: HTMLDivElement;
  private titleInput?: HTMLInputElement;
  private filters = blankFilters();
  private controls = {} as Record<FilterKey, HTMLInputElement>;
  private cached: MemoryResult[] = [];
  private searchSubmitted = false;
  private searchVersion = 0;
  private scrollFrame = 0;
  private lastFrame = 0;
  private paused = false;
  private scrollPosition = 0;
  private writing = false;
  private refreshTimer = 0;

  constructor(leaf: WorkspaceLeaf, private store: MemoryStore) { super(leaf); }

  getViewType(): string { return MEMORY_LANE_VIEW; }
  getDisplayText(): string { return "in case i forget"; }
  getIcon(): string { return "book-heart"; }

  async onOpen(): Promise<void> {
    const content = this.containerEl.children[1] as HTMLElement;
    content.replaceChildren();
    this.root = node("div", "ml-root");
    this.createScreen = this.makeCreateScreen();
    this.searchScreen = this.makeSearchScreen();
    this.searchScreen.hidden = true;
    append(this.root, this.createScreen, this.searchScreen);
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
    screen.setAttribute("aria-label", "Create a memory");
    const shell = node("div", "ml-create-shell");
    const header = node("header", "ml-create-heading");
    const heading = node("h1", "ml-display", "in case i forget");
    const book = iconButton("book-open", "Find a memory", () => this.showSearch());
    book.classList.add("ml-book-button");
    append(header, heading, book);

    const form = node("form", "ml-create-form");
    const title = field("title", { placeholder: "give this memory a name", required: true });
    this.titleInput = title.input as HTMLInputElement;
    const date = field("date", { type: "date", value: today(), required: true });
    const places = field("places", { placeholder: "where were you?" });
    const people = field("people", { placeholder: "names, separated by commas" });
    const tags = field("tags", { placeholder: "labels, separated by commas" });
    const feelings = field("feelings", { placeholder: "how did it feel?" });
    const notes = field("notes", { type: "textarea", rows: 3, placeholder: "tell the story..." });
    const photos = node("label", "ml-field ml-file-field");
    const fileLabel = node("span", "ml-field__label", "photos");
    const photoInput = node("input", "ml-field__input ml-file-input");
    photoInput.type = "file";
    photoInput.accept = "image/*";
    photoInput.multiple = true;
    append(photos, fileLabel, photoInput);

    title.root.classList.add("ml-form-full");
    notes.root.classList.add("ml-form-full");
    tags.root.classList.add("ml-form-full");
    photos.classList.add("ml-form-full");
    append(form, title.root, date.root, places.root, people.root, feelings.root, tags.root, photos, notes.root);
    const actions = node("div", "ml-create-actions ml-form-full");
    const save = button("save memory", "primary");
    save.type = "submit";
    append(actions, save);
    form.appendChild(actions);

    // Suggest values already present in the user's vault; new values remain valid.
    attachAutocomplete(this.titleInput, () => this.store.knownValues(PROP.title));
    attachAutocomplete(people.input as HTMLInputElement, () => this.store.knownValues(PROP.people), true);
    attachAutocomplete(places.input as HTMLInputElement, () => this.store.knownValues(PROP.places), true);
    attachAutocomplete(tags.input as HTMLInputElement, () => this.store.knownValues(PROP.tags), true);
    attachAutocomplete(feelings.input as HTMLInputElement, () => this.store.knownValues(PROP.feelings), true);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (this.writing) return;
      const name = title.input.value.trim();
      const day = date.input.value;
      if (!name) { new Notice("Add a title first."); title.input.focus(); return; }
      if (!day) { new Notice("Choose a date first."); date.input.focus(); return; }
      this.writing = true;
      save.disabled = true;
      save.textContent = "saving...";
      try {
        await this.store.create({
          title: name,
          date: day,
          people: splitValues(people.input.value),
          places: splitValues(places.input.value),
          tags: splitValues(tags.input.value),
          feelings: splitValues(feelings.input.value),
          photos: Array.from(photoInput.files ?? []),
          notes: notes.input.value,
        });
        form.reset();
        date.input.value = today();
        new Notice("Memory saved ♡");
        title.input.focus();
      } catch (error) {
        console.error("in case i forget: couldn't save memory", error);
        new Notice(`Couldn't save memory: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        this.writing = false;
        save.disabled = false;
        save.textContent = "save memory";
      }
    });

    append(shell, header, form);
    screen.appendChild(shell);
    return screen;
  }

  private makeSearchScreen(): HTMLElement {
    const screen = node("section", "ml-search-screen");
    screen.setAttribute("aria-label", "Find a memory");
    const top = node("header", "ml-search-heading");
    const back = iconButton("arrow-left", "Back to add a memory", () => this.showCreate());
    const headline = node("h1", "ml-display", "let's find a memory");
    const newMemory = iconButton("plus", "Add a new memory", () => this.showCreate());
    append(top, back, headline, newMemory);

    const layout = node("div", "ml-search-layout");
    const filters = node("form", "ml-search-form");
    const definitions: Array<[FilterKey, string, string, "search" | "date" | "text"]> = [
      ["keyword", "keyword", "a word, a feeling, a title", "search"],
      ["from", "from", "", "date"],
      ["to", "to", "", "date"],
      ["people", "people", "who was there?", "text"],
      ["places", "places", "where were you?", "text"],
      ["feelings", "feelings", "how did it feel?", "text"],
      ["tags", "tags", "any labels?", "text"],
    ];
    const dateRow = node("div", "ml-search-date-row");
    for (const [key, name, placeholder, type] of definitions) {
      const control = field(name, { placeholder, type, value: this.filters[key] });
      const input = control.input as HTMLInputElement;
      this.controls[key] = input;
      input.addEventListener("input", () => { this.filters[key] = input.value; });
      if (key === "from" || key === "to") dateRow.appendChild(control.root);
      else filters.appendChild(control.root);
      if (key === "keyword") filters.appendChild(dateRow);
      if (key === "keyword") {
        attachAutocomplete(input, () => [...this.cached.map((m) => m.title),
          ...this.store.knownValues(PROP.people), ...this.store.knownValues(PROP.places),
          ...this.store.knownValues(PROP.tags), ...this.store.knownValues(PROP.feelings)]);
      } else if (key in LIST_PROP) {
        const prop = LIST_PROP[key as ListKey];
        attachAutocomplete(input, () => this.store.knownValues(prop), true);
      }
    }
    const actions = node("div", "ml-search-actions");
    const find = button("find memories", "primary");
    find.type = "submit";
    const reset = button("clear", "quiet", () => {
      this.filters = blankFilters();
      for (const key of Object.keys(this.controls) as FilterKey[]) this.controls[key].value = "";
      this.searchSubmitted = false;
      void this.renderResults();
    });
    append(actions, find, reset);
    filters.appendChild(actions);
    filters.addEventListener("submit", (event) => {
      event.preventDefault();
      this.searchSubmitted = true;
      void this.renderResults();
    });

    this.resultsWindow = node("div", "ml-results-window");
    this.resultsWindow.setAttribute("aria-label", "Your memories, newest first");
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
    append(screen, top, layout);
    return screen;
  }

  /** Called by the plugin's New memory command, no modal overlays required. */
  showCreate(): void {
    this.stopCarousel();
    if (this.createScreen) this.createScreen.hidden = false;
    if (this.searchScreen) this.searchScreen.hidden = true;
    this.titleInput?.focus();
  }

  showSearch(): void {
    if (this.createScreen) this.createScreen.hidden = true;
    if (this.searchScreen) this.searchScreen.hidden = false;
    this.searchSubmitted = false;
    this.filters = blankFilters();
    for (const key of Object.keys(this.controls) as FilterKey[]) this.controls[key].value = "";
    void this.renderResults();
  }

  private async readMemory(file: TFile): Promise<MemoryResult> {
    const fm = (this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
    const raw = await this.app.vault.cachedRead(file);
    let photo: TFile | undefined;
    for (const link of listFromFrontmatter(fm[PROP.photos])) {
      const name = link.replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0];
      const path = `${file.parent?.path ?? ""}/${name}`;
      const candidate = this.app.vault.getAbstractFileByPath(path);
      if (candidate instanceof TFile) { photo = candidate; break; }
    }
    return {
      file,
      title: typeof fm[PROP.title] === "string" ? fm[PROP.title] as string : file.basename,
      date: typeof fm[PROP.date] === "string" ? fm[PROP.date] as string : "",
      people: listFromFrontmatter(fm[PROP.people]),
      places: listFromFrontmatter(fm[PROP.places]),
      tags: listFromFrontmatter(fm[PROP.tags]),
      feelings: listFromFrontmatter(fm[PROP.feelings]),
      notes: notesOnly(raw),
      photo,
    };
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
    card.setAttribute("aria-label", `Open memory ${record.title}`);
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
    // Only the actual notes appear in the small text: no YAML or other metadata.
    if (record.notes) body.appendChild(node("p", "ml-memory-notes", record.notes.slice(0, 280)));
    const chips = node("div", "ml-memory-chips");
    for (const person of record.people) chips.appendChild(node("span", "ml-chip ml-chip--person", person));
    for (const feeling of record.feelings) chips.appendChild(node("span", "ml-chip ml-chip--feeling", feeling));
    for (const tag of record.tags) chips.appendChild(node("span", "ml-chip ml-chip--tag", `#${tag.replace(/^#/, "")}`));
    if (chips.childElementCount) body.appendChild(chips);
    card.appendChild(body);
    const open = (): void => { void this.app.workspace.openLinkText(record.file.path, "", false); };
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
