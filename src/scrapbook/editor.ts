import { ItemView, Menu, Notice, TFile, ViewStateResult, WorkspaceLeaf, getIcon, setIcon } from "obsidian";
import { MemoryStore } from "../store";
import { button, iconButton, node } from "../ui/components";
import { bindBook } from "../bookshelf/bind";
import { makeSticker } from "../stickers/maker";
import { DEFAULT_FRAME_COLOR, DEFAULT_TAPE_HEIGHT, FRAME_STYLES, FrameStyle, TAPES, framePreview, loadedTape, preloadTape, tapeMinWidth, tapePreview } from "./slices";
import { BOOK_COLORS_DARK, BOOK_COLORS_LIGHT } from "../bookshelf/layout";
import { Sticker } from "../stickers/store";
import { applyFont, fontPreviewScale } from "../fonts";
import {
  CanvasElement, Crop, DEFAULT_TEXT, FONTS, Page, PhotoElement, STAGE_H, STAGE_W, ScrapbookData, StickerElement, TapeElement, TextElement, blankPage, newId,
} from "./model";
import { closePopover, openPopover } from "./popover";
import { applyBox, applyTextStyle, photoUrl, placeCropped, renderElement, renderThumbnail } from "./render";
import { ScrapbookStore } from "./store";
import { thumbnailUrl } from "./thumbs";
import { PageMusic, muteButton } from "../music/player";
import { changeBinding, deleteScrapbook } from "./actions";

export const SCRAPBOOK_VIEW = "icif-scrapbook";

/** Something dragged from the sidebar onto the page. */
/** Where the font last picked for a text box is remembered (see lastFont). */
const LAST_FONT_KEY = "icif-last-text-font";

type SidebarDrag = { kind: "photo"; path: string } | { kind: "text"; text: string } | { kind: "sticker"; sticker: Sticker };

type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const HANDLE_DIR: Record<Handle, [number, number]> = {
  n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0], ne: [1, -1], nw: [-1, -1], se: [1, 1], sw: [-1, 1],
};
const MIN_SIZE = 30;
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 4;
const ZOOM_STEP = 1.25;
const HISTORY_LIMIT = 100;

/** Set the first icon in `names` that this Obsidian version ships. */
function icon(el: HTMLElement, ...names: string[]): void {
  const name = names.find((n) => getIcon(n)) ?? names[names.length - 1];
  setIcon(el, name);
}

type Shape = [string, Record<string, string>];

/** A roll of tape seen from the side: the roll's ring and the tape leaving it. */
function tapeRollIcon(): SVGSVGElement {
  return lineIcon([
    ["circle", { cx: "10", cy: "11", r: "7" }],
    ["circle", { cx: "10", cy: "11", r: "2.5" }],
    ["path", { d: "M10 18h11" }],
  ]);
}

/** A picture frame: a border around an opening. */
function frameIcon(): SVGSVGElement {
  return lineIcon([
    ["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }],
    ["rect", { x: "7", y: "7", width: "10", height: "10", rx: "0.5" }],
    ["path", { d: "M3 3l4 4M21 3l-4 4M21 21l-4-4M3 21l4-4" }],
  ]);
}

/** A 24px outline icon in the same style as the others. */
/**
 * Stacking icons: two overlapping squares, the one that moves filled, with an
 * arrow up (bring forward) or down (send backward).
 */
function layerIcon(up: boolean): SVGSVGElement {
  // Back square (lower left) without the part the front square covers.
  const back = "M2 10.5h3.5v5h5V20H2z";
  const front = { x: "5.5", y: "6.5", width: "9", height: "9", rx: "1" };
  const arrow: Shape[] = up
    ? [["path", { d: "M19 20V5" }], ["path", { d: "M16 8l3-3 3 3" }]]
    : [["path", { d: "M19 5v15" }], ["path", { d: "M16 17l3 3 3-3" }]];
  return lineIcon([
    ["path", up ? { d: back } : { d: back, fill: "currentColor" }],
    ["rect", up ? { ...front, fill: "currentColor" } : front],
    ...arrow,
  ]);
}

function lineIcon(shapes: Shape[]): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "24");
  svg.setAttribute("height", "24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.classList.add("svg-icon");
  const add = (tag: string, attrs: Record<string, string>): void => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  };
  for (const [tag, attrs] of shapes) add(tag, attrs);
  return svg;
}

/** Memory notes are markdown; a deep copy onto the page is plain text. */
function plainText(markdown: string): string {
  return markdown
    .replace(/!\[\[[^\]]*\]\]/g, "")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~|`)(.+?)\1/g, "$2")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** The crop that "object-fit: cover" shows: the largest centred window of the photo's shape. */
function coverCrop(imageAspect: number, boxAspect: number): Crop {
  if (boxAspect > imageAspect) {
    const h = imageAspect / boxAspect;
    return { x: 0, y: (1 - h) / 2, w: 1, h };
  }
  const w = boxAspect / imageAspect;
  return { x: (1 - w) / 2, y: 0, w, h: 1 };
}

function naturalSize(url: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || 4, h: img.naturalHeight || 3 });
    img.onerror = () => resolve({ w: 4, h: 3 });
    img.src = url;
  });
}

/**
 * The scrapbook editor: memories in a left column, a 16:9 page in the centre,
 * a floating toolbar on top and a strip of numbered pages at the bottom.
 */
export class ScrapbookView extends ItemView {
  private path = "";
  private file?: TFile;
  private data?: ScrapbookData;
  private pageIndex = 0;
  /** Everything selected, in the order it was picked. */
  private selectedIds: string[] = [];
  /** The one selected element, when exactly one is selected (handles, tips, text tools). */
  private get selectedId(): string | null {
    return this.selectedIds.length === 1 ? this.selectedIds[0] : null;
  }
  private set selectedId(id: string | null) {
    this.selectedIds = id ? [id] : [];
  }
  private editingId: string | null = null;
  /** While a group is being turned: its box at the start and the angle so far. */
  private groupSpin?: { box: { x: number; y: number; w: number; h: number }; angle: number };
  /** Photo in crop mode, if any. */
  private croppingId: string | null = null;
  private cropBefore?: { snapshot: string; crop: Crop | undefined; afterInit: string };
  private cropAspect = 1;

  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private coalesce?: { key: string; at: number };
  private saveTimer = 0;
  private dirty = false;

  private filmstripOpen = true;
  private scale = 1;
  /** User zoom on top of "fit to window" (1 = fit). */
  private zoom = 1;
  private dragPage: number | null = null;

  private root!: HTMLDivElement;
  private titleEl!: HTMLElement;
  private memoryList!: HTMLElement;
  private main!: HTMLElement;
  private toolbar!: HTMLElement;
  private wrap!: HTMLElement;
  private frame!: HTMLElement;
  private stage!: HTMLElement;
  private filmstrip!: HTMLElement;
  /** One hidden native colour input, reused by every colour button. */
  private colorInput!: HTMLInputElement;
  private onColor?: (hex: string) => void;
  private slides!: HTMLElement;
  private bookButton!: HTMLButtonElement;
  private bindingButton!: HTMLButtonElement;
  /** The title as last read from or written to disk, to notice a rename made elsewhere. */
  private savedTitle = "";
  private resizeObserver?: ResizeObserver;
  /** Songs of the memories pictured on the current page. */
  private music?: PageMusic;
  /** This is the last main-area tab the user went to: only it plays. */
  private foreground = false;

  constructor(
    leaf: WorkspaceLeaf,
    private memories: MemoryStore,
    private scrapbooks: ScrapbookStore,
    private goBack: (leaf: WorkspaceLeaf) => void,
    /** After binding ("pile" / "shelf") or saving a bound book ("view"). */
    private onBook: (leaf: WorkspaceLeaf, file: TFile, next: "view" | "pile" | "shelf") => void,
    /** Choose more memories on the search page; they come back through addMemoryPaths. */
    private pickMemories: (file: TFile, title: string, existing: string[]) => void,
  ) { super(leaf); }

  getViewType(): string { return SCRAPBOOK_VIEW; }
  getDisplayText(): string { return this.data?.title ?? "scrapbook"; }
  getIcon(): string { return "book-open"; }

  getState(): Record<string, unknown> {
    return { ...super.getState(), path: this.path };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const path = (state as { path?: unknown } | null)?.path;
    if (typeof path === "string" && path !== this.path) {
      await this.flushSave();
      this.path = path;
      await this.loadScrapbook();
    }
    await super.setState(state, result);
  }

  // ---- lifecycle -------------------------------------------------------------

  async onOpen(): Promise<void> {
    const content = this.containerEl.children[1] as HTMLElement;
    content.replaceChildren();
    content.classList.add("sb-host");
    this.buildSkeleton();
    content.appendChild(this.root);
    this.resizeObserver = new ResizeObserver(() => this.fit());
    this.resizeObserver.observe(this.wrap);
    this.registerDomEvent(this.root, "keydown", (e) => this.onKeyDown(e));

    this.music = new PageMusic(this.app, this.memories);
    const songDownloaded = (): void => this.music?.refresh();
    this.memories.songs.onDownloadEnd.add(songDownloaded);
    this.register(() => this.memories.songs.onDownloadEnd.delete(songDownloaded));
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (leaf && leaf.getRoot() === this.app.workspace.rootSplit) {
        this.foreground = leaf === this.leaf;
        this.updatePlayback();
      }
    }));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.updatePlayback()));
    this.foreground = this.app.workspace.getMostRecentLeaf() === this.leaf;

    // Deleted (from its card or the book reader): close this tab without saving.
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (!this.path || (file.path !== this.path && !this.path.startsWith(`${file.path}/`))) return;
      this.dirty = false;
      window.clearTimeout(this.saveTimer);
      this.file = undefined;
      this.leaf.detach();
    }));
    // Renamed or rebound elsewhere (the book reader): take the new title and binding.
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (file.path === this.path) void this.adoptOutsideChanges();
    }));

    if (this.path) await this.loadScrapbook();
    this.updatePlayback();
  }

  /** Music plays only while this tab is the one in front. */
  private updatePlayback(): void {
    if (this.foreground && this.containerEl.isShown()) this.music?.play();
    else this.music?.pause();
  }

  async onClose(): Promise<void> {
    this.music?.destroy();
    this.music = undefined;
    closePopover();
    this.endRolling();
    this.resizeObserver?.disconnect();
    await this.flushSave();
  }

  private async loadScrapbook(): Promise<void> {
    if (!this.root) return;
    const file = this.app.vault.getAbstractFileByPath(this.path);
    if (!(file instanceof TFile)) {
      this.file = undefined;
      this.data = undefined;
      this.stage.replaceChildren();
      this.memoryList.replaceChildren(node("p", "ml-status", "this scrapbook no longer exists."));
      this.music?.showPage(undefined);
      return;
    }
    this.file = file;
    try {
      this.data = await this.scrapbooks.read(file);
    } catch (error) {
      console.error("in case i forget: couldn't open scrapbook", error);
      new Notice("Couldn't open this scrapbook: its file isn't valid JSON.");
      return;
    }
    this.pageIndex = 0;
    this.selectedId = null;
    this.editingId = null;
    this.undoStack = [];
    this.redoStack = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (this.leaf as any).updateHeader?.();
    this.titleEl.textContent = this.data.title;
    this.savedTitle = this.data.title;
    this.showBookButtons();
    void this.renderSidebar();
    this.renderAll();
  }

  // ---- layout ----------------------------------------------------------------

  private buildSkeleton(): void {
    this.root = node("div", "ml-root sb-root");
    this.root.tabIndex = -1;

    const sidebar = node("aside", "sb-sidebar");
    const header = node("header", "sb-sidebar__header");
    const back = this.toolButton(["arrow-left"], "Back to find a memory", () => this.goBack(this.leaf));
    back.classList.add("sb-back");
    this.titleEl = node("h2", "sb-sidebar__title");
    this.titleEl.addEventListener("dblclick", () => this.startRenaming());
    const mute = muteButton(this.memories.songs, (muted) => { if (this.music) this.music.muted = muted; });
    mute.classList.add("sb-mute");
    header.append(back, this.titleEl, mute);
    this.memoryList = node("div", "sb-memories");
    // Drafts are bound into a book; a bound book's editor just saves.
    this.bookButton = button("create book", "primary", () => void this.finishBook());
    this.bookButton.classList.add("sb-book-button");
    const memoriesHead = node("div", "sb-sidebar__section");
    const addMemories = iconButton("plus", "Add memories", () => void this.addMemories());
    addMemories.classList.add("sb-sidebar__add");
    memoriesHead.append(node("span", "ml-field__label sb-sidebar__label", "memories"), addMemories);
    // Bound books: the binding (title, font, colours) is changed here,
    // separately from the pages, which are edited on the page itself.
    this.bindingButton = button("edit binding", "outline", () => void this.editBinding());
    this.bindingButton.classList.add("sb-binding-button");
    const remove = button("delete scrapbook", "quiet", () => void this.deleteScrapbook());
    remove.classList.add("sb-delete-button");
    const actions = node("div", "sb-sidebar__actions");
    actions.append(this.bindingButton, this.bookButton, remove);
    sidebar.append(header, memoriesHead, this.memoryList, actions);

    this.main = node("main", "sb-main");
    this.toolbar = node("div", "sb-toolbar");
    this.wrap = node("div", "sb-stage-wrap");
    this.frame = node("div", "sb-frame");
    this.stage = node("div", "sb-stage sb-stage--live");
    this.stage.style.width = `${STAGE_W}px`;
    this.stage.style.height = `${STAGE_H}px`;
    this.frame.appendChild(this.stage);
    this.wrap.appendChild(this.frame);

    // Rolling out tape: the next press anywhere on the page starts it.
    this.wrap.addEventListener("pointerdown", (e) => {
      if (!this.rolling || e.button !== 0) return;
      e.stopPropagation();
      this.startRoll(e);
    }, { capture: true });
    // Click on empty page area or the grey space around it: deselect (and end
    // text editing / cropping). Elements and handles stop propagation.
    // Dragging there draws a selection rectangle (Ctrl/Cmd/Shift adds to the selection).
    this.wrap.addEventListener("pointerdown", (e) => {
      if (e.target !== this.stage && e.target !== this.frame && e.target !== this.wrap) return;
      this.root.focus({ preventScroll: true });
      if (this.editingId) this.stopEditing();
      if (this.croppingId) this.finishCrop();
      if (e.button !== 0) { this.select(null); return; }
      this.startMarquee(e);
    });
    // Ctrl/Cmd + scroll wheel, or trackpad pinch, zooms around the pointer.
    this.wrap.addEventListener("wheel", (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.01), e);
    }, { passive: false });

    this.filmstrip = node("div", "sb-filmstrip");
    const toggle = this.toolButton(["chevron-down"], "Hide pages", () => {
      this.filmstripOpen = !this.filmstripOpen;
      // The page keeps the strip's space reserved, so it doesn't move.
      this.renderFilmstrip();
    });
    toggle.classList.add("sb-filmstrip__toggle");
    this.slides = node("div", "sb-filmstrip__slides");
    this.filmstrip.append(toggle, this.slides);

    // Lives outside the toolbar: the toolbar redraws on every change, which
    // would otherwise remove the input (and its open picker) mid-pick.
    this.colorInput = node("input", "sb-color-input");
    this.colorInput.type = "color";
    this.colorInput.tabIndex = -1;
    this.colorInput.addEventListener("input", () => this.onColor?.(this.colorInput.value));

    this.main.append(this.wrap, this.toolbar, this.filmstrip, this.colorInput);
    this.root.append(sidebar, this.main);
  }

  /** Scale the 1600x900 stage to the largest size that fits between the bars. */
  private fit(): void {
    if (!this.wrap) return;
    const styles = getComputedStyle(this.wrap);
    const padX = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight);
    const padY = parseFloat(styles.paddingTop) + parseFloat(styles.paddingBottom);
    const width = this.wrap.offsetWidth - padX;
    const height = this.wrap.offsetHeight - padY;
    if (width <= 0 || height <= 0) return;
    this.scale = Math.min(width / STAGE_W, height / STAGE_H) * this.zoom;
    this.frame.style.width = `${STAGE_W * this.scale}px`;
    this.frame.style.height = `${STAGE_H * this.scale}px`;
    this.stage.style.transform = `scale(${this.scale})`;
    this.stage.style.setProperty("--sb-inv", String(1 / this.scale));
  }

  /** Zoom the page, keeping the point under `anchor` (default: view centre) still. */
  private setZoom(zoom: number, anchor?: { clientX: number; clientY: number }): void {
    const next = clamp(zoom, ZOOM_MIN, ZOOM_MAX);
    if (Math.abs(next - this.zoom) < 1e-3) return;
    const wrapRect = this.wrap.getBoundingClientRect();
    const point = anchor ?? { clientX: wrapRect.left + wrapRect.width / 2, clientY: wrapRect.top + wrapRect.height / 2 };
    const before = this.toStage(point);
    this.zoom = next;
    this.fit();
    const frameRect = this.frame.getBoundingClientRect();
    this.wrap.scrollLeft += frameRect.left + before.x * this.scale - point.clientX;
    this.wrap.scrollTop += frameRect.top + before.y * this.scale - point.clientY;
  }

  private toStage(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const rect = this.frame.getBoundingClientRect();
    return { x: (e.clientX - rect.left) / this.scale, y: (e.clientY - rect.top) / this.scale };
  }

  // ---- model helpers ---------------------------------------------------------

  private page(): Page {
    return this.data!.pages[this.pageIndex];
  }

  private find(id: string | null): CanvasElement | undefined {
    return id ? this.data?.pages[this.pageIndex]?.elements.find((e) => e.id === id) : undefined;
  }

  private selected(): CanvasElement | undefined {
    return this.find(this.selectedId);
  }

  private snapshot(): string {
    return JSON.stringify(this.data!.pages);
  }

  /**
   * Record an undo step before a change. Calls sharing a `key` within a
   * second (dragging a colour slider, nudging with arrows) merge into one step.
   */
  private checkpoint(key?: string): void {
    const now = Date.now();
    if (key && this.coalesce?.key === key && now - this.coalesce.at < 1000) {
      this.coalesce.at = now;
      return;
    }
    this.coalesce = key ? { key, at: now } : undefined;
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
  }

  /** Apply a change to the current scrapbook: undo step, redraw, save. */
  private change(fn: () => void, key?: string): void {
    if (!this.data) return;
    this.checkpoint(key);
    fn();
    this.renderStage();
    this.committed();
  }

  /** After any change: refresh the toolbar and page previews, then autosave. */
  private committed(): void {
    this.renderToolbar();
    this.renderFilmstrip();
    this.scheduleSave();
  }

  private restore(snapshot: string): void {
    this.data!.pages = JSON.parse(snapshot) as Page[];
    this.pageIndex = Math.min(this.pageIndex, this.data!.pages.length - 1);
    this.editingId = null;
    this.croppingId = null;
    this.cropBefore = undefined;
    this.selectedIds = this.selectedIds.filter((id) => this.find(id));
    this.coalesce = undefined;
    this.renderStage();
    this.committed();
  }

  private undo(): void {
    const previous = this.undoStack.pop();
    if (!previous) return;
    this.redoStack.push(this.snapshot());
    this.restore(previous);
  }

  private redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.snapshot());
    this.restore(next);
  }

  private scheduleSave(): void {
    this.dirty = true;
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.flushSave(), 500);
  }

  private async flushSave(): Promise<void> {
    window.clearTimeout(this.saveTimer);
    if (!this.dirty || !this.file || !this.data) return;
    this.dirty = false;
    try {
      await this.scrapbooks.save(this.file, this.data);
    } catch (error) {
      this.dirty = true;
      console.error("in case i forget: couldn't save scrapbook", error);
      new Notice("Couldn't save the scrapbook. Your changes are still open here.");
    }
  }

  // ---- rendering -------------------------------------------------------------

  private renderAll(): void {
    this.renderStage();
    this.renderToolbar();
    this.renderFilmstrip();
    this.fit();
  }

  private renderStage(): void {
    if (!this.data) return;
    const page = this.page();
    this.stage.replaceChildren();
    this.stage.style.background = page.background;
    for (const item of page.elements) {
      if (item.type === "tape") void preloadTape(item.tape);
      const el = renderElement(this.app, item);
      el.addEventListener("pointerdown", (e) => this.onElementPointerDown(e, item.id));
      if (item.type === "text") {
        el.addEventListener("dblclick", () => this.startEditing(item.id));
      } else {
        el.addEventListener("dblclick", () => void this.startCrop(item.id));
        if (item.id === this.croppingId) el.style.visibility = "hidden";
      }
      this.stage.appendChild(el);
    }
    this.measureText();
    if (this.editingId) this.beginTextEditing();
    this.renderSelection();
    // Follows the page and the photos on it (cheap when the memories pictured are unchanged).
    this.music?.showPage(page);
  }

  /** Text boxes size to their content; record the measured height. */
  private measureText(): void {
    for (const item of this.page().elements) {
      if (item.type !== "text") continue;
      const el = this.elementDom(item.id);
      if (el && el.offsetHeight) item.h = el.offsetHeight;
    }
  }

  private elementDom(id: string): HTMLElement | null {
    return this.stage.querySelector<HTMLElement>(`.sb-el[data-id="${id}"]`);
  }

  /** Move/resize an element in place during a drag, without a full redraw. */
  private updateElementDom(item: CanvasElement, redrawSelection = true): void {
    const el = this.elementDom(item.id);
    if (!el) return;
    applyBox(el, item);
    if (item.type === "text") {
      const text = el.querySelector<HTMLElement>(".sb-el__text");
      if (text) applyTextStyle(text, item);
      if (el.offsetHeight) item.h = el.offsetHeight;
    }
    if (redrawSelection) this.renderSelection();
  }

  private renderSelection(): void {
    this.stage.querySelectorAll(".sb-selection, .sb-crop, .sb-photo-tip").forEach((el) => el.remove());
    if (this.selectedIds.length > 1) { this.renderGroupSelection(); return; }
    const item = this.selected();
    if (!item) return;
    if (item.type === "photo" && item.id === this.croppingId) {
      this.renderCrop(item);
      this.renderPhotoTip(item);
      return;
    }
    const box = node("div", "sb-selection");
    box.style.left = `${item.x}px`;
    box.style.top = `${item.y}px`;
    box.style.width = `${item.w}px`;
    box.style.height = `${item.h}px`;
    box.style.transform = item.rotation ? `rotate(${item.rotation}deg)` : "";
    if (item.id === this.editingId) box.classList.add("is-editing");

    // Text: side handles change wrapping width, corners scale the text.
    // Stickers are finished units: corners only, proportions kept.
    // Tape: corners scale it, sides lengthen it (its height stays).
    const handles: Handle[] = item.type === "text" || item.type === "tape"
      ? ["nw", "ne", "se", "sw", "e", "w"]
      : item.type === "sticker"
        ? ["nw", "ne", "se", "sw"]
        : ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
    for (const handle of handles) {
      const h = node("div", `sb-handle sb-handle--${handle}`);
      h.addEventListener("pointerdown", (e) => this.startResize(e, handle));
      box.appendChild(h);
    }
    const rotate = node("div", "sb-handle sb-handle--rotate");
    icon(rotate, "rotate-cw", "refresh-cw");
    rotate.addEventListener("pointerdown", (e) => this.startRotate(e));
    box.appendChild(rotate);
    this.stage.appendChild(box);
    if (item.type === "photo") this.renderPhotoTip(item);
  }

  /** Several elements selected: an outline on each and a dashed box around them all. */
  private renderGroupSelection(): void {
    const items = this.selectedItems();
    for (const item of items) {
      const box = node("div", "sb-selection sb-selection--member");
      box.style.left = `${item.x}px`;
      box.style.top = `${item.y}px`;
      box.style.width = `${item.w}px`;
      box.style.height = `${item.h}px`;
      box.style.transform = item.rotation ? `rotate(${item.rotation}deg)` : "";
      this.stage.appendChild(box);
    }
    // While turning, the box turns with the group instead of growing around it.
    const b = this.groupSpin?.box ?? boundsOf(items);
    if (!b) return;
    const group = node("div", "sb-selection sb-selection--group");
    group.style.left = `${b.x}px`;
    group.style.top = `${b.y}px`;
    group.style.width = `${b.w}px`;
    group.style.height = `${b.h}px`;
    if (this.groupSpin) group.style.transform = `rotate(${this.groupSpin.angle}deg)`;
    const rotate = node("div", "sb-handle sb-handle--rotate");
    icon(rotate, "rotate-cw", "refresh-cw");
    rotate.addEventListener("pointerdown", (e) => this.startGroupRotate(e));
    group.appendChild(rotate);
    this.stage.appendChild(group);
  }

  /** Turn every selected element together around the group's centre. */
  private startGroupRotate(e: PointerEvent): void {
    const items = this.selectedItems();
    const box = boundsOf(items);
    if (!box || e.button !== 0) return;
    this.root.focus({ preventScroll: true });
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const start = items.map((item) => ({ item, x: item.x + item.w / 2, y: item.y + item.h / 2, r: item.rotation || 0 }));
    let moved = false;
    this.trackDrag(e, (ev) => {
      if (!moved) { this.checkpoint(); moved = true; }
      const p = this.toStage(ev);
      // The handle sits above the box, so straight up is no turn.
      let angle = (Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI + 90;
      if (ev.shiftKey) {
        angle = Math.round(angle / 15) * 15;
      } else {
        const nearest = Math.round(angle / 90) * 90;
        if (Math.abs(angle - nearest) < 4) angle = nearest;
      }
      angle = ((angle + 540) % 360) - 180;
      const rad = (angle * Math.PI) / 180;
      const cos = Math.cos(rad), sin = Math.sin(rad);
      for (const s0 of start) {
        const dx = s0.x - cx, dy = s0.y - cy;
        const nx = cx + dx * cos - dy * sin;
        const ny = cy + dx * sin + dy * cos;
        s0.item.x = nx - s0.item.w / 2;
        s0.item.y = ny - s0.item.h / 2;
        const r = ((s0.r + angle + 540) % 360) - 180;
        s0.item.rotation = Math.round(r * 10) / 10;
        this.updateElementDom(s0.item, false);
      }
      this.groupSpin = { box, angle };
      this.renderSelection();
    }, () => {
      this.groupSpin = undefined;
      this.renderSelection();
      if (moved) this.committed();
    });
  }

  // ---- crop ------------------------------------------------------------------

  /**
   * Small floating bar above a selected photo: a crop button, or while
   * cropping, "done" and "reset". It sits above the photo's (rotated)
   * bounding box, or below it near the top of the page, and stays upright.
   */
  private renderPhotoTip(item: PhotoElement): void {
    const tip = node("div", "sb-photo-tip");
    tip.addEventListener("pointerdown", (e) => e.stopPropagation());
    const rad = (item.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    // Box to clear: the photo's frame, or while cropping the whole (dimmed) photo.
    let w = item.w, h = item.h, ox = 0, oy = 0;
    if (item.id === this.croppingId && item.crop) {
      w = item.w / item.crop.w;
      h = item.h / item.crop.h;
      ox = -item.crop.x * w + w / 2 - item.w / 2; // photo centre relative to frame centre (local)
      oy = -item.crop.y * h + h / 2 - item.h / 2;
    }
    const halfH = Math.abs((w / 2) * sin) + Math.abs((h / 2) * cos);
    const cx = item.x + item.w / 2 + ox * cos - oy * sin;
    const cy = item.y + item.h / 2 + ox * sin + oy * cos;
    const above = cy - halfH > 70;
    tip.classList.toggle("is-below", !above);
    tip.style.left = `${cx}px`;
    tip.style.top = `${above ? cy - halfH : cy + halfH}px`;
    if (item.id === this.croppingId) {
      tip.append(
        this.toolButton(["check"], "Done cropping", () => this.finishCrop()),
        this.toolButton(["rotate-ccw", "undo-2"], "Reset crop", () => this.resetCrop()),
      );
    } else {
      tip.append(
        this.toolButton(["crop"], "Crop photo", () => void this.startCrop(item.id)),
        this.frameButton(item.id),
      );
    }
    this.stage.appendChild(tip);
  }

  /** Crop mode: the whole photo dimmed, with the crop window at full strength. */
  private renderCrop(item: PhotoElement): void {
    const url = photoUrl(this.app, item.src);
    const crop = item.crop;
    if (!url || !crop) return;
    const wrap = node("div", "sb-crop");
    wrap.style.left = `${item.x}px`;
    wrap.style.top = `${item.y}px`;
    wrap.style.width = `${item.w}px`;
    wrap.style.height = `${item.h}px`;
    wrap.style.transform = item.rotation ? `rotate(${item.rotation}deg)` : "";

    // The full image, positioned in the window's local coordinates.
    const imgW = item.w / crop.w;
    const imgH = item.h / crop.h;
    const ghost = node("img", "sb-crop__ghost");
    ghost.src = url;
    ghost.draggable = false;
    ghost.style.left = `${-crop.x * imgW}px`;
    ghost.style.top = `${-crop.y * imgH}px`;
    ghost.style.width = `${imgW}px`;
    ghost.style.height = `${imgH}px`;

    const win = node("div", "sb-crop__window");
    const inner = node("img");
    inner.src = url;
    inner.draggable = false;
    placeCropped(inner, crop);
    win.appendChild(inner);

    // Drag the photo (inside or outside the window) to move it under the window.
    ghost.addEventListener("pointerdown", (e) => this.startCropPan(e));
    win.addEventListener("pointerdown", (e) => this.startCropPan(e));
    wrap.append(ghost, win);
    for (const handle of Object.keys(HANDLE_DIR) as Handle[]) {
      const h = node("div", `sb-crop-handle sb-crop-handle--${handle}`);
      h.addEventListener("pointerdown", (e) => this.startCropResize(e, handle));
      wrap.appendChild(h);
    }
    this.stage.appendChild(wrap);
  }

  /** Pointer movement since `start`, in the element's own (rotated) axes. */
  private localDelta(item: CanvasElement, start: { x: number; y: number }, e: PointerEvent): { x: number; y: number } {
    const p = this.toStage(e);
    const rad = (item.rotation * Math.PI) / 180;
    const dx = p.x - start.x;
    const dy = p.y - start.y;
    return { x: dx * Math.cos(rad) + dy * Math.sin(rad), y: -dx * Math.sin(rad) + dy * Math.cos(rad) };
  }

  private async startCrop(id: string): Promise<void> {
    const item = this.find(id);
    if (!item || item.type !== "photo" || this.croppingId === id) return;
    const url = photoUrl(this.app, item.src);
    if (!url) return;
    if (this.editingId) this.stopEditing();
    if (this.croppingId) this.finishCrop();
    const loaded = this.elementDom(id)?.querySelector("img");
    const size = loaded?.naturalWidth
      ? { w: loaded.naturalWidth, h: loaded.naturalHeight }
      : await naturalSize(url);
    this.cropAspect = size.w / size.h;

    // One undo step for the whole crop session.
    const snapshot = this.snapshot();
    this.checkpoint();
    const previous = item.crop;
    // An uncropped photo shows a "cover" crop already; start from exactly that.
    if (!item.crop) item.crop = coverCrop(this.cropAspect, item.w / item.h);
    // A stretched photo stays stretched: the dimmed full photo behind the
    // crop window is shown with the same stretch as the visible part.
    this.cropBefore = { snapshot, crop: previous, afterInit: this.snapshot() };
    this.croppingId = id;
    this.selectedId = id;
    closePopover();
    this.renderStage();
    this.renderToolbar();
  }

  private finishCrop(): void {
    const id = this.croppingId;
    if (!id) return;
    this.croppingId = null;
    const item = this.find(id);
    // Nothing changed: drop the undo step and the crop we only filled in to start.
    if (this.cropBefore && this.snapshot() === this.cropBefore.afterInit) {
      if (item?.type === "photo") item.crop = this.cropBefore.crop;
      this.undoStack.pop();
    }
    this.cropBefore = undefined;
    this.renderStage();
    this.committed();
  }

  /**
   * Uncrop: the box becomes the whole photo exactly where and how big it is
   * now (the dimmed area), so nothing on the page moves or rescales.
   */
  private resetCrop(): void {
    const item = this.selected();
    if (!item || item.type !== "photo" || !item.crop) return;
    const c = item.crop;
    const w = item.w / c.w;
    const h = item.h / c.h;
    // Photo centre relative to the box centre, in the box's rotated axes.
    const ox = -c.x * w + w / 2 - item.w / 2;
    const oy = -c.y * h + h / 2 - item.h / 2;
    const rad = (item.rotation * Math.PI) / 180;
    const cx = item.x + item.w / 2 + ox * Math.cos(rad) - oy * Math.sin(rad);
    const cy = item.y + item.h / 2 + ox * Math.sin(rad) + oy * Math.cos(rad);
    item.w = w;
    item.h = h;
    item.x = cx - w / 2;
    item.y = cy - h / 2;
    item.crop = { x: 0, y: 0, w: 1, h: 1 };
    this.renderSelection();
    this.committed();
  }

  /** Slide the photo under a fixed crop window. */
  private startCropPan(e: PointerEvent): void {
    const item = this.selected();
    if (!item || item.type !== "photo" || !item.crop || e.button !== 0) return;
    const c0 = { ...item.crop };
    const imgW = item.w / c0.w;
    const imgH = item.h / c0.h;
    const start = this.toStage(e);
    let moved = false;
    this.trackDrag(e, (ev) => {
      moved = true;
      const d = this.localDelta(item, start, ev);
      const left = clamp(-c0.x * imgW + d.x, item.w - imgW, 0);
      const top = clamp(-c0.y * imgH + d.y, item.h - imgH, 0);
      item.crop = { ...c0, x: -left / imgW, y: -top / imgH };
      this.renderSelection();
    }, () => { if (moved) this.committed(); });
  }

  /**
   * Drag a crop handle: move that edge of the window over the fixed photo.
   * The window can't leave the photo; the box moves and resizes to match.
   */
  private startCropResize(e: PointerEvent, handle: Handle): void {
    const item = this.selected();
    if (!item || item.type !== "photo" || !item.crop || e.button !== 0) return;
    const s0 = { x: item.x, y: item.y, w: item.w, h: item.h };
    const c0 = { ...item.crop };
    const imgW = s0.w / c0.w;
    const imgH = s0.h / c0.h;
    const imgX = -c0.x * imgW; // photo's top-left in the window's starting local coordinates
    const imgY = -c0.y * imgH;
    const [dx, dy] = HANDLE_DIR[handle];
    const rad = (item.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const start = this.toStage(e);
    let moved = false;
    this.trackDrag(e, (ev) => {
      moved = true;
      const d = this.localDelta(item, start, ev);
      let left = 0, top = 0, right = s0.w, bottom = s0.h;
      if (dx < 0) left = clamp(d.x, imgX, right - MIN_SIZE);
      if (dx > 0) right = clamp(s0.w + d.x, left + MIN_SIZE, imgX + imgW);
      if (dy < 0) top = clamp(d.y, imgY, bottom - MIN_SIZE);
      if (dy > 0) bottom = clamp(s0.h + d.y, top + MIN_SIZE, imgY + imgH);
      const w = right - left;
      const h = bottom - top;
      item.crop = { x: (left - imgX) / imgW, y: (top - imgY) / imgH, w: w / imgW, h: h / imgH };
      // Re-centre the box: local centre shift, rotated back into page coordinates.
      const sx = (left + right) / 2 - s0.w / 2;
      const sy = (top + bottom) / 2 - s0.h / 2;
      const cx = s0.x + s0.w / 2 + sx * cos - sy * sin;
      const cy = s0.y + s0.h / 2 + sx * sin + sy * cos;
      item.w = w;
      item.h = h;
      item.x = cx - w / 2;
      item.y = cy - h / 2;
      this.renderSelection();
    }, () => { if (moved) this.committed(); });
  }

  // ---- selection and pointer interactions -----------------------------------

  private select(id: string | null): void {
    this.selectMany(id ? [id] : []);
  }

  private selectMany(ids: string[]): void {
    if (ids.length === this.selectedIds.length && ids.every((id, i) => id === this.selectedIds[i])) return;
    this.selectedIds = ids;
    closePopover();
    this.renderSelection();
    this.renderToolbar();
  }

  /** Selected elements, in page (stacking) order. */
  private selectedItems(): CanvasElement[] {
    const ids = new Set(this.selectedIds);
    return this.page().elements.filter((e) => ids.has(e.id));
  }

  /**
   * Press on an empty part of the page: drag out a rectangle to select every
   * element it touches. A plain click (no drag) clears the selection.
   */
  private startMarquee(e: PointerEvent): void {
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    const before = additive ? [...this.selectedIds] : [];
    const start = this.toStage(e);
    let box: HTMLElement | null = null;
    this.trackDrag(e, (ev) => {
      const p = this.toStage(ev);
      if (!box && Math.hypot(p.x - start.x, p.y - start.y) * this.scale < 4) return;
      if (!box) { box = node("div", "sb-marquee"); this.stage.appendChild(box); }
      const r = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      box.style.left = `${r.x}px`;
      box.style.top = `${r.y}px`;
      box.style.width = `${r.w}px`;
      box.style.height = `${r.h}px`;
      const hit = this.page().elements
        .filter((item) => { const b = boundsOf([item])!; return b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y; })
        .map((item) => item.id);
      this.selectMany([...before, ...hit.filter((id) => !before.includes(id))]);
      if (box.parentElement !== this.stage) this.stage.appendChild(box);
    }, () => {
      if (box) box.remove();
      else if (!additive) this.select(null);
    });
  }

  /** Track a pointer drag on window until release. */
  private trackDrag(start: PointerEvent, onMove: (e: PointerEvent) => void, onEnd: () => void): void {
    start.preventDefault();
    start.stopPropagation();
    const move = (e: PointerEvent): void => { if (e.pointerId === start.pointerId) onMove(e); };
    const up = (e: PointerEvent): void => {
      if (e.pointerId !== start.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      onEnd();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  private onElementPointerDown(e: PointerEvent, id: string): void {
    if (e.button !== 0) return;
    if (this.editingId === id) return; // clicks inside the text being edited
    this.root.focus({ preventScroll: true });
    if (this.editingId) this.stopEditing();
    if (this.croppingId && this.croppingId !== id) this.finishCrop();
    const picked = this.selectedIds.includes(id);
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      // Ctrl/Cmd/Shift-click adds or removes it; dragging then moves the whole selection.
      if (picked) {
        this.selectMany(this.selectedIds.filter((x) => x !== id));
        e.preventDefault();
        return;
      }
      this.selectMany([...this.selectedIds, id]);
    } else if (!picked) {
      this.select(id);
    }
    const items = this.selectedItems();
    if (!items.length) return;
    const start = this.toStage(e);
    const origin = items.map((item) => ({ item, x: item.x, y: item.y }));
    let moved = false;
    this.trackDrag(e, (ev) => {
      const p = this.toStage(ev);
      const dx = p.x - start.x;
      const dy = p.y - start.y;
      if (!moved && Math.hypot(dx, dy) * this.scale < 3) return;
      if (!moved) { this.checkpoint(); moved = true; }
      for (const o of origin) {
        o.item.x = o.x + dx;
        o.item.y = o.y + dy;
        this.updateElementDom(o.item, false);
      }
      this.renderSelection();
    }, () => {
      // A plain click on one of several selected elements selects just it.
      if (!moved && picked && !(e.ctrlKey || e.metaKey || e.shiftKey) && this.selectedIds.length > 1) this.select(id);
      if (moved) this.committed();
    });
  }

  private startResize(e: PointerEvent, handle: Handle): void {
    const item = this.selected();
    if (!item || e.button !== 0) return;
    const s0 = { ...item };
    const [dx, dy] = HANDLE_DIR[handle];
    const corner = dx !== 0 && dy !== 0;
    const start = this.toStage(e);
    // Stretching keeps the crop: the visible part of the photo is stretched
    // with the box. An uncropped photo is pinned to what it shows now first,
    // so it stretches too instead of revealing more of the photo.
    const pinCrop = item.type === "photo" && !item.crop
      ? coverCrop(this.photoAspect(item), item.w / item.h)
      : undefined;
    const rad = (item.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    let moved = false;

    this.trackDrag(e, (ev) => {
      if (!moved) {
        this.checkpoint();
        moved = true;
        if (pinCrop && item.type === "photo") { item.crop = pinCrop; this.renderCroppedImage(item); }
      }
      const p = this.toStage(ev);
      // Pointer movement in the element's own (rotated) axes.
      const wx = p.x - start.x;
      const wy = p.y - start.y;
      const lx = wx * cos + wy * sin;
      const ly = -wx * sin + wy * cos;

      let w = Math.max(MIN_SIZE, s0.w + dx * lx);
      let h = Math.max(MIN_SIZE, s0.h + dy * ly);
      if ((item.type === "photo" && corner && !ev.shiftKey) || item.type === "sticker" || (item.type === "tape" && corner)) {
        // Corners keep the photo's proportions (hold Shift to stretch).
        const ratio = s0.w / s0.h;
        if (w / ratio > h) h = w / ratio; else w = h * ratio;
      }
      if (item.type === "tape") {
        const min = tapeMinWidth(loadedTape(item.tape), h);
        if (w < min) { if (corner) { h *= min / w; } w = min; }
      }
      if (item.type === "text") {
        h = s0.h; // height follows the text
        if (corner) item.fontSize = Math.max(6, Math.round((s0 as TextElement).fontSize * (w / s0.w)));
      }

      // Keep the opposite edge/corner fixed: shift the centre accordingly.
      const cxLocal = (dx * (w - s0.w)) / 2;
      const cyLocal = item.type === "text" ? 0 : (dy * (h - s0.h)) / 2;
      const cx = s0.x + s0.w / 2 + cxLocal * cos - cyLocal * sin;
      const cy = s0.y + s0.h / 2 + cxLocal * sin + cyLocal * cos;
      item.w = w;
      item.h = h;
      item.x = cx - w / 2;
      item.y = cy - h / 2;
      this.updateElementDom(item);
    }, () => { if (moved) this.committed(); });
  }

  /** Re-apply a photo element's crop to its <img> during a drag. */
  private renderCroppedImage(item: PhotoElement): void {
    const img = this.elementDom(item.id)?.querySelector("img");
    if (img && item.crop) placeCropped(img, item.crop);
  }

  /**
   * Width / height of the original photo. From the loaded image if possible;
   * otherwise inferred from the crop (box aspect x crop proportions).
   */
  private photoAspect(item: PhotoElement): number {
    const img = this.elementDom(item.id)?.querySelector("img");
    if (img?.naturalWidth && img.naturalHeight) return img.naturalWidth / img.naturalHeight;
    if (item.crop) return (item.w / item.crop.w) / (item.h / item.crop.h);
    return item.w / item.h;
  }

  private startRotate(e: PointerEvent): void {
    const item = this.selected();
    if (!item || e.button !== 0) return;
    const cx = item.x + item.w / 2;
    const cy = item.y + item.h / 2;
    let moved = false;
    this.trackDrag(e, (ev) => {
      if (!moved) { this.checkpoint(); moved = true; }
      const p = this.toStage(ev);
      let angle = (Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI + 90;
      if (ev.shiftKey) {
        angle = Math.round(angle / 15) * 15;
      } else {
        const nearest = Math.round(angle / 90) * 90;
        if (Math.abs(angle - nearest) < 4) angle = nearest; // snap to straight
      }
      angle = ((angle + 540) % 360) - 180;
      item.rotation = Math.round(angle * 10) / 10;
      this.updateElementDom(item);
    }, () => { if (moved) this.committed(); });
  }

  // ---- text editing ----------------------------------------------------------

  private editStartSnapshot = "";

  private startEditing(id: string): void {
    const item = this.find(id);
    if (!item || item.type !== "text") return;
    this.editStartSnapshot = this.snapshot();
    this.checkpoint();
    this.selectedId = id;
    this.editingId = id;
    this.renderStage();
    this.renderToolbar();
  }

  private beginTextEditing(): void {
    const item = this.find(this.editingId);
    const el = this.editingId ? this.elementDom(this.editingId) : null;
    const text = el?.querySelector<HTMLElement>(".sb-el__text");
    if (!item || item.type !== "text" || !el || !text) return;
    el.classList.add("is-editing");
    text.contentEditable = "plaintext-only";
    text.spellcheck = true;
    text.addEventListener("input", () => {
      item.text = text.innerText;
      if (el.offsetHeight) item.h = el.offsetHeight;
      this.renderSelection();
    });
    text.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); text.blur(); }
      e.stopPropagation(); // typing must not trigger canvas shortcuts
    });
    text.addEventListener("blur", () => {
      // Ignore blurs from the element being replaced by a redraw.
      if (this.editingId === item.id && text.isConnected) this.stopEditing();
    });
    window.setTimeout(() => {
      text.focus();
      const range = document.createRange();
      range.selectNodeContents(text);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }, 0);
  }

  private stopEditing(): void {
    if (!this.editingId) return;
    this.editingId = null;
    // Drop the undo step if nothing actually changed.
    if (this.snapshot() === this.editStartSnapshot) this.undoStack.pop();
    this.renderStage();
    this.committed();
  }

  // ---- adding content --------------------------------------------------------

  private async addPhoto(path: string, at?: { x: number; y: number }): Promise<void> {
    const url = photoUrl(this.app, path);
    if (!url || !this.data) return;
    const size = await naturalSize(url);
    let w = 560;
    let h = (w * size.h) / size.w;
    if (h > 620) { h = 620; w = (h * size.w) / size.h; }
    const cx = at?.x ?? STAGE_W / 2;
    const cy = at?.y ?? STAGE_H / 2;
    const item: PhotoElement = { id: newId(), type: "photo", src: path, x: cx - w / 2, y: cy - h / 2, w, h, rotation: 0 };
    this.change(() => this.page().elements.push(item));
    this.select(item.id);
  }

  private addText(text: string, at?: { x: number; y: number }): void {
    if (!this.data) return;
    const w = 700;
    const cx = at?.x ?? STAGE_W / 2;
    const cy = at?.y ?? STAGE_H / 2;
    const item: TextElement = {
      id: newId(), type: "text", text, ...DEFAULT_TEXT, fontFamily: this.lastFont(),
      x: cx - w / 2, y: cy - 40, w, h: 80, rotation: 0,
    };
    this.change(() => this.page().elements.push(item));
    this.select(item.id);
  }

  /**
   * New text boxes start in the font last picked from the font menu, in any
   * scrapbook (remembered on this device, in this vault).
   */
  private lastFont(): string {
    const saved: unknown = this.app.loadLocalStorage(LAST_FONT_KEY);
    return typeof saved === "string" && FONTS.includes(saved) ? saved : DEFAULT_TEXT.fontFamily;
  }

  // ---- element and page actions ---------------------------------------------

  private deleteSelected(): void {
    const ids = new Set(this.selectedIds);
    if (!ids.size) return;
    this.selectedIds = [];
    this.change(() => { this.page().elements = this.page().elements.filter((e) => !ids.has(e.id)); });
  }

  private duplicateSelected(): void {
    const items = this.selectedItems();
    if (!items.length) return;
    const copies = items.map((item) => ({ ...JSON.parse(JSON.stringify(item)), id: newId(), x: item.x + 30, y: item.y + 30 }) as CanvasElement);
    this.change(() => this.page().elements.push(...copies));
    this.selectMany(copies.map((c) => c.id));
  }

  /**
   * Move the selection one step up (+1) or down (-1) the stacking order.
   * Several selected elements each move past their neighbour, keeping their own order.
   */
  private restack(step: 1 | -1): void {
    const elements = this.page().elements;
    const ids = new Set(this.selectedIds);
    if (!ids.size) return;
    const order = elements.map((e, i) => (ids.has(e.id) ? i : -1)).filter((i) => i >= 0);
    if (step > 0) order.reverse();
    const moves = order.filter((i) => {
      const t = i + step;
      return t >= 0 && t < elements.length && !ids.has(elements[t].id);
    });
    if (!moves.length) return;
    this.change(() => {
      for (const i of order) {
        const t = i + step;
        if (t < 0 || t >= elements.length || ids.has(elements[t].id)) continue;
        [elements[i], elements[t]] = [elements[t], elements[i]];
      }
    });
  }

  private goToPage(index: number): void {
    if (!this.data || index === this.pageIndex) return;
    if (this.editingId) this.stopEditing();
    if (this.croppingId) this.finishCrop();
    closePopover();
    this.pageIndex = index;
    this.selectedId = null;
    this.renderStage();
    this.renderToolbar();
    this.renderFilmstrip();
  }

  private addPage(after = this.pageIndex): void {
    const page = blankPage(this.page().background);
    this.selectedId = null;
    this.change(() => {
      this.data!.pages.splice(after + 1, 0, page);
      this.pageIndex = after + 1;
    });
  }

  private duplicatePage(index: number): void {
    const source = this.data!.pages[index];
    const copy: Page = JSON.parse(JSON.stringify(source)) as Page;
    copy.id = newId();
    for (const el of copy.elements) el.id = newId();
    this.selectedId = null;
    this.change(() => {
      this.data!.pages.splice(index + 1, 0, copy);
      this.pageIndex = index + 1;
    });
  }

  private deletePage(index: number): void {
    if (!this.data || this.data.pages.length <= 1) return;
    this.selectedId = null;
    this.change(() => {
      this.data!.pages.splice(index, 1);
      this.pageIndex = Math.min(this.pageIndex, this.data!.pages.length - 1);
    });
  }

  /** Drag-and-drop reorder: move page `from` so it lands before index `before`. */
  private movePage(from: number, before: number): void {
    const pages = this.data!.pages;
    const to = before > from ? before - 1 : before;
    if (to === from) return;
    const current = pages[this.pageIndex];
    this.change(() => {
      const [page] = pages.splice(from, 1);
      pages.splice(to, 0, page);
      this.pageIndex = pages.indexOf(current);
    });
  }

  // ---- keyboard --------------------------------------------------------------

  private onKeyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true'], [contenteditable='plaintext-only']")) return;
    if (this.croppingId) {
      if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); this.finishCrop(); }
      return; // other shortcuts wait until cropping is done
    }
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === "z") { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); return; }
    if (mod && key === "y") { e.preventDefault(); this.redo(); return; }
    if (mod && key === "d") { e.preventDefault(); this.duplicateSelected(); return; }
    if (mod && key === "a") { e.preventDefault(); this.selectMany(this.page().elements.map((el) => el.id)); return; }
    if (e.key === "Escape" && this.selectedIds.length) { e.preventDefault(); this.select(null); return; }
    const items = this.selectedItems();
    if (!items.length) return;
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); this.deleteSelected(); return; }
    const item = this.selected();
    if (e.key === "Enter" && item?.type === "text") { e.preventDefault(); this.startEditing(item.id); return; }
    const nudge: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    if (nudge[e.key]) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      this.checkpoint("nudge");
      for (const it of items) {
        it.x += nudge[e.key][0] * step;
        it.y += nudge[e.key][1] * step;
        this.updateElementDom(it, false);
      }
      this.renderSelection();
      this.committed();
    }
  }

  // ---- toolbar ---------------------------------------------------------------

  private toolButton(icons: string[], label: string, action: (button: HTMLButtonElement) => void): HTMLButtonElement {
    const b = node("button", "sb-tool");
    b.type = "button";
    icon(b, ...icons);
    // Visually hidden name for screen readers; no aria-label (Obsidian tooltip).
    b.appendChild(node("span", "ml-sr-only", label));
    b.dataset.popoverKey = label;
    // Don't take focus: a text box being edited stays in edit mode, and the
    // toolbar isn't re-rendered (by the edit ending) between press and click.
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => action(b));
    return b;
  }

  /** Open the system colour grid straight from a toolbar button. */
  private pickColor(button: HTMLElement, value: string, onChange: (hex: string) => void): void {
    closePopover();
    const main = this.main.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    // Anchor the picker under the button that opened it.
    this.colorInput.style.left = `${rect.left - main.left}px`;
    this.colorInput.style.top = `${rect.bottom - main.top}px`;
    this.colorInput.value = value;
    this.onColor = onChange;
    try {
      this.colorInput.showPicker();
    } catch {
      this.colorInput.click();
    }
  }

  // ---- binding -------------------------------------------------------------

  private showBookButtons(): void {
    const bound = !!this.data?.book;
    this.bookButton.textContent = bound ? "save" : "create book";
    this.bindingButton.hidden = !bound;
  }

  // ---- title, binding, deleting ---------------------------------------------------

  /** Double-click the title: rename in place. Enter or clicking away saves; Escape cancels. */
  private startRenaming(): void {
    if (!this.data || !this.file || this.titleEl.hidden) return;
    const input = node("input", "sb-sidebar__title-input");
    input.type = "text";
    input.value = this.data.title;
    input.setAttribute("autocomplete", "off");
    this.titleEl.hidden = true;
    this.titleEl.after(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (save: boolean): void => {
      if (done) return;
      done = true;
      const title = input.value.trim();
      input.remove();
      this.titleEl.hidden = false;
      if (save && title && title !== this.data?.title) void this.rename(title);
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation(); // keep editor shortcuts (delete, undo…) out of the field
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      if (e.key === "Escape") { e.preventDefault(); finish(false); }
    });
    input.addEventListener("blur", () => finish(true));
  }

  private async rename(title: string): Promise<void> {
    if (!this.data || !this.file) return;
    this.data.title = title;
    this.savedTitle = title;
    this.titleEl.textContent = title;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (this.leaf as any).updateHeader?.();
    try {
      await this.flushSave();
      await this.scrapbooks.rename(this.file, title);
    } catch (error) {
      console.error("in case i forget: couldn't rename scrapbook", error);
      new Notice("Couldn't rename the scrapbook.");
    }
  }

  private async editBinding(): Promise<void> {
    if (!this.file) return;
    await this.flushSave();
    await changeBinding(this.app, this.scrapbooks, this.file);
    // The new title and binding come back through adoptOutsideChanges.
  }

  private async deleteScrapbook(): Promise<void> {
    if (!this.file) return;
    await this.flushSave();
    await deleteScrapbook(this.app, this.scrapbooks, this.file);
    // On success the delete event closes this tab.
  }

  /** The file changed on disk: keep our pages, take its title and binding. */
  private async adoptOutsideChanges(): Promise<void> {
    if (!this.file || !this.data) return;
    let disk: ScrapbookData;
    try { disk = await this.scrapbooks.read(this.file); } catch { return; }
    if (!this.data) return;
    this.data.book = disk.book;
    if (disk.title !== this.savedTitle) {
      this.data.title = disk.title;
      this.savedTitle = disk.title;
      this.titleEl.textContent = disk.title;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (this.leaf as any).updateHeader?.();
    }
    this.showBookButtons();
  }

  private async finishBook(): Promise<void> {
    if (!this.data || !this.file) return;
    if (this.editingId) this.stopEditing();
    if (this.croppingId) this.finishCrop();
    const file = this.file;
    if (this.data.book) {
      await this.flushSave();
      this.onBook(this.leaf, file, "view");
      return;
    }
    const result = await bindBook(this.app, this.data.title);
    if (!result || !this.data) return;
    this.data.title = result.book.title;
    this.dirty = true;
    await this.flushSave();
    await this.scrapbooks.setBook(file, result.book);
    this.data.book = result.book;
    this.savedTitle = this.data.title;
    this.showBookButtons();
    this.onBook(this.leaf, file, result.destination);
  }

  // ---- stickers ----------------------------------------------------------------

  /** Place a catalogue sticker, ~320 stage units on its longest side. */
  private async addSticker(sticker: Sticker, at?: { x: number; y: number }): Promise<void> {
    const url = photoUrl(this.app, sticker.file);
    if (!url || !this.data) return;
    const size = await naturalSize(url);
    const scale = 320 / Math.max(size.w, size.h);
    const w = size.w * scale;
    const h = size.h * scale;
    const cx = at?.x ?? STAGE_W / 2;
    const cy = at?.y ?? STAGE_H / 2;
    const item: StickerElement = {
      id: newId(), type: "sticker", src: sticker.file, sticker: sticker.id,
      x: cx - w / 2, y: cy - h / 2, w, h, rotation: 0,
    };
    this.change(() => this.page().elements.push(item));
    this.select(item.id);
  }

  /**
   * The catalogue, like a sticker drawer: tap to add, drag onto the page,
   * + to make one. "edit" switches to edit mode, where each sticker can be
   * edited (future placements only) or deleted (after confirming).
   */
  private buildStickerDrawer(panel: HTMLElement): void {
    panel.classList.add("sb-popover--stickers");
    const store = this.scrapbooks.stickers;
    let editMode = false;
    let confirming: Sticker | null = null;
    const head = node("div", "sb-stickers__head");
    const title = node("span", "ml-field__label", "stickers");
    const toggle = node("span", "ml-multiselect__link sb-stickers__mode", "edit");
    toggle.addEventListener("click", () => { editMode = !editMode; confirming = null; draw(); });
    head.append(title, toggle);
    const grid = node("div", "sb-stickers__grid");
    const confirmBar = node("div", "sb-stickers__confirm");
    panel.append(head, grid, confirmBar);

    const open = async (editing?: Sticker): Promise<void> => {
      closePopover();
      const sticker = await makeSticker(this.app, store, editing);
      if (sticker && !editing) await this.addSticker(sticker);
      else if (sticker) new Notice("Sticker updated. Ones already on pages keep their old look.");
    };

    const draw = (): void => {
      panel.classList.toggle("is-editing", editMode);
      title.textContent = editMode ? "edit stickers" : "stickers";
      toggle.textContent = editMode ? "done" : "edit";
      grid.replaceChildren();
      const stickers = store.list();
      toggle.hidden = !stickers.length && !editMode;

      if (!editMode) {
        const create = node("div", "sb-sticker sb-sticker--new");
        create.tabIndex = 0;
        create.setAttribute("role", "button");
        const plus = node("span", "sb-sticker__plus");
        icon(plus, "plus");
        create.append(plus, node("span", "sb-sticker__new-label", "new"));
        create.addEventListener("click", () => void open());
        create.addEventListener("keydown", (e) => { if (e.key === "Enter") void open(); });
        grid.appendChild(create);
      }

      for (const sticker of stickers) {
        const url = photoUrl(this.app, sticker.file);
        if (!url) continue;
        const tile = node("div", "sb-sticker");
        tile.tabIndex = 0;
        if (confirming?.id === sticker.id) tile.classList.add("is-confirming");
        const img = node("img");
        img.src = url;
        img.alt = "";
        img.draggable = false;
        tile.appendChild(img);
        if (editMode) {
          const actions = node("div", "sb-sticker__actions");
          const edit = iconButton("pencil", "Edit sticker", () => void open(sticker));
          const remove = iconButton("trash-2", "Delete sticker", () => { confirming = sticker; draw(); });
          remove.classList.add("sb-sticker__delete");
          actions.append(edit, remove);
          tile.appendChild(actions);
          tile.addEventListener("keydown", (e) => { if (e.key === "Enter") void open(sticker); });
        } else {
          const add = (): void => void this.addSticker(sticker);
          tile.addEventListener("pointerdown", (e) => this.startSidebarDrag(e, { kind: "sticker", sticker }, add, () => {
            const ghost = node("img", "sb-drag-ghost__sticker");
            ghost.src = url;
            return ghost;
          }));
          tile.addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
        }
        grid.appendChild(tile);
      }
      if (!stickers.length) {
        grid.appendChild(node("p", "sb-stickers__empty", "make a sticker from any image, then reuse it in every scrapbook."));
      }

      confirmBar.replaceChildren();
      confirmBar.hidden = !confirming;
      if (confirming) {
        const target = confirming;
        const buttons = node("div", "sb-stickers__confirm-buttons");
        const yes = button("delete", "primary", async () => {
          yes.disabled = true;
          await store.remove(target.id);
          confirming = null;
          draw();
        });
        yes.classList.add("sb-stickers__delete-yes");
        buttons.append(button("cancel", "quiet", () => { confirming = null; draw(); }), yes);
        confirmBar.append(
          node("p", "sb-stickers__confirm-text", "delete this sticker? It leaves your stickers, but pages that already use it keep it."),
          buttons);
      }
    };
    grid.appendChild(node("p", "sb-stickers__empty", "loading…"));
    void store.ready().then(draw);
  }

  // ---- washi tape ----------------------------------------------------------------

  /** Design waiting to be rolled out by the next press on the page. */
  private rolling: string | null = null;
  private rollHint?: HTMLElement;

  private buildTapeDrawer(panel: HTMLElement): void {
    panel.classList.add("sb-popover--tapes");
    panel.appendChild(node("span", "ml-field__label", "tape"));
    const grid = node("div", "sb-tapes__grid");
    for (const design of TAPES) {
      const option = node("div", "sb-tape-option");
      option.tabIndex = 0;
      option.setAttribute("role", "button");
      const img = node("img");
      img.src = design.src;
      // Some art needs cleaning up first (masking tape's painted background).
      void tapePreview(design.id).then((url) => { img.src = url; });
      img.alt = "";
      img.draggable = false;
      option.append(img, node("span", "sb-tape-option__name", design.name));
      const pick = (): void => { closePopover(); this.beginRolling(design.id); };
      option.addEventListener("click", pick);
      option.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
      grid.appendChild(option);
    }
    panel.appendChild(grid);
  }

  private beginRolling(id: string): void {
    void preloadTape(id);
    if (this.editingId) this.stopEditing();
    if (this.croppingId) this.finishCrop();
    this.select(null);
    this.rolling = id;
    this.main.classList.add("is-rolling");
    this.rollHint?.remove();
    this.rollHint = node("div", "sb-roll-hint", "drag across the page to roll out the tape · esc to cancel");
    this.main.appendChild(this.rollHint);
    window.addEventListener("keydown", this.onRollKey, true);
  }

  /** Escape cancels rolling wherever focus is. */
  private onRollKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.rolling) { e.preventDefault(); e.stopPropagation(); this.endRolling(); }
  };

  private endRolling(): void {
    window.removeEventListener("keydown", this.onRollKey, true);
    this.rolling = null;
    this.main.classList.remove("is-rolling");
    this.rollHint?.remove();
    this.rollHint = undefined;
  }

  /** Press, drag in any direction, release: the tape follows the drag. */
  private startRoll(e: PointerEvent): void {
    const design = this.rolling;
    if (!design || !this.data) return;
    this.endRolling();
    const h = DEFAULT_TAPE_HEIGHT;
    const minW = (): number => tapeMinWidth(loadedTape(design), h);
    const p0 = this.toStage(e);
    this.checkpoint();
    const item: TapeElement = {
      id: newId(), type: "tape", tape: design,
      x: p0.x, y: p0.y - h / 2, w: minW(), h, rotation: 0,
    };
    this.page().elements.push(item);
    this.selectedId = null;
    this.renderStage();
    let moved = false;
    const place = (len: number, angle: number): void => {
      const rad = (angle * Math.PI) / 180;
      // The tape starts where the press was and runs toward the pointer.
      const cx = p0.x + (Math.cos(rad) * len) / 2;
      const cy = p0.y + (Math.sin(rad) * len) / 2;
      let rotation = angle;
      if (rotation > 90) rotation -= 180; else if (rotation <= -90) rotation += 180; // never upside down
      item.w = len;
      item.x = cx - len / 2;
      item.y = cy - h / 2;
      item.rotation = Math.round(rotation * 10) / 10;
      this.updateElementDom(item);
    };
    this.trackDrag(e, (ev) => {
      const p = this.toStage(ev);
      const dx = p.x - p0.x, dy = p.y - p0.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 6) moved = true;
      if (!moved) return;
      let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      const straight = Math.round(angle / 90) * 90;
      if (Math.abs(angle - straight) < 4) angle = straight; // snap to level / upright
      place(Math.max(minW(), dist), angle);
    }, () => {
      if (!moved) {
        // A click: a medium strip, centred where clicked.
        const len = Math.max(minW(), 320);
        item.w = len;
        item.x = p0.x - len / 2;
      }
      this.selectedId = item.id;
      this.renderStage();
      this.committed();
    });
  }

  // ---- photo frames --------------------------------------------------------------

  private frameButton(id: string): HTMLButtonElement {
    const b = this.toolButton(["square"], "Frame", (button) => this.openFramePicker(button, id));
    b.querySelector("svg")?.replaceWith(frameIcon());
    return b;
  }

  /** The frame button: adds a frame if there's none, and offers its styles and colours. */
  private openFramePicker(anchor: HTMLElement, id: string): void {
    openPopover(anchor, (panel) => {
      panel.classList.add("sb-popover--frame");
      const frame = (): { color: string; style?: FrameStyle } | undefined => {
        const item = this.find(id);
        return item?.type === "photo" ? item.frame : undefined;
      };
      const current = (): string | undefined => frame()?.color;
      const colours = node("div", "sb-frame-colours");
      const showColours = (): void => {
        const style = frame()?.style ?? "drawn";
        colours.hidden = !FRAME_STYLES.find((f) => f.id === style)?.tintable;
      };

      panel.appendChild(node("span", "ml-field__label", "frame"));
      const styles = node("div", "sb-frame-styles");
      for (const option of FRAME_STYLES) {
        const tile = node("div", "sb-frame-style");
        tile.dataset.style = option.id;
        tile.tabIndex = 0;
        tile.setAttribute("role", "button");
        const preview = node("img", "sb-frame-style__preview");
        preview.alt = "";
        void framePreview(option.id, frame()?.color ?? DEFAULT_FRAME_COLOR).then((url) => { preview.src = url; });
        tile.append(preview, node("span", "sb-frame-style__name", option.name));
        tile.classList.toggle("is-active", (frame()?.style ?? "drawn") === option.id);
        const pick = (): void => {
          const item = this.find(id);
          if (item?.type !== "photo") return;
          this.change(() => { item.frame = { color: item.frame?.color ?? DEFAULT_FRAME_COLOR, style: option.id }; }, "frame-style");
          styles.querySelectorAll(".sb-frame-style").forEach((el) => el.classList.toggle("is-active", el === tile));
          showColours();
        };
        tile.addEventListener("click", pick);
        tile.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
        styles.appendChild(tile);
      }
      panel.appendChild(styles);

      colours.appendChild(node("span", "ml-field__label", "colour"));
      for (const colors of [BOOK_COLORS_DARK, BOOK_COLORS_LIGHT]) {
        const row = node("div", "sb-frame-swatches");
        for (const color of colors) {
          const swatch = node("div", "sb-frame-swatch");
          swatch.style.background = color;
          swatch.tabIndex = 0;
          swatch.setAttribute("role", "button");
          swatch.appendChild(node("span", "ml-sr-only", color));
          swatch.classList.toggle("is-active", current()?.toUpperCase() === color.toUpperCase());
          const pick = (): void => {
            const item = this.find(id);
            if (item?.type !== "photo") return;
            this.change(() => { item.frame = { ...item.frame, color }; }, "frame-color");
            panel.querySelectorAll(".sb-frame-swatch").forEach((el) => el.classList.remove("is-active"));
            swatch.classList.add("is-active");
          };
          swatch.addEventListener("click", pick);
          swatch.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
          row.appendChild(swatch);
        }
        colours.appendChild(row);
      }
      panel.appendChild(colours);
      showColours();
      const remove = node("span", "ml-multiselect__link sb-frame-remove", "remove frame");
      remove.addEventListener("click", () => {
        const item = this.find(id);
        if (item?.type === "photo") this.change(() => { delete item.frame; });
        closePopover();
      });
      panel.appendChild(remove);
    });
    // No frame yet: add one straight away, so the click shows it.
    const item = this.find(id);
    if (item?.type === "photo" && !item.frame) this.change(() => { item.frame = { color: DEFAULT_FRAME_COLOR }; });
  }

  /** Page colour, stickers, washi tape and zoom: the bar when no text box is selected. */
  private pageTools(group: (...buttons: HTMLElement[]) => void, addText: HTMLElement): void {
    const background = this.toolButton(["paint-bucket", "palette"], "Page colour", (b) =>
      this.pickColor(b, this.page().background, (hex) =>
        this.change(() => { this.page().background = hex; }, "background")));
    const stickers = this.toolButton(["sticker", "smile-plus", "smile"], "Stickers", (b) =>
      openPopover(b, (panel) => this.buildStickerDrawer(panel)));
    const tape = this.toolButton(["circle"], "Washi tape", (b) =>
      openPopover(b, (panel) => this.buildTapeDrawer(panel)));
    tape.querySelector("svg")?.replaceWith(tapeRollIcon());
    group(addText, stickers, tape, background);
    group(
      this.toolButton(["zoom-out"], "Zoom out", () => this.setZoom(this.zoom / ZOOM_STEP)),
      this.toolButton(["zoom-in"], "Zoom in", () => this.setZoom(this.zoom * ZOOM_STEP)),
      this.toolButton(["scan", "maximize"], "Fit page to window", () => { this.zoom = 1; this.fit(); }),
    );
  }

  private renderToolbar(): void {
    this.toolbar.replaceChildren();
    if (!this.data) return;
    const group = (...buttons: HTMLElement[]): void => {
      const g = node("div", "sb-toolbar__group");
      g.append(...buttons);
      this.toolbar.appendChild(g);
    };

    const undo = this.toolButton(["undo-2", "undo"], "Undo", () => this.undo());
    undo.disabled = this.undoStack.length === 0;
    const redo = this.toolButton(["redo-2", "redo"], "Redo", () => this.redo());
    redo.disabled = this.redoStack.length === 0;
    group(undo, redo);

    const addText = this.toolButton(["type"], "Add text box", () => this.addText("your text"));
    // With a text box selected the bar makes room for the text tools: page
    // colour, stickers, tape and zoom go until it's deselected.
    if (this.selected()?.type === "text") {
      group(addText);
    } else {
      this.pageTools(group, addText);
    }

    if (!this.selectedIds.length) return;
    const forward = this.toolButton(["arrow-up"], "Bring forward", () => this.restack(1));
    forward.querySelector("svg")?.replaceWith(layerIcon(true));
    const backward = this.toolButton(["arrow-down"], "Send backward", () => this.restack(-1));
    backward.querySelector("svg")?.replaceWith(layerIcon(false));
    group(
      forward,
      backward,
      this.toolButton(["copy"], "Duplicate", () => this.duplicateSelected()),
      this.toolButton(["trash-2", "trash"], "Delete", () => this.deleteSelected()),
    );

    const item = this.selected();
    if (item?.type !== "text") return;
    const font = this.toolButton(["case-sensitive", "type"], "Font", (b) => openPopover(b, (panel) => {
      panel.classList.add("sb-popover--list");
      for (const family of FONTS) {
        const option = node("button", `sb-font${family === item.fontFamily ? " is-current" : ""}`);
        option.type = "button";
        applyFont(option, family);
        // Bundled fonts draw small for their size; preview them at matching size.
        const label = node("span", "", family);
        label.style.fontSize = `${fontPreviewScale(family)}em`;
        option.appendChild(label);
        option.addEventListener("click", () => {
          this.change(() => { item.fontFamily = family; });
          this.app.saveLocalStorage(LAST_FONT_KEY, family);
          closePopover();
        });
        panel.appendChild(option);
      }
    }));
    const size = this.toolButton(["a-arrow-up", "a-large-small"], "Text size", (b) => openPopover(b, (panel) => {
      panel.classList.add("sb-popover--size");
      const range = node("input", "sb-size-range");
      range.type = "range";
      range.min = "8";
      range.max = "240";
      range.value = String(item.fontSize);
      const number = node("input", "sb-size-number");
      number.type = "number";
      number.min = "8";
      number.max = "400";
      number.value = String(item.fontSize);
      const set = (value: number): void => {
        if (!Number.isFinite(value) || value < 4) return;
        this.change(() => { item.fontSize = Math.round(value); }, "font-size");
      };
      range.addEventListener("input", () => { number.value = range.value; set(Number(range.value)); });
      number.addEventListener("input", () => { range.value = number.value; set(Number(number.value)); });
      panel.append(range, number);
    }));
    const color = this.toolButton(["baseline", "palette"], "Text colour", (b) => {
      const id = item.id;
      this.pickColor(b, item.color, (hex) => {
        // Look the element up again: undo/redo may have replaced it.
        const target = this.find(id);
        if (target?.type === "text") this.change(() => { target.color = hex; }, "text-color");
      });
    });
    group(font, size, color);
  }

  // ---- filmstrip -------------------------------------------------------------

  private renderFilmstrip(): void {
    if (!this.data) return;
    this.filmstrip.classList.toggle("is-closed", !this.filmstripOpen);
    this.main.classList.toggle("is-strip-closed", !this.filmstripOpen);
    const toggle = this.filmstrip.querySelector<HTMLElement>(".sb-filmstrip__toggle");
    if (toggle) {
      // Down arrow while open (closes it), up arrow while closed (opens it).
      toggle.replaceChildren();
      icon(toggle, this.filmstripOpen ? "chevron-down" : "chevron-up");
      toggle.appendChild(node("span", "ml-sr-only", this.filmstripOpen ? "Hide pages" : "Show pages"));
    }
    this.slides.replaceChildren();
    if (!this.filmstripOpen) return;

    const clearMarkers = (): void => {
      this.slides.querySelectorAll(".drop-before, .drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"));
    };

    this.data.pages.forEach((page, index) => {
      const slide = node("div", `sb-slide${index === this.pageIndex ? " is-current" : ""}`);
      slide.draggable = true;
      slide.append(node("span", "sb-slide__number", String(index + 1)), renderThumbnail(this.app, page, 120));
      slide.addEventListener("click", () => this.goToPage(index));
      slide.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const menu = new Menu();
        menu.addItem((i) => i.setTitle("New page after").setIcon("plus").onClick(() => this.addPage(index)));
        menu.addItem((i) => i.setTitle("Duplicate page").setIcon("copy").onClick(() => this.duplicatePage(index)));
        menu.addItem((i) => i.setTitle("Delete page").setIcon("trash-2")
          .setDisabled(this.data!.pages.length <= 1).onClick(() => this.deletePage(index)));
        menu.showAtMouseEvent(e);
      });

      slide.addEventListener("dragstart", (e) => {
        this.dragPage = index;
        e.dataTransfer?.setData("text/plain", String(index + 1));
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
        slide.classList.add("is-dragging");
      });
      slide.addEventListener("dragend", () => {
        this.dragPage = null;
        slide.classList.remove("is-dragging");
        clearMarkers();
      });
      slide.addEventListener("dragover", (e) => {
        if (this.dragPage === null) return;
        e.preventDefault();
        const rect = slide.getBoundingClientRect();
        const before = e.clientX < rect.left + rect.width / 2;
        clearMarkers();
        slide.classList.add(before ? "drop-before" : "drop-after");
      });
      slide.addEventListener("drop", (e) => {
        if (this.dragPage === null) return;
        e.preventDefault();
        const rect = slide.getBoundingClientRect();
        const before = e.clientX < rect.left + rect.width / 2;
        const from = this.dragPage;
        this.dragPage = null;
        clearMarkers();
        this.movePage(from, before ? index : index + 1);
      });
      this.slides.appendChild(slide);
    });

    const add = this.toolButton(["plus"], "New page", () => this.addPage(this.data!.pages.length - 1));
    add.classList.add("sb-slide-add");
    this.slides.appendChild(add);
    this.slides.querySelector(".is-current")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // ---- sidebar ---------------------------------------------------------------

  /** Pick more memories for this scrapbook; they join the sidebar list. */
  /** Opens the memory search page to pick more memories for this scrapbook. */
  private async addMemories(): Promise<void> {
    if (!this.data || !this.file) return;
    await this.flushSave();
    this.pickMemories(this.file, this.data.title, [...this.data.memories]);
  }

  /** Memories picked on the search page, added to the end of the sidebar. */
  async addMemoryPaths(paths: string[]): Promise<void> {
    if (!this.data) return;
    const fresh = paths.filter((p) => !this.data!.memories.includes(p));
    if (!fresh.length) return;
    this.data.memories.push(...fresh);
    this.scheduleSave();
    await this.renderSidebar();
  }

  private async renderSidebar(): Promise<void> {
    if (!this.data) return;
    // Read all memories at once (in parallel); expanding later is instant.
    const entries = await Promise.all(this.data.memories.map(async (path) => {
      const file = this.app.vault.getAbstractFileByPath(path);
      return file instanceof TFile ? this.memories.read(file) : undefined;
    }));
    this.memoryList.replaceChildren();
    if (entries.length === 0) {
      this.memoryList.appendChild(node("p", "ml-status", "no memories in this scrapbook."));
      return;
    }
    await this.memories.people.ready();
    for (const memory of entries) {
      if (!memory) {
        this.memoryList.appendChild(node("div", "sb-memory is-missing", "memory not found"));
        continue;
      }
      const item = node("div", "sb-memory");
      const head = node("div", "sb-memory__head");
      head.tabIndex = 0;
      head.setAttribute("role", "button");
      const chevron = node("span", "sb-memory__chevron");
      icon(chevron, "chevron-right");
      const titles = node("div", "sb-memory__titles");
      titles.append(node("span", "sb-memory__title", memory.title), node("span", "ml-memory-date", memory.date));
      head.append(chevron, titles);
      const toggle = (): void => { item.classList.toggle("is-open"); };
      head.addEventListener("click", toggle);
      head.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });

      // Expanded: the memory's photos, then its note. Click to add to the
      // middle of the page, or drag onto the page to place it.
      const body = node("div", "sb-memory__body");
      if (memory.photos.length) {
        const grid = node("div", "sb-memory__photos");
        for (const photo of memory.photos) {
          const img = node("img", "sb-memory__photo");
          img.alt = "";
          img.draggable = false;
          img.decoding = "async";
          img.tabIndex = 0;
          // Small cached thumbnail, generated in the background right away so
          // it's ready before the memory is expanded.
          void thumbnailUrl(this.app, photo).then((url) => { img.src = url; });
          const add = (): void => void this.addPhoto(photo.path);
          img.addEventListener("pointerdown", (e) => this.startSidebarDrag(e, { kind: "photo", path: photo.path }, add, () => {
            const ghost = node("img", "sb-drag-ghost__photo");
            ghost.src = img.src || this.app.vault.getResourcePath(photo);
            return ghost;
          }));
          img.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); add(); } });
          grid.appendChild(img);
        }
        body.appendChild(grid);
      }
      const noteText = plainText(memory.notes);
      if (noteText) {
        const note = node("div", "sb-memory__note");
        note.tabIndex = 0;
        note.setAttribute("role", "button");
        note.append(node("span", "ml-field__label", "note"), node("p", "sb-memory__note-text", noteText));
        const add = (): void => this.addText(noteText);
        note.addEventListener("pointerdown", (e) => this.startSidebarDrag(e, { kind: "text", text: noteText }, add, () =>
          node("div", "sb-drag-ghost__note", noteText.length > 140 ? `${noteText.slice(0, 140)}…` : noteText)));
        note.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); add(); } });
        body.appendChild(note);
      }
      // Profile photos of the people in this memory: square, added like any photo.
      const faces = memory.people
        .map((name) => ({ name, file: this.memories.people.photoFile(name) }))
        .filter((f): f is { name: string; file: TFile } => !!f.file);
      if (faces.length) {
        const row = node("div", "sb-memory__people");
        for (const { name, file } of faces) {
          const face = node("div", "sb-memory__person");
          face.tabIndex = 0;
          const img = node("img");
          img.alt = "";
          img.draggable = false;
          img.src = this.app.vault.getResourcePath(file);
          face.append(img, node("span", "sb-memory__person-name", name));
          const add = (): void => void this.addPhoto(file.path);
          face.addEventListener("pointerdown", (e) => this.startSidebarDrag(e, { kind: "photo", path: file.path }, add, () => {
            const ghost = node("img", "sb-drag-ghost__photo");
            ghost.src = img.src;
            return ghost;
          }));
          face.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); add(); } });
          row.appendChild(face);
        }
        body.appendChild(row);
      }
      if (!body.childElementCount) body.appendChild(node("p", "ml-status", "nothing to add."));
      item.append(head, body);
      this.memoryList.appendChild(item);
    }
  }

  /**
   * Drag from the sidebar with our own preview that follows the pointer.
   * (Native HTML drag-and-drop is avoided: Obsidian replaces its drag image
   * with a dark box showing the file name.) A press without movement is a click.
   */
  private startSidebarDrag(e: PointerEvent, payload: SidebarDrag, onClick: () => void, preview: () => HTMLElement): void {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    let ghost: HTMLElement | null = null;
    const overPage = (ev: PointerEvent): boolean => {
      const inside = (r: DOMRect): boolean => ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      return inside(this.wrap.getBoundingClientRect()) && inside(this.frame.getBoundingClientRect());
    };
    const move = (ev: PointerEvent): void => {
      if (ev.pointerId !== e.pointerId) return;
      if (!ghost) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        ghost = node("div", "sb-drag-ghost");
        ghost.appendChild(preview());
        document.body.appendChild(ghost);
      }
      ghost.style.left = `${ev.clientX}px`;
      ghost.style.top = `${ev.clientY}px`;
      const over = overPage(ev);
      ghost.classList.toggle("is-over", over);
      this.frame.classList.toggle("is-drop-target", over);
    };
    const end = (ev: PointerEvent): void => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      this.frame.classList.remove("is-drop-target");
      if (!ghost) { if (ev.type === "pointerup") onClick(); return; }
      ghost.remove();
      if (ev.type !== "pointerup" || !overPage(ev)) return;
      const at = this.toStage(ev);
      if (payload.kind === "photo") void this.addPhoto(payload.path, at);
      else if (payload.kind === "sticker") void this.addSticker(payload.sticker, at);
      else this.addText(payload.text, at);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }
}

/** Axis-aligned box around elements, rotation included. */
function boundsOf(items: CanvasElement[]): { x: number; y: number; w: number; h: number } | null {
  if (!items.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const it of items) {
    const rad = ((it.rotation || 0) * Math.PI) / 180;
    const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
    const hw = (Math.abs(it.w * Math.cos(rad)) + Math.abs(it.h * Math.sin(rad))) / 2;
    const hh = (Math.abs(it.w * Math.sin(rad)) + Math.abs(it.h * Math.cos(rad))) / 2;
    minX = Math.min(minX, cx - hw); maxX = Math.max(maxX, cx + hw);
    minY = Math.min(minY, cy - hh); maxY = Math.max(maxY, cy + hh);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}
