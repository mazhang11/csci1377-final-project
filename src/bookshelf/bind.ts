import { App, Modal, Notice } from "obsidian";
import { Book, FONTS } from "../scrapbook/model";
import { append, button, field, node } from "../ui/components";
import { BOOK_COLORS_DARK, BOOK_COLORS_LIGHT, DARK_TEXT, GOLD_TEXT, textColorFor } from "./layout";
import { bookCover, bookSpine } from "./book";
import { applyShelf } from "./art";
import { DEFAULT_FONT, applyFont, fontPreviewScale } from "../fonts";

export interface BindResult {
  book: Book;
  /** "shelf": place it now; "pile": the unsorted pile. */
  destination: "shelf" | "pile";
}

/** Choose a bound book's title, font, colour and text colour. */
export function bindBook(app: App, title: string): Promise<BindResult | null> {
  return new Promise((resolve) => new BindModal(app, title, undefined, (result) => resolve(result)).open());
}

/**
 * Change an already-bound book's binding (title, font, colours). Its spot on
 * the shelf and bind date are kept. Resolves with the new book, or null.
 */
export function editBinding(app: App, book: Book): Promise<Book | null> {
  return new Promise((resolve) => new BindModal(app, book.title, book, (result) => resolve(result?.book ?? null)).open());
}

class BindModal extends Modal {
  private done = false;

  constructor(
    app: App,
    private title: string,
    /** Editing this book's binding, rather than binding a scrapbook. */
    private existing: Book | undefined,
    private resolve: (result: BindResult | null) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.classList.add("ml-bind-modal");
    const root = this.contentEl;
    root.replaceChildren();
    root.classList.add("ml-root", "ml-bind");

    const existing = this.existing;
    const state = existing
      ? { title: this.title, font: existing.font, color: existing.color, textColor: existing.textColor }
      : { title: this.title, font: DEFAULT_FONT, color: BOOK_COLORS_DARK[0], textColor: textColorFor(BOOK_COLORS_DARK[0]) };

    const preview = node("div", "ml-bind__preview");
    applyShelf(preview);
    const coverBox = node("div", "ml-bind__cover");
    const spineBox = node("div", "ml-bind__spine");
    append(preview, spineBox, coverBox);
    const draw = (): void => {
      const book = { ...state, title: state.title.trim() || "untitled", bound: "", place: null };
      coverBox.replaceChildren(bookCover(book));
      spineBox.replaceChildren(bookSpine(book));
      for (const s of Array.from(root.querySelectorAll<HTMLElement>("[data-color]"))) s.classList.toggle("is-active", s.dataset.color === state.color);
      for (const s of Array.from(root.querySelectorAll<HTMLElement>("[data-text]"))) s.classList.toggle("is-active", s.dataset.text === state.textColor);
      for (const s of Array.from(root.querySelectorAll<HTMLElement>("[data-font]"))) s.classList.toggle("is-active", s.dataset.font === state.font);
    };

    const title = field("title", { value: this.title, placeholder: "the book's title" });
    title.input.addEventListener("input", () => { state.title = title.input.value; draw(); });

    const fonts = node("div", "ml-bind__fonts");
    for (const font of FONTS) {
      const option = node("div", "ml-bind__font");
      option.dataset.font = font;
      applyFont(option, font);
      const label = node("span", "", font);
      label.style.fontSize = `${fontPreviewScale(font)}em`;
      option.appendChild(label);
      option.tabIndex = 0;
      option.addEventListener("click", () => { state.font = font; draw(); });
      fonts.appendChild(option);
    }

    const swatch = (color: string, attr: "color" | "text", onPick: () => void): HTMLElement => {
      const s = node("div", "ml-bind__swatch");
      s.dataset[attr] = color;
      s.style.background = color;
      s.tabIndex = 0;
      s.appendChild(node("span", "ml-sr-only", color));
      s.addEventListener("click", onPick);
      s.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(); } });
      return s;
    };
    const colors = node("div", "ml-bind__colors");
    for (const rowColors of [BOOK_COLORS_DARK, BOOK_COLORS_LIGHT]) {
      const row = node("div", "ml-bind__color-row");
      // Picking a book colour also picks the text colour that reads best on it.
      for (const color of rowColors) row.appendChild(swatch(color, "color", () => { state.color = color; state.textColor = textColorFor(color); draw(); }));
      colors.appendChild(row);
    }
    const textColors = node("div", "ml-bind__color-row");
    for (const color of [GOLD_TEXT, DARK_TEXT]) textColors.appendChild(swatch(color, "text", () => { state.textColor = color; draw(); }));

    const section = (label: string, content: HTMLElement): HTMLElement => {
      const wrap = node("div", "ml-field");
      append(wrap, node("span", "ml-field__label", label), content);
      return wrap;
    };

    const form = node("div", "ml-bind__form");
    append(form, title.root, section("font", fonts), section("book colour", colors), section("font colour", textColors));

    const finish = (destination: "shelf" | "pile"): void => {
      if (!state.title.trim()) { new Notice("Give the book a title first."); title.input.focus(); return; }
      this.done = true;
      this.resolve({
        destination,
        book: existing
          ? { ...existing, ...state, title: state.title.trim() }
          : { ...state, title: state.title.trim(), bound: new Date().toISOString(), place: null },
      });
      this.close();
    };
    const actions = node("div", "ml-bind__actions");
    if (existing) {
      append(actions,
        button("cancel", "quiet", () => this.close()),
        button("save binding", "primary", () => finish(existing.place ? "shelf" : "pile")));
    } else {
      append(actions,
        button("cancel", "quiet", () => this.close()),
        button("add book to unsorted pile", "outline", () => finish("pile")),
        button("add to bookshelf", "primary", () => finish("shelf")));
    }

    const body = node("div", "ml-bind__body");
    append(body, form, preview);
    append(root, node("h2", "ml-bind__heading", existing ? "edit binding" : "bind your scrapbook"), body, actions);
    draw();
    window.setTimeout(() => title.input.focus(), 30);
  }

  onClose(): void {
    if (!this.done) this.resolve(null);
    this.contentEl.replaceChildren();
  }
}
