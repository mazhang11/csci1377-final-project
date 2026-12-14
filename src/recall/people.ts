import { Memory } from "../store";
import { thumbnailUrl } from "../scrapbook/thumbs";
import { append, node } from "../ui/components";
import { RecallContext, RecallMode } from "./recall";

/**
 * A graph like Obsidian's: people are circles sized by how many memories
 * they're in, memories are photo circles linked to everyone who was there.
 * Nodes push apart and settle; drag nodes, drag the background to pan,
 * scroll to zoom. Hover (or click a person) to highlight their connections.
 */

interface GraphNode {
  id: string;
  kind: "person" | "memory";
  label: string;
  r: number;
  x: number; y: number; vx: number; vy: number;
  color: string;
  /** Held by the pointer. */
  held?: boolean;
  /** Which connected group (subgraph) the node belongs to. */
  group?: number;
  memory?: Memory;
  count?: number;
  image?: HTMLImageElement;
}
interface GraphEdge { a: GraphNode; b: GraphNode }

const MEMORY_R = 17;
const PALETTE = ["#5599d1", "#6fae9c", "#d9976f", "#a58ad0", "#d7849a", "#7c9fc0", "#c4a85a", "#8db26a"];
const ALPHA_MIN = 0.002;
/** Separate groups push each other 25% less than nodes within a group. */
const BETWEEN_GROUPS = 0.75;

const keyOf = (name: string): string => name.trim().toLocaleLowerCase();

function colorFor(name: string): string {
  let hash = 0;
  for (const ch of keyOf(name)) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return PALETTE[Math.abs(hash) % PALETTE.length];
}

export class PeopleMode implements RecallMode {
  readonly el: HTMLElement;
  private picker: PeoplePicker;
  private stage: HTMLElement;
  private canvas: HTMLCanvasElement;
  private tooltip: HTMLElement;
  private status: HTMLElement;
  private memories: Memory[] = [];

  private nodes: GraphNode[] = [];
  private edges: GraphEdge[] = [];
  private byId = new Map<string, GraphNode>();
  private neighbours = new Map<GraphNode, Set<GraphNode>>();
  private alpha = 0;
  private alphaTarget = 0;

  // Camera: screen = world * scale + (tx, ty), in CSS pixels.
  private scale = 1;
  private tx = 0;
  private ty = 0;
  private width = 0;
  private height = 0;
  private needsFit = true;

  private hover: GraphNode | null = null;
  private focus: GraphNode | null = null;
  private frame = 0;
  private active = false;
  private resize: ResizeObserver;

  constructor(private ctx: RecallContext) {
    this.el = node("div", "ml-people");
    const controls = node("div", "ml-recall__controls");
    this.picker = new PeoplePicker(() => this.build());
    append(controls, this.picker.el);

    this.stage = node("div", "ml-graph");
    this.canvas = node("canvas", "ml-graph__canvas");
    this.tooltip = node("div", "ml-graph__tooltip");
    this.tooltip.hidden = true;
    this.status = node("p", "ml-status ml-graph__status");
    this.status.hidden = true;
    const hint = node("p", "ml-graph__hint", "drag to move · scroll to zoom · click a person or memory to open it");
    append(this.stage, this.canvas, this.tooltip, this.status, hint);
    append(this.el, controls, this.stage);

    this.resize = new ResizeObserver(() => this.measure());
    this.resize.observe(this.stage);
    this.bindPointer();
    // A new profile photo: reload the bubbles' images.
    this.unsubscribe = ctx.store.people.onChange(() => {
      for (const n of this.nodes) if (n.kind === "person") { n.image = undefined; this.loadImage(n); }
      this.draw();
    });
  }

  private unsubscribe: () => void;

  update(memories: Memory[]): void {
    this.memories = memories;
    const counts = new Map<string, { label: string; count: number }>();
    for (const memory of memories) {
      for (const person of new Set(memory.people.map(keyOf))) {
        const label = memory.people.find((p) => keyOf(p) === person)!;
        const entry = counts.get(person) ?? { label, count: 0 };
        entry.count++;
        counts.set(person, entry);
      }
    }
    this.picker.setPeople([...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)));
    this.build();
  }

  setActive(active: boolean): void {
    this.active = active;
    if (active) { this.measure(); this.kick(); } else { cancelAnimationFrame(this.frame); this.frame = 0; }
  }

  destroy(): void {
    this.active = false;
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.unsubscribe();
    this.picker.destroy();
  }

  // ---- graph ----

  private build(): void {
    const shown = this.picker.isShown.bind(this.picker);
    const people = new Map<string, GraphNode>();
    const memories: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const counts = new Map<string, number>();
    for (const memory of this.memories) for (const p of new Set(memory.people.map(keyOf))) counts.set(p, (counts.get(p) ?? 0) + 1);

    const reuse = (id: string, make: () => GraphNode): GraphNode => {
      const old = this.byId.get(id);
      if (!old) return make();
      const fresh = make();
      return { ...fresh, x: old.x, y: old.y, vx: old.vx, vy: old.vy, image: old.image };
    };
    const spawn = (): Pick<GraphNode, "x" | "y" | "vx" | "vy"> => {
      const angle = Math.random() * Math.PI * 2;
      const dist = 40 + Math.random() * 220;
      return { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist, vx: 0, vy: 0 };
    };

    for (const memory of this.memories) {
      const names = [...new Set(memory.people.map(keyOf))].filter(shown);
      if (!names.length) continue;
      const linked: GraphNode[] = [];
      for (const key of names) {
        let person = people.get(key);
        if (!person) {
          const label = memory.people.find((p) => keyOf(p) === key)!;
          const count = counts.get(key) ?? 1;
          person = reuse(`p:${key}`, () => ({
            id: `p:${key}`, kind: "person", label, count, color: colorFor(label),
            // Area grows with the number of memories.
            r: 12 + 9 * Math.sqrt(count), ...spawn(),
          }));
          people.set(key, person);
        }
        linked.push(person);
      }
      const id = `m:${memory.file.path}`;
      const memoryNode = reuse(id, () => {
        // Start near the people it belongs to, so the layout settles fast.
        const base = spawn();
        const known = linked.filter((p) => this.byId.has(p.id));
        if (known.length) {
          base.x = known.reduce((s, p) => s + p.x, 0) / known.length + (Math.random() - 0.5) * 60;
          base.y = known.reduce((s, p) => s + p.y, 0) / known.length + (Math.random() - 0.5) * 60;
        }
        return { id, kind: "memory", label: memory.title, r: MEMORY_R, memory, color: "#c9dbe6", ...base };
      });
      memoryNode.memory = memory;
      memoryNode.label = memory.title;
      memories.push(memoryNode);
      for (const person of linked) edges.push({ a: person, b: memoryNode });
    }

    const firstLayout = this.nodes.length === 0;
    this.nodes = [...people.values(), ...memories];
    this.edges = edges;
    this.byId = new Map(this.nodes.map((n) => [n.id, n]));
    this.neighbours = new Map(this.nodes.map((n) => [n, new Set<GraphNode>()]));
    for (const { a, b } of edges) { this.neighbours.get(a)!.add(b); this.neighbours.get(b)!.add(a); }
    // Label connected groups.
    let group = 0;
    for (const n of this.nodes) n.group = undefined;
    for (const start of this.nodes) {
      if (start.group !== undefined) continue;
      const stack = [start];
      start.group = group;
      while (stack.length) {
        for (const next of this.neighbours.get(stack.pop()!) ?? []) {
          if (next.group === undefined) { next.group = group; stack.push(next); }
        }
      }
      group++;
    }
    if (this.focus) this.focus = this.byId.get(this.focus.id) ?? null;
    this.hover = null;
    this.tooltip.hidden = true;

    for (const n of this.nodes) this.loadImage(n);

    this.status.hidden = this.nodes.length > 0;
    this.status.textContent = this.memories.some((m) => m.people.length)
      ? "no one selected. Choose people above."
      : "add people to your memories to see them here.";

    this.alpha = firstLayout ? 1 : Math.max(this.alpha, 0.5);
    if (firstLayout && this.nodes.length) {
      // Settle most of the way before the first frame so it doesn't explode on screen.
      for (let i = 0; i < 160; i++) this.tick();
      this.needsFit = true;
    }
    this.measure();
    this.kick();
  }

  private loadImage(n: GraphNode): void {
    if (n.image) return;
    if (n.kind === "person") {
      // Profile photo (already a small square), once the profiles are loaded.
      void this.ctx.store.people.ready().then(() => {
        const file = this.ctx.store.people.photoFile(n.label);
        if (!file || n.image) return;
        const image = new Image();
        n.image = image;
        image.onload = () => this.draw();
        image.src = this.ctx.app.vault.getResourcePath(file);
      });
      return;
    }
    const photo = n.memory?.photos[0];
    if (!photo) return;
    const image = new Image();
    n.image = image;
    image.onload = () => this.draw();
    void thumbnailUrl(this.ctx.app, photo).then((url) => { image.src = url; });
  }

  private tick(): void {
    const nodes = this.nodes;
    const alpha = this.alpha;
    // Repulsion between every pair (fine for a few hundred nodes).
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 1; }
        const strength = (a.kind === "person" && b.kind === "person" ? 900 : 420) * alpha / d2
          * (a.group === b.group ? 1 : BETWEEN_GROUPS);
        a.vx -= dx * strength; a.vy -= dy * strength;
        b.vx += dx * strength; b.vy += dy * strength;
        // Never overlap.
        const min = a.r + b.r + 6;
        if (d2 < min * min) {
          const d = Math.sqrt(d2);
          const push = (min - d) / d * 0.35;
          a.x -= dx * push; a.y -= dy * push;
          b.x += dx * push; b.y += dy * push;
        }
      }
    }
    // Springs along links.
    for (const { a, b } of this.edges) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const target = a.r + b.r + 46;
      const f = (d - target) / d * 0.25 * alpha;
      a.vx += dx * f; a.vy += dy * f;
      b.vx -= dx * f; b.vy -= dy * f;
    }
    // Gentle pull to the centre keeps separate groups from drifting off.
    for (const n of nodes) {
      n.vx -= n.x * 0.012 * alpha;
      n.vy -= n.y * 0.012 * alpha;
      if (n.held) { n.vx = n.vy = 0; continue; }
      n.vx *= 0.6; n.vy *= 0.6;
      n.x += n.vx; n.y += n.vy;
    }
    this.alpha += (this.alphaTarget - this.alpha) * 0.025;
  }

  /** Start (or keep) animating. */
  private kick(): void {
    if (!this.active || this.frame) return;
    const loop = (): void => {
      this.frame = 0;
      if (!this.active) return;
      const moving = this.alpha > ALPHA_MIN || this.alphaTarget > 0;
      if (moving) this.tick();
      this.draw();
      if (moving) this.frame = requestAnimationFrame(loop);
    };
    this.frame = requestAnimationFrame(loop);
  }

  // ---- view ----

  private measure(): void {
    const rect = this.stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    if (rect.width !== this.width || rect.height !== this.height) {
      this.width = rect.width;
      this.height = rect.height;
      this.canvas.width = Math.round(rect.width * dpr);
      this.canvas.height = Math.round(rect.height * dpr);
    }
    if (this.needsFit && this.nodes.length) this.fit();
    this.draw();
  }

  private fit(): void {
    if (!this.width || !this.nodes.length) return;
    this.needsFit = false;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of this.nodes) {
      minX = Math.min(minX, n.x - n.r); maxX = Math.max(maxX, n.x + n.r);
      minY = Math.min(minY, n.y - n.r); maxY = Math.max(maxY, n.y + n.r + 18);
    }
    const pad = 50;
    this.scale = Math.min((this.width - pad * 2) / (maxX - minX), (this.height - pad * 2) / (maxY - minY), 1.5);
    this.tx = this.width / 2 - ((minX + maxX) / 2) * this.scale;
    this.ty = this.height / 2 - ((minY + maxY) / 2) * this.scale;
  }

  private toWorld(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: (clientX - rect.left - this.tx) / this.scale, y: (clientY - rect.top - this.ty) / this.scale };
  }

  private hit(clientX: number, clientY: number): GraphNode | null {
    const { x, y } = this.toWorld(clientX, clientY);
    // Memories are drawn on top, so test them first.
    for (let i = this.nodes.length - 1; i >= 0; i--) {
      const n = this.nodes[i];
      const dx = n.x - x;
      const dy = n.y - y;
      if (dx * dx + dy * dy <= (n.r + 2) * (n.r + 2)) return n;
    }
    return null;
  }

  private draw(): void {
    const g = this.canvas.getContext("2d");
    if (!g || !this.width) return;
    const dpr = window.devicePixelRatio || 1;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.setTransform(dpr * this.scale, 0, 0, dpr * this.scale, dpr * this.tx, dpr * this.ty);

    const lit = this.focus ?? this.hover;
    const near = lit ? this.neighbours.get(lit) : undefined;
    const isLit = (n: GraphNode): boolean => !lit || n === lit || !!near?.has(n);

    for (const { a, b } of this.edges) {
      const on = lit && (a === lit || b === lit);
      g.globalAlpha = !lit ? 0.45 : on ? 0.9 : 0.08;
      g.strokeStyle = a.color;
      g.lineWidth = on ? 2.4 : 1.4;
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    }

    for (const n of this.nodes) {
      g.globalAlpha = isLit(n) ? 1 : 0.18;
      if (n.kind === "person") {
        g.fillStyle = n.color;
        g.beginPath(); g.arc(n.x, n.y, n.r, 0, Math.PI * 2); g.fill();
        if (n.image?.complete && n.image.naturalWidth) {
          g.save();
          g.beginPath(); g.arc(n.x, n.y, n.r, 0, Math.PI * 2); g.clip();
          g.drawImage(n.image, n.x - n.r, n.y - n.r, n.r * 2, n.r * 2);
          g.restore();
        }
        g.beginPath(); g.arc(n.x, n.y, n.r, 0, Math.PI * 2);
        // Ring in the person's colour, so photo bubbles keep their identity.
        g.lineWidth = n === lit ? 4.5 : 3.5;
        g.strokeStyle = n.image?.naturalWidth ? n.color : "#fffdf6";
        g.stroke();
      } else {
        g.save();
        g.beginPath(); g.arc(n.x, n.y, n.r, 0, Math.PI * 2); g.closePath();
        g.fillStyle = "#e3edf2";
        g.fill();
        if (n.image?.complete && n.image.naturalWidth) {
          g.clip();
          const { naturalWidth: w, naturalHeight: h } = n.image;
          const side = Math.min(w, h);
          g.drawImage(n.image, (w - side) / 2, (h - side) / 2, side, side, n.x - n.r, n.y - n.r, n.r * 2, n.r * 2);
        }
        g.restore();
        g.beginPath(); g.arc(n.x, n.y, n.r, 0, Math.PI * 2);
        g.lineWidth = n === lit ? 3.5 : 2.5;
        g.strokeStyle = n === lit ? "#3474a5" : "#fffdf6";
        g.stroke();
      }
    }

    // Names at a constant on-screen size.
    const size = 12.5 / this.scale;
    g.font = `${size}px Georgia, serif`;
    g.textAlign = "center";
    g.textBaseline = "top";
    for (const n of this.nodes) {
      if (n.kind !== "person") continue;
      g.globalAlpha = isLit(n) ? 1 : 0.25;
      g.lineWidth = 3 / this.scale;
      g.strokeStyle = "#fff9ed";
      g.strokeText(n.label, n.x, n.y + n.r + 4 / this.scale);
      g.fillStyle = "#2f5f80";
      g.fillText(n.label, n.x, n.y + n.r + 4 / this.scale);
    }
    g.globalAlpha = 1;
    this.placeTooltip();
  }

  private placeTooltip(): void {
    const n = this.hover;
    if (!n) { this.tooltip.hidden = true; return; }
    this.tooltip.hidden = false;
    this.tooltip.style.left = `${n.x * this.scale + this.tx}px`;
    this.tooltip.style.top = `${(n.y - n.r) * this.scale + this.ty - 8}px`;
  }

  private setHover(n: GraphNode | null): void {
    if (n === this.hover) return;
    this.hover = n;
    this.canvas.style.cursor = n ? "pointer" : "grab";
    if (n) {
      this.tooltip.replaceChildren(
        node("strong", "", n.label),
        node("span", "", n.kind === "person"
          ? `${n.count} ${n.count === 1 ? "memory" : "memories"}`
          : n.memory?.date || "undated"),
      );
    }
    this.draw();
  }

  private bindPointer(): void {
    let drag: { node: GraphNode | null; x: number; y: number; moved: boolean; id: number } | null = null;
    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const hit = this.hit(e.clientX, e.clientY);
      drag = { node: hit, x: e.clientX, y: e.clientY, moved: false, id: e.pointerId };
      this.canvas.setPointerCapture(e.pointerId);
      if (hit) hit.held = true;
      else this.canvas.style.cursor = "grabbing";
    });
    this.canvas.addEventListener("pointermove", (e) => {
      if (!drag) { this.setHover(this.hit(e.clientX, e.clientY)); return; }
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      if (!drag.moved && drag.node) { this.alphaTarget = 0.25; this.kick(); }
      drag.moved = true;
      if (drag.node) {
        const at = this.toWorld(e.clientX, e.clientY);
        drag.node.x = at.x; drag.node.y = at.y;
      } else {
        this.tx += e.movementX; this.ty += e.movementY;
      }
      this.draw();
    });
    const end = (e: PointerEvent): void => {
      if (!drag || e.pointerId !== drag.id) return;
      const { node: n, moved } = drag;
      drag = null;
      if (n) n.held = false;
      this.alphaTarget = 0;
      this.canvas.style.cursor = this.hover ? "pointer" : "grab";
      if (!moved && e.type === "pointerup") {
        if (n?.kind === "memory" && n.memory) this.ctx.openMemory(n.memory.file);
        else if (n?.kind === "person") { this.focus = n; this.ctx.showProfile(n.label); }
        else this.focus = null;
        this.draw();
      }
    };
    this.canvas.addEventListener("pointerup", end);
    this.canvas.addEventListener("pointercancel", end);
    this.canvas.addEventListener("pointerleave", () => { if (!drag) this.setHover(null); });
    this.canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const next = Math.min(4, Math.max(0.15, this.scale * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))));
      this.tx = px - (px - this.tx) * (next / this.scale);
      this.ty = py - (py - this.ty) * (next / this.scale);
      this.scale = next;
      this.draw();
    }, { passive: false });
  }
}

/**
 * Notion-style multi-select: the chosen people as chips in a box; clicking
 * it opens a searchable checklist. Everyone is shown by default, and people
 * added later are included automatically until the selection is narrowed.
 */
class PeoplePicker {
  readonly el: HTMLElement;
  private box: HTMLElement;
  private menu: HTMLElement;
  private search: HTMLInputElement;
  private list: HTMLElement;
  private people: Array<{ label: string; count: number }> = [];
  /** null = everyone. */
  private selected: Set<string> | null = null;
  private onOutside = (e: PointerEvent): void => {
    if (!this.el.contains(e.target as Node)) this.close();
  };

  constructor(private onChange: () => void) {
    this.el = node("div", "ml-multiselect");
    this.box = node("div", "ml-multiselect__box");
    this.box.tabIndex = 0;
    this.box.setAttribute("role", "button");
    this.box.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".ml-multiselect__remove")) return;
      if (this.menu.hidden) this.open(); else this.close();
    });
    this.box.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); this.open(); } });

    this.menu = node("div", "ml-multiselect__menu");
    this.menu.hidden = true;
    this.search = node("input", "ml-field__input");
    this.search.placeholder = "search people";
    this.search.setAttribute("autocomplete", "off");
    this.search.addEventListener("input", () => this.renderList());
    this.search.addEventListener("keydown", (e) => { if (e.key === "Escape") { this.close(); this.box.focus(); } });
    const bulk = node("div", "ml-multiselect__bulk");
    const all = node("span", "ml-multiselect__link", "select all");
    all.addEventListener("click", () => this.setSelected(null));
    const none = node("span", "ml-multiselect__link", "clear");
    none.addEventListener("click", () => this.setSelected(new Set()));
    append(bulk, all, none);
    this.list = node("div", "ml-multiselect__list");
    append(this.menu, this.search, bulk, this.list);

    append(this.el, node("span", "ml-field__label", "people"), this.box, this.menu);
    this.renderBox();
  }

  isShown(key: string): boolean {
    return !this.selected || this.selected.has(key);
  }

  setPeople(people: Array<{ label: string; count: number }>): void {
    this.people = people;
    if (this.selected) {
      const exists = new Set(people.map((p) => keyOf(p.label)));
      this.selected = new Set([...this.selected].filter((k) => exists.has(k)));
    }
    this.renderBox();
    this.renderList();
  }

  destroy(): void {
    document.removeEventListener("pointerdown", this.onOutside, true);
  }

  private setSelected(selected: Set<string> | null): void {
    // Everyone ticked by hand is the same as "everyone".
    this.selected = selected && selected.size === this.people.length && this.people.length ? null : selected;
    this.renderBox();
    this.renderList();
    this.onChange();
  }

  private toggle(key: string): void {
    const next = new Set(this.selected ?? this.people.map((p) => keyOf(p.label)));
    if (next.has(key)) next.delete(key); else next.add(key);
    this.setSelected(next);
  }

  private open(): void {
    this.menu.hidden = false;
    this.search.value = "";
    this.renderList();
    this.search.focus();
    document.addEventListener("pointerdown", this.onOutside, true);
  }

  private close(): void {
    this.menu.hidden = true;
    document.removeEventListener("pointerdown", this.onOutside, true);
  }

  private renderBox(): void {
    this.box.replaceChildren();
    if (!this.selected) {
      this.box.appendChild(node("span", "ml-multiselect__all", `everyone${this.people.length ? ` (${this.people.length})` : ""}`));
    } else if (!this.selected.size) {
      this.box.appendChild(node("span", "ml-multiselect__placeholder", "no one selected"));
    } else {
      for (const person of this.people.filter((p) => this.selected!.has(keyOf(p.label)))) {
        const chip = node("span", "ml-multiselect__chip");
        chip.style.setProperty("--chip", colorFor(person.label));
        const remove = node("span", "ml-multiselect__remove", "×");
        remove.addEventListener("click", () => this.toggle(keyOf(person.label)));
        append(chip, document.createTextNode(person.label), remove);
        this.box.appendChild(chip);
      }
    }
  }

  private renderList(): void {
    const query = this.search.value.trim().toLocaleLowerCase();
    this.list.replaceChildren();
    const matches = this.people.filter((p) => p.label.toLocaleLowerCase().includes(query));
    if (!matches.length) {
      this.list.appendChild(node("p", "ml-multiselect__empty", this.people.length ? "no one by that name" : "no people yet"));
      return;
    }
    for (const person of matches) {
      const key = keyOf(person.label);
      const row = node("div", `ml-multiselect__option${this.isShown(key) ? " is-checked" : ""}`);
      row.style.setProperty("--chip", colorFor(person.label));
      append(row,
        node("span", "ml-multiselect__check"),
        node("span", "ml-multiselect__dot"),
        node("span", "ml-multiselect__name", person.label),
        node("span", "ml-multiselect__count", String(person.count)));
      row.addEventListener("click", () => this.toggle(key));
      this.list.appendChild(row);
    }
  }
}
