/**
 * Automatic cut-out: find the subject of a photo so it can become a sticker.
 *
 * Runs locally, with no model download. It learns the background's colours
 * from the image's edges, floods inward from the edges through pixels that
 * look like background, and keeps what's left: the subject. Then it closes
 * small gaps, fills holes and drops specks. It works best when the subject
 * stands out from a fairly plain background; the brushes fix the rest.
 *
 * Masks are worked on at a reduced size (WORK px on the long side) and scaled
 * up, softly, when the sticker is made.
 */

export const WORK = 480;

export interface Mask {
  w: number;
  h: number;
  /** 0 = cut away, 255 = kept. */
  data: Uint8Array;
}

export interface AutoCutResult {
  mask: Mask;
  /** False when no clear subject was found (the mask then keeps everything). */
  found: boolean;
}

/** Pixels of the image at working size. */
export function workPixels(image: CanvasImageSource & { width: number; height: number }): ImageData {
  const scale = Math.min(1, WORK / Math.max(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(image, 0, 0, w, h);
  return g.getImageData(0, 0, w, h);
}

// ---- colour ----

const lin = (c: number): number => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

function toLab(px: ImageData): Float32Array {
  const { data } = px;
  const n = px.width * px.height;
  const lab = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const r = lin(data[i * 4]), g = lin(data[i * 4 + 1]), b = lin(data[i * 4 + 2]);
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
    const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
    lab[i * 3] = 116 * y - 16;
    lab[i * 3 + 1] = 500 * (x - y);
    lab[i * 3 + 2] = 200 * (y - z);
  }
  return lab;
}

/** k-means on the edge pixels: the background's main colours. */
function backgroundColours(lab: Float32Array, w: number, h: number, k = 5): Float32Array[] {
  const samples: number[] = [];
  const band = Math.max(2, Math.round(Math.min(w, h) * 0.02));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < band || y < band || x >= w - band || y >= h - band) samples.push(y * w + x);
    }
  }
  const at = (i: number): Float32Array => lab.subarray(i * 3, i * 3 + 3);
  const dist = (a: ArrayLike<number>, b: ArrayLike<number>): number =>
    (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  // Farthest-point start.
  const centres: Float32Array[] = [Float32Array.from(at(samples[0]))];
  while (centres.length < k) {
    let best = -1, bestD = -1;
    for (let s = 0; s < samples.length; s += 3) {
      const d = Math.min(...centres.map((c) => dist(at(samples[s]), c)));
      if (d > bestD) { bestD = d; best = samples[s]; }
    }
    if (bestD < 25) break; // edges are all one colour
    centres.push(Float32Array.from(at(best)));
  }
  for (let iter = 0; iter < 8; iter++) {
    const sums = centres.map(() => [0, 0, 0, 0]);
    for (const i of samples) {
      const p = at(i);
      let best = 0, bestD = Infinity;
      centres.forEach((c, j) => { const d = dist(p, c); if (d < bestD) { bestD = d; best = j; } });
      const s = sums[best];
      s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
    }
    sums.forEach((s, j) => { if (s[3]) centres[j] = Float32Array.from([s[0] / s[3], s[1] / s[3], s[2] / s[3]]); });
  }
  // A subject that runs off the frame puts its own colours on the edge too,
  // but only along a short stretch. Keep the colours that cover a good share
  // of the edge: those are the background.
  const counts = centres.map(() => 0);
  for (const i of samples) {
    const p = at(i);
    let best = 0, bestD = Infinity;
    centres.forEach((c, j) => { const d = dist(p, c); if (d < bestD) { bestD = d; best = j; } });
    counts[best]++;
  }
  const major = centres.filter((_, j) => counts[j] >= samples.length * 0.15);
  return major.length ? major : [centres[counts.indexOf(Math.max(...counts))]];
}

// ---- mask operations ----

function dilate(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  return morph(m, w, h, r, true);
}
function erode(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  return morph(m, w, h, r, false);
}
/** Square-window max/min, done as two 1-D passes. */
function morph(m: Uint8Array, w: number, h: number, r: number, grow: boolean): Uint8Array {
  const pick = grow ? Math.max : Math.min;
  const tmp = new Uint8Array(m.length);
  const out = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = m[y * w + x];
      for (let d = -r; d <= r; d++) { const xx = x + d; if (xx >= 0 && xx < w) v = pick(v, m[y * w + xx]); }
      tmp[y * w + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = tmp[y * w + x];
      for (let d = -r; d <= r; d++) { const yy = y + d; if (yy >= 0 && yy < h) v = pick(v, tmp[yy * w + x]); }
      out[y * w + x] = v;
    }
  }
  return out;
}

/** Connected regions of `value`; returns a label per pixel and each region's size. */
function regions(m: Uint8Array, w: number, h: number, value: number): { label: Int32Array; sizes: number[]; touchesEdge: boolean[] } {
  const label = new Int32Array(m.length).fill(-1);
  const sizes: number[] = [];
  const touchesEdge: boolean[] = [];
  const stack: number[] = [];
  for (let start = 0; start < m.length; start++) {
    if (m[start] !== value || label[start] >= 0) continue;
    const id = sizes.length;
    let size = 0, edge = false;
    label[start] = id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      size++;
      const x = i % w, y = (i - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge = true;
      const next = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of next) if (j >= 0 && m[j] === value && label[j] < 0) { label[j] = id; stack.push(j); }
    }
    sizes.push(size);
    touchesEdge.push(edge);
  }
  return { label, sizes, touchesEdge };
}

/**
 * Find the subject. `tolerance` (0–1, default 0.5) is how different from the
 * background a pixel must be to count as subject: higher cuts away more.
 */
export function autoCut(px: ImageData, tolerance = 0.5): AutoCutResult {
  const { width: w, height: h } = px;
  const n = w * h;
  const lab = toLab(px);
  const centres = backgroundColours(lab, w, h);

  // Distance from each pixel to the nearest background colour.
  const dist = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let best = Infinity;
    for (const c of centres) {
      const d = (lab[i * 3] - c[0]) ** 2 + (lab[i * 3 + 1] - c[1]) ** 2 + (lab[i * 3 + 2] - c[2]) ** 2;
      if (d < best) best = d;
    }
    dist[i] = Math.sqrt(best);
  }
  // Threshold: Otsu's split of the distances, nudged by the tolerance.
  const max = dist.reduce((a, b) => Math.max(a, b), 1);
  const bins = 64;
  const hist = new Float64Array(bins);
  for (let i = 0; i < n; i++) hist[Math.min(bins - 1, Math.floor((dist[i] / max) * bins))]++;
  let sum = 0;
  for (let b = 0; b < bins; b++) sum += b * hist[b];
  let sumB = 0, wB = 0, bestVar = -1, split = bins / 4;
  for (let b = 0; b < bins; b++) {
    wB += hist[b];
    if (!wB || wB === n) continue;
    sumB += b * hist[b];
    const mB = sumB / wB, mF = (sum - sumB) / (n - wB);
    const between = wB * (n - wB) * (mB - mF) ** 2;
    if (between > bestVar) { bestVar = between; split = b; }
  }
  const otsu = ((split + 0.5) / bins) * max;
  const threshold = Math.min(60, Math.max(6, otsu * (0.45 + tolerance * 1.1)));

  // Flood the background in from the edges.
  const background = new Uint8Array(n);
  const stack: number[] = [];
  const seed = (i: number): void => { if (!background[i] && dist[i] < threshold) { background[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w;
    if (x > 0) seed(i - 1);
    if (x < w - 1) seed(i + 1);
    if (i >= w) seed(i - w);
    if (i < n - w) seed(i + w);
  }

  let mask: Uint8Array = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = background[i] ? 0 : 255;
  const r = Math.max(1, Math.round(Math.max(w, h) / 160));
  mask = erode(dilate(mask, w, h, r), w, h, r); // close small gaps
  mask = dilate(erode(mask, w, h, 1), w, h, 1); // drop specks

  // Fill holes: background regions that don't reach the edge.
  const holes = regions(mask, w, h, 0);
  for (let i = 0; i < n; i++) if (holes.label[i] >= 0 && !holes.touchesEdge[holes.label[i]]) mask[i] = 255;
  // Keep the main subject (and anything at least a fifth its size).
  const parts = regions(mask, w, h, 255);
  const biggest = Math.max(0, ...parts.sizes);
  for (let i = 0; i < n; i++) {
    const id = parts.label[i];
    if (id >= 0 && parts.sizes[id] < biggest * 0.2) mask[i] = 0;
  }

  const kept = mask.reduce((a, v) => a + (v ? 1 : 0), 0) / n;
  if (kept < 0.01 || kept > 0.97) return { mask: { w, h, data: new Uint8Array(n).fill(255) }, found: false };
  return { mask: { w, h, data: mask }, found: true };
}

/** Paint a round dab into the mask. */
export function paint(mask: Mask, x: number, y: number, radius: number, keep: boolean): void {
  const value = keep ? 255 : 0;
  const r2 = radius * radius;
  for (let yy = Math.max(0, Math.floor(y - radius)); yy <= Math.min(mask.h - 1, Math.ceil(y + radius)); yy++) {
    for (let xx = Math.max(0, Math.floor(x - radius)); xx <= Math.min(mask.w - 1, Math.ceil(x + radius)); xx++) {
      if ((xx - x) ** 2 + (yy - y) ** 2 <= r2) mask.data[yy * mask.w + xx] = value;
    }
  }
}

/** The mask as a canvas whose alpha is the mask (for compositing and saving). */
export function maskCanvas(mask: Mask): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = mask.w;
  canvas.height = mask.h;
  const g = canvas.getContext("2d")!;
  const img = g.createImageData(mask.w, mask.h);
  for (let i = 0; i < mask.data.length; i++) {
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255;
    img.data[i * 4 + 3] = mask.data[i];
  }
  g.putImageData(img, 0, 0);
  return canvas;
}

/** Read a saved mask PNG back (white/opaque = kept). */
export async function loadMask(png: Blob, w: number, h: number): Promise<Mask> {
  const bitmap = await createImageBitmap(png);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const { data } = g.getImageData(0, 0, w, h);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = data[i * 4 + 3] > 127 ? 255 : 0;
  return { w, h, data: out };
}

/**
 * The finished cut-out sticker: the subject at up to `maxSide` px, with a
 * border in `outline` and a soft shadow, trimmed to fit.
 */
export function renderCutout(image: CanvasImageSource & { width: number; height: number }, mask: Mask, outline = "#FFFFFF", maxSide = 900): HTMLCanvasElement {
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const w = Math.round(image.width * scale);
  const h = Math.round(image.height * scale);
  // 1. The subject, with the mask scaled up smoothly for soft edges.
  const cut = document.createElement("canvas");
  cut.width = w;
  cut.height = h;
  const g = cut.getContext("2d")!;
  g.drawImage(image, 0, 0, w, h);
  g.globalCompositeOperation = "destination-in";
  g.imageSmoothingQuality = "high";
  // A slight blur turns the scaled-up mask's stair steps into a smooth edge.
  g.filter = `blur(${Math.max(0.5, (w / mask.w) * 0.6).toFixed(2)}px)`;
  g.drawImage(maskCanvas(mask), 0, 0, w, h);
  g.filter = "none";

  // 2. A white silhouette grown by the border width (stamped in a ring).
  const border = Math.max(4, Math.round(Math.max(w, h) * 0.022));
  const pad = border + 24;
  const silhouette = document.createElement("canvas");
  silhouette.width = w;
  silhouette.height = h;
  const sg = silhouette.getContext("2d")!;
  sg.drawImage(cut, 0, 0);
  sg.globalCompositeOperation = "source-in";
  sg.fillStyle = outline;
  sg.fillRect(0, 0, w, h);
  const ring = document.createElement("canvas");
  ring.width = w + pad * 2;
  ring.height = h + pad * 2;
  const rg = ring.getContext("2d")!;
  const steps = 24;
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    rg.drawImage(silhouette, pad + Math.cos(a) * border, pad + Math.sin(a) * border);
  }
  rg.drawImage(silhouette, pad, pad);

  // 3. Shadow + border + subject.
  const out = document.createElement("canvas");
  out.width = ring.width;
  out.height = ring.height;
  const og = out.getContext("2d")!;
  og.save();
  og.shadowColor = "rgba(30,45,60,.28)";
  og.shadowBlur = Math.max(6, border * 1.2);
  og.shadowOffsetY = Math.max(2, border * 0.4);
  og.drawImage(ring, 0, 0);
  og.restore();
  og.drawImage(cut, pad, pad);
  return trim(out);
}

/** Crop away fully transparent edges. */
export function trim(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  const { data, width, height } = g.getImageData(0, 0, canvas.width, canvas.height);
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return canvas;
  const out = document.createElement("canvas");
  out.width = maxX - minX + 1;
  out.height = maxY - minY + 1;
  out.getContext("2d")!.drawImage(canvas, -minX, -minY);
  return out;
}
