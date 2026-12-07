import { ItemView, MarkdownRenderer, Notice, TAbstractFile, TFile, ViewStateResult, WorkspaceLeaf, setIcon } from "obsidian";
import { Memory, MemoryStore } from "./store";
import { append, button, iconButton, node } from "./ui/components";
import { buildMemoryForm } from "./ui/memoryForm";

/** One memory: its details at the top, a photo gallery below, and an edit mode. */
export const MEMORY_VIEW = "icif-memory";

export class MemoryView extends ItemView {
  private path = "";
  private memory?: Memory;
  private editing = false;
  private root?: HTMLDivElement;
  private renderTimer = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private store: MemoryStore,
    private goBack: (leaf: WorkspaceLeaf) => void,
  ) { super(leaf); }

  getViewType(): string { return MEMORY_VIEW; }
  getDisplayText(): string { return this.memory?.title ?? "memory"; }
  getIcon(): string { return "image"; }

  getState(): Record<string, unknown> {
    return { ...super.getState(), path: this.path };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const path = (state as { path?: unknown } | null)?.path;
    if (typeof path === "string") this.path = path;
    this.editing = false;
    await super.setState(state, result);
    await this.render();
  }

  async onOpen(): Promise<void> {
    const content = this.containerEl.children[1] as HTMLElement;
    content.replaceChildren();
    this.root = node("div", "ml-root ml-memory-page");
    content.appendChild(this.root);

    // Re-render when this memory's note changes elsewhere (e.g. the Properties
    // panel), but never while the user is mid-edit here.
    this.registerEvent(this.app.metadataCache.on("changed", (file) => {
      if (file.path === this.path && !this.editing) this.scheduleRender();
    }));
    this.registerEvent(this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
      if (oldPath === this.path) { this.path = file.path; this.scheduleRender(); }
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (file.path === this.path) this.scheduleRender();
    }));
    await this.render();
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.renderTimer);
    this.root?.remove();
    this.root = undefined;
  }

  private scheduleRender(): void {
    window.clearTimeout(this.renderTimer);
    this.renderTimer = window.setTimeout(() => void this.render(), 200);
  }

  private async render(): Promise<void> {
    if (!this.root) return;
    const file = this.app.vault.getAbstractFileByPath(this.path);
    if (!(file instanceof TFile)) {
      this.memory = undefined;
      this.root.replaceChildren(node("p", "ml-status", "this memory no longer exists."));
      this.refreshTabTitle();
      return;
    }
    this.memory = await this.store.read(file);
    this.refreshTabTitle();
    if (!this.root) return;
    this.root.replaceChildren(this.editing ? this.makeEditScreen(this.memory) : await this.makeDetailScreen(this.memory));
  }

  /** The tab title comes from getDisplayText(); there's no public API to refresh it. */
  private refreshTabTitle(): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (this.leaf as any).updateHeader?.();
  }

  private async makeDetailScreen(memory: Memory): Promise<HTMLElement> {
    const page = node("div", "ml-memory-detail");

    // Toolbar: back on the left, edit on the right.
    const toolbar = node("div", "ml-memory-detail__toolbar");
    const back = iconButton("arrow-left", "Back to find a memory", () => this.goBack(this.leaf));
    const edit = button("", "outline", () => { this.editing = true; void this.render(); });
    edit.classList.add("ml-edit-button");
    const icon = node("span", "ml-edit-button__icon");
    setIcon(icon, "pencil");
    append(edit, icon, node("span", "", "edit memory"));
    append(toolbar, back, edit);
    page.appendChild(toolbar);

    const header = node("header", "ml-memory-detail__header");
    append(header,
      node("span", "ml-memory-date", memory.date || "undated"),
      node("h1", "ml-display", memory.title));
    page.appendChild(header);

    const details = node("dl", "ml-memory-details");
    const row = (label: string, values: string[], chipClass: string, format = (v: string) => v): void => {
      if (!values.length) return;
      const chips = node("dd", "ml-memory-chips");
      for (const value of values) chips.appendChild(node("span", `ml-chip ${chipClass}`, format(value)));
      append(details, node("dt", "ml-field__label", label), chips);
    };
    row("people", memory.people, "ml-chip--person");
    row("places", memory.places, "ml-chip--place");
    row("feelings", memory.feelings, "ml-chip--feeling");
    row("tags", memory.tags, "ml-chip--tag", (v) => `#${v.replace(/^#/, "")}`);
    if (details.childElementCount) page.appendChild(details);

    if (memory.notes) {
      const notes = node("div", "ml-memory-detail__notes markdown-rendered");
      await MarkdownRenderer.render(this.app, memory.notes, notes, memory.file.path, this);
      page.appendChild(notes);
    }

    const gallery = node("div", "ml-gallery");
    for (const photo of memory.photos) {
      const tile = node("div", "ml-gallery__item");
      tile.tabIndex = 0;
      tile.setAttribute("role", "button");
      const img = node("img");
      img.src = this.app.vault.getResourcePath(photo);
      img.alt = "";
      img.loading = "lazy";
      tile.appendChild(img);
      tile.appendChild(node("span", "ml-sr-only", `open ${photo.name}`));
      const open = (): void => { void this.app.workspace.getLeaf("tab").openFile(photo); };
      tile.addEventListener("click", open);
      tile.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      gallery.appendChild(tile);
    }
    page.appendChild(memory.photos.length ? gallery : node("p", "ml-status", "no photos yet."));
    return page;
  }

  private makeEditScreen(memory: Memory): HTMLElement {
    const screen = node("section", "ml-create-screen");
    const shell = node("div", "ml-create-shell");
    const header = node("header", "ml-create-heading");
    header.appendChild(node("h1", "ml-display", "edit memory"));
    const { form, focus } = buildMemoryForm(this.app, this.store, {
      initial: memory,
      existingPhotos: memory.photos,
      submitLabel: "save changes",
      onCancel: () => { this.editing = false; void this.render(); },
      onSubmit: async (values) => {
        await this.store.update(memory.file, values);
        new Notice("Memory updated ♡");
        this.editing = false;
        // Wait for Obsidian to re-index the note before reading it back.
        this.scheduleRender();
      },
    });
    append(shell, header, form);
    screen.appendChild(shell);
    window.setTimeout(focus, 0);
    return screen;
  }
}
