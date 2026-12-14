/**
 * Book colours and the fixed layout of a bookshelf.
 */

export const GOLD_TEXT = "#BBAF73";
export const DARK_TEXT = "#3F380C";
export const SHELF_COLOR = "#805024";
export const GLOW = "#6BFFFA";

/**
 * Two rows of five, each running warm → cool: the darker colours (gold
 * text) on top, the lighter ones (dark text) below. Which text colour reads
 * better was decided by contrast ratio.
 */
export const BOOK_COLORS_DARK = ["#BC3726", "#792614", "#AB5728", "#4B7035", "#47393C"];
export const BOOK_COLORS_LIGHT = ["#B4837B", "#B78E25", "#BBAF73", "#528C79", "#8D90B2"];
export const BOOK_COLORS = [...BOOK_COLORS_DARK, ...BOOK_COLORS_LIGHT];

/** Darker book colours use gold text; lighter ones use dark text. */
export function textColorFor(color: string): string {
  return BOOK_COLORS_LIGHT.includes(color.toUpperCase()) ? DARK_TEXT : GOLD_TEXT;
}

/**
 * Where books can go on one bookshelf. Widths vary but are fixed per spot
 * (not based on the scrapbook). x and w are % of the shelf's width, h is %
 * of a row's height. Row 0 (top) leaves room on the right for the picture
 * frame; row 1 (bottom) is all books.
 */
export interface Slot {
  row: 0 | 1;
  x: number;
  w: number;
  h: number;
}

const GAP = 0.7;
const START = 3;
const TOP_WIDTHS = [5.4, 4.2, 6.2, 4.8, 5.6, 3.9, 6.6, 4.6, 5.2, 4.4, 5.9];
const BOTTOM_WIDTHS = [4.8, 6.0, 4.3, 5.5, 6.8, 4.0, 5.2, 4.7, 6.3, 4.5, 5.0, 5.8, 4.2, 6.1, 4.9, 5.4];
const HEIGHTS = [88, 80, 93, 84, 90, 77, 86, 82, 91, 79, 87, 83, 92, 78];

function row(row: 0 | 1, widths: number[], offset: number): Slot[] {
  let x = START;
  return widths.map((w, i) => {
    const slot = { row, x, w, h: HEIGHTS[(i + offset) % HEIGHTS.length] };
    x += w + GAP;
    return slot;
  });
}

export const SLOTS: Slot[] = [...row(0, TOP_WIDTHS, 0), ...row(1, BOTTOM_WIDTHS, 5)];

/** The picture frame's spot on the top row (same units as a slot). */
export const FRAME = { x: 71.5, w: 24, h: 74 };
