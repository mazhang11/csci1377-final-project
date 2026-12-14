import { App, Notice, Plugin, PluginSettingTab, Setting, TFile, WorkspaceLeaf } from "obsidian";
import { DEFAULT_MUSIC_SETTINGS, MusicSettings } from "./music/songs";
import { registerSnippetIcon } from "./music/player";
import { MemoryModal } from "./modal";
import { MemoryStore } from "./store";
import { MemoryView, MEMORY_VIEW } from "./memoryView";
import { MemoryLaneView, MEMORY_LANE_VIEW } from "./view";
import { ScrapbookView, SCRAPBOOK_VIEW } from "./scrapbook/editor";
import { ScrapbookStore } from "./scrapbook/store";
import { PLACES_PATH } from "./places";
import { PEOPLE_PATH } from "./people";
import { registerFonts } from "./fonts";
import { STICKERS_PATH } from "./stickers/store";

export default class InCaseIForgetPlugin extends Plugin {
  store!: MemoryStore;
  scrapbooks!: ScrapbookStore;
  settings: MusicSettings = { ...DEFAULT_MUSIC_SETTINGS };

  async onload(): Promise<void> {
    // Bundled fonts for scrapbook text and book covers.
    this.register(registerFonts());
    registerSnippetIcon();
    this.store = new MemoryStore(this.app);
    this.settings = { ...DEFAULT_MUSIC_SETTINGS, ...((await this.loadData()) as Partial<MusicSettings> | null) };
    this.store.songs.settings = this.settings;
    this.store.songs.onSettingsChange = () => { void this.saveData(this.settings); };
    this.addSettingTab(new MusicSettingTab(this.app, this));
    this.scrapbooks = new ScrapbookStore(this.app);
    this.registerView(MEMORY_LANE_VIEW, (leaf) => new MemoryLaneView(
      leaf, this.store,
      (file) => { void this.openMemory(file); },
      this.scrapbooks,
      (file) => { void this.openScrapbook(file); },
      (file, paths) => { void this.addToScrapbook(file, paths); },
    ));
    this.registerView(SCRAPBOOK_VIEW, (leaf) => new ScrapbookView(
      leaf, this.store, this.scrapbooks, (scrapbookLeaf) => { void this.backToSearch(scrapbookLeaf); },
      (scrapbookLeaf, file, next) => { void this.afterBook(scrapbookLeaf, file, next); },
      (file, title, existing) => { void this.pickForScrapbook(file, title, existing); },
    ));
    this.registerView(MEMORY_VIEW, (leaf) => new MemoryView(leaf, this.store, (memoryLeaf) => { void this.backToSearch(memoryLeaf); }));

    this.addRibbonIcon("book-heart", "in case i forget", () => { void this.openMemoryLane(); });
    this.addCommand({
      id: "open-memory-lane",
      name: "Open in case i forget",
      callback: () => { void this.openMemoryLane(); },
    });
    this.addCommand({
      id: "new-memory",
      name: "New memory",
      callback: () => { void this.openNewMemory(); },
    });
    // Older creation UI remains available to teammates as a fallback.
    this.addCommand({
      id: "new-memory-classic",
      name: "New memory (classic form)",
      callback: () => this.openClassicForm(),
    });
    this.app.workspace.onLayoutReady(() => this.store.registerPropertyTypes());
    // Re-read icif/places.json / people.json if they change outside the plugin (sync, hand edits).
    for (const event of ["modify", "create", "delete"] as const) {
      this.registerEvent(this.app.vault.on(event as "modify", (file) => {
        if (file.path === PLACES_PATH) this.store.places.invalidate();
        if (file.path === PEOPLE_PATH) this.store.people.invalidate();
        if (file.path === STICKERS_PATH) this.scrapbooks.stickers.invalidate();
      }));
    }
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(MEMORY_LANE_VIEW);
    this.app.workspace.detachLeavesOfType(MEMORY_VIEW);
    this.app.workspace.detachLeavesOfType(SCRAPBOOK_VIEW);
  }

  private async openMemoryLane(): Promise<MemoryLaneView> {
    const existing = this.app.workspace.getLeavesOfType(MEMORY_LANE_VIEW)[0];
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: MEMORY_LANE_VIEW, active: true });
    await this.app.workspace.revealLeaf(leaf);
    return leaf.view as MemoryLaneView;
  }

  /** Open a memory's page in a new tab, or switch to it if it's already open. */
  private async openMemory(file: TFile): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(MEMORY_VIEW)
      .find((leaf) => (leaf.view.getState() as { path?: string }).path === file.path);
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: MEMORY_VIEW, active: true, state: { path: file.path } });
    await this.app.workspace.revealLeaf(leaf);
  }

  /** Open a scrapbook's editor in a new tab, or switch to it if it's already open. */
  private async openScrapbook(file: TFile): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(SCRAPBOOK_VIEW)
      .find((leaf) => (leaf.view.getState() as { path?: string }).path === file.path);
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: SCRAPBOOK_VIEW, active: true, state: { path: file.path } });
    await this.app.workspace.revealLeaf(leaf);
  }

  /** From a scrapbook's editor: choose more memories on the search page. */
  private async pickForScrapbook(file: TFile, title: string, existing: string[]): Promise<void> {
    const lane = await this.openMemoryLane();
    lane.startAddingTo(file, title, existing);
  }

  /** Memories picked on the search page for an existing scrapbook: back to its editor. */
  private async addToScrapbook(file: TFile, paths: string[]): Promise<void> {
    const open = this.app.workspace.getLeavesOfType(SCRAPBOOK_VIEW)
      .find((leaf) => (leaf.view.getState() as { path?: string }).path === file.path);
    if (open?.view instanceof ScrapbookView) {
      await open.view.addMemoryPaths(paths);
    } else {
      // Its editor was closed meanwhile: add them to the file, then open it.
      const data = await this.scrapbooks.read(file);
      data.memories.push(...paths.filter((p) => !data.memories.includes(p)));
      await this.scrapbooks.save(file, data);
    }
    await this.openScrapbook(file);
    new Notice(`Added ${paths.length} ${paths.length === 1 ? "memory" : "memories"}.`);
  }

  /** Close a memory's (or scrapbook's) tab and return to the search page. */
  private async backToSearch(memoryLeaf: WorkspaceLeaf): Promise<void> {
    const lane = await this.openMemoryLane();
    lane.returnToSearch();
    memoryLeaf.detach();
  }

  /** From the editor: show the bound book, or the shelf (optionally placing it). */
  private async afterBook(editorLeaf: WorkspaceLeaf, file: TFile, next: "view" | "pile" | "shelf"): Promise<void> {
    const lane = await this.openMemoryLane();
    if (next === "view") lane.showBook(file);
    else lane.showBookshelf(next === "shelf" ? file : undefined);
    if (next === "pile") new Notice("Added to the unsorted pile.");
    editorLeaf.detach();
  }

  private async openNewMemory(): Promise<void> {
    const view = await this.openMemoryLane();
    view.showCreate();
  }

  private openClassicForm(): void {
    new MemoryModal(this.app, this.store, (path) => {
      void this.app.workspace.openLinkText(path, "", false);
    }).open();
  }
}

/** Where yt-dlp and ffmpeg are, for memories' songs. */
class MusicSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: InCaseIForgetPlugin) { super(app, plugin); }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl).setName("Songs").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "Songs are found and downloaded from YouTube with yt-dlp and ffmpeg, which you install yourself "
        + "(on a Mac: brew install yt-dlp ffmpeg). Leave the paths empty to look in the usual places.",
    });
    const songs = this.plugin.store.songs;
    const tool = (name: "yt-dlp" | "ffmpeg", key: "ytdlpPath" | "ffmpegPath"): void => {
      const setting = new Setting(containerEl).setName(`${name} path`);
      const describe = (): void => {
        const found = songs.locate(name);
        setting.setDesc(found ? `Using ${found}` : `${name} wasn't found.`);
      };
      setting.addText((text) => text
        .setPlaceholder(`/opt/homebrew/bin/${name}`)
        .setValue(this.plugin.settings[key])
        .onChange(async (value) => {
          this.plugin.settings[key] = value.trim();
          await this.plugin.saveData(this.plugin.settings);
          describe();
        }));
      describe();
    };
    tool("yt-dlp", "ytdlpPath");
    tool("ffmpeg", "ffmpegPath");
  }
}
