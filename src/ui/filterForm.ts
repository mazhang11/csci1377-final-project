import { append, attachAutocomplete, button, field, node } from "./components";

/** A search/filter sidebar, shared by the memory search and the scrapbook search. */

export interface FilterField {
  key: string;
  label: string;
  placeholder?: string;
  type: "search" | "date" | "text";
  /** Values to suggest while typing. */
  suggest?: () => string[];
  /** Comma-separated list: suggest per item instead of for the whole input. */
  multi?: boolean;
}

export interface FilterForm {
  form: HTMLFormElement;
  values: () => Record<string, string>;
  clear: () => void;
}

export function buildFilterForm(
  fields: FilterField[],
  options: { submitLabel: string; onSubmit: (values: Record<string, string>) => void; onClear: () => void },
): FilterForm {
  const form = node("form", "ml-search-form");
  const inputs = new Map<string, HTMLInputElement>();

  // Consecutive date fields (from / to) share one row.
  let dateRow: HTMLDivElement | undefined;
  for (const def of fields) {
    const control = field(def.label, { placeholder: def.placeholder, type: def.type });
    const input = control.input as HTMLInputElement;
    inputs.set(def.key, input);
    if (def.type === "date") {
      if (!dateRow) { dateRow = node("div", "ml-search-date-row"); form.appendChild(dateRow); }
      dateRow.appendChild(control.root);
    } else {
      dateRow = undefined;
      form.appendChild(control.root);
    }
    if (def.suggest) attachAutocomplete(input, def.suggest, def.multi ?? false);
  }

  const values = (): Record<string, string> => {
    const out: Record<string, string> = {};
    inputs.forEach((input, key) => { out[key] = input.value; });
    return out;
  };
  const clear = (): void => { for (const input of inputs.values()) input.value = ""; };

  const actions = node("div", "ml-search-actions");
  const find = button(options.submitLabel, "primary");
  find.type = "submit";
  const reset = button("clear", "quiet", () => { clear(); options.onClear(); });
  append(actions, find, reset);
  form.appendChild(actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    options.onSubmit(values());
  });

  return { form, values, clear };
}
