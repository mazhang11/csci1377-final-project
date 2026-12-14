import { setIcon } from "obsidian";

/**
 * Small, reusable Obsidian-independent UI primitives.
 * The view is plain TypeScript/DOM to avoid a React dependency or asset loader.
 */
export function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

export function append(parent: HTMLElement, ...children: Array<Node | null | undefined>): HTMLElement {
  for (const child of children) if (child) parent.appendChild(child);
  return parent;
}

export function button(
  label: string,
  variant: "primary" | "quiet" | "outline" = "primary",
  onClick?: () => void,
): HTMLButtonElement {
  const element = node("button", `ml-button ml-button--${variant}`, label);
  element.type = "button";
  if (onClick) element.addEventListener("click", onClick);
  return element;
}

export interface FieldOptions {
  placeholder?: string;
  type?: "text" | "search" | "date" | "textarea";
  value?: string;
  required?: boolean;
  rows?: number;
}

export function field(
  label: string,
  options: FieldOptions = {},
): { root: HTMLLabelElement; input: HTMLInputElement | HTMLTextAreaElement } {
  const root = node("label", "ml-field");
  root.appendChild(node("span", "ml-field__label", label));
  const input = options.type === "textarea"
    ? node("textarea", "ml-field__input ml-field__textarea")
    : node("input", "ml-field__input");
  if (input instanceof HTMLInputElement) input.type = options.type ?? "text";
  // Turn off the browser's own "previously entered" dropdown; fields that
  // want suggestions get ours via attachAutocomplete.
  input.setAttribute("autocomplete", "off");
  if (options.placeholder) input.placeholder = options.placeholder;
  if (options.value) input.value = options.value;
  if (options.required) input.required = true;
  if (input instanceof HTMLTextAreaElement && options.rows) input.rows = options.rows;
  root.appendChild(input);
  return { root, input };
}

/**
 * Autocomplete from vault metadata: starts suggesting on focus, works with
 * comma-separated people/places/tags and accepts keyboard navigation.
 * The user can always type a new value instead of picking a suggestion.
 */
export function attachAutocomplete(
  input: HTMLInputElement,
  getValues: () => string[],
  multi = false,
): void {
  const wrapper = input.parentElement;
  if (!wrapper) return;
  wrapper.classList.add("ml-autocomplete");
  const menu = node("div", "ml-suggestions");
  menu.setAttribute("role", "listbox");
  menu.hidden = true;
  wrapper.appendChild(menu);

  let options: string[] = [];
  let active = 0;
  const norm = (s: string): string => s.toLocaleLowerCase().trim();
  const currentToken = (): string => multi
    ? (input.value.split(",").pop() ?? "").trim()
    : input.value.trim();

  const hide = (): void => {
    options = [];
    menu.hidden = true;
    input.setAttribute("aria-expanded", "false");
  };

  const choose = (value: string): void => {
    if (multi) {
      const previous = input.value.split(",");
      previous.pop();
      const before = previous.map((piece) => piece.trim()).filter(Boolean);
      input.value = [...before, value].join(", ");
    } else {
      input.value = value;
    }
    hide();
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  };

  const show = (): void => {
    if (document.activeElement !== input) return;
    const token = norm(currentToken());
    // Avoid a large suggestion list covering the form when the title or
    // keyword input receives focus with nothing typed yet.
    if (!multi && !token) { hide(); return; }
    const used = multi
      ? input.value.split(",").slice(0, -1).map(norm)
      : [];
    options = Array.from(new Set(getValues()))
      .filter((s) => !!s && !used.includes(norm(s)) && norm(s).includes(token))
      .slice(0, 6);
    if (options.length === 0) { hide(); return; }
    active = 0;
    draw();
  };

  const draw = (): void => {
    menu.replaceChildren();
    options.forEach((value, index) => {
      const item = node("div", `ml-suggestion${index === active ? " is-active" : ""}`, value);
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", index === active ? "true" : "false");
      item.addEventListener("mousedown", (event) => event.preventDefault());
      item.addEventListener("pointerdown", (event) => event.preventDefault());
      item.addEventListener("click", () => choose(value));
      menu.appendChild(item);
    });
    menu.hidden = false;
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-autocomplete", "list");
  };

  input.addEventListener("focus", show);
  input.addEventListener("input", show);
  input.addEventListener("keydown", (event) => {
    if (menu.hidden || options.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault(); active = (active + 1) % options.length; draw();
    } else if (event.key === "ArrowUp") {
      event.preventDefault(); active = (active - 1 + options.length) % options.length; draw();
    } else if (event.key === "Enter") {
      event.preventDefault(); choose(options[active]);
    } else if (event.key === "Escape") {
      event.stopPropagation(); hide();
    }
  });
  input.addEventListener("blur", () => window.setTimeout(hide, 130));
}

/**
 * Icon-only button. Its name for screen readers is visually hidden text, not
 * title/aria-label: Obsidian shows a black tooltip for any element with an
 * aria-label.
 */
export function iconButton(icon: string, label: string, action: () => void): HTMLButtonElement {
  const element = node("button", "ml-icon-button");
  element.type = "button";
  setIcon(element, icon);
  element.appendChild(node("span", "ml-sr-only", label));
  element.addEventListener("click", action);
  return element;
}
