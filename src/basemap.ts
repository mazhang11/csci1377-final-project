import * as L from "leaflet";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import { maplibreGL } from "@maplibre/maplibre-gl-leaflet";

/**
 * The base map under the places view and the "where is …?" picker.
 *
 * Street data comes from OpenFreeMap (free, no API key, built from
 * OpenStreetMap), drawn by MapLibre with a plain, Google-Maps-like palette:
 * light land, white streets, yellow highways, blue water, soft green parks,
 * few labels. Only the area being viewed is requested.
 *
 * If WebGL or the style isn't available, it falls back to OpenStreetMap's
 * standard raster tiles.
 */

const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const ATTRIBUTION =
  '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> · © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';

const FALLBACK_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

const C = {
  land: "#f5f4f1",
  park: "#cfeacb",
  water: "#a9d3f5",
  waterText: "#4a7ca8",
  road: "#ffffff",
  roadCasing: "#dcdcdc",
  highway: "#fcd77a",
  highwayCasing: "#e9b54c",
  rail: "#d2d2d2",
  building: "#ebe9e5",
  buildingLine: "#dedbd5",
  text: "#5f6368",
  placeText: "#3c4043",
  halo: "#ffffff",
};

/** Layers that make OSM busy and Google doesn't show by default. */
const HIDE = [
  /^natural_earth$/, /^park_outline$/, /^landuse_residential$/, /^landcover_wetland$/, /^road_area_pattern$/,
  /^building-3d$/, /_hatching$/, /one_way_arrow/, /^boundary_3$/, /^boundary_disputed$/,
  /^poi_r(7|20)$/, /^poi_transit$/, /^highway-name-path$/, /^aeroway_(runway|taxiway)$/,
];

const isHighway = (id: string): boolean => /motorway/.test(id);

function restyle(layer: LayerSpecification): LayerSpecification | null {
  const id = layer.id;
  if (HIDE.some((re) => re.test(id))) return null;
  const paint = (layer as { paint?: Record<string, unknown> }).paint ?? {};
  const set = (key: string, value: unknown): void => { paint[key] = value; };

  if (layer.type === "background") set("background-color", C.land);
  else if (layer.type === "fill") {
    if (id === "water") set("fill-color", C.water);
    else if (/park|wood|grass|pitch|track|cemetery/.test(id)) { set("fill-color", C.park); set("fill-opacity", 1); set("fill-outline-color", C.park); }
    else if (/hospital|school|sand|ice|aeroway/.test(id)) { set("fill-color", "#eeece7"); set("fill-opacity", 1); }
    else if (id === "building") {
      set("fill-color", C.building);
      set("fill-outline-color", C.buildingLine);
      (layer as { minzoom?: number }).minzoom = 16;
    }
  } else if (layer.type === "line") {
    if (/^waterway/.test(id)) set("line-color", C.water);
    else if (/rail/.test(id)) set("line-color", C.rail);
    else if (/path_pedestrian/.test(id)) { set("line-color", "#ffffff"); set("line-opacity", 0.8); }
    else if (/^boundary/.test(id)) { set("line-color", "#b5b5b5"); }
    else if (/casing/.test(id)) set("line-color", isHighway(id) ? C.highwayCasing : C.roadCasing);
    else if (/^(road|bridge|tunnel)_/.test(id)) set("line-color", isHighway(id) ? C.highway : C.road);
  } else if (layer.type === "symbol") {
    if (/water/.test(id)) { set("text-color", C.waterText); set("text-halo-color", "rgba(255,255,255,.6)"); }
    else if (/^label_/.test(id)) { set("text-color", C.placeText); set("text-halo-color", C.halo); set("text-halo-width", 1.4); set("text-halo-blur", 0); }
    else if (paint["text-color"] !== undefined || /name|poi|airport/.test(id)) {
      set("text-color", C.text); set("text-halo-color", C.halo); set("text-halo-width", 1.2); set("text-halo-blur", 0);
    }
    // POI icons are what make the map look cluttered; keep only their names.
    if (/^poi_/.test(id)) {
      const layout = ((layer as { layout?: Record<string, unknown> }).layout ??= {});
      delete layout["icon-image"];
    }
  }
  if (Object.keys(paint).length) (layer as { paint?: Record<string, unknown> }).paint = paint;
  return layer;
}

let styleRequest: Promise<StyleSpecification> | undefined;

/** Fetched once per session, then restyled. */
function loadStyle(): Promise<StyleSpecification> {
  styleRequest ??= fetch(STYLE_URL)
    .then((r) => {
      if (!r.ok) throw new Error(`style ${r.status}`);
      return r.json() as Promise<StyleSpecification>;
    })
    .then((style) => ({
      ...style,
      layers: style.layers.map((l) => restyle(l)).filter((l): l is LayerSpecification => l !== null),
    }))
    .catch((error) => {
      styleRequest = undefined; // try again next time
      throw error;
    });
  return styleRequest;
}

function webglAvailable(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return !!(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function addFallback(map: L.Map): void {
  L.tileLayer(FALLBACK_URL, {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
}

/** Put the base map under a Leaflet map. */
export function addBaseMap(map: L.Map): void {
  map.attributionControl?.setPrefix(false);
  if (!webglAvailable()) {
    addFallback(map);
    return;
  }
  void loadStyle()
    .then((style) => {
      // The map may have been closed while the style loaded.
      if (!map.getContainer().isConnected) return;
      const layer = maplibreGL({ style, attributionControl: false });
      layer.addTo(map);
      // The bridge's own credit is off (it would draw MapLibre's control), so credit here.
      map.attributionControl?.addAttribution(ATTRIBUTION);
    })
    .catch((error) => {
      console.warn("in case i forget: simple map style unavailable, using standard tiles", error);
      if (map.getContainer().isConnected) addFallback(map);
    });
}
