import { Memory } from "../store";
import { thumbnailUrl } from "../scrapbook/thumbs";
import { append, button, node } from "../ui/components";
import { RecallContext, RecallMode } from "./recall";

/**
 * A vertical line with a hollow circle per day; memories slide in beside it
 * as they scroll into view. Days alternate sides, with year markers on the
 * line. Sort order and a date range are chosen at the top.
 */

const MONTH_DAY: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };

function parseDay(date: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  return match ? new Date(+match[1], +match[2] - 1, +match[3]) : null;
}

export class TimelineMode implements RecallMode {
  readonly el: HTMLElement;
  private scroll: HTMLElement;
  private memories: Memory[] = [];
  private newestFirst = true;
  private from = "";
  private to = "";
  private observer?: IntersectionObserver;
  private sortButtons: HTMLElement[] = [];
  private fromInput: HTMLInputElement;
  private toInput: HTMLInputElement;

  constructor(private ctx: RecallContext) {
    this.el = node("div", "ml-tl");
    const controls = node("div", "ml-recall__controls");

    const sort = node("div", "ml-segmented");
    for (const [label, newest] of [["newest first", true], ["oldest first", false]] as const) {
      const option = node("div", "ml-segmented__option", label);
      option.tabIndex = 0;
      option.setAttribute("role", "button");
      option.addEventListener("click", () => { this.newestFirst = newest; this.render(); });
      option.dataset.newest = String(newest);
      this.sortButtons.push(option);
      sort.appendChild(option);
    }

    const range = node("div", "ml-tl__range");
    this.fromInput = this.dateInput("from", (v) => { this.from = v; this.render(); });
    this.toInput = this.dateInput("to", (v) => { this.to = v; this.render(); });
    const clear = button("all time", "quiet", () => {
      this.from = this.to = "";
      this.fromInput.value = this.toInput.value = "";
      this.render();
    });
    append(range, this.fromInput.parentElement, this.toInput.parentElement, clear);

    append(controls, sort, range);
    this.scroll = node("div", "ml-tl__scroll");
    append(this.el, controls, this.scroll);
  }

  private dateInput(label: string, onChange: (value: string) => void): HTMLInputElement {
    const wrap = node("label", "ml-tl__date");
    const input = node("input", "ml-field__input");
    input.type = "date";
    input.addEventListener("change", () => onChange(input.value));
    append(wrap, node("span", "ml-field__label", label), input);
    return input;
  }

  update(memories: Memory[]): void {
    this.memories = memories;
    // Bound the pickers to the dates that exist.
    const dates = memories.map((m) => m.date).filter((d) => parseDay(d)).sort();
    for (const input of [this.fromInput, this.toInput]) {
      input.min = dates[0] ?? "";
      input.max = dates[dates.length - 1] ?? "";
    }
    this.render();
  }

  setActive(): void { /* nothing animates while hidden */ }

  destroy(): void {
    this.observer?.disconnect();
  }

  private render(): void {
    for (const option of this.sortButtons) {
      option.classList.toggle("is-active", option.dataset.newest === String(this.newestFirst));
    }
    this.observer?.disconnect();
    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-visible");
        this.observer?.unobserve(entry.target);
      }
    }, { root: this.scroll, rootMargin: "0px 0px -8% 0px", threshold: 0.1 });

    // Swapping both bounds if they're entered backwards is friendlier than "no results".
    const [lo, hi] = this.from && this.to && this.from > this.to ? [this.to, this.from] : [this.from, this.to];
    const inRange = (date: string): boolean => (!lo || date >= lo) && (!hi || date <= hi);
    const dated = this.memories.filter((m) => parseDay(m.date) && inRange(m.date));
    const undated = lo || hi ? [] : this.memories.filter((m) => !parseDay(m.date));

    // One circle per day.
    const days = new Map<string, Memory[]>();
    for (const memory of dated) {
      const day = memory.date.slice(0, 10);
      days.set(day, [...(days.get(day) ?? []), memory]);
    }
    const order = [...days.keys()].sort();
    if (this.newestFirst) order.reverse();

    const track = node("div", "ml-tl__track");
    let year = "";
    let side = 0;
    for (const day of order) {
      if (day.slice(0, 4) !== year) {
        year = day.slice(0, 4);
        track.appendChild(node("div", "ml-tl__year", year));
      }
      const group = days.get(day)!.sort((a, b) => a.title.localeCompare(b.title));
      track.appendChild(this.entry(parseDay(day)!.toLocaleDateString(undefined, MONTH_DAY), group, side++ % 2 === 0));
    }
    if (undated.length) {
      track.appendChild(node("div", "ml-tl__year", "undated"));
      track.appendChild(this.entry("", undated, side % 2 === 0));
    }

    this.scroll.replaceChildren();
    this.scroll.scrollTop = 0;
    if (!order.length && !undated.length) {
      this.scroll.appendChild(node("p", "ml-status", this.memories.length
        ? "no memories in this range."
        : "your memories will appear here once you've saved one."));
      return;
    }
    track.appendChild(node("div", "ml-tl__end"));
    this.scroll.appendChild(track);
  }

  private entry(when: string, memories: Memory[], left: boolean): HTMLElement {
    const entry = node("div", `ml-tl__entry ${left ? "is-left" : "is-right"}`);
    const cards = node("div", "ml-tl__cards");
    for (const memory of memories) cards.appendChild(this.card(memory));
    append(entry, node("div", "ml-tl__when", when), node("span", "ml-tl__dot"), cards);
    this.observer!.observe(entry);
    return entry;
  }

  private card(memory: Memory): HTMLElement {
    const card = node("div", "ml-tl__card");
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    const open = (): void => this.ctx.openMemory(memory.file);
    card.addEventListener("click", open);
    card.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
    if (memory.photos[0]) {
      const image = node("img", "ml-tl__photo");
      image.alt = "";
      void thumbnailUrl(this.ctx.app, memory.photos[0]).then((url) => { image.src = url; });
      card.appendChild(image);
    }
    const body = node("div", "ml-tl__card-body");
    body.appendChild(node("h3", "ml-tl__title", memory.title));
    const chips = node("div", "ml-memory-chips");
    for (const place of memory.places) chips.appendChild(node("span", "ml-chip ml-chip--place", place));
    for (const person of memory.people) chips.appendChild(node("span", "ml-chip ml-chip--person", person));
    if (chips.childElementCount) body.appendChild(chips);
    card.appendChild(body);
    return card;
  }
}
