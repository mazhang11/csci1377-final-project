import { Menu, setIcon } from "obsidian";
import { append, iconButton, node } from "./components";

/** Scrapbook cards: a preview of the first page with the title below. */

function activate(card: HTMLElement, action: () => void): void {
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.addEventListener("click", action);
  card.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); action(); }
  });
}

export interface ScrapbookCardActions {
  /** Shown as a trash button on hover (unless `noDeleteButton`), and in the right-click menu. */
  onDelete: () => void;
  /** Leave out the hover trash button; "delete" stays in the right-click menu. */
  noDeleteButton?: boolean;
  /** More right-click menu items, above "delete". */
  menu?: (menu: Menu) => void;
}

export function scrapbookCard(title: string, preview: HTMLElement, onOpen: () => void, actions?: ScrapbookCardActions): HTMLElement {
  const card = node("div", "ml-scrapbook");
  const frame = node("div", "ml-scrapbook__preview");
  frame.appendChild(preview);
  append(card, frame, node("span", "ml-scrapbook__title", title));
  activate(card, onOpen);
  if (actions && !actions.noDeleteButton) {
    const remove = iconButton("trash-2", `Delete “${title}”`, () => actions.onDelete());
    remove.classList.add("ml-scrapbook__delete");
    remove.addEventListener("click", (e) => e.stopPropagation());
    remove.addEventListener("keydown", (e) => e.stopPropagation());
    frame.appendChild(remove);
  }
  if (actions) {
    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const menu = new Menu();
      actions.menu?.(menu);
      menu.addItem((item) => item.setTitle("Delete").setIcon("trash-2").onClick(() => actions.onDelete()));
      menu.showAtMouseEvent(e);
    });
  }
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
