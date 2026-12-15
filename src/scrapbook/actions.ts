import { App, Modal, Notice, TFile } from "obsidian";
import { append, button, node } from "../ui/components";
import { editBinding } from "../bookshelf/bind";
import { ScrapbookStore } from "./store";

/**
 * Actions on a whole scrapbook, shared by its card, its editor and the book
 * reader: deleting it, and changing a bound book's binding.
 */

/** Ask first; resolves true if the user confirms. */
export function confirmDelete(app: App, title: string, bound: boolean): Promise<boolean> {
  return confirmDanger(app, {
    heading: `delete “${title}”?`,
    text: `Its pages${bound ? " and binding" : ""} go to the trash. The memories and their photos stay.`,
    confirm: bound ? "delete book" : "delete scrapbook",
  });
}

/** A yes/no question for something destructive; the red button says what happens. */
export function confirmDanger(app: App, ask: { heading: string; text: string; confirm: string }): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    const modal = new Modal(app);
    modal.modalEl.classList.add("ml-confirm-modal");
    const root = modal.contentEl;
    root.classList.add("ml-root", "ml-confirm");
    const finish = (yes: boolean): void => { answered = true; resolve(yes); modal.close(); };
    const actions = node("div", "ml-confirm__actions");
    const remove = button(ask.confirm, "primary", () => finish(true));
    remove.classList.add("ml-button--danger");
    append(actions, button("cancel", "quiet", () => finish(false)), remove);
    append(root,
      node("h2", "ml-confirm__heading", ask.heading),
      node("p", "ml-confirm__text", ask.text),
      actions);
    modal.onClose = () => { if (!answered) resolve(false); };
    modal.open();
    window.setTimeout(() => remove.focus(), 30);
  });
}

/** Confirm, then delete. Resolves true if it was deleted. */
export async function deleteScrapbook(app: App, scrapbooks: ScrapbookStore, file: TFile): Promise<boolean> {
  let title = file.basename;
  let bound = false;
  try {
    const data = await scrapbooks.read(file);
    title = data.book?.title ?? data.title;
    bound = !!data.book;
  } catch { /* unreadable: still deletable */ }
  if (!await confirmDelete(app, title, bound)) return false;
  try {
    await scrapbooks.remove(file);
    new Notice(`Deleted “${title}”.`);
    return true;
  } catch (error) {
    console.error("in case i forget: couldn't delete scrapbook", error);
    new Notice("Couldn't delete the scrapbook.");
    return false;
  }
}

/** Change a bound book's title, font and colours. Resolves true if it changed. */
export async function changeBinding(app: App, scrapbooks: ScrapbookStore, file: TFile): Promise<boolean> {
  const data = await scrapbooks.read(file);
  if (!data.book) return false;
  const book = await editBinding(app, data.book);
  if (!book) return false;
  await scrapbooks.rebind(file, book);
  return true;
}
