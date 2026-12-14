import { requestUrl } from "obsidian";
import * as https from "https";

/**
 * Turning what the user types into coordinates.
 *
 * - A pasted Google Maps link is read locally: full links carry coordinates
 *   in the URL. Short share links (maps.app.goo.gl/…) are expanded with one
 *   request that only reads the redirect, nothing about the user is sent.
 * - Anything else is looked up with OpenStreetMap's free Nominatim service,
 *   which receives the typed text. Their usage policy asks for at most one
 *   request a second, so lookups only run when the user presses "find" or
 *   clicks the map, never on every keystroke.
 */

export interface GeoResult {
  lat: number;
  lng: number;
  /** Human-readable address, when known. */
  address?: string;
}

const NOMINATIM = "https://nominatim.openstreetmap.org";
// Nominatim asks clients to identify themselves; a generic app name, no user details.
const HEADERS = { "User-Agent": "icif-obsidian-plugin/0.1", "Accept-Language": "en" };

const valid = (lat: number, lng: number): boolean =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

/** "41.82, -71.40" typed directly. */
export function parseCoordinates(text: string): GeoResult | null {
  const match = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!match) return null;
  const lat = parseFloat(match[1]);
  const lng = parseFloat(match[2]);
  return valid(lat, lng) ? { lat, lng } : null;
}

const SHORT_LINK = /^https?:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\//i;

export const isLink = (text: string): boolean => /^https?:\/\//i.test(text.trim());

/**
 * Read a Google Maps URL. Returns coordinates if it has any, and the place
 * name or address from the URL (useful as the address, or to look up when
 * there are no coordinates).
 */
export function parseMapsUrl(raw: string): { coords?: GeoResult; query?: string } {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return {}; }
  const text = decodeURIComponent(url.href);

  // The pin itself: …!3d41.8268!4d-71.4025 (more precise than the camera's @).
  let coords: GeoResult | undefined;
  const pin = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(text);
  const camera = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(text);
  const found = pin ?? camera;
  if (found) coords = { lat: parseFloat(found[1]), lng: parseFloat(found[2]) };

  // ?q=…, ?query=…, ?ll=…, ?daddr=…, ?destination=…
  let query: string | undefined;
  for (const name of ["q", "query", "ll", "center", "daddr", "destination"]) {
    const value = url.searchParams.get(name);
    if (!value) continue;
    const asCoords = parseCoordinates(value);
    if (asCoords) coords = coords ?? asCoords;
    else query = query ?? value;
  }
  // /maps/place/Kabob+and+Curry/@… → the place name.
  const place = /\/place\/([^/@]+)/.exec(url.pathname);
  if (place) {
    const name = decodeURIComponent(place[1].replace(/\+/g, " "));
    const asCoords = parseCoordinates(name);
    if (asCoords) coords = coords ?? asCoords;
    else query = query ?? name;
  }
  if (coords && !valid(coords.lat, coords.lng)) coords = undefined;
  return { coords, query: query?.replace(/\+/g, " ").trim() || undefined };
}

/** Follow a short link's redirects without loading the page. Desktop only (Node). */
function expandShortLink(link: string, hops = 5): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = https.get(link, { headers: { "User-Agent": HEADERS["User-Agent"] } }, (response) => {
      response.resume(); // discard the body
      const next = response.headers.location;
      if (next && response.statusCode && response.statusCode >= 300 && response.statusCode < 400) {
        const absolute = new URL(next, link).href;
        if (hops > 0 && SHORT_LINK.test(absolute)) {
          expandShortLink(absolute, hops - 1).then(resolve, reject);
        } else {
          resolve(absolute);
        }
      } else {
        resolve(link);
      }
    });
    request.on("error", reject);
    request.setTimeout(8000, () => request.destroy(new Error("timed out")));
  });
}

/** Look up an address or place name. */
export async function geocode(query: string): Promise<GeoResult[]> {
  const url = `${NOMINATIM}/search?format=jsonv2&limit=5&q=${encodeURIComponent(query)}`;
  const response = await requestUrl({ url, headers: HEADERS });
  const results = response.json as Array<{ lat: string; lon: string; display_name: string }>;
  return results
    .map((r) => ({ lat: parseFloat(r.lat), lng: parseFloat(r.lon), address: r.display_name }))
    .filter((r) => valid(r.lat, r.lng));
}

/** The address at a point (used when the user drops the pin by hand). */
export async function reverseGeocode(lat: number, lng: number): Promise<string | undefined> {
  const url = `${NOMINATIM}/reverse?format=jsonv2&zoom=18&lat=${lat}&lon=${lng}`;
  try {
    const response = await requestUrl({ url, headers: HEADERS });
    return (response.json as { display_name?: string }).display_name;
  } catch {
    return undefined;
  }
}

/**
 * Whatever the user entered (link, coordinates or address) → candidate
 * locations, best first.
 */
export async function resolvePlace(input: string): Promise<GeoResult[]> {
  const text = input.trim();
  if (!text) return [];
  const coords = parseCoordinates(text);
  if (coords) return [coords];
  if (isLink(text)) {
    const href = SHORT_LINK.test(text) ? await expandShortLink(text) : text;
    const parsed = parseMapsUrl(href);
    if (parsed.coords) return [{ ...parsed.coords, address: parsed.query }];
    if (parsed.query) return geocode(parsed.query);
    throw new Error("That link doesn't include a location.");
  }
  return geocode(text);
}
