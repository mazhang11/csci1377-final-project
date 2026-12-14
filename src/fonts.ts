import memmen from "../assets/Memmen-Regular.otf";
import jide from "../assets/jide-merged.otf";
import bastliga from "../assets/Bastliga One.otf";
import garamond from "../assets/fonts/EBGaramond.woff2";
import garamondItalic from "../assets/fonts/EBGaramond-Italic.woff2";
import yuji from "../assets/fonts/YujiSyuku.woff2";

/**
 * Custom fonts bundled into main.js (Obsidian only ships main.js and
 * styles.css with a plugin, so they can't be separate files). Registered
 * with the document when the plugin loads and removed when it unloads.
 * To add one: drop the .otf in assets/, import it here, list it below.
 */
export const CUSTOM_FONTS: Array<{ family: string; source: string; descriptors?: FontFaceDescriptors }> = [
  // EB Garamond and Yuji Syuku are Google Fonts (SIL Open Font License, see
  // assets/fonts), trimmed to Latin characters (and kana for Yuji Syuku).
  { family: "EB Garamond", source: garamond, descriptors: { weight: "400 800" } },
  { family: "EB Garamond", source: garamondItalic, descriptors: { weight: "400 800", style: "italic" } },
  { family: "Yuji Syuku", source: yuji },
  { family: "Memmen", source: memmen },
  // The plugin's title font (--ml-title in styles.css). Memmen draws small for
  // its size, so the UI copy is scaled up; scrapbook text keeps "Memmen" as is.
  { family: "Memmen UI", source: memmen, descriptors: { sizeAdjust: "140%" } as FontFaceDescriptors },
  { family: "Jide", source: jide },
  { family: "Bastliga", source: bastliga },
];

/** The fonts offered for text and book covers, in menu order. */
export const FONT_CHOICES = ["EB Garamond", "Yuji Syuku", "Memmen", "Jide", "Bastliga"];

export const DEFAULT_FONT = "EB Garamond";

/**
 * Set an element's font. (Jide used to be forced to lowercase; its merged
 * version, scripts/merge-jide.py, has real capitals and digits.)
 */
export function applyFont(el: HTMLElement, family: string): void {
  el.style.fontFamily = `"${family}", "${DEFAULT_FONT}", serif`;
  el.style.textTransform = "";
}

export function registerFonts(): () => void {
  const faces = CUSTOM_FONTS.map(({ family, source, descriptors }) => {
    const format = source.startsWith("data:font/woff2") ? "woff2" : "opentype";
    const face = new FontFace(family, `url(${source}) format("${format}")`, descriptors);
    document.fonts.add(face);
    void face.load().catch((error) => console.error(`in case i forget: couldn't load font ${family}`, error));
    return face;
  });
  return () => { for (const face of faces) document.fonts.delete(face); };
}

const previewScales = new Map<string, number>();

/**
 * How much bigger a bundled font must be drawn to look as big as Georgia
 * (compares cap and x heights). 1 for every other font, or if the font
 * hasn't loaded yet (then it isn't cached, so the next call measures).
 */
export function fontPreviewScale(family: string): number {
  if (!CUSTOM_FONTS.some((f) => f.family === family)) return 1;
  const cached = previewScales.get(family);
  if (cached) return cached;
  if (!document.fonts.check(`40px "${family}"`)) return 1;
  const g = document.createElement("canvas").getContext("2d");
  if (!g) return 1;
  // Ink height of a glyph. Some fonts draw letters floating above the
  // baseline (a negative descent), which must be subtracted.
  const ink = (text: string): number => {
    const m = g.measureText(text);
    return m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  };
  const heights = (font: string): [number, number] => {
    g.font = `100px ${font}`;
    return [ink("H"), ink("x")];
  };
  const [refCap, refX] = heights("Georgia, serif");
  const [cap, x] = heights(`"${family}"`);
  if (!cap || !x) return 1;
  const scale = Math.min(3, Math.max(0.8, (refCap / cap + refX / x) / 2));
  previewScales.set(family, scale);
  return scale;
}
