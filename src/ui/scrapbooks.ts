import { setIcon } from "obsidian";
import { append, node } from "./components";

/**
 * Scrapbook cards: a small preview of the scrapbook with its title below.
 *
 * PLACEHOLDER: scrapbooks don't exist yet. PLACEHOLDER_SCRAPBOOKS stands in
 * for real data and previews are drawn as abstract collages from `palette`.
 * Replace both once scrapbooks are stored in icif/scrapbooks.
 */

export interface ScrapbookSummary {
  title: string;
  /** Placeholder only: colours for the drawn preview. */
  palette: [string, string, string];
}

export const PLACEHOLDER_SCRAPBOOKS: ScrapbookSummary[] = [
  { title: "summer 2026", palette: ["#a9c9dc", "#f1d3b3", "#cfe3d3"] },
  { title: "cape cod", palette: ["#c7dbe6", "#e9dcc4", "#9fbfd3"] },
  { title: "friendsgiving", palette: ["#efc9b0", "#d9c4a5", "#f3e2c7"] },
  { title: "first snow", palette: ["#dfe9ef", "#c3d4df", "#f4f7f8"] },
  { title: "birthday week", palette: ["#f2c6cf", "#cfe0ef", "#f7e3b5"] },
  { title: "late night walks", palette: ["#9fb3cc", "#c9c3dd", "#e3e8f0"] },
];

function activate(card: HTMLElement, action: () => void): void {
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.addEventListener("click", action);
  card.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); action(); }
  });
}

export function scrapbookCard(scrapbook: ScrapbookSummary, onOpen: () => void): HTMLElement {
  const card = node("div", "ml-scrapbook");
  const preview = node("div", "ml-scrapbook__preview");
  scrapbook.palette.forEach((colour, index) => {
    const page = node("span", `ml-scrapbook__page ml-scrapbook__page--${index + 1}`);
    page.style.background = colour;
    preview.appendChild(page);
  });
  append(card, preview, node("span", "ml-scrapbook__title", scrapbook.title));
  activate(card, onOpen);
  return card;
}

export function newScrapbookCard(onCreate: () => void): HTMLElement {
  const card = node("div", "ml-scrapbook ml-scrapbook--new");
  const preview = node("div", "ml-scrapbook__preview");
  const plus = node("span", "ml-scrapbook__plus");
  setIcon(plus, "plus");
  preview.appendChild(plus);
  append(card, preview, node("span", "ml-scrapbook__title", "new scrapbook"));
  activate(card, onCreate);
  return card;
}
