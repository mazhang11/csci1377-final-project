import { Plugin } from "obsidian";
import { MemoryModal } from "./modal";
import { MemoryStore } from "./store";
import { MemoryLaneView, MEMORY_LANE_VIEW } from "./view";

export default class IcifPlugin extends Plugin {
  store!: MemoryStore;

  async onload(): Promise<void> {
    this.store = new MemoryStore(this.app);
    this.registerView(MEMORY_LANE_VIEW, (leaf) => new MemoryLaneView(leaf, this.store));

    // Both controls lead to the same new, styled workspace.
    this.addRibbonIcon("book-open", "Open memory lane", () => { void this.openMemoryLane(); });
    this.addCommand({
      id: "open-memory-lane",
      name: "Open memory lane",
      callback: () => { void this.openMemoryLane(); },
    });
    this.addCommand({
      id: "new-memory",
      name: "New memory",
      callback: () => { void this.openNewMemory(); },
    });
    // Keep the earlier form available for teammates relying on it.
    this.addCommand({
      id: "new-memory-classic",
      name: "New memory (classic form)",
      callback: () => this.openClassicForm(),
    });

    this.app.workspace.onLayoutReady(() => this.store.registerPropertyTypes());
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(MEMORY_LANE_VIEW);
  }

  private async openMemoryLane(): Promise<MemoryLaneView> {
    const existing = this.app.workspace.getLeavesOfType(MEMORY_LANE_VIEW)[0];
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: MEMORY_LANE_VIEW, active: true });
    await this.app.workspace.revealLeaf(leaf);
    // Deferred leaves can load after revealLeaf: the view is now available.
    return leaf.view as MemoryLaneView;
  }

  private async openNewMemory(): Promise<void> {
    const view = await this.openMemoryLane();
    view.openComposer();
  }

  private openClassicForm(): void {
    new MemoryModal(this.app, this.store, (path) => {
      this.app.workspace.openLinkText(path, "", false);
    }).open();
  }
}
