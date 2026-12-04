import { AbstractInputSuggest, App, Modal, Notice, Setting } from "obsidian";
import { MemoryStore, PROP } from "./store";

/** Today's local date as YYYY-MM-DD. */
function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

interface Suggestion {
  value: string;
  isNew: boolean;
}

/** Dropdown under a text input: matching existing values, plus an "Add" option for new ones. */
class ValueSuggest extends AbstractInputSuggest<Suggestion> {
  constructor(
    app: App,
    private field: HTMLInputElement,
    private options: () => string[],
    private onPick: (value: string) => void
  ) {
    super(app, field);
  }

  getSuggestions(raw: string): Suggestion[] {
    const query = raw.trim();
    const lower = query.toLowerCase();
    const matches: Suggestion[] = this.options()
      .filter((o) => o.toLowerCase().includes(lower))
      .map((value) => ({ value, isNew: false }));
    if (query && !matches.some((m) => m.value.toLowerCase() === lower)) {
      matches.push({ value: query, isNew: true });
    }
    return matches;
  }

  renderSuggestion(s: Suggestion, el: HTMLElement): void {
    el.setText(s.isNew ? `+ Add "${s.value}"` : s.value);
  }

  selectSuggestion(s: Suggestion): void {
    this.onPick(s.value);
    this.field.value = "";
    this.close();
  }
}

/** A multi-value field: a text input with a dropdown, and the chosen values shown as removable chips. */
class ListField {
  values: string[] = [];
  private chipsEl: HTMLElement;

  constructor(app: App, container: HTMLElement, name: string, known: string[]) {
    const setting = new Setting(container).setName(name);
    this.chipsEl = setting.descEl.createDiv({ cls: "icif-chips" });
    setting.addText((text) => {
      text.setPlaceholder("Type to search or add…");
      new ValueSuggest(
        app,
        text.inputEl,
        () => known.filter((k) => !this.values.includes(k)),
        (v) => this.add(v)
      );
    });
  }

  private add(value: string): void {
    const v = value.trim();
    if (!v || this.values.includes(v)) return;
    this.values.push(v);
    this.render();
  }

  private render(): void {
    this.chipsEl.empty();
    for (const v of this.values) {
      const chip = this.chipsEl.createSpan({ cls: "icif-chip", text: v });
      const remove = chip.createSpan({ cls: "icif-chip-remove", text: "×" });
      remove.onclick = () => {
        this.values = this.values.filter((x) => x !== v);
        this.render();
      };
    }
  }
}

export class MemoryModal extends Modal {
  constructor(app: App, private store: MemoryStore, private onCreated: (path: string) => void) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.titleEl.setText("New memory");

    let title = "";
    let date = today();
    let notes = "";
    let photos: File[] = [];

    new Setting(contentEl).setName("Title").addText((t) => t.onChange((v) => (title = v)));

    new Setting(contentEl).setName("Date").addText((t) => {
      t.inputEl.type = "date";
      t.setValue(date);
      t.onChange((v) => (date = v));
    });

    const people = new ListField(this.app, contentEl, "People", this.store.knownValues(PROP.people));
    const places = new ListField(this.app, contentEl, "Places", this.store.knownValues(PROP.places));
    const tags = new ListField(this.app, contentEl, "Tags", this.store.knownValues(PROP.tags));
    const feelings = new ListField(this.app, contentEl, "Feelings", this.store.knownValues(PROP.feelings));

    new Setting(contentEl).setName("Photos").then((s) => {
      const input = s.controlEl.createEl("input", {
        type: "file",
        attr: { multiple: "", accept: "image/*" },
      });
      input.onchange = () => {
        photos = Array.from(input.files ?? []);
        s.setDesc(photos.length ? `${photos.length} selected` : "");
      };
    });

    new Setting(contentEl)
      .setName("Notes")
      .setClass("icif-notes")
      .addTextArea((t) => {
        t.inputEl.rows = 6;
        t.onChange((v) => (notes = v));
      });

    new Setting(contentEl).addButton((b) =>
      b
        .setButtonText("Save")
        .setCta()
        .onClick(async () => {
          if (!title.trim()) return new Notice("Title is required.");
          if (!date) return new Notice("Date is required.");
          b.setDisabled(true);
          try {
            const file = await this.store.create({
              title,
              date,
              people: people.values,
              places: places.values,
              tags: tags.values,
              feelings: feelings.values,
              photos,
              notes,
            });
            this.close();
            this.onCreated(file.path);
          } catch (err) {
            console.error(err);
            new Notice(`Could not save memory: ${err instanceof Error ? err.message : err}`);
            b.setDisabled(false);
          }
        })
    );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
