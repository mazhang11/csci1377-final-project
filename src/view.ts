import { ItemView, Notice, TFile, WorkspaceLeaf } from "obsidian";
import { MemoryStore, PROP } from "./store";
import { append, button, eyebrow, field, node, ornament, panel, pill } from "./ui/components";

export const MEMORY_LANE_VIEW = "icif-memory-lane";

type FilterKey = "keyword" | "from" | "to" | "people" | "places" | "tags";
interface Filters {
  keyword: string;
  from: string;
  to: string;
  people: string;
  places: string;
  tags: string;
}
interface MemoryResult {
  file: TFile;
  title: string;
  date: string;
  people: string[];
  places: string[];
  tags: string[];
  notes: string;
  photo?: TFile;
}

const emptyFilters = (): Filters => ({ keyword: "", from: "", to: "", people: "", places: "", tags: "" });
const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value ? [value] : [])
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter(Boolean);
const normalize = (value: string): string => value.toLocaleLowerCase().trim();
const splitValues = (value: string): string[] => value.split(",").map((v) => v.trim()).filter(Boolean);
const tokens = (value: string): string[] => splitValues(value).map(normalize);
const matchesAll = (items: string[], query: string): boolean =>
  tokens(query).every((term) => items.some((value) => normalize(value).includes(term)));

function localToday(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export class MemoryLaneView extends ItemView {
  private root?: HTMLDivElement;
  private story?: HTMLDivElement;
  private results?: HTMLDivElement;
  private resultCount?: HTMLSpanElement;
  private overlay?: HTMLDivElement;
  private controls = {} as Record<FilterKey, HTMLInputElement>;
  private filters = emptyFilters();
  private searchVersion = 0;
  private isSearching = false;

  constructor(leaf: WorkspaceLeaf, private store: MemoryStore) {
    super(leaf);
  }

  getViewType(): string { return MEMORY_LANE_VIEW; }
  getDisplayText(): string { return "Memory lane"; }
  getIcon(): string { return "book-open"; }

  async onOpen(): Promise<void> {
    const content = this.containerEl.children[1] as HTMLElement;
    content.replaceChildren();
    this.root = node("div", "ml-root");
    this.story = node("div", "ml-story");
    append(this.story, this.makeIntro(), this.makeSearch());
    append(this.root, this.story);
    content.appendChild(this.root);

    // A note saved from the classic modal or another plugin should also show up.
    this.registerEvent(this.app.vault.on("create", () => this.refreshIfVisible()));
    this.registerEvent(this.app.vault.on("delete", () => this.refreshIfVisible()));
    this.registerEvent(this.app.metadataCache.on("changed", () => this.refreshIfVisible()));
    await this.renderResults();
  }

  async onClose(): Promise<void> {
    ++this.searchVersion;
    this.overlay?.remove();
    this.root?.remove();
    this.root = undefined;
  }

  private refreshIfVisible(): void {
    if (this.story?.classList.contains("ml-story--search") && !this.isSearching) {
      void this.renderResults();
    }
  }

  private makeIntro(): HTMLElement {
    const section = node("section", "ml-screen ml-screen--intro");
    section.setAttribute("aria-label", "Memory lane welcome");

    const sky = node("div", "ml-watercolor", "");
    sky.setAttribute("aria-hidden", "true");
    ["one", "two", "three", "four"].forEach((variant) => {
      sky.appendChild(node("div", `ml-wash ml-wash--${variant}`));
    });

    const header = node("div", "ml-intro-header");
    append(header, node("span", "ml-signature", "jjammory lane"));
    const introAdd = button("+ new memory", "quiet", () => this.openComposer());
    introAdd.setAttribute("aria-label", "Add a new memory");
    header.appendChild(introAdd);

    const center = node("div", "ml-intro-center");
    const title = node("h1", "ml-intro-title");
    title.append("what do you want", document.createElement("br"), "to ");
    title.appendChild(node("strong", "", "remember?"));
    const link = node("button", "ml-journey");
    link.type = "button";
    append(link, node("span", "", "take a trip down"), node("span", "", "memory lane"));
    link.setAttribute("aria-label", "Take a trip down memory lane");
    link.addEventListener("click", () => this.enterSearch());
    append(center, title, link);
    const foot = node("p", "ml-intro-foot", "a little place to keep what matters");
    append(section, sky, header, center, foot);
    return section;
  }

  private makeSearch(): HTMLElement {
    const screen = node("section", "ml-screen ml-screen--search");
    screen.setAttribute("aria-label", "Find your memories");

    const header = node("header", "ml-toolbar");
    const back = button("←  the beginning", "quiet", () => this.leaveSearch());
    back.classList.add("ml-back");
    const searchAdd = button("+ new memory", "primary", () => this.openComposer());
    searchAdd.setAttribute("aria-label", "Add a new memory");
    append(header, back, node("span", "ml-signature", "jjammory lane"), searchAdd);

    const container = node("div", "ml-content");
    const titleBlock = node("div", "ml-page-heading");
    append(titleBlock,
      eyebrow("YOUR OWN LITTLE ARCHIVE"),
      node("h2", "ml-display", "let's find a memory."),
      node("p", "ml-subtitle", "Search for the people, places, and moments you never want to forget.")
    );

    const columns = node("div", "ml-columns");
    const formPaper = panel("ml-filter-paper");
    const form = node("form", "ml-search-form");
    const topLine = node("div", "ml-paper-heading");
    append(topLine, node("h3", "", "What comes to mind?"), ornament("✶"));
    form.appendChild(topLine);

    const definitions: Array<[FilterKey, string, string, "text" | "search" | "date"]> = [
      ["keyword", "A word or feeling", "summer, first day, late-night...", "search"],
      ["from", "From", "", "date"],
      ["to", "To", "", "date"],
      ["people", "People", "names, separated by commas", "text"],
      ["places", "Places", "cities or favorite corners", "text"],
      ["tags", "Tags", "travel, school, family...", "text"],
    ];
    const dates = node("div", "ml-date-pair");
    for (const [key, label, placeholder, type] of definitions) {
      const control = field(label, { placeholder, type, value: this.filters[key] });
      this.controls[key] = control.input as HTMLInputElement;
      control.input.addEventListener("input", () => { this.filters[key] = control.input.value; });
      if (key === "from" || key === "to") dates.appendChild(control.root);
      else form.appendChild(control.root);
      if (key === "keyword") form.appendChild(dates);
    }

    const actions = node("div", "ml-search-actions");
    const submit = button("find my memories  ↗", "primary");
    submit.type = "submit";
    const reset = button("clear", "ink", () => {
      this.filters = emptyFilters();
      for (const key of Object.keys(this.controls) as FilterKey[]) this.controls[key].value = "";
      void this.renderResults();
    });
    append(actions, submit, reset);
    form.appendChild(actions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.renderResults();
    });
    formPaper.appendChild(form);

    const resultPanel = node("section", "ml-results-panel");
    const resultHeader = node("div", "ml-results-heading");
    const heading = node("div", "");
    append(heading, eyebrow("FRAGMENTS OF YOUR LIFE"), node("h3", "", "your memories"));
    this.resultCount = node("span", "ml-result-count", "");
    append(resultHeader, heading, this.resultCount);
    this.results = node("div", "ml-results");
    append(resultPanel, resultHeader, this.results);

    append(columns, formPaper, resultPanel);
    append(container, titleBlock, columns);
    append(screen, header, container);
    return screen;
  }

  enterSearch(): void {
    this.story?.classList.add("ml-story--search");
    void this.renderResults();
  }

  private leaveSearch(): void {
    this.story?.classList.remove("ml-story--search");
  }

  private async readMemory(file: TFile): Promise<MemoryResult> {
    const fm = (this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
    const notes = await this.app.vault.cachedRead(file);
    const rawTitle = fm[PROP.title];
    const photoRaw = strings(fm[PROP.photos]);
    let photo: TFile | undefined;
    for (const raw of photoRaw) {
      const fileName = raw.replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0];
      const path = `${file.parent?.path ?? ""}/${fileName}`;
      const candidate = this.app.vault.getAbstractFileByPath(path);
      if (candidate instanceof TFile) { photo = candidate; break; }
    }
    return {
      file,
      title: typeof rawTitle === "string" ? rawTitle : file.basename,
      date: String(fm[PROP.date] ?? ""),
      people: strings(fm[PROP.people]),
      places: strings(fm[PROP.places]),
      tags: strings(fm[PROP.tags]),
      notes,
      photo,
    };
  }

  private applies(result: MemoryResult): boolean {
    const f = this.filters;
    if (f.from && (!result.date || result.date < f.from)) return false;
    if (f.to && (!result.date || result.date > f.to)) return false;
    if (!matchesAll(result.people, f.people)) return false;
    if (!matchesAll(result.places, f.places)) return false;
    if (!matchesAll(result.tags, f.tags)) return false;
    const haystack = normalize([
      result.title, result.date, result.notes,
      ...result.people, ...result.places, ...result.tags
    ].join(" "));
    return normalize(f.keyword).split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
  }

  private async renderResults(): Promise<void> {
    if (!this.results) return;
    const version = ++this.searchVersion;
    this.isSearching = true;
    this.results.replaceChildren(node("p", "ml-loading", "gathering your memories…"));
    try {
      const records = await Promise.all(this.store.memoryFiles().map((file) => this.readMemory(file)));
      if (version !== this.searchVersion || !this.results) return;
      const matched = records.filter((record) => this.applies(record))
        .sort((a, b) => b.date.localeCompare(a.date));
      this.resultCount!.textContent = `${matched.length} found`;
      this.results.replaceChildren();
      if (matched.length === 0) {
        this.results.appendChild(this.makeEmpty(records.length === 0));
      } else {
        const grid = node("div", "ml-memory-grid");
        for (const [i, record] of matched.entries()) grid.appendChild(this.makeMemoryCard(record, i));
        this.results.appendChild(grid);
      }
    } catch (error) {
      if (version !== this.searchVersion || !this.results) return;
      console.error("ICIF memory search failed:", error);
      this.results.replaceChildren(node("p", "ml-error", "Couldn't read your memories. Check the developer console for details."));
    } finally {
      if (version === this.searchVersion) this.isSearching = false;
    }
  }

  private makeEmpty(noMemories: boolean): HTMLElement {
    const wrap = panel("ml-empty");
    append(wrap, ornament("✿"),
      node("h4", "", noMemories ? "a blank page is a beginning." : "nothing turned up this time."),
      node("p", "", noMemories
        ? "You haven't saved any memories yet. Start with a moment you love."
        : "Try a different word, a broader date range, or fewer filters."));
    wrap.appendChild(noMemories
      ? button("+ write your first memory", "primary", () => this.openComposer())
      : button("clear the filters", "outline", () => {
          this.filters = emptyFilters();
          for (const key of Object.keys(this.controls) as FilterKey[]) this.controls[key].value = "";
          void this.renderResults();
        }));
    return wrap;
  }

  private makeMemoryCard(record: MemoryResult, index: number): HTMLElement {
    const card = node("button", `ml-memory-card ml-memory-card--${index % 3}`);
    card.type = "button";
    card.setAttribute("aria-label", `Open memory: ${record.title}`);
    const picture = node("div", "ml-memory-photo");
    if (record.photo) {
      const img = node("img", "");
      img.src = this.app.vault.getResourcePath(record.photo);
      img.alt = `Photo for ${record.title}`;
      picture.appendChild(img);
    } else {
      append(picture, ornament(index % 2 ? "✻" : "❋"), node("span", "", "a moment in time"));
    }
    const body = node("div", "ml-memory-card__body");
    append(body,
      node("span", "ml-memory-date", record.date || "undated"),
      node("h4", "", record.title),
      node("p", "ml-memory-excerpt", record.notes.replace(/^# Notes\s*/i, "").trim().slice(0, 95) || "A memory worth keeping."));
    const chips = node("div", "ml-card-chips");
    [...record.places, ...record.people, ...record.tags].slice(0, 3).forEach((name) => chips.appendChild(pill(name)));
    body.appendChild(chips);
    append(card, picture, body);
    card.addEventListener("click", () => { void this.app.workspace.openLinkText(record.file.path, "", false); });
    return card;
  }

  /** Open the shared styled memory form. Storage still goes through Max's MemoryStore. */
  openComposer(): void {
    if (!this.root) {
      new Notice("Open Memory lane before creating a memory.");
      return;
    }
    if (this.overlay) return;
    const layer = node("div", "ml-modal-layer");
    const backdrop = node("button", "ml-modal-backdrop");
    backdrop.type = "button";
    backdrop.setAttribute("aria-label", "Close new memory form");
    backdrop.addEventListener("click", () => this.closeComposer());
    const paper = panel("ml-compose-paper");
    paper.setAttribute("role", "dialog");
    paper.setAttribute("aria-modal", "true");
    paper.setAttribute("aria-label", "Create a new memory");
    const titlebar = node("div", "ml-compose-heading");
    const titleWrap = node("div", "");
    append(titleWrap, eyebrow("A MOMENT TO KEEP"), node("h2", "ml-display", "a new memory."));
    const close = button("×", "quiet", () => this.closeComposer());
    close.classList.add("ml-close");
    close.setAttribute("aria-label", "Close new memory form");
    append(titlebar, titleWrap, close);

    // Reuse exactly the same semantic fields / MemoryStore.create() contract
    // as the team's classic editor, but arrange them in a compact shared layout.
    const form = node("form", "ml-compose-form");
    const fields = node("div", "ml-compose-fields");
    const fTitle = field("Memory name", { placeholder: "The day we...", required: true });
    const fDate = field("Date", { type: "date", value: localToday(), required: true });
    const fPeople = field("People", { placeholder: "Names, separated by commas" });
    const fPlaces = field("Places", { placeholder: "A place (or a few)" });
    const fTags = field("Tags", { placeholder: "summer, friendship..." });
    const fNotes = field("Notes", { type: "textarea", rows: 3, placeholder: "Write down the details before they fade..." });
    const photos = field("Photos", { help: "Optional · add multiple pictures" });
    const fileInput = node("input", "ml-field__input ml-file-input");
    fileInput.type = "file";
    fileInput.accept = "image/*";
    fileInput.multiple = true;
    photos.input.replaceWith(fileInput);
    fTitle.root.classList.add("ml-compose-full");
    fNotes.root.classList.add("ml-compose-full");
    photos.root.classList.add("ml-compose-full");
    append(fields,
      fTitle.root,
      fDate.root, fPlaces.root,
      fPeople.root, fTags.root,
      fNotes.root, photos.root
    );
    const actions = node("div", "ml-compose-actions");
    const save = button("save memory  ↗", "primary");
    save.type = "submit";
    append(actions, button("cancel", "ink", () => this.closeComposer()), save);
    append(form, fields, actions);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const title = fTitle.input.value.trim();
      const date = fDate.input.value;
      if (!title) { new Notice("Give your memory a title first."); fTitle.input.focus(); return; }
      if (!date) { new Notice("Choose a date first."); fDate.input.focus(); return; }
      save.disabled = true;
      save.textContent = "saving your memory…";
      try {
        await this.store.create({
          title,
          date,
          people: splitValues(fPeople.input.value),
          places: splitValues(fPlaces.input.value),
          tags: splitValues(fTags.input.value),
          photos: Array.from(fileInput.files ?? []),
          notes: fNotes.input.value,
        });
        this.closeComposer();
        this.enterSearch();
        new Notice("Your memory is tucked away safely ♡");
      } catch (error) {
        console.error("ICIF couldn't save your memory:", error);
        new Notice(`Couldn't save memory: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        save.disabled = false;
        save.textContent = "save memory  ↗";
      }
    });
    append(paper, titlebar, form);
    append(layer, backdrop, paper);
    layer.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.preventDefault(); this.closeComposer(); }
    });
    this.root.appendChild(layer);
    this.overlay = layer;
    fTitle.input.focus();
  }

  private closeComposer(): void {
    this.overlay?.remove();
    this.overlay = undefined;
  }
}
