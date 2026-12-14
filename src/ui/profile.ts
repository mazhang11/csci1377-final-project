import { App, Notice, setIcon } from "obsidian";
import { MemoryStore, PROP } from "../store";
import { append, button, field, iconButton, node } from "./components";
import { SquareCropper } from "./cropper";

/**
 * A person's profile card, shown over the current screen: square photo,
 * name, birthday and a note, with an edit (pencil) icon. The card is 80%
 * opaque so the page shows faintly through it. Closes on Escape, the ×, or a
 * click outside the card.
 */

let openCard: { close: () => void } | undefined;

function formatBirthday(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const day = new Date(+match[1], +match[2] - 1, +match[3]);
  return day.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
}

/** How many memories mention this person (from the metadata cache, instant). */
function memoryCount(app: App, store: MemoryStore, name: string): number {
  const key = name.trim().toLocaleLowerCase();
  return store.memoryFiles().filter((file) => {
    const raw = app.metadataCache.getFileCache(file)?.frontmatter?.[PROP.people];
    const list = Array.isArray(raw) ? raw : [raw];
    return list.some((v) => typeof v === "string" && v.trim().toLocaleLowerCase() === key);
  }).length;
}

export async function openProfile(app: App, store: MemoryStore, name: string, host: HTMLElement): Promise<void> {
  openCard?.close();
  await store.people.ready();

  const overlay = node("div", "ml-profile-overlay");
  const card = node("div", "ml-profile");
  card.setAttribute("role", "dialog");
  overlay.appendChild(card);

  const close = (): void => {
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
    if (openCard?.close === close) openCard = undefined;
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") { e.stopPropagation(); close(); }
  };
  overlay.addEventListener("pointerdown", (e) => { if (e.target === overlay) close(); });
  document.addEventListener("keydown", onKey, true);
  openCard = { close };

  const photoBox = (): HTMLElement => {
    const box = node("div", "ml-profile__photo");
    const file = store.people.photoFile(name);
    if (file) {
      const img = node("img");
      img.src = app.vault.getResourcePath(file);
      img.alt = "";
      box.appendChild(img);
    } else {
      box.appendChild(node("span", "ml-profile__initial", name.trim().slice(0, 1).toUpperCase()));
    }
    return box;
  };

  const showView = (): void => {
    const profile = store.people.get(name);
    card.replaceChildren();
    const tools = node("div", "ml-profile__tools");
    append(tools, iconButton("pencil", "Edit profile", showEdit), iconButton("x", "Close", close));
    const count = memoryCount(app, store, name);
    const details = node("div", "ml-profile__details");
    append(details,
      node("h2", "ml-profile__name", name),
      node("span", "ml-profile__count", `${count} ${count === 1 ? "memory" : "memories"}`));
    if (profile.birthday) {
      const birthday = node("p", "ml-profile__birthday");
      const cake = node("span", "ml-profile__cake");
      setIcon(cake, "cake");
      append(birthday, cake, document.createTextNode(formatBirthday(profile.birthday)));
      details.appendChild(birthday);
    }
    details.appendChild(profile.note
      ? node("p", "ml-profile__note", profile.note)
      : node("p", "ml-profile__note is-empty", "no note yet. Use the pencil to add one."));
    append(card, tools, photoBox(), details);
  };

  const showEdit = (): void => {
    const profile = store.people.get(name);
    card.replaceChildren();
    const form = node("form", "ml-profile__form");
    form.appendChild(node("h2", "ml-profile__name", name));

    // The photo: choose a file, then crop it to a square right here. An
    // existing photo can be re-cropped from its kept original.
    let chosen: File | undefined;
    let cropping = false;
    const cropper = new SquareCropper(200);
    const photoArea = node("div", "ml-profile__photo-area");
    const input = node("input");
    input.type = "file";
    input.accept = "image/*";
    input.hidden = true;
    const startCrop = async (source: Blob): Promise<void> => {
      try {
        await cropper.setImage(source);
      } catch {
        new Notice("That file doesn't look like an image.");
        return;
      }
      cropping = true;
      showPhoto();
    };
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      input.value = "";
      if (!file) return;
      chosen = file;
      void startCrop(file);
    });
    const showPhoto = (): void => {
      photoArea.replaceChildren();
      const links = node("div", "ml-profile__photo-links");
      const choose = node("span", "ml-multiselect__link", cropping || store.people.photoFile(name) ? "choose another photo" : "choose a photo");
      choose.addEventListener("click", () => input.click());
      links.appendChild(choose);
      if (cropping) {
        photoArea.appendChild(cropper.el);
      } else {
        const box = photoBox();
        box.classList.add("ml-profile__photo--edit");
        box.addEventListener("click", () => input.click());
        photoArea.appendChild(box);
        const source = store.people.sourceFile(name);
        if (source) {
          const recrop = node("span", "ml-multiselect__link", "adjust crop");
          recrop.addEventListener("click", async () => {
            const bytes = await app.vault.readBinary(source);
            void startCrop(new Blob([bytes]));
          });
          links.appendChild(recrop);
        }
      }
      photoArea.append(links, input);
    };
    showPhoto();

    const birthday = field("birthday", { type: "date", value: profile.birthday });
    const note = field("note", { type: "textarea", rows: 4, placeholder: "who are they to you?", value: profile.note });
    const actions = node("div", "ml-profile__actions");
    const save = button("save", "primary");
    save.type = "submit";
    append(actions, button("cancel", "quiet", () => { cropper.destroy(); showView(); }), save);
    append(form, photoArea, birthday.root, note.root, actions);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      save.disabled = true;
      save.textContent = "saving…";
      try {
        const photo = cropping ? { square: await cropper.render(), original: chosen } : undefined;
        await store.people.save(name, { birthday: birthday.input.value, note: note.input.value }, photo);
        cropper.destroy();
        showView();
      } catch (error) {
        console.error("in case i forget: couldn't save profile", error);
        new Notice(`Couldn't save profile: ${error instanceof Error ? error.message : String(error)}`);
        save.disabled = false;
        save.textContent = "save";
      }
    });
    card.appendChild(form);
  };

  showView();
  host.appendChild(overlay);
}
