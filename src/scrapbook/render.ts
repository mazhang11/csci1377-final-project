import { applyFont } from "../fonts";
import { App, TFile } from "obsidian";
import { node } from "../ui/components";
import { CanvasElement, Crop, Page, STAGE_H, STAGE_W, TextElement } from "./model";
import { FilmMarkings, frameDom, tapeDom } from "./slices";
import { DB, PROP } from "../store";

/**
 * The date of the memory a photo belongs to, as mm.dd.yy (for a polaroid's
 * caption). Undefined for photos outside a memory folder or undated memories.
 */
export function memoryDateCaption(app: App, src: string): string | undefined {
  const match = new RegExp(`^${DB}/(icif\\d{6})/`).exec(src);
  if (!match) return undefined;
  const note = app.vault.getAbstractFileByPath(`${DB}/${match[1]}/${match[1]}.md`);
  if (!(note instanceof TFile)) return undefined;
  const date = app.metadataCache.getFileCache(note)?.frontmatter?.[PROP.date];
  const parts = typeof date === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(date) : null;
  return parts ? `${parts[2]}.${parts[3]}.${parts[1].slice(2)}` : undefined;
}

/**
 * What a film frame's edge says, for a photo from a memory: the plugin as
 * the film stock ("ICIF 400", where the art had "FUJI RDPIII"), the photo's
 * number within its memory as the frame number (icif000021-3.jpg → 3), and
 * the arrow pointing at the half-frame before it ("▷2A"), like real film.
 * Undefined for other photos: those keep the art's own lettering.
 */
export function filmMarkings(src: string): FilmMarkings | undefined {
  const match = new RegExp(`^${DB}/icif\\d{6}/icif\\d{6}-(\\d+)\\.[^/]+$`).exec(src);
  if (!match) return undefined;
  const frame = Number(match[1]);
  return { tl: FILM_STOCK, tr: String(frame), br: String(frame), bl: `▷${frame - 1}A` };
}

export const FILM_STOCK = "ICIF 400";

/** Resolve a photo element's vault path to something an <img> can load. */
export function photoUrl(app: App, path: string): string | undefined {
  const file = app.vault.getAbstractFileByPath(path);
  return file instanceof TFile ? app.vault.getResourcePath(file) : undefined;
}

/**
 * Show only the crop window of an image inside its box: the image is drawn
 * at 1/crop.w x 1/crop.h of the box and shifted so the window lines up.
 * Percentages keep it correct as the box is resized.
 */
export function placeCropped(img: HTMLImageElement, crop: Crop): void {
  img.classList.add("is-cropped");
  img.style.width = `${100 / crop.w}%`;
  img.style.height = `${100 / crop.h}%`;
  img.style.left = `${(-crop.x / crop.w) * 100}%`;
  img.style.top = `${(-crop.y / crop.h) * 100}%`;
}

export function applyBox(el: HTMLElement, item: CanvasElement): void {
  el.style.left = `${item.x}px`;
  el.style.top = `${item.y}px`;
  el.style.width = `${item.w}px`;
  // Text boxes grow with their content; their h is measured, not imposed.
  el.style.height = item.type === "text" ? "auto" : `${item.h}px`;
  el.style.transform = item.rotation ? `rotate(${item.rotation}deg)` : "";
  // Tape: its ends and pattern are sized from its height.
  if (item.type === "tape") {
    el.style.setProperty("--th", `${item.h}px`);
    el.style.setProperty("--w", `${item.w}px`);
  }
}

export function applyTextStyle(el: HTMLElement, item: TextElement): void {
  el.style.fontSize = `${item.fontSize}px`;
  applyFont(el, item.fontFamily);
  el.style.color = item.color;
}

/** One element, drawn in stage units. Used by the editor and the thumbnails. */
export function renderElement(app: App, item: CanvasElement): HTMLElement {
  const el = node("div", `sb-el sb-el--${item.type}`);
  el.dataset.id = item.id;
  if (item.type === "photo") {
    // The photo is clipped to its box; a frame sits outside that clip.
    const clip = node("div", "sb-el__clip");
    el.appendChild(clip);
    const url = photoUrl(app, item.src);
    if (url) {
      const img = node("img");
      img.src = url;
      img.alt = "";
      img.draggable = false;
      if (item.crop) placeCropped(img, item.crop);
      clip.appendChild(img);
    } else {
      el.classList.add("is-missing");
      clip.appendChild(node("span", "sb-el__missing", "photo not found"));
    }
    if (item.frame) {
      el.classList.add("has-frame");
      const caption = item.frame.style === "polaroid" ? memoryDateCaption(app, item.src) : undefined;
      const film = item.frame.style === "reel" ? filmMarkings(item.src) : undefined;
      el.appendChild(frameDom(item.frame.color, item.frame.style, caption, film));
    }
  } else if (item.type === "tape") {
    el.appendChild(tapeDom(item.tape, item.id));
  } else if (item.type === "sticker") {
    const url = photoUrl(app, item.src);
    if (url) {
      const img = node("img");
      img.src = url;
      img.alt = "";
      img.draggable = false;
      el.appendChild(img);
    } else {
      el.classList.add("is-missing");
      el.appendChild(node("span", "sb-el__missing", "sticker not found"));
    }
  } else {
    const text = node("div", "sb-el__text");
    text.textContent = item.text;
    applyTextStyle(text, item);
    el.appendChild(text);
  }
  applyBox(el, item);
  return el;
}

/** A full page drawn at stage size; scale it with CSS to display smaller. */
export function renderPage(app: App, page: Page): HTMLDivElement {
  const stage = node("div", "sb-stage");
  stage.style.width = `${STAGE_W}px`;
  stage.style.height = `${STAGE_H}px`;
  stage.style.background = page.background;
  for (const item of page.elements) stage.appendChild(renderElement(app, item));
  return stage;
}

/** A static, non-interactive preview of a page, `width` CSS pixels wide. */
export function renderThumbnail(app: App, page: Page, width: number): HTMLDivElement {
  const frame = node("div", "sb-thumb");
  frame.style.width = `${width}px`;
  frame.style.height = `${(width * STAGE_H) / STAGE_W}px`;
  const stage = renderPage(app, page);
  stage.style.transform = `scale(${width / STAGE_W})`;
  frame.appendChild(stage);
  return frame;
}
