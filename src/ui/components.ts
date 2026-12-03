/**
 * JJAMmory Lane visual primitives.
 * Plain DOM on purpose: no React runtime, bundler image loaders, or external fonts.
 * Every component is styled through the `ml-*` classes in styles.css.
 */
export function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function append(parent: HTMLElement, ...children: (Node | null | undefined)[]): HTMLElement {
  for (const child of children) if (child) parent.appendChild(child);
  return parent;
}

export function button(
  label: string,
  variant: "primary" | "quiet" | "outline" | "ink" = "primary",
  onClick?: () => void
): HTMLButtonElement {
  const el = node("button", `ml-button ml-button--${variant}`, label);
  el.type = "button";
  if (onClick) el.addEventListener("click", onClick);
  return el;
}

export function panel(className = ""): HTMLDivElement {
  return node("div", `ml-paper ${className}`.trim());
}

export interface FieldOptions {
  placeholder?: string;
  type?: "text" | "search" | "date" | "textarea";
  value?: string;
  help?: string;
  required?: boolean;
  rows?: number;
}

export function field(
  label: string,
  options: FieldOptions = {}
): { root: HTMLLabelElement; input: HTMLInputElement | HTMLTextAreaElement } {
  const root = node("label", "ml-field");
  const title = node("span", "ml-field__title", label);
  const input = options.type === "textarea"
    ? node("textarea", "ml-field__input ml-field__textarea")
    : node("input", "ml-field__input");
  if (input instanceof HTMLInputElement) input.type = options.type ?? "text";
  if (options.placeholder) input.placeholder = options.placeholder;
  if (options.value) input.value = options.value;
  if (options.required) input.required = true;
  if (input instanceof HTMLTextAreaElement && options.rows) input.rows = options.rows;
  append(root, title, input);
  if (options.help) root.appendChild(node("span", "ml-field__help", options.help));
  return { root, input };
}

export function pill(text: string): HTMLSpanElement {
  return node("span", "ml-pill", text);
}

export function eyebrow(text: string): HTMLParagraphElement {
  return node("p", "ml-eyebrow", text);
}

export function ornament(text = "✳"): HTMLSpanElement {
  const el = node("span", "ml-ornament", text);
  el.setAttribute("aria-hidden", "true");
  return el;
}
