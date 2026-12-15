import { App, Notice, TFile } from "obsidian";
import { MemoryStore, PROP } from "../store";
import { append, attachAutocomplete, button, field, node } from "./components";
import { pickPlace } from "./placePicker";
import { SongPick, formatTime } from "../music/songs";

/** Shared by the "add a memory" screen and the memory page's edit mode. */

export interface MemoryFormValues {
  title: string;
  date: string;
  people: string[];
  places: string[];
  tags: string[];
  feelings: string[];
  notes: string;
  /** null = no song. */
  song: SongPick | null;
}

export interface MemoryFormSubmit extends MemoryFormValues {
  /** Photos picked in the file input, not yet in the vault. */
  newPhotos: File[];
  /** Existing photos the user kept (edit mode); the rest are to be removed. */
  keptPhotos: TFile[];
}

export interface MemoryFormOptions {
  initial?: Partial<MemoryFormValues>;
  /** Edit mode: photos already attached, shown as thumbnails that can be removed. */
  existingPhotos?: TFile[];
  submitLabel: string;
  onSubmit: (values: MemoryFormSubmit) => Promise<void>;
  onCancel?: () => void;
  /** Edit mode: shows a "delete memory" button (the caller confirms). */
  onDelete?: () => void;
  /** Clear the form after a successful submit (create mode). */
  resetAfterSubmit?: boolean;
}

export function today(): string {
  const date = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const splitValues = (value: string): string[] =>
  value.split(",").map((item) => item.trim()).filter(Boolean);

export function buildMemoryForm(
  app: App,
  store: MemoryStore,
  options: MemoryFormOptions,
): { form: HTMLFormElement; focus: () => void } {
  const initial = options.initial ?? {};
  const form = node("form", "ml-create-form");

  const title = field("title", { placeholder: "give this memory a name", required: true, value: initial.title });
  const date = field("date", { type: "date", value: initial.date ?? today(), required: true });
  const places = field("places", { placeholder: "where were you?", value: initial.places?.join(", ") });
  const people = field("people", { placeholder: "names, separated by commas", value: initial.people?.join(", ") });
  const feelings = field("feelings", { placeholder: "how did it feel?", value: initial.feelings?.join(", ") });
  const tags = field("tags", { placeholder: "labels, separated by commas", value: initial.tags?.join(", ") });
  const notes = field("notes", { type: "textarea", rows: 3, placeholder: "tell the story...", value: initial.notes });

  // Photos: existing thumbnails (edit mode) + a picker for new ones.
  const photos = node("div", "ml-field ml-file-field");
  photos.appendChild(node("span", "ml-field__label", "photos"));
  const kept = new Set<TFile>(options.existingPhotos ?? []);
  if (options.existingPhotos?.length) {
    const strip = node("div", "ml-photo-strip");
    for (const file of options.existingPhotos) {
      const thumb = node("div", "ml-photo-thumb");
      const img = node("img");
      img.src = app.vault.getResourcePath(file);
      img.alt = "";
      const toggle = node("button", "ml-photo-thumb__toggle", "×");
      toggle.type = "button";
      toggle.appendChild(node("span", "ml-sr-only", "remove photo"));
      toggle.addEventListener("click", () => {
        const removing = kept.has(file);
        if (removing) kept.delete(file); else kept.add(file);
        thumb.classList.toggle("is-removed", removing);
        toggle.firstChild!.textContent = removing ? "↺" : "×";
        (toggle.lastChild as HTMLElement).textContent = removing ? "keep photo" : "remove photo";
      });
      append(thumb, img, toggle);
      strip.appendChild(thumb);
    }
    photos.appendChild(strip);
  }
  const song = songField(store, initial.song ?? null);

  const photoInput = node("input", "ml-field__input ml-file-input");
  photoInput.type = "file";
  photoInput.accept = "image/*";
  photoInput.multiple = true;
  photos.appendChild(photoInput);

  for (const full of [title.root, tags.root, song.root, photos, notes.root]) full.classList.add("ml-form-full");
  append(form, title.root, date.root, places.root, people.root, feelings.root, tags.root, song.root, photos, notes.root);

  const actions = node("div", "ml-create-actions ml-form-full");
  const save = button(options.submitLabel, "primary");
  save.type = "submit";
  if (options.onDelete) {
    const remove = button("delete memory", "quiet", options.onDelete);
    remove.classList.add("ml-create-actions__delete");
    actions.appendChild(remove);
  }
  if (options.onCancel) actions.appendChild(button("cancel", "quiet", options.onCancel));
  actions.appendChild(save);
  form.appendChild(actions);

  // Suggest values already present in the user's memories; new values remain valid.
  attachAutocomplete(title.input as HTMLInputElement, () => store.knownValues(PROP.title));
  attachAutocomplete(people.input as HTMLInputElement, () => store.knownValues(PROP.people), true);
  attachAutocomplete(places.input as HTMLInputElement,
    () => [...new Set([...store.knownValues(PROP.places), ...store.places.labels()])], true);
  attachAutocomplete(tags.input as HTMLInputElement, () => store.knownValues(PROP.tags), true);
  attachAutocomplete(feelings.input as HTMLInputElement, () => store.knownValues(PROP.feelings), true);

  let writing = false;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (writing) return;
    const name = title.input.value.trim();
    const day = date.input.value;
    if (!name) { new Notice("Add a title first."); title.input.focus(); return; }
    if (!day) { new Notice("Choose a date first."); date.input.focus(); return; }
    writing = true;
    save.disabled = true;
    save.textContent = "saving...";
    try {
      await locateNewPlaces(app, store, splitValues(places.input.value));
      await options.onSubmit({
        title: name,
        date: day,
        people: splitValues(people.input.value),
        places: splitValues(places.input.value),
        tags: splitValues(tags.input.value),
        feelings: splitValues(feelings.input.value),
        notes: notes.input.value,
        song: song.value(),
        newPhotos: Array.from(photoInput.files ?? []),
        keptPhotos: (options.existingPhotos ?? []).filter((f) => kept.has(f)),
      });
      if (options.resetAfterSubmit) {
        form.reset();
        date.input.value = today();
        song.reset();
        title.input.focus();
      }
    } catch (error) {
      console.error("in case i forget: couldn't save memory", error);
      new Notice(`Couldn't save memory: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      writing = false;
      save.disabled = false;
      save.textContent = options.submitLabel;
    }
  });

  return { form, focus: () => title.input.focus() };
}

/**
 * For each place label no memory has used before and that has no location
 * yet, ask where it is. Skipping is fine: it then shows in the map's
 * "not on the map yet" list.
 */
async function locateNewPlaces(app: App, store: MemoryStore, labels: string[]): Promise<void> {
  await store.places.ready();
  const used = new Set(store.knownValues(PROP.places).map((v) => v.toLocaleLowerCase()));
  const fresh = labels.filter((label) => !used.has(label.toLocaleLowerCase()) && !store.places.get(label));
  for (const label of fresh) {
    // Start the map near a place already set; most memories are near home.
    const all = store.places.all();
    const place = await pickPlace(app, label, { near: all[all.length - 1]?.place });
    if (place) await store.places.set(label, place);
  }
}

/**
 * The song field: type a song, press enter (or "find"), and pick one of
 * YouTube's top five results. The pick shows as a chip that can be removed.
 */
function songField(store: MemoryStore, initial: SongPick | null): {
  root: HTMLElement; value: () => SongPick | null; reset: () => void;
} {
  let picked = initial;
  const root = node("div", "ml-field ml-song-field");
  root.appendChild(node("span", "ml-field__label", "song"));
  const chosen = node("div", "ml-song-chosen");
  const searchRow = node("div", "ml-song-search");
  const input = node("input", "ml-field__input");
  input.type = "search";
  input.placeholder = "a song that goes with it";
  input.setAttribute("autocomplete", "off");
  const find = button("find", "outline");
  append(searchRow, input, find);
  const results = node("ul", "ml-song-results");
  const status = node("p", "ml-song-status");
  append(root, chosen, searchRow, status, results);

  const draw = (): void => {
    chosen.replaceChildren();
    chosen.hidden = !picked;
    searchRow.hidden = !!picked;
    if (!picked) return;
    const chip = node("span", "ml-chip ml-chip--song", `♪ ${picked.title}`);
    const remove = node("button", "ml-song-chosen__remove", "×");
    remove.type = "button";
    remove.appendChild(node("span", "ml-sr-only", "remove song"));
    remove.addEventListener("click", () => { picked = null; draw(); input.focus(); });
    append(chosen, chip, remove);
  };

  let version = 0;
  const search = async (): Promise<void> => {
    const query = input.value.trim();
    if (!query) return;
    const mine = ++version;
    results.replaceChildren();
    status.textContent = "searching youtube...";
    find.disabled = true;
    try {
      const found = await store.songs.search(query);
      if (mine !== version) return;
      status.textContent = found.length ? "" : "nothing found. try other words?";
      for (const result of found) {
        const item = node("li");
        const pick = node("button", "ml-song-result");
        pick.type = "button";
        append(pick,
          node("span", "ml-song-result__title", result.videoTitle),
          node("span", "ml-song-result__meta",
            [result.channel, result.duration ? formatTime(result.duration) : ""].filter(Boolean).join(" · ")));
        pick.addEventListener("click", () => {
          picked = { title: result.title, url: result.url };
          results.replaceChildren();
          input.value = "";
          draw();
        });
        item.appendChild(pick);
        results.appendChild(item);
      }
    } catch (error) {
      if (mine !== version) return;
      status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (mine === version) find.disabled = false;
    }
  };
  find.addEventListener("click", () => void search());
  // Enter searches instead of submitting the form.
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); void search(); }
  });

  draw();
  return {
    root,
    value: () => picked,
    reset: () => {
      picked = null; ++version; input.value = ""; status.textContent = ""; results.replaceChildren();
      find.disabled = false; draw();
    },
  };
}
