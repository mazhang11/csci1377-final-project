import { App, TFile, getIcon, setIcon } from "obsidian";
import { Memory, MemoryStore } from "../store";
import { append, iconButton, node } from "../ui/components";
import { TimelineMode } from "./timeline";
import { PeopleMode } from "./people";
import { PlacesMode } from "./places";

/**
 * Recall: browse memories by their metadata rather than searching.
 * A left rail switches between views; each view gets every memory.
 */

export interface RecallContext {
  app: App;
  store: MemoryStore;
  openMemory: (file: TFile) => void;
  showProfile: (name: string) => void;
}

/** One way of browsing. Built once, kept while the recall screen exists. */
export interface RecallMode {
  readonly el: HTMLElement;
  /** New or changed memories. */
  update(memories: Memory[]): void;
  /** Shown or hidden (pause animations, measure size). */
  setActive(active: boolean): void;
  destroy(): void;
}

type ModeKey = "timeline" | "people" | "places";

const MODES: Array<{ key: ModeKey; label: string; icons: string[]; make: (ctx: RecallContext) => RecallMode }> = [
  { key: "timeline", label: "Timeline", icons: ["git-commit-vertical", "milestone", "calendar-clock"], make: (ctx) => new TimelineMode(ctx) },
  { key: "people", label: "People", icons: ["users", "user"], make: (ctx) => new PeopleMode(ctx) },
  { key: "places", label: "Places", icons: ["map-pin", "map"], make: (ctx) => new PlacesMode(ctx) },
];

function icon(el: HTMLElement, names: string[]): void {
  setIcon(el, names.find((n) => getIcon(n)) ?? names[names.length - 1]);
}

export class RecallScreen {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private rail: HTMLElement;
  private modes = new Map<ModeKey, RecallMode>();
  private current: ModeKey = "timeline";
  private memories: Memory[] = [];
  private active = false;
  private loadVersion = 0;

  constructor(private ctx: RecallContext, onBack: () => void) {
    this.el = node("section", "ml-recall");
    const header = node("header", "ml-recall__header");
    const back = iconButton("arrow-left", "Back to search", onBack);
    append(header, back, node("h1", "ml-display", "let's remember"), node("span"));

    this.rail = node("nav", "ml-recall__rail");
    for (const mode of MODES) {
      const item = node("div", "ml-recall__rail-item");
      item.dataset.mode = mode.key;
      item.tabIndex = 0;
      item.setAttribute("role", "button");
      const glyph = node("span", "ml-recall__rail-icon");
      icon(glyph, mode.icons);
      append(item, glyph, node("span", "ml-recall__rail-label", mode.label.toLowerCase()));
      item.addEventListener("click", () => this.select(mode.key));
      item.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.select(mode.key); } });
      this.rail.appendChild(item);
    }

    this.body = node("div", "ml-recall__body");
    const main = node("div", "ml-recall__main");
    append(main, this.rail, this.body);
    append(this.el, header, main);
  }

  /** Shown/hidden by the lane. Loads memories the first time it's shown. */
  setActive(active: boolean): void {
    this.active = active;
    if (active) {
      this.select(this.current);
      void this.refresh();
    } else {
      for (const mode of this.modes.values()) mode.setActive(false);
    }
  }

  /** Re-read every memory and pass them to the views. */
  async refresh(): Promise<void> {
    const version = ++this.loadVersion;
    const files = this.ctx.store.memoryFiles();
    const memories = await Promise.all(files.map((file) => this.ctx.store.read(file)));
    await this.ctx.store.places.ready();
    if (version !== this.loadVersion) return;
    this.memories = memories;
    for (const mode of this.modes.values()) mode.update(memories);
  }

  private select(key: ModeKey): void {
    this.current = key;
    for (const item of Array.from(this.rail.children) as HTMLElement[]) {
      item.classList.toggle("is-active", item.dataset.mode === key);
    }
    let mode = this.modes.get(key);
    if (!mode) {
      mode = MODES.find((m) => m.key === key)!.make(this.ctx);
      this.modes.set(key, mode);
      this.body.appendChild(mode.el);
      mode.update(this.memories);
    }
    for (const [k, m] of this.modes) {
      m.el.hidden = k !== key;
      m.setActive(this.active && k === key);
    }
  }

  destroy(): void {
    ++this.loadVersion;
    for (const mode of this.modes.values()) mode.destroy();
    this.modes.clear();
    this.el.remove();
  }
}
