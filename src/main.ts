import { Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { MemoryModal } from "./modal";
import { MemoryStore } from "./store";
import { MemoryView, MEMORY_VIEW } from "./memoryView";
import { MemoryLaneView, MEMORY_LANE_VIEW } from "./view";

export default class InCaseIForgetPlugin extends Plugin {
  store!: MemoryStore;

  async onload(): Promise<void> {
    this.store = new MemoryStore(this.app);
    this.registerView(MEMORY_LANE_VIEW, (leaf) => new MemoryLaneView(leaf, this.store, (file) => { void this.openMemory(file); }));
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
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(MEMORY_LANE_VIEW);
    this.app.workspace.detachLeavesOfType(MEMORY_VIEW);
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

  /** Close a memory's tab and return to the search page. */
  private async backToSearch(memoryLeaf: WorkspaceLeaf): Promise<void> {
    const lane = await this.openMemoryLane();
    lane.returnToSearch();
    memoryLeaf.detach();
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
