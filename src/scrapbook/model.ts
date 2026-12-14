import { DEFAULT_FONT, FONT_CHOICES } from "../fonts";
/**
 * Scrapbook data model. One JSON file per scrapbook:
 *   icif/scrapbooks/icifsb000001/icifsb000001.json
 *
 * Coordinates are in "stage units": every page is a STAGE_W x STAGE_H
 * (16:9) canvas, scaled to fit the window when drawn. Element x/y is the
 * top-left corner before rotation; rotation (degrees) is about the centre.
 * Array order is stacking order: later elements are drawn on top.
 */

export const STAGE_W = 1600;
export const STAGE_H = 900;

export interface ScrapbookData {
  version: 1;
  title: string;
  created: string; // ISO timestamp
  /** Vault paths of the memory notes in this scrapbook, in sidebar order. */
  memories: string[];
  pages: Page[];
  /** Set once the scrapbook is bound into a book. */
  book?: Book;
}

/** A bound scrapbook: its cover, and where it sits (null = the unsorted pile). */
export interface Book {
  title: string;
  font: string;
  color: string; // one of BOOK_COLORS
  textColor: string;
  bound: string; // ISO timestamp
  place: { shelf: number; slot: number } | null;
}

export interface Page {
  id: string;
  background: string; // #rrggbb
  elements: CanvasElement[];
}

interface ElementBase {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
}

/**
 * The visible part of a photo, as fractions (0-1) of the original image:
 * x/y is the top-left of the window, w/h its size. No crop = the photo
 * fills its box, cropped to cover it ("object-fit: cover").
 */
export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A photo, linked (not copied) from a memory's folder by vault path. */
export interface PhotoElement extends ElementBase {
  type: "photo";
  src: string;
  crop?: Crop;
  /**
   * A decorative frame around the photo: hand drawn (default, in one of the
   * book colours), polaroid or film. `color` is kept for when it's hand drawn.
   */
  frame?: { color: string; style?: "drawn" | "polaroid" | "reel" };
}

/** Washi tape: its height is set when placed; its length repeats the pattern. */
export interface TapeElement extends ElementBase {
  type: "tape";
  /** Design id (see TAPES in slices.ts). */
  tape: string;
}

/** Free text. A memory's note is deep-copied into one of these. */
export interface TextElement extends ElementBase {
  type: "text";
  text: string;
  fontSize: number; // stage units
  fontFamily: string;
  color: string; // #rrggbb
}

/** A sticker from the shared catalogue: placed and sized, never altered. */
export interface StickerElement extends ElementBase {
  type: "sticker";
  /** Vault path of the sticker's PNG. */
  src: string;
  /** Catalogue id. */
  sticker: string;
}

export type CanvasElement = PhotoElement | TextElement | StickerElement | TapeElement;

/** All bundled with the plugin (src/fonts.ts). */
export const FONTS = FONT_CHOICES;

export const DEFAULT_TEXT = { fontSize: 44, fontFamily: DEFAULT_FONT, color: "#2f4f66" };

export const newId = (): string =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const blankPage = (background = "#ffffff"): Page => ({ id: newId(), background, elements: [] });

export const HEX = /^#[0-9a-f]{6}$/i;
