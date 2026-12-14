import { TFile } from "obsidian";
import { Memory, MemoryStore } from "./store";
import { ScrapbookData } from "./scrapbook/model";

/**
 * One search model for both memories and scrapbooks.
 *
 * Anything searchable is reduced to a SearchRecord. A memory maps onto it
 * directly. A scrapbook is the *union* of the memories it contains, plus its
 * own title and the text typed onto its pages, so every filter that works
 * for memories works for scrapbooks with the same meaning.
 */

export type ListKey = "people" | "places" | "tags" | "feelings";
export const LIST_KEYS: ListKey[] = ["people", "places", "tags", "feelings"];

export interface SearchRecord {
  /** Every date involved (one for a memory, one per memory for a scrapbook). */
  dates: string[];
  /** Union of each list field. */
  lists: Record<ListKey, string[]>;
  /** Titles of the memories involved (for the scrapbook "memories" filter). */
  memoryTitles: string[];
  /** All free text, for the keyword filter. */
  text: string;
}

export const normalize = (value: string): string => value.toLocaleLowerCase().trim();
export const splitTerms = (value: string | undefined): string[] =>
  (value ?? "").split(",").map((v) => normalize(v)).filter(Boolean);

export function memoryRecord(memory: Pick<Memory, "title" | "date" | "notes" | ListKey>): SearchRecord {
  return {
    dates: memory.date ? [memory.date] : [],
    lists: { people: memory.people, places: memory.places, tags: memory.tags, feelings: memory.feelings },
    memoryTitles: [memory.title],
    text: [memory.title, memory.date, memory.notes, ...memory.people, ...memory.places,
      ...memory.tags, ...memory.feelings].join(" "),
  };
}

/** Conglomerate a scrapbook: its own title and page text + all its memories' metadata. */
export function scrapbookRecord(data: ScrapbookData, memories: Memory[]): SearchRecord {
  const parts = memories.map(memoryRecord);
  const union = (key: ListKey): string[] => [...new Set(parts.flatMap((p) => p.lists[key]))];
  const pageText = data.pages.flatMap((page) =>
    page.elements.flatMap((el) => (el.type === "text" ? [el.text] : [])));
  return {
    dates: parts.flatMap((p) => p.dates).sort(),
    lists: { people: union("people"), places: union("places"), tags: union("tags"), feelings: union("feelings") },
    memoryTitles: parts.flatMap((p) => p.memoryTitles),
    text: [data.title, ...pageText, ...parts.map((p) => p.text)].join(" "),
  };
}

/**
 * Filter semantics (identical for memories and scrapbooks):
 * - keyword: every word appears somewhere in the record's text.
 * - from / to: the record's date span overlaps the range. For a memory the
 *   span is its single date; for a scrapbook, earliest to latest memory.
 * - people / places / tags / feelings: every comma-separated term matches
 *   (substring, case-insensitive) at least one value in that list.
 * - memories: every term matches at least one memory title.
 * Empty filters are ignored.
 */
export function matches(record: SearchRecord, filters: Record<string, string>): boolean {
  const { from, to } = filters;
  if (from || to) {
    if (record.dates.length === 0) return false;
    const first = record.dates[0];
    const last = record.dates[record.dates.length - 1];
    if (from && last < from) return false;
    if (to && first > to) return false;
  }
  const allMatch = (terms: string[], values: string[]): boolean => {
    const hay = values.map(normalize);
    return terms.every((term) => hay.some((v) => v.includes(term)));
  };
  for (const key of LIST_KEYS) {
    if (!allMatch(splitTerms(filters[key]), record.lists[key])) return false;
  }
  if (!allMatch(splitTerms(filters.memories), record.memoryTitles)) return false;
  const text = normalize(record.text);
  return normalize(filters.keyword ?? "").split(/\s+/).filter(Boolean).every((word) => text.includes(word));
}

/** Read each memory once, even if several scrapbooks contain it. */
export class MemoryReader {
  private cache = new Map<string, Promise<Memory | undefined>>();
  constructor(private store: MemoryStore, private resolve: (path: string) => TFile | null) {}

  read(path: string): Promise<Memory | undefined> {
    let pending = this.cache.get(path);
    if (!pending) {
      const file = this.resolve(path);
      pending = file ? this.store.read(file) : Promise.resolve(undefined);
      this.cache.set(path, pending);
    }
    return pending;
  }

  async readAll(paths: string[]): Promise<Memory[]> {
    const memories = await Promise.all(paths.map((p) => this.read(p)));
    return memories.filter((m): m is Memory => m !== undefined);
  }
}
