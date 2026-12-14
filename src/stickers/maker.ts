import { App, Modal, Notice } from "obsidian";
import { append, button, node } from "../ui/components";
import { AutoCutResult, Mask, autoCut, loadMask, maskCanvas, paint, renderCutout, trim, workPixels } from "./cutout";
import { DEFAULT_QUAD, Point, SHAPES, shapePath } from "./shapes";
import { BOOK_COLORS_DARK, BOOK_COLORS_LIGHT } from "../bookshelf/layout";
import { Sticker, StickerFrame, StickerShape, StickerStore } from "./store";

/**
 * Make or edit a sticker.
 *
 * Shapes (four corners, circle, star, cloud): drag to move the image, scroll
 * or slide to resize it, and with four corners drag the dots.
 *
 * Cut out: the subject is found automatically; "keep" and "erase" brushes
 * fix the edges, and "find subject" with the detail slider redoes it.
 *
 * Saving bakes the result (with a white border) into a PNG. Editing an
 * existing sticker saves a new image, so stickers already placed on pages
 * keep their old look.
 */
export function makeSticker(app: App, store: StickerStore, editing?: Sticker): Promise<Sticker | null> {
  return new Promise((resolve) => new StickerMaker(app, store, resolve, editing).open());
}

const VIEW = 340; // preview size, CSS px
const OUT = 640; // exported size of a shape's unit square, px
const BORDER = 0.035; // white border of shape stickers, in units
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 8;

/** Border colours: white, then the bookshelf palette. */
const OUTLINE_COLORS = ["#FFFFFF", ...BOOK_COLORS_DARK, ...BOOK_COLORS_LIGHT];

const CUTOUT_ICON = "M12 2l1.6 4.4L18 8l-4.4 1.6L12 14l-1.6-4.4L6 8l4.4-1.6zM5 15l.9 2.1L8 18l-2.1.9L5 21l-.9-2.1L2 18l2.1-.9zM18 14l.7 1.6 1.6.7-1.6.7-.7 1.6-.7-1.6-1.6-.7 1.6-.7z";

class StickerMaker extends Modal {
  private image?: ImageBitmap;
  /** The original file, only when newly chosen (so editing can keep the old one). */
  private chosen?: Blob;
  private shape: StickerShape = "circle";
  /** Border colour: white or one of the book colours. */
  private outline = OUTLINE_COLORS[0];
  private quad: Point[] = DEFAULT_QUAD.map((p) => [...p] as Point);
  /** Shape framing: image top-left and units per image pixel. */
  private ox = 0;
  private oy = 0;
  private k = 1;
  private cover = 1;
  /** Cut-out state. */
  private pixels?: ImageData;
  private mask?: Mask;
  private maskDirty = true;
  private maskLayer?: HTMLCanvasElement;
  private keep = false;
  private brush = 14;
  private detail = 0.5;
  private cutNote?: string;

  private canvas!: HTMLCanvasElement;
  private side!: HTMLElement;
  private save!: HTMLButtonElement;
  private fileInput!: HTMLInputElement;
  private done = false;
  private frame = 0;
  private pointer: { x: number; y: number } | null = null;

  constructor(
    app: App,
    private store: StickerStore,
    private resolve: (sticker: Sticker | null) => void,
    private editing?: Sticker,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.classList.add("ml-sticker-modal");
    const root = this.contentEl;
    root.replaceChildren();
    root.classList.add("ml-root", "ml-sticker-maker");

    this.fileInput = node("input");
    this.fileInput.type = "file";
    this.fileInput.accept = "image/*";
    this.fileInput.hidden = true;
    this.fileInput.addEventListener("change", () => {
      const f = this.fileInput.files?.[0];
      this.fileInput.value = "";
      if (f) void this.load(f, true);
    });

    const stage = node("div", "ml-sticker-maker__stage");
    this.canvas = node("canvas", "ml-sticker-maker__canvas");
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = this.canvas.height = VIEW * dpr;
    const empty = node("div", "ml-sticker-maker__empty");
    append(empty, node("span", "", "choose an image"), node("span", "ml-sticker-maker__sub", "or drop one here"));
    empty.addEventListener("click", () => this.fileInput.click());
    append(stage, this.canvas, empty);
    stage.addEventListener("dragover", (e) => { e.preventDefault(); stage.classList.add("is-over"); });
    stage.addEventListener("dragleave", () => stage.classList.remove("is-over"));
    stage.addEventListener("drop", (e) => {
      e.preventDefault();
      stage.classList.remove("is-over");
      const f = e.dataTransfer?.files?.[0];
      if (f) void this.load(f, true);
    });

    this.side = node("div", "ml-sticker-maker__side");
    const body = node("div", "ml-sticker-maker__body");
    append(body, stage, this.side);

    const actions = node("div", "ml-sticker-maker__actions");
    this.save = button(this.editing ? "save changes" : "save sticker", "primary", () => void this.finish());
    this.save.disabled = true;
    append(actions, button("cancel", "quiet", () => this.close()), this.save);
    const title = this.editing ? "edit sticker" : "new sticker";
    append(root, node("h2", "ml-sticker-maker__title", title), body);
    if (this.editing) root.appendChild(node("p", "ml-sticker-maker__note", "changes apply to stickers you place from now on. Ones already on pages stay as they are."));
    append(root, actions, this.fileInput);

    this.bindPointer();
    this.renderSide();
    this.draw();
    if (this.editing) void this.loadExisting(this.editing);
  }

  onClose(): void {
    if (!this.done) this.resolve(null);
    cancelAnimationFrame(this.frame);
    this.image?.close();
    this.contentEl.replaceChildren();
  }

  // ---- side panel ----

  private renderSide(): void {
    const side = this.side;
    side.replaceChildren();
    const dpr = window.devicePixelRatio || 1;
    const shapes = node("div", "ml-sticker-maker__shapes");
    const options: Array<{ key: StickerShape; label: string }> = [...SHAPES, { key: "cutout", label: "cut out" }];
    for (const { key, label } of options) {
      const option = node("div", `ml-sticker-maker__shape${key === this.shape ? " is-active" : ""}${key === "cutout" ? " ml-sticker-maker__shape--wide" : ""}`);
      option.dataset.shape = key;
      option.tabIndex = 0;
      option.setAttribute("role", "button");
      const icon = node("canvas");
      icon.width = icon.height = 44 * dpr;
      const g = icon.getContext("2d")!;
      g.fillStyle = "#5599d1";
      if (key === "cutout") {
        g.scale((44 * dpr) / 24, (44 * dpr) / 24);
        g.fill(new Path2D(CUTOUT_ICON));
      } else {
        g.scale(44 * dpr, 44 * dpr);
        shapePath(g, key);
        g.fill();
      }
      append(option, icon, node("span", "", label));
      const pick = (): void => this.setShape(key);
      option.addEventListener("click", pick);
      option.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
      shapes.appendChild(option);
    }
    append(side, node("span", "ml-field__label", "shape"), shapes);

    if (this.shape === "cutout") {
      const tools = node("div", "ml-sticker-maker__brushes");
      for (const keep of [true, false]) {
        const b = button(keep ? "keep" : "erase", "quiet", () => { this.keep = keep; this.renderSide(); });
        b.classList.add("ml-sticker-maker__brush");
        b.classList.toggle("is-active", this.keep === keep);
        tools.appendChild(b);
      }
      const size = this.slider("brush size", 4, 50, 1, this.brush, (v) => { this.brush = v; this.draw(); });
      const detail = this.slider("background cut", 0, 1, 0.01, this.detail, (v) => { this.detail = v; });
      detail.input.addEventListener("change", () => this.runAutoCut());
      const redo = button("find subject again", "quiet", () => this.runAutoCut());
      append(side, node("span", "ml-field__label", "brush"), tools, size.root, detail.root, redo);
      side.appendChild(node("p", "ml-sticker-maker__hint", this.cutNote ??
        "paint with keep to add what was cut off, erase to remove the rest. Raise “background cut” to cut away more."));
    } else {
      const zoom = this.slider("size", Math.log(MIN_ZOOM), Math.log(MAX_ZOOM), 0.01, Math.log(this.k / this.cover || 1),
        (v) => this.setZoom(Math.exp(v), 0.5, 0.5));
      zoom.input.classList.add("ml-sticker-maker__zoom");
      append(side, zoom.root, node("p", "ml-sticker-maker__hint",
        "drag to move the image, scroll to resize. With four corners, drag the dots."));
    }
    side.appendChild(this.outlinePicker());
    side.appendChild(button("choose another image", "quiet", () => this.fileInput.click()));
  }

  /** Discrete border colours: white plus the bookshelf palette. */
  private outlinePicker(): HTMLElement {
    const root = node("div", "ml-field");
    const rows = [OUTLINE_COLORS.slice(0, 6), OUTLINE_COLORS.slice(6)];
    root.appendChild(node("span", "ml-field__label", "outline"));
    for (const colors of rows) {
      const row = node("div", "sb-frame-swatches ml-sticker-maker__outlines");
      for (const color of colors) {
        const swatch = node("div", `sb-frame-swatch${color === this.outline ? " is-active" : ""}`);
        swatch.dataset.color = color;
        swatch.style.background = color;
        swatch.tabIndex = 0;
        swatch.setAttribute("role", "button");
        swatch.appendChild(node("span", "ml-sr-only", color === "#FFFFFF" ? "white" : color));
        const pick = (): void => {
          this.outline = color;
          root.querySelectorAll(".sb-frame-swatch").forEach((el) => el.classList.toggle("is-active", el === swatch));
          this.draw();
        };
        swatch.addEventListener("click", pick);
        swatch.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
        row.appendChild(swatch);
      }
      root.appendChild(row);
    }
    return root;
  }

  private slider(label: string, min: number, max: number, step: number, value: number, onInput: (v: number) => void):
  { root: HTMLElement; input: HTMLInputElement } {
    const input = node("input");
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.addEventListener("input", () => onInput(parseFloat(input.value)));
    const root = node("label", "ml-field");
    append(root, node("span", "ml-field__label", label), input);
    return { root, input };
  }

  private setShape(shape: StickerShape): void {
    this.shape = shape;
    if (shape === "cutout" && this.image && !this.mask) this.runAutoCut(false);
    this.renderSide();
    this.draw();
  }

  // ---- image ----

  private async load(source: Blob, chosen: boolean): Promise<boolean> {
    let image: ImageBitmap;
    try {
      image = await createImageBitmap(source, { imageOrientation: "from-image" });
    } catch {
      new Notice("That file doesn't look like an image.");
      return false;
    }
    this.image?.close();
    this.image = image;
    if (chosen) this.chosen = source;
    this.cover = 1 / Math.min(image.width, image.height);
    this.k = this.cover;
    this.ox = (1 - image.width * this.k) / 2;
    this.oy = (1 - image.height * this.k) / 2;
    this.pixels = workPixels(image);
    this.mask = undefined;
    this.cutNote = undefined;
    if (this.shape === "cutout") this.runAutoCut(false);
    this.save.disabled = false;
    this.contentEl.querySelector(".ml-sticker-maker__stage")?.classList.add("has-image");
    this.renderSide();
    this.draw();
    return true;
  }

  /** Start from what an existing sticker was made from. */
  private async loadExisting(sticker: Sticker): Promise<void> {
    const bytes = (await this.store.readBinary(sticker.source)) ?? (await this.store.readBinary(sticker.file));
    if (!bytes) return;
    this.shape = sticker.shape;
    this.outline = OUTLINE_COLORS.find((c) => c.toUpperCase() === sticker.outline?.toUpperCase()) ?? OUTLINE_COLORS[0];
    if (!(await this.load(new Blob([bytes]), false))) return;
    if (sticker.shape !== "cutout" && sticker.frame && sticker.source) {
      this.quad = sticker.frame.quad.map((p) => [...p] as Point);
      this.ox = sticker.frame.ox;
      this.oy = sticker.frame.oy;
      this.k = sticker.frame.k;
    }
    if (sticker.shape === "cutout" && this.pixels) {
      const saved = await this.store.readBinary(sticker.mask);
      if (saved) {
        this.mask = await loadMask(new Blob([saved]), this.pixels.width, this.pixels.height);
        this.maskDirty = true;
        this.cutNote = undefined;
      }
    }
    this.renderSide();
    this.draw();
  }

  private runAutoCut(redraw = true): void {
    if (!this.pixels) return;
    const result: AutoCutResult = autoCut(this.pixels, this.detail);
    this.mask = result.mask;
    this.maskDirty = true;
    this.cutNote = result.found ? undefined
      : "couldn't find a clear subject, so everything is kept. Paint with erase to cut away the background.";
    if (redraw) { this.renderSide(); this.draw(); }
  }

  // ---- shape framing ----

  /** Zoom relative to "cover", keeping the unit point (ux, uy) fixed. */
  private setZoom(zoom: number, ux: number, uy: number): void {
    if (!this.image) return;
    const next = this.cover * Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
    this.ox = ux - (ux - this.ox) * (next / this.k);
    this.oy = uy - (uy - this.oy) * (next / this.k);
    this.k = next;
    const slider = this.side.querySelector<HTMLInputElement>(".ml-sticker-maker__zoom");
    if (slider) slider.value = String(Math.log(this.k / this.cover));
    this.draw();
  }

  private toUnit(e: { clientX: number; clientY: number }): Point {
    const rect = this.canvas.getBoundingClientRect();
    return [(e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height];
  }

  /** Where the whole image sits in cut-out view (contained), in units. */
  private containBox(): { x: number; y: number; w: number; h: number } {
    const image = this.image!;
    const s = 0.94 / Math.max(image.width, image.height);
    const w = image.width * s, h = image.height * s;
    return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
  }

  private paintAt(p: Point): void {
    if (!this.mask) return;
    const box = this.containBox();
    const mx = ((p[0] - box.x) / box.w) * this.mask.w;
    const my = ((p[1] - box.y) / box.h) * this.mask.h;
    const radius = (this.brush / VIEW / box.w) * this.mask.w;
    paint(this.mask, mx, my, radius, this.keep);
    this.maskDirty = true;
  }

  private bindPointer(): void {
    let drag: { corner: number; start: Point; ox: number; oy: number; last: Point } | null = null;
    this.canvas.addEventListener("pointerdown", (e) => {
      if (!this.image || e.button !== 0) return;
      const p = this.toUnit(e);
      let corner = -1;
      if (this.shape === "quad") {
        const near = 14 / VIEW;
        corner = this.quad.findIndex(([x, y]) => Math.hypot(x - p[0], y - p[1]) < near);
      }
      drag = { corner, start: p, ox: this.ox, oy: this.oy, last: p };
      if (this.shape === "cutout") { this.paintAt(p); this.draw(); }
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener("pointermove", (e) => {
      const p = this.toUnit(e);
      this.pointer = { x: p[0], y: p[1] };
      if (!drag) { if (this.shape === "cutout") this.draw(); return; }
      if (this.shape === "cutout") {
        // Fill in between events so fast strokes stay continuous.
        const steps = Math.max(1, Math.ceil(Math.hypot(p[0] - drag.last[0], p[1] - drag.last[1]) * VIEW / 3));
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          this.paintAt([drag.last[0] + (p[0] - drag.last[0]) * t, drag.last[1] + (p[1] - drag.last[1]) * t]);
        }
        drag.last = p;
      } else if (drag.corner >= 0) {
        this.quad[drag.corner] = [Math.min(1, Math.max(0, p[0])), Math.min(1, Math.max(0, p[1]))];
      } else {
        this.ox = drag.ox + p[0] - drag.start[0];
        this.oy = drag.oy + p[1] - drag.start[1];
      }
      this.draw();
    });
    const end = (): void => { drag = null; };
    this.canvas.addEventListener("pointerup", end);
    this.canvas.addEventListener("pointercancel", end);
    this.canvas.addEventListener("pointerleave", () => { this.pointer = null; if (this.shape === "cutout") this.draw(); });
    this.canvas.addEventListener("wheel", (e) => {
      if (!this.image || this.shape === "cutout") return;
      e.preventDefault();
      const [ux, uy] = this.toUnit(e);
      this.setZoom((this.k / this.cover) * Math.exp(-e.deltaY * 0.002), ux, uy);
    }, { passive: false });
  }

  // ---- drawing ----

  private draw(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => (this.shape === "cutout" ? this.drawCutout() : this.drawShape()));
  }

  private context(): { g: CanvasRenderingContext2D; size: number } | null {
    const g = this.canvas.getContext("2d");
    if (!g) return null;
    const size = this.canvas.width;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, size, size);
    g.setTransform(size, 0, 0, size, 0, 0);
    return { g, size };
  }

  /** Preview: the image dimmed, the shape at full strength, outlined. */
  private drawShape(): void {
    const ctx = this.context();
    if (!ctx) return;
    const { g, size } = ctx;
    const image = this.image;
    if (image) {
      g.globalAlpha = 0.28;
      g.drawImage(image, this.ox, this.oy, image.width * this.k, image.height * this.k);
      g.globalAlpha = 1;
      // The border as it will be saved.
      g.save();
      shapePath(g, this.shape, this.quad);
      g.lineJoin = "round";
      g.lineWidth = BORDER * 2;
      g.strokeStyle = this.outline;
      g.stroke();
      g.restore();
    }
    g.save();
    shapePath(g, this.shape, this.quad);
    g.fillStyle = image ? this.outline : "rgba(85,153,209,.08)";
    g.fill();
    g.clip();
    if (image) g.drawImage(image, this.ox, this.oy, image.width * this.k, image.height * this.k);
    g.restore();
    shapePath(g, this.shape, this.quad);
    g.lineWidth = 3 / size;
    g.strokeStyle = "#ffffff";
    g.stroke();
    g.lineWidth = 1.5 / size;
    g.setLineDash([6 / size, 5 / size]);
    g.strokeStyle = "#3474a5";
    g.stroke();
    g.setLineDash([]);
    if (this.shape === "quad" && image) {
      for (const [x, y] of this.quad) {
        g.beginPath();
        g.arc(x, y, 7 / VIEW, 0, Math.PI * 2);
        g.fillStyle = "#ffffff";
        g.fill();
        g.lineWidth = 2 / VIEW;
        g.strokeStyle = "#3474a5";
        g.stroke();
      }
    }
  }

  /** Preview: what's cut away is faded; the subject is outlined. */
  private drawCutout(): void {
    const ctx = this.context();
    if (!ctx || !this.image) return;
    const { g, size } = ctx;
    const box = this.containBox();
    g.globalAlpha = 0.22;
    g.drawImage(this.image, box.x, box.y, box.w, box.h);
    g.globalAlpha = 1;
    if (this.mask) {
      if (this.maskDirty || !this.maskLayer) { this.maskLayer = maskCanvas(this.mask); this.maskDirty = false; }
      // Subject at full strength on its border, as it will be saved.
      const layer = document.createElement("canvas");
      layer.width = layer.height = size;
      const lg = layer.getContext("2d")!;
      lg.setTransform(size, 0, 0, size, 0, 0);
      lg.drawImage(this.image, box.x, box.y, box.w, box.h);
      lg.globalCompositeOperation = "destination-in";
      lg.drawImage(this.maskLayer, box.x, box.y, box.w, box.h);
      g.setTransform(1, 0, 0, 1, 0, 0);
      const silhouette = document.createElement("canvas");
      silhouette.width = silhouette.height = size;
      const sg = silhouette.getContext("2d")!;
      sg.drawImage(layer, 0, 0);
      sg.globalCompositeOperation = "source-in";
      sg.fillStyle = this.outline;
      sg.fillRect(0, 0, size, size);
      // Same border width as renderCutout: 2.2% of the subject's longer side.
      const border = Math.max(2, Math.max(box.w, box.h) * size * 0.022);
      g.save();
      g.shadowColor = "rgba(30,45,60,.28)";
      g.shadowBlur = border;
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        g.drawImage(silhouette, Math.cos(a) * border, Math.sin(a) * border);
        if (i === 0) g.shadowColor = "transparent";
      }
      g.restore();
      g.drawImage(layer, 0, 0);
      g.setTransform(size, 0, 0, size, 0, 0);
    }
    if (this.pointer) {
      g.beginPath();
      g.arc(this.pointer.x, this.pointer.y, this.brush / VIEW, 0, Math.PI * 2);
      g.lineWidth = 1.5 / VIEW;
      g.strokeStyle = this.keep ? "#2f8f5b" : "#c2412f";
      g.stroke();
    }
  }

  // ---- saving ----

  /** Bake a shape sticker with its coloured border and soft shadow, trimmed to fit. */
  private renderShape(): HTMLCanvasElement {
    const image = this.image!;
    const margin = Math.ceil(OUT * (BORDER + 0.04));
    const full = document.createElement("canvas");
    full.width = full.height = OUT + margin * 2;
    const g = full.getContext("2d")!;
    g.translate(margin, margin);
    g.scale(OUT, OUT);
    g.lineJoin = "round";
    g.save();
    g.shadowColor = "rgba(30,45,60,.28)";
    g.shadowBlur = 14;
    g.shadowOffsetY = 5;
    shapePath(g, this.shape, this.quad);
    g.fillStyle = this.outline;
    g.fill();
    g.lineWidth = BORDER * 2;
    g.strokeStyle = this.outline;
    g.stroke();
    g.restore();
    g.save();
    shapePath(g, this.shape, this.quad);
    g.clip();
    g.drawImage(image, this.ox, this.oy, image.width * this.k, image.height * this.k);
    g.restore();
    return trim(full);
  }

  private async finish(): Promise<void> {
    if (!this.image) return;
    if (this.shape === "cutout" && this.mask && !this.mask.data.some((v) => v)) {
      new Notice("Nothing is kept. Paint with keep to choose what the sticker shows.");
      return;
    }
    this.save.disabled = true;
    this.save.textContent = "saving…";
    try {
      const toPng = (canvas: HTMLCanvasElement): Promise<Blob> => new Promise((ok, fail) =>
        canvas.toBlob((b) => (b ? ok(b) : fail(new Error("couldn't encode"))), "image/png"));
      const cutout = this.shape === "cutout";
      if (cutout && !this.mask) this.runAutoCut(false);
      const png = await toPng(cutout ? renderCutout(this.image, this.mask!, this.outline) : this.renderShape());
      // An old sticker made before sources were kept: its PNG becomes the source.
      const source = this.chosen ?? (this.editing && !this.editing.source
        ? new Blob([(await this.store.readBinary(this.editing.file))!], { type: "image/png" })
        : undefined);
      const frame: StickerFrame | undefined = cutout ? undefined
        : { quad: this.quad.map((p) => [...p] as [number, number]), ox: this.ox, oy: this.oy, k: this.k };
      const mask = cutout ? await toPng(maskCanvas(this.mask!)) : undefined;
      const sticker = await this.store.save({ png, shape: this.shape, source, frame, mask, outline: this.outline }, this.editing?.id);
      this.done = true;
      this.resolve(sticker);
      this.close();
    } catch (error) {
      console.error("in case i forget: couldn't save sticker", error);
      new Notice("Couldn't save the sticker.");
      this.save.disabled = false;
      this.save.textContent = this.editing ? "save changes" : "save sticker";
    }
  }
}
