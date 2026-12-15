import { applyFont } from "../fonts";
import { Book } from "../scrapbook/model";
import { node } from "../ui/components";
import { applyBookArt } from "./art";
import { BOOK_TEXT } from "./layout";

/**
 * A book's spine (standing on a shelf) and front cover. Text sizes use
 * container units, so both scale with whatever box they're placed in.
 */

/*
 * Books are always drawn with gold text (BOOK_TEXT), whatever textColor a
 * book was saved with: books bound before that rule get it too.
 */

export function applyBookStyle(el: HTMLElement, book: Pick<Book, "font" | "color" | "textColor">): void {
  el.style.setProperty("--book", book.color);
  el.style.setProperty("--book-text", BOOK_TEXT);
  applyFont(el, book.font);
}

/**
 * Vertical book, drawn from bookprofile.png: its body in the book's colour,
 * its bands in the text colour. The title runs along the spine (rotated 90°)
 * between the bands. Used on the shelf, in the unsorted pile and when binding.
 */
export function bookSpine(book: Pick<Book, "title" | "font" | "color" | "textColor">): HTMLElement {
  const spine = node("div", "bk-spine");
  applyBookStyle(spine, book);
  applyBookArt(spine, "spine", book.color, BOOK_TEXT);
  spine.append(node("span", "bk-spine__title", book.title));
  return spine;
}

/**
 * Front cover, filling its box (16:9 like the pages), drawn from
 * bookcover.png: the book's colour, its ornaments in the text colour, and
 * the title inside the ornamented frame.
 */
export function bookCover(book: Pick<Book, "title" | "font" | "color" | "textColor">): HTMLElement {
  const cover = node("div", "bk-cover");
  applyBookStyle(cover, book);
  applyBookArt(cover, "cover", book.color, BOOK_TEXT);
  const inner = node("div", "bk-cover__inner");
  inner.appendChild(node("span", "bk-cover__title", book.title));
  cover.appendChild(inner);
  return cover;
}

/** Back cover, drawn from bookback.png in the book's colour. */
export function backCover(book: Pick<Book, "color" | "textColor" | "font">): HTMLElement {
  const cover = node("div", "bk-cover bk-cover--back");
  applyBookStyle(cover, book);
  applyBookArt(cover, "back", book.color, BOOK_TEXT);
  return cover;
}

/** Three books stacked messily: the "unsorted pile" icon. */
export function pileIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 32 32");
  svg.setAttribute("width", "26");
  svg.setAttribute("height", "26");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.7");
  svg.setAttribute("stroke-linejoin", "round");
  const book = (x: number, y: number, w: number, h: number, angle: number): void => {
    const g = document.createElementNS(ns, "g");
    g.setAttribute("transform", `rotate(${angle} ${x + w / 2} ${y + h / 2})`);
    const rect = document.createElementNS(ns, "rect");
    for (const [k, v] of Object.entries({ x, y, width: w, height: h, rx: 1.2 })) rect.setAttribute(k, String(v));
    const spine = document.createElementNS(ns, "line");
    for (const [k, v] of Object.entries({ x1: x + 3, y1: y, x2: x + 3, y2: y + h })) spine.setAttribute(k, String(v));
    g.append(rect, spine);
    svg.appendChild(g);
  };
  book(4, 22, 23, 6, 2);
  book(6, 14.5, 21, 6, -7);
  book(5, 7, 20, 6, 5);
  return svg;
}
