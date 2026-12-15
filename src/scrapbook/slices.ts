import { node } from "../ui/components";
import frameArt from "../../assets/frame.png";
import polaroidArt from "../../assets/polaroid_frame.png";
import { applyFont } from "../fonts";
import reelArt from "../../assets/reel_frame.png";
import washiTape from "../../assets/washitape.png";
import maskingTape from "../../assets/maskingtape.png";

/**
 * Stretchy artwork for the page: washi tape and photo frames.
 *
 * Each piece of art is cut into fixed ends (the tape's torn edges, the
 * frame's corners) and a middle that repeats. The repeating part is found
 * automatically: two columns far enough apart that look the same, so tile
 * after tile joins without a visible seam. CSS `background-repeat: round`
 * then fits a whole number of tiles into any length, so the art can grow to
 * any size without stretching its ends.
 *
 * Everything is cut once per session (and per colour, for frames) and shared.
 */

/**
 * A tape design. To add one: put its PNG in assets/, import it above and
 * list it here. The art should be one strip, roughly horizontal, on
 * transparency; `prepare` can fix art that isn't (see masking tape).
 */
export interface TapeDesign {
  id: string;
  name: string;
  src: string;
  /** Has a pattern (dots) to scatter at random. Plain tape: false, so creases aren't mistaken for dots. */
  motifs: boolean;
  /** Clean up the art before it's cut: drop a fake background, straighten it. */
  prepare?: (img: HTMLImageElement) => HTMLCanvasElement;
}

export const TAPES: TapeDesign[] = [
  { id: "washitape", name: "polka", src: washiTape, motifs: true },
  {
    id: "maskingtape", name: "masking", src: maskingTape, motifs: false,
    // Its "transparent" background is a grey checkerboard painted in, and
    // the strip rises 5.4° to the right.
    prepare: (img) => straightened(withoutCheckerboard(img), 5.4),
  },
];

export const DEFAULT_TAPE_HEIGHT = 70; // stage units

/** One cut piece: an image URL and its size in source pixels. */
interface Piece { url: string; w: number; h: number }

/** A strip: fixed start, a seamless repeating tile, fixed end. */
interface Strip { start: Piece; tile: Piece; end: Piece; vertical: boolean; range: [number, number] }

export interface TapeSlices {
  /** The tape without its motifs: torn ends and a seamless repeat. */
  strip: Strip;
  height: number;
  /** Motifs (dots) scattered at random on a long transparent layer, laid over the whole tape. */
  dots: Piece | null;
}

export interface FrameSlices {
  /** Top-left, top-right, bottom-right, bottom-left (each keeps its own size). */
  corners: Piece[];
  /** Top, right, bottom, left. */
  edges: Strip[];
  /** The band from the outer edge to the opening, source px. */
  band: { top: number; right: number; bottom: number; left: number };
  /** Page units per source pixel. */
  scale: number;
  /** How much of the band overlaps the photo, so no gap shows (0–1). */
  overlap: number;
  /**
   * Pieces that keep their size and place instead of stretching (the film's
   * lettering, the polaroid's tape). Offsets in source px from the anchor:
   * a corner of the frame's outer edge, or the middle of its top edge.
   */
  decorations: Array<{ piece: Piece; anchor: "tl" | "tr" | "bl" | "br" | "top"; x: number; y: number }>;
}

// ---- loading and cutting ----------------------------------------------------

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("couldn't load artwork"));
    img.src = src;
  });
}

export function canvasOf(w: number, h: number): { canvas: HTMLCanvasElement; g: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  return { canvas, g: canvas.getContext("2d", { willReadFrequently: true })! };
}

/** The art trimmed to its visible pixels. */
export function trimmed(img: CanvasImageSource & { width: number; height: number }): HTMLCanvasElement {
  const { canvas, g } = canvasOf(img.width, img.height);
  g.drawImage(img, 0, 0);
  const { data, width, height } = g.getImageData(0, 0, canvas.width, canvas.height);
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 20) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return canvas;
  const out = canvasOf(maxX - minX + 1, maxY - minY + 1);
  out.g.drawImage(canvas, -minX, -minY);
  return out.canvas;
}

function cut(source: HTMLCanvasElement, x: number, y: number, w: number, h: number): Piece {
  const { canvas, g } = canvasOf(w, h);
  g.drawImage(source, x, y, w, h, 0, 0, canvas.width, canvas.height);
  return { url: canvas.toDataURL("image/png"), w: canvas.width, h: canvas.height };
}

/**
 * Within columns [from, to) of a horizontal band, find a < b whose columns
 * (and a few after them) match best: [a, b) then repeats seamlessly.
 */
function findRepeat(band: HTMLCanvasElement, from: number, to: number, penalty?: Float32Array, minSpan = 0.3): [number, number] {
  const { width: w, height: h } = band;
  const data = band.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
  const step = Math.max(1, Math.floor(h / 80));
  const rows = Math.ceil(h / step);
  const cols: Float32Array[] = [];
  for (let x = 0; x < w; x++) {
    const col = new Float32Array(rows * 4);
    for (let r = 0; r < rows; r++) {
      const i = ((r * step) * w + x) * 4;
      const a = data[i + 3] / 255;
      col[r * 4] = data[i] * a;
      col[r * 4 + 1] = data[i + 1] * a;
      col[r * 4 + 2] = data[i + 2] * a;
      col[r * 4 + 3] = data[i + 3] * 1.5; // shape (alpha) matters most
    }
    cols.push(col);
  }
  const diff = (p: number, q: number): number => {
    const A = cols[p], B = cols[q];
    let s = 0;
    for (let i = 0; i < A.length; i++) s += (A[i] - B[i]) ** 2;
    return s;
  };
  const len = to - from;
  const span = 4;
  let best: [number, number] = [from, to];
  let bestCost = Infinity;
  for (let a = from; a < from + len * 0.4 && a + span < to; a++) {
    for (let b = Math.ceil(a + len * minSpan); b + span < to && b < a + len * 0.85; b++) {
      let cost = 0;
      for (let k = 0; k < span; k++) cost += diff(a + k, b + k);
      if (penalty) cost += penalty[a] + penalty[b];
      if (cost < bestCost) { bestCost = cost; best = [a, b]; }
    }
  }
  return best;
}

/** Transposed copy: column i of the result is row i of the source. */
function transposed(source: HTMLCanvasElement): HTMLCanvasElement {
  const { canvas, g } = canvasOf(source.height, source.width);
  g.setTransform(0, 1, 1, 0, 0, 0);
  g.drawImage(source, 0, 0);
  return canvas;
}

/** Cut a band (already isolated) into start / tile / end along its length. */
function makeStrip(band: HTMLCanvasElement, vertical: boolean, margin: number, penalty?: Float32Array, minSpan?: number): Strip {
  const along = vertical ? transposed(band) : band;
  const length = along.width;
  const [a, b] = findRepeat(along, Math.round(length * margin), Math.round(length * (1 - margin)), penalty, minSpan);
  const piece = (p: number, q: number): Piece => vertical
    ? cut(band, 0, p, band.width, q - p)
    : cut(band, p, 0, q - p, band.height);
  return { start: piece(0, a), tile: piece(a, b), end: piece(b, length), vertical, range: [a, b] };
}

/**
 * A horizontal repeat [a, b) whose last stretch fades into the texture just
 * before a, so the end of one copy flows straight into the start of the next.
 * For textures (paper), where a cross-fade is invisible.
 */
function blendedTile(band: HTMLCanvasElement, a: number, b: number): Piece {
  const tw = b - a, h = band.height;
  const k = Math.min(a, Math.floor(tw / 3));
  const { canvas, g } = canvasOf(tw, h);
  g.drawImage(band, a, 0, tw, h, 0, 0, tw, h);
  if (k > 0) {
    const img = g.getImageData(0, 0, tw, h);
    const before = band.getContext("2d", { willReadFrequently: true })!.getImageData(a - k, 0, k, h).data;
    const d = img.data;
    for (let x = 0; x < k; x++) {
      const t = (x + 1) / (k + 1); // 0 → keep the tile, 1 → what precedes a
      const tx = tw - k + x;
      for (let y = 0; y < h; y++) {
        const i = (y * tw + tx) * 4, j = (y * k + x) * 4;
        for (let c = 0; c < 4; c++) d[i + c] = d[i + c] * (1 - t) + before[j + c] * t;
      }
    }
    g.putImageData(img, 0, 0);
  }
  return { url: canvas.toDataURL("image/png"), w: tw, h };
}

// ---- tape -------------------------------------------------------------------

const tapeCache = new Map<string, Promise<TapeSlices>>();

export function tapeSlices(id: string): Promise<TapeSlices> {
  let pending = tapeCache.get(id);
  if (!pending) {
    const design = TAPES.find((t) => t.id === id) ?? TAPES[0];
    pending = loadImage(design.src).then((img) => {
      const art = trimmed(design.prepare ? design.prepare(img) : img);
      const motifs: Motifs = design.motifs ? findMotifs(art) : { mask: new Uint8Array(0), sprites: [], coverage: 0 };
      // The tape's own dots line up in rows when repeated, so they're painted
      // out of the art and drawn instead as one random layer over the tape.
      const clean = evenLighting(motifs.sprites.length ? withoutMotifs(art, motifs.mask) : art);
      // Torn ends take up to ~12% at each side; the repeat comes from between.
      // A long repeat, so the paper's texture doesn't show bands.
      const strip = makeStrip(clean, false, 0.12, undefined, 0.6);
      strip.tile = blendedTile(clean, strip.range[0], strip.range[1]);
      const dots = motifs.sprites.length ? dotLayer(motifs, art.height, id) : null;
      return { strip, height: art.height, dots };
    });
    tapeCache.set(id, pending);
  }
  return pending;
}

/** A tape's art as it's used (prepared and trimmed), for the tape drawer. */
export function tapePreview(id: string): Promise<string> {
  const design = TAPES.find((t) => t.id === id) ?? TAPES[0];
  if (!design.prepare) return Promise.resolve(design.src);
  return loadImage(design.src).then((img) => trimmed(design.prepare!(img)).toDataURL("image/png"));
}

/**
 * Art whose "transparent" background is a painted grey/white checkerboard:
 * the grey pixels joined to the image's border become see-through. The tape
 * itself is tinted, so it's never mistaken for background.
 */
function withoutCheckerboard(img: HTMLImageElement): HTMLCanvasElement {
  const { canvas, g } = canvasOf(img.width, img.height);
  g.drawImage(img, 0, 0);
  const { width: w, height: h } = canvas;
  const data = g.getImageData(0, 0, w, h);
  const d = data.data;
  const grey = (p: number): boolean => {
    const i = p * 4;
    return Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) <= 8 && d[i] > 170;
  };
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
  while (stack.length) {
    const p = stack.pop()!;
    if (seen[p] || !grey(p)) continue;
    seen[p] = 1;
    d[p * 4 + 3] = 0;
    const x = p % w;
    if (x > 0) stack.push(p - 1);
    if (x < w - 1) stack.push(p + 1);
    if (p >= w) stack.push(p - w);
    if (p < w * (h - 1)) stack.push(p + w);
  }
  // Soften the cut: tape pixels next to background are half see-through.
  for (let p = 0; p < w * h; p++) {
    if (seen[p]) continue;
    const x = p % w;
    if ((x > 0 && seen[p - 1]) || (x < w - 1 && seen[p + 1]) || (p >= w && seen[p - w]) || (p < w * (h - 1) && seen[p + w])) {
      d[p * 4 + 3] = 140;
    }
  }
  g.putImageData(data, 0, 0);
  return canvas;
}

/** Turned `degrees` clockwise about its middle, on a canvas big enough to hold it. */
function straightened(art: HTMLCanvasElement, degrees: number): HTMLCanvasElement {
  const a = (degrees * Math.PI) / 180;
  const w = Math.ceil(art.width * Math.abs(Math.cos(a)) + art.height * Math.abs(Math.sin(a)));
  const h = Math.ceil(art.width * Math.abs(Math.sin(a)) + art.height * Math.abs(Math.cos(a)));
  const { canvas, g } = canvasOf(w, h);
  g.imageSmoothingQuality = "high";
  g.translate(w / 2, h / 2);
  g.rotate(a);
  g.drawImage(art, -art.width / 2, -art.height / 2);
  return canvas;
}

// ---- random scatter (polka dots and other motifs) ----------------------------

interface Motifs {
  /** 1 where a pixel belongs to a motif. */
  mask: Uint8Array;
  /** Whole motifs cut out (alpha = motif only). */
  sprites: HTMLCanvasElement[];
  /** Share of the tape's opaque area that motifs cover. */
  coverage: number;
}

/**
 * Motifs are the marks that stand out from the tape's main colour (the dots).
 * A pixel is part of one when its colour is far from the tape's median.
 */
function findMotifs(art: HTMLCanvasElement): Motifs {
  const { width: w, height: h } = art;
  const data = art.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
  const opaque = (i: number): boolean => data[i * 4 + 3] > 200;
  const rs: number[] = [], gs: number[] = [], bs: number[] = [];
  for (let i = 0; i < w * h; i += 7) if (opaque(i)) { rs.push(data[i * 4]); gs.push(data[i * 4 + 1]); bs.push(data[i * 4 + 2]); }
  const med = (v: number[]): number => v.sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;
  const base = [med(rs), med(gs), med(bs)];
  const dist = (i: number, c: number[]): number => Math.hypot(data[i * 4] - c[0], data[i * 4 + 1] - c[1], data[i * 4 + 2] - c[2]);
  // The motif colour: the median of clearly different pixels. Then a pixel
  // belongs to a motif when it's nearer that colour than the tape's.
  const mr: number[] = [], mg: number[] = [], mb: number[] = [];
  for (let i = 0; i < w * h; i += 3) if (opaque(i) && dist(i, base) > 70) { mr.push(data[i * 4]); mg.push(data[i * 4 + 1]); mb.push(data[i * 4 + 2]); }
  const motifColour = [med(mr), med(mg), med(mb)];
  const mask = new Uint8Array(w * h);
  let motifPixels = 0, opaquePixels = 0;
  for (let i = 0; i < w * h; i++) {
    if (data[i * 4 + 3] < 30) continue;
    const isMotif = mr.length > 0 && dist(i, motifColour) < dist(i, base);
    if (isMotif) mask[i] = 1;
    if (!opaque(i)) continue;
    opaquePixels++;
    if (isMotif) motifPixels++;
  }
  // Close small holes (texture speckles inside a motif), then grow the mask
  // a little so soft motif edges are included.
  let grown = mask;
  for (let pass = 0; pass < 3; pass++) {
    const next = new Uint8Array(grown);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!grown[i] && (grown[i - 1] || grown[i + 1] || grown[i - w] || grown[i + w])) next[i] = 1;
      }
    }
    grown = next;
  }
  // Whole motifs (not cut by the tape's edges or ends) become sprites.
  const seen = new Uint8Array(w * h);
  const sprites: HTMLCanvasElement[] = [];
  const minArea = (h * h) / 400;
  for (let start = 0; start < w * h; start++) {
    if (!grown[start] || seen[start]) continue;
    const stack = [start];
    const pixels: number[] = [];
    seen[start] = 1;
    let minX = w, minY = h, maxX = 0, maxY = 0, touches = false;
    while (stack.length) {
      const i = stack.pop()!;
      pixels.push(i);
      const x = i % w, y = (i - x) / w;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j < 0) continue;
        if (!data[j * 4 + 3]) touches = true; // reaches transparency: cut by an edge
        if (grown[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
      }
    }
    if (touches || pixels.length < minArea || minX < w * 0.1 || maxX > w * 0.9) continue;
    const sw = maxX - minX + 1, sh = maxY - minY + 1;
    const { canvas, g } = canvasOf(sw, sh);
    const img = g.createImageData(sw, sh);
    for (const i of pixels) {
      const x = i % w, y = (i - x) / w;
      const o = ((y - minY) * sw + (x - minX)) * 4;
      img.data[o] = data[i * 4]; img.data[o + 1] = data[i * 4 + 1]; img.data[o + 2] = data[i * 4 + 2];
      img.data[o + 3] = mask[i] ? data[i * 4 + 3] : Math.round(data[i * 4 + 3] * 0.35); // soft rim
    }
    g.putImageData(img, 0, 0);
    sprites.push(canvas);
  }
  return { mask: grown, sprites, coverage: opaquePixels ? motifPixels / opaquePixels : 0 };
}

/** Small seeded random numbers, so a design looks the same every time. */
function seeded(seed: string): () => number {
  let a = 2166136261;
  for (let i = 0; i < seed.length; i++) a = Math.imul(a ^ seed.charCodeAt(i), 16777619);
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The art with its motifs painted out: each motif is covered with a patch of
 * plain texture of the same shape, taken from beside it at the same height
 * (so the tape's edges line up), with a soft rim.
 */
function withoutMotifs(art: HTMLCanvasElement, mask: Uint8Array): HTMLCanvasElement {
  const { width: w, height: h } = art;
  const { canvas, g } = canvasOf(w, h);
  g.drawImage(art, 0, 0);
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  const src = new Uint8ClampedArray(d); // read from the original
  const seen = new Uint8Array(w * h);
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || seen[start]) continue;
    // One motif: its pixels and bounding box.
    const pixels: number[] = [];
    const stack = [start];
    seen[start] = 1;
    let minX = w, maxX = 0;
    while (stack.length) {
      const i = stack.pop()!;
      pixels.push(i);
      const x = i % w;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < w * h - w ? i + w : -1]) {
        if (j >= 0 && mask[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
      }
    }
    const bw = maxX - minX + 1;
    // The nearest shift (sideways first, then also a little up or down) where
    // every pixel lands on plain tape at least as solid.
    const fits = (dx: number, dy: number): boolean => {
      for (const i of pixels) {
        const x = (i % w) + dx, y = Math.floor(i / w) + dy;
        if (x < 0 || x >= w || y < 0 || y >= h) return false;
        const j = y * w + x;
        if (mask[j] || src[j * 4 + 3] < Math.min(250, src[i * 4 + 3])) return false;
      }
      return true;
    };
    let shift: [number, number] | null = null;
    const stepX = Math.max(2, Math.floor(bw / 6));
    search: for (const dy of [0, 4, -4, 8, -8, 14, -14, 20, -20]) {
      for (let dx = bw + 2; dx < w; dx += stepX) {
        for (const sx of [dx, -dx]) if (fits(sx, dy)) { shift = [sx, dy]; break search; }
      }
    }
    if (shift) {
      const offset = shift[1] * w + shift[0];
      for (const i of pixels) {
        const j = i + offset;
        for (let c = 0; c < 3; c++) d[i * 4 + c] = src[j * 4 + c];
      }
    } else {
      // No clean patch: fill each row from the nearest plain pixel beside it.
      for (const i of pixels) {
        const x = i % w;
        for (let off = 1; off < w; off++) {
          const j = x + off < w && !mask[i + off] && src[(i + off) * 4 + 3] > 200 ? i + off
            : x - off >= 0 && !mask[i - off] && src[(i - off) * 4 + 3] > 200 ? i - off : -1;
          if (j >= 0) { for (let c = 0; c < 3; c++) d[i * 4 + c] = src[j * 4 + c]; break; }
        }
      }
    }
  }
  g.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Even out slow changes in brightness along the tape (the scan or paper is
 * often lighter at one end), keeping the fine texture. Otherwise each repeat
 * of the pattern shows as a light or dark band.
 */
function evenLighting(art: HTMLCanvasElement): HTMLCanvasElement {
  const { width: w, height: h } = art;
  const { canvas, g } = canvasOf(w, h);
  g.drawImage(art, 0, 0);
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  // Average colour of each column's solid pixels.
  const sums = Array.from({ length: w }, () => [0, 0, 0, 0]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (d[i + 3] < 220) continue;
      const s = sums[x];
      s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; s[3]++;
    }
  }
  const total = [0, 0, 0, 0];
  for (const s of sums) for (let c = 0; c < 4; c++) total[c] += s[c];
  if (!total[3]) return art;
  const mean = [total[0] / total[3], total[1] / total[3], total[2] / total[3]];
  // Smooth the column averages over about half the tape's height.
  const radius = Math.max(4, Math.round(h / 2));
  const gain: number[][] = [];
  for (let x = 0; x < w; x++) {
    const acc = [0, 0, 0, 0];
    for (let k = Math.max(0, x - radius); k <= Math.min(w - 1, x + radius); k++) {
      for (let c = 0; c < 4; c++) acc[c] += sums[k][c];
    }
    gain.push(acc[3] ? [0, 1, 2].map((c) => mean[c] / (acc[c] / acc[3])) : [1, 1, 1]);
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) d[i + c] = d[i + c] * gain[x][c];
    }
  }
  g.putImageData(img, 0, 0);
  return canvas;
}

/**
 * A long transparent layer (about eight tape-heights) with motifs scattered
 * at random, kept apart, as densely as the original. Motifs that cross the
 * ends wrap around, so it repeats without a seam.
 */
function dotLayer(motifs: Motifs, h: number, seed: string): Piece {
  const L = Math.round(h * 8);
  const { canvas, g } = canvasOf(L, h);
  const random = seeded(seed);
  const avgArea = motifs.sprites.reduce((s, sp) => s + sp.width * sp.height * 0.785, 0) / motifs.sprites.length;
  const count = Math.max(1, Math.round((motifs.coverage * L * h) / avgArea));
  const size = Math.max(...motifs.sprites.map((sp) => Math.max(sp.width, sp.height)));
  const placed: Array<[number, number]> = [];
  for (let n = 0, attempts = 0; n < count && attempts < count * 80; attempts++) {
    const x = random() * L;
    const y = -size * 0.3 + random() * (h + size * 0.6);
    const near = placed.some(([px, py]) => {
      const dx = Math.min(Math.abs(px - x), L - Math.abs(px - x));
      return Math.hypot(dx, py - y) < size * 1.3;
    });
    if (near) continue;
    placed.push([x, y]);
    n++;
    const sprite = motifs.sprites[Math.floor(random() * motifs.sprites.length)];
    for (const shift of [-L, 0, L]) g.drawImage(sprite, x + shift - sprite.width / 2, y - sprite.height / 2);
  }
  return { url: canvas.toDataURL("image/png"), w: L, h };
}

/** Shortest a tape of height `h` can be: both ends plus half a repeat. */
export function tapeMinWidth(slices: TapeSlices | undefined, h: number): number {
  if (!slices) return h * 1.2;
  const { start, tile, end } = slices.strip;
  return ((start.w + end.w + tile.w * 0.5) / slices.height) * h;
}

let loadedTapes = new Map<string, TapeSlices>();
/** Synchronous access once loaded (for resizing). */
export function loadedTape(id: string): TapeSlices | undefined {
  return loadedTapes.get(id);
}
export async function preloadTape(id: string): Promise<TapeSlices> {
  const slices = await tapeSlices(id);
  loadedTapes = new Map(loadedTapes).set(id, slices);
  return slices;
}

// ---- frame ------------------------------------------------------------------

export type FrameStyle = "drawn" | "polaroid" | "reel";

/** The frames offered; only the hand-drawn one takes a colour. */
export const FRAME_STYLES: Array<{ id: FrameStyle; name: string; tintable: boolean }> = [
  { id: "drawn", name: "hand drawn", tintable: true },
  { id: "polaroid", name: "polaroid", tintable: false },
  { id: "reel", name: "film", tintable: false },
];

export const DEFAULT_FRAME_COLOR = "#8D90B2";
/** Average band (outer edge to opening) on the page, in stage units, per style. */
const PAGE_BAND: Record<FrameStyle, number> = { drawn: 34, polaroid: 38, reel: 34 };

let frameBase: Promise<{ art: HTMLCanvasElement; lum: number }> | undefined;
const frameCache = new Map<string, Promise<FrameSlices>>();

export function luminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function baseFrame(): Promise<{ art: HTMLCanvasElement; lum: number }> {
  frameBase ??= loadImage(frameArt).then((img) => {
    const art = trimmed(img);
    // The art's main colour (median brightness of its opaque pixels).
    const { data } = art.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, art.width, art.height);
    const lums: number[] = [];
    for (let i = 0; i < data.length; i += 16) if (data[i + 3] > 200) lums.push(luminance(data[i], data[i + 1], data[i + 2]));
    lums.sort((a, b) => a - b);
    return { art, lum: lums[Math.floor(lums.length / 2)] ?? 0.6 };
  });
  return frameBase;
}

/** Recolour: the main colour becomes `hex`; lighter marks stay light, shading stays. */
function tint(art: HTMLCanvasElement, baseLum: number, hex: string): HTMLCanvasElement {
  const { canvas, g } = canvasOf(art.width, art.height);
  g.drawImage(art, 0, 0);
  const img = g.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const tr = parseInt(hex.slice(1, 3), 16), tg = parseInt(hex.slice(3, 5), 16), tb = parseInt(hex.slice(5, 7), 16);
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const l = luminance(d[i], d[i + 1], d[i + 2]);
    if (l <= baseLum) {
      const k = l / baseLum;
      d[i] = tr * k; d[i + 1] = tg * k; d[i + 2] = tb * k;
    } else {
      const t = Math.min(1, (l - baseLum) / (1 - baseLum));
      d[i] = tr + (255 - tr) * t; d[i + 1] = tg + (255 - tg) * t; d[i + 2] = tb + (255 - tb) * t;
    }
  }
  g.putImageData(img, 0, 0);
  return canvas;
}

/** How far the opening is from each outer edge, measured through the middle. */
function measureBand(art: HTMLCanvasElement): FrameSlices["band"] {
  const { width: w, height: h } = art;
  const data = art.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
  const solid = (x: number, y: number): boolean => data[(y * w + x) * 4 + 3] > 128;
  const cx = Math.floor(w / 2), cy = Math.floor(h / 2);
  let left = cx, right = cx, top = cy, bottom = cy;
  while (left > 0 && !solid(left, cy)) left--;
  while (right < w - 1 && !solid(right, cy)) right++;
  while (top > 0 && !solid(cx, top)) top--;
  while (bottom < h - 1 && !solid(cx, bottom)) bottom++;
  return { left: left + 1, right: w - right, top: top + 1, bottom: h - bottom };
}

function region(art: HTMLCanvasElement, x: number, y: number, w: number, h: number): HTMLCanvasElement {
  const { canvas, g } = canvasOf(w, h);
  g.drawImage(art, x, y, w, h, 0, 0, w, h);
  return canvas;
}

const average = (b: FrameSlices["band"]): number => (b.top + b.right + b.bottom + b.left) / 4;

/** Nine-slice with square corners and repeating edges (hand-drawn and polaroid). */
function squareSlices(art: HTMLCanvasElement, style: FrameStyle, overlap: number): FrameSlices {
  const { width: W, height: H } = art;
  const band = measureBand(art);
  const c = Math.min(Math.floor(Math.min(W, H) / 3), Math.round(Math.max(band.top, band.right, band.bottom, band.left) * 1.35));
  return {
    band,
    scale: PAGE_BAND[style] / average(band),
    overlap,
    decorations: [],
    corners: [cut(art, 0, 0, c, c), cut(art, W - c, 0, c, c), cut(art, W - c, H - c, c, c), cut(art, 0, H - c, c, c)],
    edges: [
      makeStrip(region(art, c, 0, W - 2 * c, band.top), false, 0.02),
      makeStrip(region(art, W - band.right, c, band.right, H - 2 * c), true, 0.02),
      makeStrip(region(art, c, H - band.bottom, W - 2 * c, band.bottom), false, 0.02),
      makeStrip(region(art, 0, c, band.left, H - 2 * c), true, 0.02),
    ],
  };
}

function pixels(art: HTMLCanvasElement): { g: CanvasRenderingContext2D; img: ImageData; d: Uint8ClampedArray } {
  const g = art.getContext("2d", { willReadFrequently: true })!;
  const img = g.getImageData(0, 0, art.width, art.height);
  return { g, img, d: img.data };
}

/**
 * Polaroid: the black window becomes see-through, and the tape is lifted off
 * (the paper under it patched from the bottom border) so it can sit centred
 * at its own size instead of stretching with the frame.
 */
function polaroidSlices(img: HTMLImageElement): FrameSlices {
  let art = trimmed(img);
  const W = art.width, H = art.height;
  const { g, img: data, d } = pixels(art);
  const at = (x: number, y: number): number => (y * W + x) * 4;
  const lum = (i: number): number => luminance(d[i], d[i + 1], d[i + 2]) * 255;

  // 1. The window: everything dark joined to the centre, faded out at its rim.
  const seen = new Uint8Array(W * H);
  const stack = [Math.floor(H / 2) * W + Math.floor(W / 2)];
  seen[stack[0]] = 1;
  while (stack.length) {
    const p = stack.pop()!;
    const x = p % W, y = (p - x) / W;
    const i = p * 4;
    const l = lum(i);
    d[i + 3] = Math.round(d[i + 3] * Math.min(1, Math.max(0, (l - 45) / 70)));
    if (l > 115) continue; // the rim: partly faded, not spread past
    for (const q of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, y > 0 ? p - W : -1, y < H - 1 ? p + W : -1]) {
      if (q >= 0 && !seen[q]) { seen[q] = 1; stack.push(q); }
    }
  }

  // 2. Where the paper starts: the first row that is solid almost edge to edge.
  const solidRun = (y: number): [number, number] => {
    let a = -1, b = -1;
    for (let x = 0; x < W; x++) if (d[at(x, y) + 3] > 128) { if (a < 0) a = x; b = x; }
    return [a, b];
  };
  let paperTop = 0;
  while (paperTop < H / 3) { const [a, b] = solidRun(paperTop); if (a >= 0 && b - a > W * 0.92) break; paperTop++; }
  // The tape: what sticks out above the paper.
  let tx0 = W, tx1 = -1;
  // (Only rows clearly above the paper: its first rows can be partly solid.)
  for (let y = 0; y < paperTop * 0.75; y++) { const [a, b] = solidRun(y); if (a >= 0) { tx0 = Math.min(tx0, a); tx1 = Math.max(tx1, b); } }
  const decorations: FrameSlices["decorations"] = [];
  if (tx1 > tx0 && paperTop > 0) {
    // Its bottom edge: in each of its columns, where the see-through window begins.
    let tapeBottom = paperTop;
    let windowTop = H;
    for (let x = tx0; x <= tx1; x++) {
      let y = paperTop;
      while (y < H / 2 && d[at(x, y) + 3] > 40) y++;
      tapeBottom = Math.max(tapeBottom, y);
    }
    // Window top beside the tape (columns just outside it).
    for (const x of [Math.max(0, tx0 - 6), Math.min(W - 1, tx1 + 6)]) {
      let y = paperTop;
      while (y < H / 2 && d[at(x, y) + 3] > 40) y++;
      windowTop = Math.min(windowTop, y);
    }
    const pad = 2;
    const x0 = Math.max(0, tx0 - pad), x1 = Math.min(W - 1, tx1 + pad);
    g.putImageData(data, 0, 0);
    const tape = cut(art, x0, 0, x1 - x0 + 1, tapeBottom + pad);
    decorations.push({ piece: tape, anchor: "top", x: (x0 + x1 + 1) / 2 - W / 2, y: -paperTop });
    // Patch: above the paper nothing; the paper band from the bottom border; below it, window.
    const bottomPaper = H - Math.round((H - paperTop) * 0.12);
    for (let x = x0; x <= x1; x++) {
      for (let y = 0; y <= tapeBottom + pad && y < H; y++) {
        const i = at(x, y);
        if (y < paperTop) { d[i + 3] = 0; continue; }
        if (y < windowTop) {
          const j = at(x, Math.min(H - 1, bottomPaper + (y - paperTop)));
          d[i] = d[j]; d[i + 1] = d[j + 1]; d[i + 2] = d[j + 2]; d[i + 3] = 255;
        } else {
          d[i + 3] = 0; // tape over the window: lifted off with the tape
        }
      }
    }
  }
  g.putImageData(data, 0, 0);
  art = region(art, 0, paperTop, W, H - paperTop);
  // The window is a rectangle: clear anything left inside it (specks under the tape).
  const band = measureBand(art);
  art.getContext("2d")!.clearRect(band.left + 1, band.top + 1, art.width - band.left - band.right - 2, art.height - band.top - band.bottom - 2);
  return { ...squareSlices(art, "polaroid", 0.05), decorations };
}

/**
 * Film strip: white (outside, the window and the sprocket holes) becomes
 * see-through, the printed lettering is lifted off to stay put, and the top
 * and bottom edges repeat exactly one sprocket hole at a time.
 */
function reelSlices(img: HTMLImageElement): FrameSlices {
  const raw = canvasOf(img.width, img.height);
  raw.g.drawImage(img, 0, 0);
  {
    const { g, img: data, d } = pixels(raw.canvas);
    for (let i = 0; i < d.length; i += 4) {
      const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
      if (mx - mn > 70) continue; // lettering
      // White → clear; grey edges → black, partly clear.
      const a = Math.min(1, Math.max(0, (215 - mn) / 150));
      d[i] = d[i + 1] = d[i + 2] = 0;
      d[i + 3] = Math.round(255 * a);
    }
    g.putImageData(data, 0, 0);
  }
  const art = trimmed(raw.canvas);
  const W = art.width, H = art.height;
  const band = measureBand(art);
  const { g, img: data, d } = pixels(art);
  const at = (x: number, y: number): number => (y * W + x) * 4;
  const lettering = (i: number): boolean => d[i + 3] > 0 && Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 70;

  // Lettering: groups of coloured pixels, split where there's a wide gap.
  const decorations: FrameSlices["decorations"] = [];
  for (const [y0, y1] of [[0, band.top], [H - band.bottom, H]]) {
    const cols: boolean[] = [];
    for (let x = 0; x < W; x++) {
      let any = false;
      for (let y = y0; y < y1 && !any; y++) any = lettering(at(x, y));
      cols.push(any);
    }
    const groups: Array<[number, number]> = [];
    for (let x = 0; x < W; x++) {
      if (!cols[x]) continue;
      const last = groups[groups.length - 1];
      if (last && x - last[1] < W * 0.06) last[1] = x; else groups.push([x, x]);
    }
    for (const [a, b] of groups) {
      let top = y1, bottom = y0;
      for (let y = y0; y < y1; y++) for (let x = a; x <= b; x++) if (lettering(at(x, y))) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
      const pad = 2;
      const x = Math.max(0, a - pad), y = Math.max(0, top - pad), w = Math.min(W, b + pad + 1) - x, h = Math.min(H, bottom + pad + 1) - y;
      // Only the lettering itself, on clear.
      const piece = canvasOf(w, h);
      const pd = piece.g.getImageData(0, 0, w, h);
      for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
        const i = at(x + xx, y + yy), o = (yy * w + xx) * 4;
        if (!lettering(i)) continue;
        pd.data[o] = d[i]; pd.data[o + 1] = d[i + 1]; pd.data[o + 2] = d[i + 2]; pd.data[o + 3] = d[i + 3];
      }
      piece.g.putImageData(pd, 0, 0);
      const right = x + w / 2 > W / 2;
      const isTop = y0 === 0;
      decorations.push({
        piece: { url: piece.canvas.toDataURL("image/png"), w, h },
        anchor: `${isTop ? "t" : "b"}${right ? "r" : "l"}` as "tl" | "tr" | "bl" | "br",
        x: right ? x + w - W : x,
        y: isTop ? y : y + h - H,
      });
      // Paint it out of the film.
      for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) {
        const i = at(xx, yy);
        d[i] = d[i + 1] = d[i + 2] = 0; d[i + 3] = 255;
      }
    }
  }
  g.putImageData(data, 0, 0);

  // Sprocket holes in a band: clear runs along the row through their middle.
  const holes = (y0: number, y1: number): { row: number; runs: Array<[number, number]> } => {
    let best = { row: y0, runs: [] as Array<[number, number]> };
    for (let y = y0 + 2; y < y1 - 2; y++) {
      const runs: Array<[number, number]> = [];
      let start = -1;
      for (let x = 0; x < W; x++) {
        const clear = d[at(x, y) + 3] < 128;
        if (clear && start < 0) start = x;
        if (!clear && start >= 0) { if (x - start >= Math.max(6, band.top * 0.12)) runs.push([start, x]); start = -1; }
      }
      if (runs.length > best.runs.length) best = { row: y, runs };
    }
    return best;
  };
  // Corners end halfway between the first two holes (and the last two);
  // the edge repeats exactly one hole spacing.
  const cutPoints = (runs: Array<[number, number]>): { left: number; right: number; period: number } => {
    if (runs.length < 3) return { left: Math.round(W * 0.15), right: Math.round(W * 0.85), period: Math.round(W * 0.1) };
    const starts = runs.map((r) => r[0]);
    const gaps = starts.slice(1).map((s, i) => s - starts[i]).sort((a, b) => a - b);
    const period = gaps[Math.floor(gaps.length / 2)];
    const left = Math.round((runs[0][1] + runs[1][0]) / 2);
    const n = runs.length;
    const right = Math.round((runs[n - 2][1] + runs[n - 1][0]) / 2);
    return { left, right, period };
  };
  const top = cutPoints(holes(0, band.top).runs);
  const bottom = cutPoints(holes(H - band.bottom, H).runs);
  const edge = (y: number, h: number, c: { left: number; period: number }): Strip => {
    const tile = cut(art, c.left, y, c.period, h);
    const sliver = cut(art, c.left, y, 1, h);
    return { start: sliver, tile, end: sliver, vertical: false, range: [c.left, c.left + c.period] };
  };
  return {
    band,
    scale: PAGE_BAND.reel / average(band),
    overlap: 0.04,
    decorations,
    corners: [
      cut(art, 0, 0, top.left, band.top),
      cut(art, top.right, 0, W - top.right, band.top),
      cut(art, bottom.right, H - band.bottom, W - bottom.right, band.bottom),
      cut(art, 0, H - band.bottom, bottom.left, band.bottom),
    ],
    edges: [
      edge(0, band.top, top),
      makeStrip(region(art, W - band.right, band.top, band.right, H - band.top - band.bottom), true, 0.02),
      edge(H - band.bottom, band.bottom, bottom),
      makeStrip(region(art, 0, band.top, band.left, H - band.top - band.bottom), true, 0.02),
    ],
  };
}

export function frameSlices(style: FrameStyle, color: string): Promise<FrameSlices> {
  const tintable = FRAME_STYLES.find((f) => f.id === style)?.tintable ?? true;
  const key = tintable ? `${style}:${color.toUpperCase()}` : style;
  let pending = frameCache.get(key);
  if (!pending) {
    if (style === "polaroid") pending = loadImage(polaroidArt).then(polaroidSlices);
    else if (style === "reel") pending = loadImage(reelArt).then(reelSlices);
    else pending = baseFrame().then(({ art, lum }) => squareSlices(tint(art, lum, color.toUpperCase()), "drawn", 0.12));
    frameCache.set(key, pending);
  }
  return pending;
}

// ---- DOM --------------------------------------------------------------------

/**
 * A strip that fills its box along its length: the ends keep their shape
 * (sized from the strip's thickness, the CSS variable --th), the middle
 * repeats a whole number of times, nudged in size to fit exactly.
 */
export function stripDom(strip: Strip, className: string, overlay?: Piece): HTMLElement {
  const el = node("div", `sb-strip ${strip.vertical ? "sb-strip--v" : "sb-strip--h"} ${className}${overlay ? " has-overlay" : ""}`);
  // Length of a piece per unit of thickness.
  const ratio = (p: Piece): number => (strip.vertical ? p.h / p.w : p.w / p.h);
  const piece = (cls: string, p: Piece): HTMLElement => {
    const part = node("div", cls);
    part.style.setProperty("--len", String(ratio(p)));
    part.style.setProperty("--art", `url("${p.url}")`);
    if (overlay) part.style.setProperty("--overlay", `url("${overlay.url}")`);
    return part;
  };
  const start = piece("sb-strip__cap sb-strip__cap--start", strip.start);
  const mid = piece("sb-strip__mid", strip.tile);
  const end = piece("sb-strip__cap sb-strip__cap--end", strip.end);
  el.style.setProperty("--len-start", String(ratio(strip.start)));
  el.style.setProperty("--len-end", String(ratio(strip.end)));
  if (overlay) el.style.setProperty("--len-overlay", String(ratio(overlay)));
  el.append(start, mid, end);
  return el;
}

/** Washi tape filling its element. */
export function tapeDom(id: string, seed = ""): HTMLElement {
  const holder = node("div", "sb-tape");
  void tapeSlices(id).then((slices) => {
    const strip = stripDom(slices.strip, "sb-tape__strip", slices.dots ?? undefined);
    // Each piece of tape starts at a different point in the dot pattern.
    if (seed) strip.style.setProperty("--shift", seeded(seed)().toFixed(3));
    holder.appendChild(strip);
  });
  return holder;
}

/**
 * Text printed in the film's edge markings, one per corner, in place of the
 * art's own lettering (FUJI RDPIII, 21, ▷20A, 21). A corner left out keeps
 * the art's lettering. See filmMarkings in render.ts for what goes there.
 */
export type FilmMarkings = Partial<Record<"tl" | "tr" | "bl" | "br", string>>;

/**
 * A frame around its parent (a photo element), drawn just outside it.
 * `caption`: handwritten on a polaroid's bottom border (the memory's date).
 * `film`: a film frame's edge markings.
 */
export function frameDom(color: string, style: FrameStyle = "drawn", caption?: string, film?: FilmMarkings): HTMLElement {
  const holder = node("div", `sb-photo-frame sb-photo-frame--${style}`);
  void frameSlices(style, color).then((f) => {
    const s = f.scale;
    // The opening overlaps the photo a little so no gap shows.
    const k = s * (1 - f.overlap);
    holder.style.top = `${-f.band.top * k}px`;
    holder.style.right = `${-f.band.right * k}px`;
    holder.style.bottom = `${-f.band.bottom * k}px`;
    holder.style.left = `${-f.band.left * k}px`;
    const positions = [["top", "left"], ["top", "right"], ["bottom", "right"], ["bottom", "left"]];
    const [tl, tr, br, bl] = f.corners.map((p) => ({ w: p.w * s, h: p.h * s }));
    f.corners.forEach((piece, i) => {
      const corner = node("div", "sb-photo-frame__corner");
      corner.style.backgroundImage = `url("${piece.url}")`;
      corner.style.width = `${piece.w * s}px`;
      corner.style.height = `${piece.h * s}px`;
      for (const side of positions[i]) corner.style.setProperty(side, "0");
      holder.appendChild(corner);
    });
    const [top, right, bottom, left] = f.edges.map((strip) => stripDom(strip, "sb-photo-frame__edge"));
    top.style.setProperty("--th", `${f.band.top * s}px`);
    bottom.style.setProperty("--th", `${f.band.bottom * s}px`);
    left.style.setProperty("--th", `${f.band.left * s}px`);
    right.style.setProperty("--th", `${f.band.right * s}px`);
    // Edges tuck 1px under the corners so no hairline shows at the joins.
    const px = (v: number): string => `${Math.max(0, v - 1)}px`;
    Object.assign(top.style, { top: "0", left: px(tl.w), right: px(tr.w), height: `${f.band.top * s}px` });
    Object.assign(bottom.style, { bottom: "0", left: px(bl.w), right: px(br.w), height: `${f.band.bottom * s}px` });
    Object.assign(left.style, { left: "0", top: px(tl.h), bottom: px(bl.h), width: `${f.band.left * s}px` });
    Object.assign(right.style, { right: "0", top: px(tr.h), bottom: px(br.h), width: `${f.band.right * s}px` });
    holder.prepend(top, right, bottom, left); // under the corners
    if (caption && style === "polaroid") {
      // In the paper below the photo (the part of the bottom band not over it), toward the right.
      const paper = f.band.bottom * k;
      const label = node("div", "sb-photo-frame__caption", caption);
      applyFont(label, "Jide");
      Object.assign(label.style, {
        bottom: "0", height: `${paper}px`, right: `${f.band.right * k * 1.6}px`,
        fontSize: `${paper * 0.52}px`, lineHeight: `${paper}px`,
      });
      holder.appendChild(label);
    }
    for (const deco of f.decorations) {
      const text = style === "reel" && deco.anchor !== "top" ? film?.[deco.anchor] : undefined;
      if (text) {
        holder.appendChild(filmText(text, deco, s));
        continue;
      }
      const el = node("div", "sb-photo-frame__deco");
      el.style.backgroundImage = `url("${deco.piece.url}")`;
      el.style.width = `${deco.piece.w * s}px`;
      el.style.height = `${deco.piece.h * s}px`;
      if (deco.anchor === "top") {
        el.style.left = `calc(50% + ${(deco.x - deco.piece.w / 2) * s}px)`;
        el.style.top = `${deco.y * s}px`;
      } else {
        const [v, h] = deco.anchor;
        if (v === "t") el.style.top = `${deco.y * s}px`; else el.style.bottom = `${-deco.y * s}px`;
        if (h === "l") el.style.left = `${deco.x * s}px`; else el.style.right = `${-deco.x * s}px`;
      }
      holder.appendChild(el);
    }
  });
  return holder;
}

/**
 * One film marking, where the art's lettering was: the same height, starting
 * from the same corner (so it grows away from it), in the film's orange.
 */
function filmText(text: string, deco: FrameSlices["decorations"][number], s: number): HTMLElement {
  const el = node("div", "sb-photo-frame__film-text", text);
  // The lettering's box is its capitals plus 2px padding each way; capitals
  // are about 0.72em in this font.
  const cap = Math.max(1, deco.piece.h - 4) * s;
  Object.assign(el.style, { fontSize: `${cap / 0.72}px`, lineHeight: `${deco.piece.h * s}px`, height: `${deco.piece.h * s}px` });
  const [v, h] = deco.anchor;
  if (v === "t") el.style.top = `${deco.y * s}px`; else el.style.bottom = `${-deco.y * s}px`;
  if (h === "l") el.style.left = `${deco.x * s}px`; else el.style.right = `${-deco.x * s}px`;
  return el;
}

/**
 * A small preview of a frame style, for the picker: the frame as it looks
 * around a typical photo on the page, scaled down to fit.
 */
export async function framePreview(style: FrameStyle, color: string): Promise<string> {
  const f = await frameSlices(style, color);
  const s = f.scale;
  const k = s * (1 - f.overlap);
  // Page units: a 360 × 270 photo and the frame around it.
  const PW = 360, PH = 270;
  const ow = PW + (f.band.left + f.band.right) * k, oh = PH + (f.band.top + f.band.bottom) * k;
  // Room above for decorations that stick out (the polaroid's tape).
  const above = Math.max(0, ...f.decorations.map((d) => -d.y * s));
  const SIZE = 192; // drawn at 2x for a 96px tile
  const z = (SIZE - 8) / Math.max(ow, oh + above);
  const { canvas, g } = canvasOf(SIZE, SIZE);
  g.translate((SIZE - ow * z) / 2, (SIZE - (oh + above) * z) / 2 + above * z);
  g.scale(z, z);
  const load = (p: Piece): Promise<HTMLImageElement> => loadImage(p.url);
  g.fillStyle = "#d8dfe3";
  g.fillRect(f.band.left * k, f.band.top * k, PW, PH);
  const [tl, tr, br, bl] = await Promise.all(f.corners.map(load));
  const strip = async (st: Strip, x: number, y: number, w: number, h: number): Promise<void> => {
    const t = await load(st.tile);
    if (st.vertical) {
      const th = (t.height * w) / t.width;
      const n = Math.max(1, Math.round(h / th));
      for (let i = 0; i < n; i++) g.drawImage(t, x, y + (i * h) / n, w, h / n + 0.5);
    } else {
      const tw = (t.width * h) / t.height;
      const n = Math.max(1, Math.round(w / tw));
      for (let i = 0; i < n; i++) g.drawImage(t, x + (i * w) / n, y, w / n + 0.5, h);
    }
  };
  const b = { top: f.band.top * s, right: f.band.right * s, bottom: f.band.bottom * s, left: f.band.left * s };
  const sz = (img: HTMLImageElement): { w: number; h: number } => ({ w: img.width * s, h: img.height * s });
  await strip(f.edges[0], sz(tl).w, 0, ow - sz(tl).w - sz(tr).w, b.top);
  await strip(f.edges[2], sz(bl).w, oh - b.bottom, ow - sz(bl).w - sz(br).w, b.bottom);
  await strip(f.edges[3], 0, sz(tl).h, b.left, oh - sz(tl).h - sz(bl).h);
  await strip(f.edges[1], ow - b.right, sz(tr).h, b.right, oh - sz(tr).h - sz(br).h);
  g.drawImage(tl, 0, 0, sz(tl).w, sz(tl).h);
  g.drawImage(tr, ow - sz(tr).w, 0, sz(tr).w, sz(tr).h);
  g.drawImage(br, ow - sz(br).w, oh - sz(br).h, sz(br).w, sz(br).h);
  g.drawImage(bl, 0, oh - sz(bl).h, sz(bl).w, sz(bl).h);
  for (const deco of f.decorations) {
    const img = await load(deco.piece);
    const w = img.width * s, h = img.height * s;
    let x: number, y: number;
    if (deco.anchor === "top") { x = ow / 2 + deco.x * s - w / 2; y = deco.y * s; }
    else {
      x = deco.anchor[1] === "l" ? deco.x * s : ow + deco.x * s - w;
      y = deco.anchor[0] === "t" ? deco.y * s : oh + deco.y * s - h;
    }
    g.drawImage(img, x, y, w, h);
  }
  return canvas.toDataURL("image/png");
}
