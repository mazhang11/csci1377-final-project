import * as L from "leaflet";
import { Memory } from "../store";
import { Place } from "../places";
import { thumbnailUrl } from "../scrapbook/thumbs";
import { append, node } from "../ui/components";
import { pickPlace } from "../ui/placePicker";
import { addBaseMap } from "../basemap";
import { RecallContext, RecallMode } from "./recall";

/**
 * Memories as photo pins on a map, like the Photos app: nearby pins merge
 * into one photo with a count when zoomed out, and split apart as you zoom
 * in. Places that have no location yet are listed in a corner card.
 */

interface Point {
  memory: Memory;
  label: string;
  place: Place;
  latlng: L.LatLng;
}

/** Pins closer than this (screen px) merge. */
const CLUSTER_PX = 64;

export class PlacesMode implements RecallMode {
  readonly el: HTMLElement;
  private mapEl: HTMLElement;
  private unplacedEl: HTMLElement;
  private map?: L.Map;
  private layer = L.layerGroup();
  private memories: Memory[] = [];
  private points: Point[] = [];
  private covers = new Map<string, string>();
  private fitted = false;
  private active = false;
  private version = 0;
  private unsubscribe: () => void;
  private resize: ResizeObserver;
  private unplacedOpen = true;

  constructor(private ctx: RecallContext) {
    this.el = node("div", "ml-places");
    this.mapEl = node("div", "ml-places__map");
    this.unplacedEl = node("div", "ml-places__unplaced");
    this.unplacedEl.hidden = true;
    append(this.el, this.mapEl, this.unplacedEl);
    this.unsubscribe = ctx.store.places.onChange(() => this.update(this.memories));
    this.resize = new ResizeObserver(() => this.map?.invalidateSize());
    this.resize.observe(this.mapEl);
  }

  update(memories: Memory[]): void {
    this.memories = memories;
    void this.render();
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) return;
    if (!this.map) {
      this.map = L.map(this.mapEl, { worldCopyJump: true, zoomControl: true }).setView([25, 0], 2);
      addBaseMap(this.map);
      this.layer.addTo(this.map);
      this.map.on("zoomend", () => this.cluster());
      void this.render();
    } else {
      this.map.invalidateSize();
    }
  }

  destroy(): void {
    ++this.version;
    this.unsubscribe();
    this.resize.disconnect();
    this.map?.remove();
    this.map = undefined;
  }

  private async render(): Promise<void> {
    const version = ++this.version;
    const places = this.ctx.store.places;
    await places.ready();

    const points: Point[] = [];
    const unplaced = new Map<string, { label: string; count: number }>();
    for (const memory of this.memories) {
      const seen = new Set<string>();
      for (const label of memory.places) {
        const place = places.get(label);
        if (!place) {
          const key = label.toLocaleLowerCase();
          const entry = unplaced.get(key) ?? { label, count: 0 };
          entry.count++;
          unplaced.set(key, entry);
          continue;
        }
        // Two labels at the same spot → one pin for this memory.
        const spot = `${place.lat},${place.lng}`;
        if (seen.has(spot)) continue;
        seen.add(spot);
        points.push({ memory, label, place, latlng: L.latLng(place.lat, place.lng) });
      }
    }
    // Most recent first: it becomes the cover photo of its cluster.
    points.sort((a, b) => b.memory.date.localeCompare(a.memory.date));

    await Promise.all(points.map(async ({ memory }) => {
      const photo = memory.photos[0];
      if (photo && !this.covers.has(memory.file.path)) {
        this.covers.set(memory.file.path, await thumbnailUrl(this.ctx.app, photo));
      }
    }));
    if (version !== this.version) return;

    this.points = points;
    this.renderUnplaced([...unplaced.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)));
    if (!this.map) return;
    if (!this.fitted && points.length) {
      this.fitted = true;
      this.map.invalidateSize();
      this.map.fitBounds(L.latLngBounds(points.map((p) => p.latlng)), { padding: [60, 60], maxZoom: 13 });
    }
    this.cluster();
  }

  /** Group pins that would overlap at the current zoom. */
  private cluster(): void {
    const map = this.map;
    if (!map) return;
    this.layer.clearLayers();
    const zoom = map.getZoom();
    const groups: Array<{ px: L.Point; points: Point[] }> = [];
    for (const point of this.points) {
      const px = map.project(point.latlng, zoom);
      const group = groups.find((g) => g.px.distanceTo(px) < CLUSTER_PX);
      if (group) group.points.push(point);
      else groups.push({ px, points: [point] });
    }
    for (const group of groups) {
      const lat = group.points.reduce((s, p) => s + p.latlng.lat, 0) / group.points.length;
      const lng = group.points.reduce((s, p) => s + p.latlng.lng, 0) / group.points.length;
      const marker = L.marker([lat, lng], { icon: this.pinIcon(group.points), riseOnHover: true });
      marker.on("click", () => this.openGroup(group.points, marker));
      this.layer.addLayer(marker);
    }
  }

  private pinIcon(points: Point[]): L.DivIcon {
    const pin = node("div", "ml-photo-pin");
    const photo = node("div", "ml-photo-pin__photo");
    const cover = this.covers.get(points[0].memory.file.path);
    if (cover) photo.style.backgroundImage = `url("${cover}")`;
    else photo.appendChild(node("span", "ml-photo-pin__initial", points[0].memory.title.slice(0, 1).toUpperCase()));
    pin.appendChild(photo);
    if (points.length > 1) pin.appendChild(node("span", "ml-photo-pin__count", String(points.length)));
    return L.divIcon({ className: "ml-photo-pin-wrap", html: pin, iconSize: [58, 66], iconAnchor: [29, 64], popupAnchor: [0, -62] });
  }

  private openGroup(points: Point[], marker: L.Marker): void {
    const map = this.map!;
    const bounds = L.latLngBounds(points.map((p) => p.latlng));
    const sameSpot = bounds.getNorthEast().equals(bounds.getSouthWest(), 1e-6);
    if (points.length > 1 && !sameSpot && map.getZoom() < map.getMaxZoom()) {
      map.flyToBounds(bounds, { padding: [90, 90], maxZoom: 18, duration: 0.6 });
      return;
    }
    const content = points.length === 1 ? this.memoryCard(points[0]) : this.memoryList(points);
    marker.bindPopup(L.popup({ className: "ml-map-popup", closeButton: false, maxWidth: 280, minWidth: 220 }).setContent(content)).openPopup();
    marker.once("popupclose", () => marker.unbindPopup());
  }

  private memoryCard(point: Point): HTMLElement {
    const card = node("div", "ml-map-card");
    const cover = this.covers.get(point.memory.file.path);
    if (cover) {
      const img = node("div", "ml-map-card__photo");
      img.style.backgroundImage = `url("${cover}")`;
      card.appendChild(img);
    }
    const open = node("div", "ml-map-card__body");
    open.tabIndex = 0;
    open.setAttribute("role", "button");
    append(open,
      node("span", "ml-memory-date", point.memory.date || "undated"),
      node("strong", "ml-map-card__title", point.memory.title));
    open.addEventListener("click", () => this.ctx.openMemory(point.memory.file));
    const where = node("div", "ml-map-card__where");
    const move = node("span", "ml-multiselect__link", "move");
    move.addEventListener("click", () => void this.locate(point.label, point.place));
    append(where, node("span", "ml-chip ml-chip--place", point.label), move);
    append(card, open, where);
    return card;
  }

  private memoryList(points: Point[]): HTMLElement {
    const list = node("div", "ml-map-list");
    list.appendChild(node("p", "ml-map-list__head", `${points.length} memories at ${points[0].label}`));
    for (const point of points) {
      const row = node("div", "ml-map-list__row");
      row.tabIndex = 0;
      row.setAttribute("role", "button");
      const thumb = node("div", "ml-map-list__thumb");
      const cover = this.covers.get(point.memory.file.path);
      if (cover) thumb.style.backgroundImage = `url("${cover}")`;
      const text = node("div", "ml-map-list__text");
      append(text, node("strong", "", point.memory.title), node("span", "ml-memory-date", point.memory.date || "undated"));
      append(row, thumb, text);
      row.addEventListener("click", () => this.ctx.openMemory(point.memory.file));
      list.appendChild(row);
    }
    return list;
  }

  private renderUnplaced(labels: Array<{ label: string; count: number }>): void {
    this.unplacedEl.hidden = labels.length === 0;
    this.unplacedEl.replaceChildren();
    if (!labels.length) return;
    const head = node("div", "ml-places__unplaced-head");
    head.tabIndex = 0;
    head.setAttribute("role", "button");
    append(head, node("strong", "", `not on the map yet (${labels.length})`), node("span", "ml-places__toggle", this.unplacedOpen ? "–" : "+"));
    head.addEventListener("click", () => { this.unplacedOpen = !this.unplacedOpen; this.renderUnplaced(labels); });
    this.unplacedEl.appendChild(head);
    if (!this.unplacedOpen) return;
    const list = node("div", "ml-places__unplaced-list");
    for (const { label, count } of labels) {
      const row = node("div", "ml-places__unplaced-row");
      const set = node("span", "ml-multiselect__link", "set location");
      set.addEventListener("click", () => void this.locate(label));
      append(row,
        node("span", "ml-places__unplaced-label", label),
        node("span", "ml-places__unplaced-count", `${count} ${count === 1 ? "memory" : "memories"}`),
        set);
      list.appendChild(row);
    }
    this.unplacedEl.appendChild(list);
  }

  private async locate(label: string, current?: Place): Promise<void> {
    this.map?.closePopup();
    const all = this.ctx.store.places.all();
    const centre = this.map?.getCenter();
    const near = centre && this.points.length ? { lat: centre.lat, lng: centre.lng } : all[0]?.place;
    const place = await pickPlace(this.ctx.app, label, { current, near });
    // Saving fires the place store's change event, which redraws the map.
    if (place) await this.ctx.store.places.set(label, place);
  }
}
