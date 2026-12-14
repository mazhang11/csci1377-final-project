import bookArt from "../../assets/bookprofile.png";
import bookCoverArt from "../../assets/bookcover.png";
import bookBackArt from "../../assets/bookback.png";
import shelfArt from "../../assets/shelf.png";
import pictureFrameArt from "../../assets/bookshelf_picture_frame.png";
import { canvasOf, loadImage, luminance, trimmed } from "../scrapbook/slices";

/**
 * Hand-drawn bookshelf artwork, recoloured on a canvas and handed out as
 * data URLs (cached, so a redraw with the same colours is instant):
 * - a book's spine, front and back cover (bookprofile.png, bookcover.png,
 *   bookback.png): the blue takes the book's colour, the cream details its
 *   text colour;
 * - the shelf plank (shelf.png), trimmed so it tiles along a shelf;
 * - the picture frame (bookshelf_picture_frame.png) in the frame's colour,
 *   with where its opening is.
 */

type Rgb = [number, number, number];

const rgb = (hex: string): Rgb =>
  [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** A pixel of brightness `l` recoloured: `base` brightness becomes `to`; darker shades darken it, lighter ones lighten it. */
function shade(l: number, base: number, to: Rgb): Rgb {
  if (l <= base) {
    const k = l / base;
    return [to[0] * k, to[1] * k, to[2] * k];
  }
  const t = Math.min(1, (l - base) / (1 - base));
  return [to[0] + (255 - to[0]) * t, to[1] + (255 - to[1]) * t, to[2] + (255 - to[2]) * t];
}

const median = (values: number[], fallback: number): number => {
  if (!values.length) return fallback;
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
};

/** Resolved URLs by key, so callers can draw synchronously once one is ready. */
const ready = new Map<string, string>();
const pending = new Map<string, Promise<string>>();

function cached(key: string, make: () => Promise<string>): Promise<string> {
  let promise = pending.get(key);
  if (!promise) {
    promise = make().then((url) => { ready.set(key, url); return url; });
    pending.set(key, promise);
  }
  return promise;
}

/** Set a CSS background to an art URL: right away if it's ready, else when it is. */
export function withArt(key: string, make: () => Promise<string>, apply: (url: string) => void): void {
  const now = ready.get(key);
  if (now) { apply(now); return; }
  cached(key, make).then(apply, (error) => console.error("in case i forget: couldn't draw artwork", error));
}

// ---- books: spine, front cover, back cover ----

/**
 * The book art is drawn in blue with cream details (the spine's bands, the
 * cover's ornaments). Recolouring keeps the drawing: the blue becomes the
 * book's colour, the cream its text colour.
 */
interface TwoTone { art: HTMLCanvasElement; body: number; detail: number }

/** How much a pixel is the blue body (1) rather than a cream detail (0). */
const bodyWeight = (r: number, b: number): number => Math.min(1, Math.max(0, (b - r - 10) / 70));

/**
 * A detail pixel in `to`. Only a little of the drawing's light and dark is
 * kept: a dark text colour on a light book stays a clean dark line instead
 * of turning speckled grey.
 */
function detailShade(l: number, base: number, to: Rgb): Rgb {
  const k = Math.min(1.2, Math.max(0.7, 1 + (l / base - 1) * 0.4));
  return [Math.min(255, to[0] * k), Math.min(255, to[1] * k), Math.min(255, to[2] * k)];
}

const bases = new Map<string, Promise<TwoTone>>();

function twoToneBase(src: string): Promise<TwoTone> {
  let base = bases.get(src);
  if (!base) {
    base = loadImage(src).then((img) => {
      const art = trimmed(img);
      const { data } = art.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, art.width, art.height);
      const body: number[] = [];
      const detail: number[] = [];
      for (let i = 0; i < data.length; i += 8) {
        if (data[i + 3] < 200) continue;
        const w = bodyWeight(data[i], data[i + 2]);
        const l = luminance(data[i], data[i + 1], data[i + 2]);
        if (w > 0.9) body.push(l); else if (w < 0.1) detail.push(l);
      }
      return { art, body: median(body, 0.6), detail: median(detail, 0.85) };
    });
    bases.set(src, base);
  }
  return base;
}

async function twoTone(src: string, color: string, textColor: string): Promise<string> {
  const { art, body, detail } = await twoToneBase(src);
  const { canvas, g } = canvasOf(art.width, art.height);
  g.drawImage(art, 0, 0);
  const img = g.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const main = rgb(color), accent = rgb(textColor);
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const l = luminance(d[i], d[i + 1], d[i + 2]);
    const w = bodyWeight(d[i], d[i + 2]);
    const a = shade(l, body, main);
    const b = detailShade(l, detail, accent);
    d[i] = a[0] * w + b[0] * (1 - w);
    d[i + 1] = a[1] * w + b[1] * (1 - w);
    d[i + 2] = a[2] * w + b[2] * (1 - w);
  }
  g.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

export type BookPart = "spine" | "cover" | "back";
const BOOK_ART: Record<BookPart, string> = { spine: bookArt, cover: bookCoverArt, back: bookBackArt };

export function bookArtKey(part: BookPart, color: string, textColor: string): string {
  return `${part}:${color.toUpperCase()}:${textColor.toUpperCase()}`;
}

/** The spine (bookprofile.png), front cover (bookcover.png) or back cover (bookback.png) in a book's colours. */
export function bookPartArt(part: BookPart, color: string, textColor: string): Promise<string> {
  return cached(bookArtKey(part, color, textColor), () => twoTone(BOOK_ART[part], color, textColor));
}

/** Set an element's background to a book part's art. */
export function applyBookArt(el: HTMLElement, part: BookPart, color: string, textColor: string): void {
  withArt(bookArtKey(part, color, textColor), () => bookPartArt(part, color, textColor),
    (url) => { el.style.backgroundImage = `url("${url}")`; });
}

// ---- shelf ----

export const SHELF_KEY = "shelf";

/** The plank alone (the art's empty margins trimmed), to repeat along a shelf. */
export function shelfArtUrl(): Promise<string> {
  return cached(SHELF_KEY, async () => trimmed(await loadImage(shelfArt)).toDataURL("image/png"));
}

/** Tile the shelf plank along an element's background. */
export function applyShelf(el: HTMLElement): void {
  withArt(SHELF_KEY, shelfArtUrl, (url) => el.style.setProperty("--bk-shelf-art", `url("${url}")`));
}

// ---- picture frame ----

let frameBase: Promise<{ art: HTMLCanvasElement; lum: number; opening: Opening }> | undefined;

/** The frame's opening, as % of the art's width/height from each edge. */
export interface Opening { top: number; right: number; bottom: number; left: number }

function baseFrame(): Promise<{ art: HTMLCanvasElement; lum: number; opening: Opening }> {
  frameBase ??= loadImage(pictureFrameArt).then((img) => {
    const art = trimmed(img);
    const { width: w, height: h } = art;
    const { data } = art.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h);
    const lums: number[] = [];
    for (let i = 0; i < data.length; i += 16) if (data[i + 3] > 200) lums.push(luminance(data[i], data[i + 1], data[i + 2]));
    // Walk out from the middle until the frame starts.
    const solid = (x: number, y: number): boolean => data[(y * w + x) * 4 + 3] > 128;
    const cx = Math.floor(w / 2), cy = Math.floor(h / 2);
    let left = cx, right = cx, top = cy, bottom = cy;
    while (left > 0 && !solid(left, cy)) left--;
    while (right < w - 1 && !solid(right, cy)) right++;
    while (top > 0 && !solid(cx, top)) top--;
    while (bottom < h - 1 && !solid(cx, bottom)) bottom++;
    const opening = {
      left: (left / w) * 100, right: ((w - right) / w) * 100,
      top: (top / h) * 100, bottom: ((h - bottom) / h) * 100,
    };
    return { art, lum: median(lums, 0.6), opening };
  });
  return frameBase;
}

/** Where the photo goes; resolves once the art has been measured. */
export async function frameOpening(): Promise<Opening> {
  return (await baseFrame()).opening;
}

export function frameKey(color: string): string {
  return `frame:${color.toUpperCase()}`;
}

export function frameArt(color: string): Promise<string> {
  return cached(frameKey(color), async () => {
    const { art, lum } = await baseFrame();
    const { canvas, g } = canvasOf(art.width, art.height);
    g.drawImage(art, 0, 0);
    const img = g.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    const to = rgb(color);
    for (let i = 0; i < d.length; i += 4) {
      if (!d[i + 3]) continue;
      const [r, gr, b] = shade(luminance(d[i], d[i + 1], d[i + 2]), lum, to);
      d[i] = r; d[i + 1] = gr; d[i + 2] = b;
    }
    g.putImageData(img, 0, 0);
    return canvas.toDataURL("image/png");
  });
}
