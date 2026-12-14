import { App, Modal } from "obsidian";
import * as L from "leaflet";
import { GeoResult, resolvePlace, reverseGeocode } from "../geo";
import { Place } from "../places";
import { append, button, node } from "./components";
import { addBaseMap } from "../basemap";


export function pinIcon(): L.DivIcon {
  return L.divIcon({ className: "ml-map-pin", html: "<span></span>", iconSize: [26, 36], iconAnchor: [13, 34] });
}

/**
 * Ask where a place label is. Resolves with the chosen place, or null if the
 * user skipped. `near` centres the map somewhere sensible to start.
 */
export function pickPlace(app: App, label: string, options: { current?: Place; near?: Place } = {}): Promise<Place | null> {
  return new Promise((resolve) => new PlacePickerModal(app, label, options, resolve).open());
}

class PlacePickerModal extends Modal {
  private map?: L.Map;
  private marker?: L.Marker;
  private chosen?: Place;
  private resolved = false;

  constructor(
    app: App,
    private label: string,
    private options: { current?: Place; near?: Place },
    private done: (place: Place | null) => void,
  ) { super(app); }

  onOpen(): void {
    this.modalEl.classList.add("ml-place-modal");
    const root = this.contentEl;
    root.replaceChildren();
    root.classList.add("ml-root", "ml-place-picker");

    const heading = node("h2", "ml-place-picker__title");
    append(heading, document.createTextNode("where is "), node("em", "", this.label), document.createTextNode("?"));
    const hint = node("p", "ml-place-picker__hint",
      "Search an address or paste a Google Maps link, or click the map to drop the pin.");

    const search = node("form", "ml-place-picker__search");
    const input = node("input", "ml-field__input");
    input.type = "text";
    input.placeholder = "address, place name or Google Maps link";
    input.setAttribute("autocomplete", "off");
    const find = button("find", "outline");
    find.type = "submit";
    append(search, input, find);
    const status = node("p", "ml-place-picker__status");
    const results = node("div", "ml-place-picker__results");

    const mapEl = node("div", "ml-place-picker__map");
    const address = node("p", "ml-place-picker__address");

    const actions = node("div", "ml-place-picker__actions");
    const save = button("save place", "primary", () => this.finish(this.chosen ?? null));
    save.disabled = true;
    append(actions, button("skip for now", "quiet", () => this.finish(null)), save);

    append(root, heading, hint, search, status, results, mapEl, address, actions);

    const choose = (place: Place, recentre: boolean): void => {
      this.chosen = place;
      save.disabled = false;
      address.textContent = place.address ?? `${place.lat.toFixed(5)}, ${place.lng.toFixed(5)}`;
      const at = L.latLng(place.lat, place.lng);
      if (this.marker) this.marker.setLatLng(at);
      else {
        this.marker = L.marker(at, { icon: pinIcon(), draggable: true }).addTo(this.map!);
        this.marker.on("dragend", () => void dropAt(this.marker!.getLatLng()));
      }
      if (recentre) this.map!.setView(at, Math.max(this.map!.getZoom(), 16));
    };

    // Dropped by hand: keep the point, fill in the address when it arrives.
    let lookup = 0;
    const dropAt = async (at: L.LatLng): Promise<void> => {
      const id = ++lookup;
      choose({ lat: at.lat, lng: at.lng }, false);
      address.textContent = "finding the address…";
      const found = await reverseGeocode(at.lat, at.lng);
      if (id !== lookup || !this.chosen) return;
      this.chosen = { ...this.chosen, address: found };
      address.textContent = found ?? `${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}`;
    };

    const showResults = (found: GeoResult[]): void => {
      results.replaceChildren();
      if (found.length === 1) { choose(found[0], true); return; }
      for (const result of found) {
        const item = node("div", "ml-place-picker__result", result.address ?? `${result.lat}, ${result.lng}`);
        item.tabIndex = 0;
        item.setAttribute("role", "button");
        const pick = (): void => {
          for (const el of Array.from(results.children)) el.classList.toggle("is-active", el === item);
          choose(result, true);
        };
        item.addEventListener("click", pick);
        item.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
        results.appendChild(item);
      }
      if (found[0]) choose(found[0], true);
      results.firstElementChild?.classList.add("is-active");
    };

    search.addEventListener("submit", async (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      find.disabled = true;
      status.textContent = "looking…";
      results.replaceChildren();
      try {
        const found = await resolvePlace(text);
        status.textContent = found.length ? "" : "Nothing found. Try a fuller address, or click the map.";
        showResults(found);
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : "Couldn't look that up.";
      } finally {
        find.disabled = false;
      }
    });

    // The map can only measure itself once the modal is in the page.
    window.setTimeout(() => {
      if (!mapEl.isConnected) return;
      const start = this.options.current ?? this.options.near;
      this.map = L.map(mapEl, { worldCopyJump: true }).setView(
        start ? [start.lat, start.lng] : [25, 0],
        this.options.current ? 16 : start ? 12 : 2,
      );
      addBaseMap(this.map);
      this.map.on("click", (e: L.LeafletMouseEvent) => void dropAt(e.latlng));
      if (this.options.current) choose(this.options.current, false);
      input.focus();
    }, 50);
  }

  private finish(place: Place | null): void {
    this.resolved = true;
    this.done(place);
    this.close();
  }

  onClose(): void {
    if (!this.resolved) this.done(null);
    this.map?.remove();
    this.map = undefined;
    this.contentEl.replaceChildren();
  }
}
