import { node } from "./components";

/**
 * A reusable square cropper: the image always fills the square; drag to
 * move it, scroll or use the slider to zoom. `render()` returns the square
 * as a JPEG.
 */

const MAX_ZOOM = 6;

export class SquareCropper {
  readonly el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private zoom: HTMLInputElement;
  private image?: ImageBitmap;
  /** Image placement in units of the square: top-left and units per image px. */
  private ox = 0;
  private oy = 0;
  private k = 1;
  private cover = 1;

  constructor(private size = 220) {
    this.el = node("div", "ml-cropper");
    this.canvas = node("canvas", "ml-cropper__canvas");
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = this.canvas.height = Math.round(size * dpr);
    this.canvas.style.width = this.canvas.style.height = `${size}px`;
    this.zoom = node("input", "ml-cropper__zoom");
    this.zoom.type = "range";
    this.zoom.min = "0";
    this.zoom.max = String(Math.log(MAX_ZOOM));
    this.zoom.step = "0.01";
    this.zoom.value = "0";
    this.zoom.addEventListener("input", () => this.setZoom(Math.exp(parseFloat(this.zoom.value)), 0.5, 0.5));
    this.el.append(this.canvas, this.zoom, node("span", "ml-cropper__hint", "drag to move · scroll or slide to zoom"));
    this.bindPointer();
  }

  async setImage(source: Blob): Promise<void> {
    const image = await createImageBitmap(source, { imageOrientation: "from-image" });
    this.image?.close();
    this.image = image;
    this.cover = 1 / Math.min(image.width, image.height);
    this.k = this.cover;
    this.ox = (1 - image.width * this.k) / 2;
    this.oy = (1 - image.height * this.k) / 2;
    this.zoom.value = "0";
    this.draw();
  }

  /** The visible square, `out` px wide, as a JPEG. */
  async render(out = 640): Promise<Blob> {
    const image = this.image;
    if (!image) throw new Error("no image");
    // Never upscale past the source's own resolution.
    const size = Math.max(1, Math.round(Math.min(out, 1 / this.k)));
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const g = canvas.getContext("2d")!;
    g.scale(size, size);
    g.drawImage(image, this.ox, this.oy, image.width * this.k, image.height * this.k);
    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("couldn't encode"))), "image/jpeg", 0.9));
  }

  destroy(): void {
    this.image?.close();
    this.image = undefined;
  }

  /** Keep the square covered. */
  private clamp(): void {
    if (!this.image) return;
    const w = this.image.width * this.k;
    const h = this.image.height * this.k;
    this.ox = Math.min(0, Math.max(1 - w, this.ox));
    this.oy = Math.min(0, Math.max(1 - h, this.oy));
  }

  private setZoom(zoom: number, ux: number, uy: number): void {
    if (!this.image) return;
    const next = this.cover * Math.min(MAX_ZOOM, Math.max(1, zoom));
    this.ox = ux - (ux - this.ox) * (next / this.k);
    this.oy = uy - (uy - this.oy) * (next / this.k);
    this.k = next;
    this.zoom.value = String(Math.log(this.k / this.cover));
    this.clamp();
    this.draw();
  }

  private toUnit(e: { clientX: number; clientY: number }): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    return [(e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height];
  }

  private bindPointer(): void {
    let drag: { start: [number, number]; ox: number; oy: number } | null = null;
    this.canvas.addEventListener("pointerdown", (e) => {
      if (!this.image || e.button !== 0) return;
      e.preventDefault();
      drag = { start: this.toUnit(e), ox: this.ox, oy: this.oy };
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const [x, y] = this.toUnit(e);
      this.ox = drag.ox + x - drag.start[0];
      this.oy = drag.oy + y - drag.start[1];
      this.clamp();
      this.draw();
    });
    const end = (): void => { drag = null; };
    this.canvas.addEventListener("pointerup", end);
    this.canvas.addEventListener("pointercancel", end);
    this.canvas.addEventListener("wheel", (e) => {
      if (!this.image) return;
      e.preventDefault();
      const [x, y] = this.toUnit(e);
      this.setZoom((this.k / this.cover) * Math.exp(-e.deltaY * 0.002), x, y);
    }, { passive: false });
  }

  private draw(): void {
    const g = this.canvas.getContext("2d");
    const image = this.image;
    if (!g) return;
    const size = this.canvas.width;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, size, size);
    if (!image) return;
    g.setTransform(size, 0, 0, size, 0, 0);
    g.drawImage(image, this.ox, this.oy, image.width * this.k, image.height * this.k);
    // Rule-of-thirds guides help with framing.
    g.strokeStyle = "rgba(255,255,255,.45)";
    g.lineWidth = 1 / size;
    g.beginPath();
    for (const t of [1 / 3, 2 / 3]) { g.moveTo(t, 0); g.lineTo(t, 1); g.moveTo(0, t); g.lineTo(1, t); }
    g.stroke();
  }
}
