import { node } from "../ui/components";

/**
 * A small panel anchored under a toolbar button. Only one is open at a time;
 * it closes on outside click or Escape.
 */
let current: { el: HTMLElement; close: () => void } | undefined;

export function closePopover(): void {
  current?.close();
}

export function openPopover(anchor: HTMLElement, build: (panel: HTMLElement) => void): void {
  const reopening = current?.el.dataset.anchor === anchor.dataset.popoverKey;
  closePopover();
  if (reopening) return; // second click on the same button toggles it closed

  const panel = node("div", "sb-popover");
  panel.dataset.anchor = anchor.dataset.popoverKey ?? "";
  build(panel);
  const host = anchor.closest(".sb-root") ?? document.body;
  host.appendChild(panel);

  const hostRect = host.getBoundingClientRect();
  const rect = anchor.getBoundingClientRect();
  panel.style.left = `${rect.left - hostRect.left + rect.width / 2}px`;
  panel.style.top = `${rect.bottom - hostRect.top + 8}px`;

  const key = anchor.dataset.popoverKey ?? "";
  const onDown = (event: PointerEvent): void => {
    const target = event.target as Element;
    if (panel.contains(target) || anchor.contains(target)) return;
    // The toolbar re-renders, so its button may be a new element with the same key;
    // let that click toggle the popover closed instead of reopening it.
    if (key && target.closest?.(`[data-popover-key="${CSS.escape(key)}"]`)) return;
    close();
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") { event.stopPropagation(); close(); }
  };
  const close = (): void => {
    panel.remove();
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
    if (current?.el === panel) current = undefined;
  };
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("keydown", onKey, true);
  current = { el: panel, close };
}
