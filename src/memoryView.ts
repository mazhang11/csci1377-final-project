import { ItemView, MarkdownRenderer, Notice, TAbstractFile, TFile, ViewStateResult, WorkspaceLeaf, setIcon } from "obsidian";
import { Memory, MemoryStore } from "./store";
import { append, button, iconButton, node } from "./ui/components";
import { buildMemoryForm } from "./ui/memoryForm";
import { SnippetPlayer, muteButton } from "./music/player";
import { SNIPPET_SECONDS, formatTime } from "./music/songs";
import { confirmDanger } from "./scrapbook/actions";

/** One memory: its details at the top, a photo gallery below, and an edit mode. */
export const MEMORY_VIEW = "icif-memory";

export class MemoryView extends ItemView {
  private path = "";
  private memory?: Memory;
  private editing = false;
  private root?: HTMLDivElement;
  private renderTimer = 0;
  /** The song's 30-second snippet, kept across re-renders while the song and start are the same. */
  private player?: SnippetPlayer;
  private playerKey = "";
  /** This is the last memory/main-area tab the user went to: only it plays. */
  private foreground = false;

  constructor(
    leaf: WorkspaceLeaf,
    private store: MemoryStore,
    private goBack: (leaf: WorkspaceLeaf) => void,
  ) { super(leaf); }

  getViewType(): string { return MEMORY_VIEW; }
  getDisplayText(): string { return this.memory?.title ?? "memory"; }
  getIcon(): string { return "image"; }

  getState(): Record<string, unknown> {
    return { ...super.getState(), path: this.path };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const path = (state as { path?: unknown } | null)?.path;
    if (typeof path === "string") this.path = path;
    this.editing = false;
    await super.setState(state, result);
    await this.render();
  }

  async onOpen(): Promise<void> {
    const content = this.containerEl.children[1] as HTMLElement;
    content.replaceChildren();
    this.root = node("div", "ml-root ml-memory-page");
    content.appendChild(this.root);

    // Re-render when this memory's note changes elsewhere (e.g. the Properties
    // panel), but never while the user is mid-edit here.
    this.registerEvent(this.app.metadataCache.on("changed", (file) => {
      if (file.path === this.path && !this.editing) this.scheduleRender();
    }));
    this.registerEvent(this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
      if (oldPath === this.path) { this.path = file.path; this.scheduleRender(); }
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (file.path === this.path) this.scheduleRender();
    }));
    // Play only while this tab is the one in front; restored tabs stay quiet.
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (leaf && leaf.getRoot() === this.app.workspace.rootSplit) {
        this.foreground = leaf === this.leaf;
        this.updatePlayback();
      }
    }));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.updatePlayback()));
    this.foreground = this.app.workspace.getMostRecentLeaf() === this.leaf;
    // A failed download changes nothing in the note: re-render to drop "downloading...".
    const downloadEnded = (path: string): void => { if (path === this.path && !this.editing) this.scheduleRender(); };
    this.store.songs.onDownloadEnd.add(downloadEnded);
    this.register(() => this.store.songs.onDownloadEnd.delete(downloadEnded));
    await this.render();
  }

  async onClose(): Promise<void> {
    this.stopSong();
    window.clearTimeout(this.renderTimer);
    this.root?.remove();
    this.root = undefined;
  }

  private scheduleRender(): void {
    window.clearTimeout(this.renderTimer);
    this.renderTimer = window.setTimeout(() => void this.render(), 200);
  }

  private async render(): Promise<void> {
    if (!this.root) return;
    const file = this.app.vault.getAbstractFileByPath(this.path);
    if (!(file instanceof TFile)) {
      this.memory = undefined;
      this.root.replaceChildren(node("p", "ml-status", "this memory no longer exists."));
      this.refreshTabTitle();
      return;
    }
    this.memory = await this.store.read(file);
    this.refreshTabTitle();
    if (!this.root) return;
    const screen = this.editing ? this.makeEditScreen(this.memory) : await this.makeDetailScreen(this.memory);
    if (!this.root) return;
    this.root.replaceChildren(screen);
    if (this.editing || !this.memory.song?.file) this.stopSong();
    this.updatePlayback();
  }

  private updatePlayback(): void {
    if (!this.player) return;
    if (this.foreground && !this.editing && this.containerEl.isShown()) this.player.play();
    else this.player.pause();
  }

  private stopSong(): void {
    this.player?.destroy();
    this.player = undefined;
    this.playerKey = "";
  }

  /** The song bar: what's playing, mute, and choosing the 30 seconds. */
  private makeSongBar(memory: Memory): HTMLElement | undefined {
    const song = memory.song;
    if (!song) return undefined;
    const bar = node("section", "ml-song-bar");
    const label = node("span", "ml-song-bar__title", `♪ ${song.title}`);

    if (!song.file) {
      const downloading = this.store.songs.isDownloading(memory.file);
      append(bar, label, node("span", "ml-song-bar__status", downloading ? "downloading..." : "not downloaded"));
      if (!downloading) {
        bar.appendChild(button("try again", "quiet", () => {
          this.store.retrySongDownload(memory);
          void this.render();
        }));
      }
      return bar;
    }

    const key = `${song.file.path}@${song.start}`;
    if (!this.player || this.playerKey !== key) {
      this.stopSong();
      this.player = new SnippetPlayer(this.app, this.store.songs, song.file, song.start);
      this.playerKey = key;
    }
    const player = this.player;
    const mute = muteButton(this.store.songs, (muted) => { player.audio.muted = muted; });

    // Choosing the 30 seconds: a slider over the whole song; previews as it moves.
    const picker = node("div", "ml-song-picker");
    picker.hidden = true;
    const range = node("input", "ml-song-picker__range");
    range.type = "range";
    range.min = "0";
    range.step = "1";
    range.value = String(song.start);
    const when = node("span", "ml-song-picker__when");
    const showWhen = (): void => {
      const start = Number(range.value);
      when.textContent = `${formatTime(start)} – ${formatTime(start + SNIPPET_SECONDS)}`;
    };
    const setMax = (): void => {
      if (Number.isFinite(player.audio.duration)) {
        range.max = String(Math.max(0, Math.floor(player.audio.duration - SNIPPET_SECONDS)));
      }
    };
    setMax();
    player.audio.addEventListener("loadedmetadata", setMax);
    showWhen();
    range.addEventListener("input", showWhen);
    range.addEventListener("change", () => { player.setStart(Number(range.value)); this.updatePlayback(); });
    const save = button("keep this part", "primary", () => {
      save.disabled = true;
      // The page re-renders once the note changes; the player is rebuilt at the new start.
      void this.store.setSongStart(memory.file, Number(range.value));
    });
    const cancel = button("cancel", "quiet", () => {
      range.value = String(song.start);
      showWhen();
      player.setStart(song.start);
      picker.hidden = true;
      choose.hidden = false;
    });
    append(picker, range, when, cancel, save);

    const choose = iconButton("icif-snippet", "Choose the 30 seconds that play", () => {
      picker.hidden = false;
      choose.hidden = true;
      range.focus();
    });
    append(bar, label, choose, mute, picker);
    return bar;
  }

  /** The tab title comes from getDisplayText(); there's no public API to refresh it. */
  private refreshTabTitle(): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (this.leaf as any).updateHeader?.();
  }

  private async makeDetailScreen(memory: Memory): Promise<HTMLElement> {
    const page = node("div", "ml-memory-detail");

    // Toolbar: back on the left, edit on the right.
    const toolbar = node("div", "ml-memory-detail__toolbar");
    const back = iconButton("arrow-left", "Back to find a memory", () => this.goBack(this.leaf));
    const edit = button("", "outline", () => { this.editing = true; void this.render(); });
    edit.classList.add("ml-edit-button");
    const icon = node("span", "ml-edit-button__icon");
    setIcon(icon, "pencil");
    append(edit, icon, node("span", "", "edit memory"));
    append(toolbar, back, edit);
    page.appendChild(toolbar);

    const header = node("header", "ml-memory-detail__header");
    append(header,
      node("span", "ml-memory-date", memory.date || "undated"),
      node("h1", "ml-display", memory.title));
    page.appendChild(header);
    const songBar = this.makeSongBar(memory);
    if (songBar) page.appendChild(songBar);

    const details = node("dl", "ml-memory-details");
    const row = (label: string, values: string[], chipClass: string, format = (v: string) => v): void => {
      if (!values.length) return;
      const chips = node("dd", "ml-memory-chips");
      for (const value of values) chips.appendChild(node("span", `ml-chip ${chipClass}`, format(value)));
      append(details, node("dt", "ml-field__label", label), chips);
    };
    row("people", memory.people, "ml-chip--person");
    row("places", memory.places, "ml-chip--place");
    row("feelings", memory.feelings, "ml-chip--feeling");
    row("tags", memory.tags, "ml-chip--tag", (v) => `#${v.replace(/^#/, "")}`);
    if (details.childElementCount) page.appendChild(details);

    if (memory.notes) {
      const notes = node("div", "ml-memory-detail__notes markdown-rendered");
      await MarkdownRenderer.render(this.app, memory.notes, notes, memory.file.path, this);
      page.appendChild(notes);
    }

    const gallery = node("div", "ml-gallery");
    for (const photo of memory.photos) {
      const tile = node("div", "ml-gallery__item");
      tile.tabIndex = 0;
      tile.setAttribute("role", "button");
      const img = node("img");
      img.src = this.app.vault.getResourcePath(photo);
      img.alt = "";
      img.loading = "lazy";
      tile.appendChild(img);
      tile.appendChild(node("span", "ml-sr-only", `open ${photo.name}`));
      const open = (): void => { void this.app.workspace.getLeaf("tab").openFile(photo); };
      tile.addEventListener("click", open);
      tile.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      gallery.appendChild(tile);
    }
    page.appendChild(memory.photos.length ? gallery : node("p", "ml-status", "no photos yet."));
    return page;
  }

  private makeEditScreen(memory: Memory): HTMLElement {
    const screen = node("section", "ml-create-screen");
    const shell = node("div", "ml-create-shell");
    const header = node("header", "ml-create-heading");
    header.appendChild(node("h1", "ml-display", "edit memory"));
    const { form, focus } = buildMemoryForm(this.app, this.store, {
      initial: memory,
      existingPhotos: memory.photos,
      submitLabel: "save changes",
      onCancel: () => { this.editing = false; void this.render(); },
      onDelete: () => void this.deleteMemory(memory),
      onSubmit: async (values) => {
        await this.store.update(memory.file, values);
        new Notice("Memory updated ♡");
        this.editing = false;
        // Wait for Obsidian to re-index the note before reading it back.
        this.scheduleRender();
      },
    });
    append(shell, header, form);
    screen.appendChild(shell);
    window.setTimeout(focus, 0);
    return screen;
  }

  private async deleteMemory(memory: Memory): Promise<void> {
    const yes = await confirmDanger(this.app, {
      heading: `delete “${memory.title}”?`,
      text: "The memory, its photos and its song go to the trash. Scrapbook pages that used its photos will show a gap where they were.",
      confirm: "delete memory",
    });
    if (!yes) return;
    this.stopSong();
    try {
      await this.store.remove(memory.file);
      new Notice(`Deleted “${memory.title}”.`);
      this.editing = false;
      this.goBack(this.leaf);
    } catch (error) {
      console.error("in case i forget: couldn't delete memory", error);
      new Notice("Couldn't delete the memory.");
    }
  }
}
