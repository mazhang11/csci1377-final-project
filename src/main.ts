import { Plugin } from "obsidian";
import { MemoryModal } from "./modal";
import { MemoryStore } from "./store";

export default class IcifPlugin extends Plugin {
  store!: MemoryStore;

  async onload(): Promise<void> {
    this.store = new MemoryStore(this.app);

    this.addRibbonIcon("brain", "New memory", () => this.openNewMemory());
    this.addCommand({
      id: "new-memory",
      name: "New memory",
      callback: () => this.openNewMemory(),
    });

    this.app.workspace.onLayoutReady(() => this.store.registerPropertyTypes());
  }

  private openNewMemory(): void {
    new MemoryModal(this.app, this.store, (path) => {
      this.app.workspace.openLinkText(path, "", false);
    }).open();
  }
}
