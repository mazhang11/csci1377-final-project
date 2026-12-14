import { StickerShape } from "./store";

/**
 * Sticker shapes as canvas paths in a unit square (0–1 on both axes). The
 * caller scales the context. Each path is filled with the nonzero rule, so
 * the cloud's overlapping circles merge into one outline.
 */

export type Point = [number, number];

export const DEFAULT_QUAD: Point[] = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]];

const CLOUD: Array<[number, number, number]> = [
  [0.27, 0.6, 0.18], [0.44, 0.42, 0.23], [0.66, 0.44, 0.2], [0.8, 0.6, 0.15], [0.55, 0.66, 0.2], [0.33, 0.7, 0.15],
];

export const SHAPES: Array<{ key: StickerShape; label: string }> = [
  { key: "quad", label: "four corners" },
  { key: "circle", label: "circle" },
  { key: "star", label: "star" },
  { key: "cloud", label: "cloud" },
];

export function shapePath(g: CanvasRenderingContext2D, shape: StickerShape, quad: Point[] = DEFAULT_QUAD): void {
  g.beginPath();
  if (shape === "quad") {
    g.moveTo(quad[0][0], quad[0][1]);
    for (const [x, y] of quad.slice(1)) g.lineTo(x, y);
    g.closePath();
  } else if (shape === "circle") {
    g.arc(0.5, 0.5, 0.42, 0, Math.PI * 2);
  } else if (shape === "star") {
    const points = 5;
    for (let i = 0; i < points * 2; i++) {
      const r = i % 2 === 0 ? 0.46 : 0.2;
      const a = -Math.PI / 2 + (i * Math.PI) / points;
      const x = 0.5 + r * Math.cos(a);
      const y = 0.54 + r * Math.sin(a);
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath();
  } else {
    for (const [x, y, r] of CLOUD) {
      g.moveTo(x + r, y);
      g.arc(x, y, r, 0, Math.PI * 2);
    }
  }
}
