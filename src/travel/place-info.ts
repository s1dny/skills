// A place's card data (photos, rating, reviews, hours, contacts) and the road route between two
// points, fetched once and kept, so a map's viewers never ask Google themselves.
//
// Places come from Google Maps' own web data first: the place page names the preview request the
// Maps app makes, and that answers without a key or a charge. It is undocumented, so when it fails
// or changes shape the Places API (GOOGLE_MAPS_API_KEY) answers instead. Routes come from the
// Routes API and never change, so each is fetched once.
import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";

export type PlaceInfo = {
  id: string;
  name: string;
  /** "Buddhist temple" */
  category?: string;
  /** "2 Sanam Chai Rd, Phra Nakhon" */
  shortAddress?: string;
  address?: string;
  /** One line about the place, Google's own. */
  summary?: string;
  rating?: number;
  ratings?: number;
  /** "$$" or "฿200–400" */
  price?: string;
  phone?: string;
  website?: string;
  url: string;
  /** Opening hours by weekday, 0 Sunday: "08:00–19:30", "Closed" or "Open 24 hours". */
  hours?: string[];
  photos: Photo[];
  reviews: Review[];
  source: "maps" | "places-api";
  fetched: string;
};
/** `src` takes a size suffix: `${src}=w800-h600-k-no`. */
export type Photo = { src: string; width?: number; height?: number; author?: string; authorUrl?: string };
export type Review = {
  author: string;
  authorUrl?: string;
  avatar?: string;
  rating?: number;
  when?: string;
  text: string;
};

const browser = {
  "user-agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "accept-language": "en",
};
const mapsUrl = (id: string) => `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(id)}`;

/* ---------- Google Maps' web data ---------- */

const at = (value: unknown, ...path: number[]): any =>
  path.reduce<any>((v, k) => (Array.isArray(v) ? v[k] : undefined), value);
const two = (n: number) => String(n).padStart(2, "0");
const clock = ([h, m = 0]: number[]) => `${two(h! % 24)}:${two(m)}`;
/** Maps photo URLs end in a size (`=w203-h152-k-no`); the bare URL takes any. */
const bare = (url: string) => url.replace(/=[^/=]*$/, "");
const isPhoto = (url: unknown): url is string =>
  typeof url === "string" && /^https:\/\/lh\d\.googleusercontent\.com\/(gps-cs-s|grass-cs|p)\//.test(url);

function mapsPhoto(entry: unknown, author?: Pick<Photo, "author" | "authorUrl">): Photo | undefined {
  const url = at(entry, 6, 0);
  if (!isPhoto(url)) return;
  const [width, height] = at(entry, 6, 2) ?? [];
  return { src: bare(url), width, height, ...author };
}

/** One weekday's opening in the week the place page shows: `[name, 1–7 from Monday, date, slots]`. */
function mapsHours(week: unknown): string[] | undefined {
  if (!Array.isArray(week) || !week.length) return;
  const hours: string[] = [];
  for (const day of week) {
    const weekday = at(day, 1) % 7;
    const slots = (at(day, 3) ?? []) as [string, number[][]?][];
    const spans = slots.filter(([, span]) => Array.isArray(span) && span.length === 2);
    const text = slots.map(([t]) => t).join(", ");
    hours[weekday] =
      /24 hours/i.test(text) || (spans.length === 1 && clock(spans[0]![1]![0]!) === clock(spans[0]![1]![1]!))
        ? "Open 24 hours"
        : spans.length
          ? spans.map(([, span]) => `${clock(span![0]!)}–${clock(span![1]!)}`).join(", ")
          : /closed/i.test(text) || !text
            ? "Closed"
            : text;
  }
  return hours.length === 7 && !hours.includes(undefined as never) ? hours : undefined;
}

/** The place's data as the Google Maps web app gets it. */
export async function fromMaps(id: string): Promise<PlaceInfo> {
  const page = await fetch(`${mapsUrl(id)}&hl=en`, { headers: browser });
  if (!page.ok) throw new Error(`Google Maps place page: HTTP ${page.status}`);
  const html = await page.text();
  const preview = /\/maps\/preview\/place\?[^"]*?pb=[^"]+/
    .exec(html)?.[0]
    ?.replaceAll("&amp;", "&")
    .replaceAll("\\u0026", "&")
    .replaceAll("\\u003d", "=");
  if (!preview) throw new Error("Google Maps place page has no preview request (blocked, or the page changed)");
  const response = await fetch(`https://www.google.com${preview}`, { headers: browser });
  if (!response.ok) throw new Error(`Google Maps preview: HTTP ${response.status}`);
  const text = await response.text();
  const p = at(JSON.parse(text.slice(text.indexOf("\n") + 1)), 6);
  const name = at(p, 11);
  if (typeof name !== "string" || at(p, 78) !== id)
    throw new Error("Google Maps preview isn't this place (the data changed shape)");

  const reviews: Review[] = [];
  const reviewPhotos: Photo[] = [];
  for (const entry of at(p, 175, 9, 0, 0) ?? []) {
    const r = at(entry, 0);
    const person = at(r, 1, 4, 5);
    const author = { author: at(person, 0) as string, authorUrl: at(person, 2, 0) as string | undefined };
    for (const photo of at(r, 2, 2) ?? []) {
      const found = mapsPhoto(at(photo, 1), author);
      if (found) reviewPhotos.push(found);
    }
    const body = at(r, 2, 15, 0, 0);
    if (typeof body !== "string" || !author.author) continue;
    reviews.push({ ...author, avatar: at(person, 1), rating: at(r, 2, 0, 0), when: at(r, 1, 6), text: body });
  }
  // The gallery's "All" photos, then the place's own, then reviewers'.
  const photos = [
    ...(at(p, 171, 0) ?? []).flatMap((category: unknown) => at(category, 3) ?? []),
    ...(at(p, 51, 0) ?? []),
    ...(at(p, 72, 0) ?? []),
  ]
    .map((entry) => mapsPhoto(entry))
    .filter((photo): photo is Photo => !!photo)
    .concat(reviewPhotos);
  const seen = new Set<string>();
  const unique = photos.filter((photo) => !seen.has(photo.src) && !!seen.add(photo.src));
  const street = at(p, 2) as string[] | undefined;
  const summary = at(p, 32, 1, 1) ?? at(p, 32, 0, 1);
  return {
    id,
    name,
    category: at(p, 13, 0),
    shortAddress: street?.slice(0, 2).join(", "),
    address: at(p, 18)?.replace(`${name}, `, "") ?? street?.join(", "),
    summary: typeof summary === "string" ? summary : undefined,
    rating: at(p, 4, 7),
    ratings: at(p, 4, 8),
    price: typeof at(p, 4, 2) === "string" ? at(p, 4, 2) : undefined,
    phone: at(p, 178, 0, 0),
    website: at(p, 7, 0),
    url: mapsUrl(id),
    hours: mapsHours(at(p, 203, 0)),
    photos: unique.slice(0, 12),
    reviews: reviews.slice(0, 8),
    source: "maps",
    fetched: new Date().toISOString(),
  };
}

/* ---------- Places API (New) ---------- */

const placesFields = [
  "id",
  "displayName",
  "primaryTypeDisplayName",
  "shortFormattedAddress",
  "formattedAddress",
  "editorialSummary",
  "rating",
  "userRatingCount",
  "priceRange",
  "regularOpeningHours",
  "internationalPhoneNumber",
  "websiteUri",
  "googleMapsUri",
  "photos",
  "reviews",
];
type Point = { day: number; hour: number; minute: number };

function apiHours(periods?: { open: Point; close?: Point }[]): string[] | undefined {
  if (!periods) return;
  if (periods.length === 1 && !periods[0]!.close) return Array(7).fill("Open 24 hours");
  const hours = Array.from({ length: 7 }, () => [] as string[]);
  for (const { open, close } of periods)
    hours[open.day]!.push(`${clock([open.hour, open.minute])}–${close ? clock([close.hour, close.minute]) : "late"}`);
  return hours.map((spans) => (spans.length ? spans.join(", ") : "Closed"));
}

/** The place's data from the Places API; photos resolve to keyless googleusercontent URLs. */
export async function fromPlacesApi(id: string, key = process.env.GOOGLE_MAPS_API_KEY): Promise<PlaceInfo> {
  if (!key) throw new Error("GOOGLE_MAPS_API_KEY is not set");
  const headers = { "x-goog-api-key": key };
  const response = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(id)}?languageCode=en`, {
    headers: { ...headers, "x-goog-fieldmask": placesFields.join(",") },
  });
  const p = (await response.json()) as any;
  if (!response.ok) throw new Error(`Places API ${response.status}: ${p.error?.message ?? JSON.stringify(p)}`);
  const photos = await Promise.all(
    ((p.photos ?? []) as any[]).slice(0, 6).map(async (photo): Promise<Photo | undefined> => {
      const media = await fetch(
        `https://places.googleapis.com/v1/${photo.name}/media?maxWidthPx=1600&skipHttpRedirect=true`,
        { headers },
      );
      const uri = ((await media.json()) as { photoUri?: string }).photoUri;
      if (!media.ok || !uri) return;
      const author = photo.authorAttributions?.[0];
      return {
        src: bare(uri),
        width: photo.widthPx,
        height: photo.heightPx,
        author: author?.displayName,
        authorUrl: author?.uri,
      };
    }),
  );
  const range = p.priceRange;
  const money = (m?: { units?: string; currencyCode?: string }) =>
    m?.units
      ? new Intl.NumberFormat("en", { style: "currency", currency: m.currencyCode, maximumFractionDigits: 0 }).format(
          +m.units,
        )
      : "";
  return {
    id,
    name: p.displayName?.text ?? "",
    category: p.primaryTypeDisplayName?.text,
    shortAddress: p.shortFormattedAddress,
    address: p.formattedAddress,
    summary: p.editorialSummary?.text,
    rating: p.rating,
    ratings: p.userRatingCount,
    price: range ? [money(range.startPrice), money(range.endPrice)].filter(Boolean).join("–") || undefined : undefined,
    phone: p.internationalPhoneNumber,
    website: p.websiteUri,
    url: p.googleMapsUri ?? mapsUrl(id),
    hours: apiHours(p.regularOpeningHours?.periods),
    photos: photos.filter((photo): photo is Photo => !!photo),
    reviews: ((p.reviews ?? []) as any[])
      .filter((r) => r.text?.text)
      .map((r) => ({
        author: r.authorAttribution?.displayName ?? "",
        authorUrl: r.authorAttribution?.uri,
        avatar: r.authorAttribution?.photoUri,
        rating: r.rating,
        when: r.relativePublishTimeDescription,
        text: r.text.text,
      })),
    source: "places-api",
    fetched: new Date().toISOString(),
  };
}

/**
 * Google Maps' web data, or the Places API when that fails twice. Google now and then answers one
 * request with something else (a garbled body), and the next with the place.
 */
export async function placeInfo(id: string, key?: string): Promise<PlaceInfo> {
  let error: unknown;
  for (let attempt = 0; attempt < 2; attempt++)
    try {
      return await fromMaps(id);
    } catch (e) {
      error = e;
    }
  console.error(
    `place ${id}: Google Maps web data failed (${error instanceof Error ? error.message : error}); using the Places API`,
  );
  return fromPlacesApi(id, key);
}

/* ---------- Routes ---------- */

export type LatLng = { lat: number; lng: number };
export type Leg = { from: LatLng; to: LatLng; mode: "DRIVE" | "WALK" };
/** The key a leg's route is stored under: mode and both ends to about 10 m. */
export const legKey = ({ from, to, mode }: Leg) =>
  `${mode}:${from.lat.toFixed(4)},${from.lng.toFixed(4)}>${to.lat.toFixed(4)},${to.lng.toFixed(4)}`;

/** The road (or path) between two points, as an encoded polyline. */
export async function route(leg: Leg, key = process.env.GOOGLE_MAPS_API_KEY): Promise<string> {
  if (!key) throw new Error("GOOGLE_MAPS_API_KEY is not set");
  const point = ({ lat, lng }: LatLng) => ({ location: { latLng: { latitude: lat, longitude: lng } } });
  const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": key,
      "x-goog-fieldmask": "routes.polyline.encodedPolyline",
    },
    body: JSON.stringify({ origin: point(leg.from), destination: point(leg.to), travelMode: leg.mode }),
  });
  const json = (await response.json()) as any;
  if (!response.ok) throw new Error(`Routes API ${response.status}: ${json.error?.message ?? JSON.stringify(json)}`);
  const polyline = json.routes?.[0]?.polyline?.encodedPolyline;
  if (!polyline) throw new Error(`No ${leg.mode.toLowerCase()} route for ${legKey(leg)}`);
  return polyline;
}

/* ---------- The store ---------- */

type Trip = {
  days: {
    items: { kind: string; places?: { placeId?: string; description?: string }[]; from?: LatLng; to?: LatLng }[];
  }[];
};
/** Every place on the trip with a card, and every drive or walk leg. */
export function needs(trip: Trip) {
  const ids = new Set<string>();
  const legs = new Map<string, Leg>();
  for (const day of trip.days)
    for (const item of day.items) {
      for (const p of [item.from, ...(item.places ?? []), item.to] as { placeId?: string; description?: string }[])
        if (p?.placeId && !p.description) ids.add(p.placeId);
      if (item.from && item.to && !["flight", "train", "ferry"].includes(item.kind)) {
        const leg: Leg = { from: item.from, to: item.to, mode: item.kind === "walk" ? "WALK" : "DRIVE" };
        legs.set(legKey(leg), leg);
      }
    }
  return { ids: [...ids], legs: [...legs.values()] };
}

/** Runs `task` over `items` a few at a time, so Google sees a person browsing, not a burst. */
export async function gently<T, R>(items: T[], task: (item: T) => Promise<R>, at = 3): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(at, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await task(items[i]!);
      }
    }),
  );
  return results;
}

/**
 * Places and routes kept on disk. A place is fetched again after a week (hours and reviews
 * change); a route never is. Two asks for the same thing at once share one fetch.
 */
export class Store {
  private pending = new Map<string, Promise<unknown>>();
  constructor(
    readonly dir: string,
    readonly key?: string,
    readonly maxAge = 7 * 24 * 3600_000,
  ) {}

  private async keep(path: string, value: unknown) {
    await mkdir(join(path, ".."), { recursive: true });
    await Bun.write(`${path}.tmp`, JSON.stringify(value));
    await rename(`${path}.tmp`, path);
  }
  private once<T>(key: string, work: () => Promise<T>): Promise<T> {
    let p = this.pending.get(key) as Promise<T> | undefined;
    if (!p) {
      p = work().finally(() => this.pending.delete(key));
      this.pending.set(key, p);
    }
    return p;
  }

  /** The kept place, refetched when it is a week old (the old copy stands if that fails). */
  async place(id: string): Promise<PlaceInfo> {
    const path = join(this.dir, "places", `${id.replace(/[^\w-]/g, "_")}.json`);
    const file = Bun.file(path);
    const kept = (await file.exists()) ? ((await file.json()) as PlaceInfo) : undefined;
    if (kept && Date.now() - Date.parse(kept.fetched) < this.maxAge) return kept;
    return this.once(`place:${id}`, async () => {
      try {
        const fresh = await placeInfo(id, this.key);
        await this.keep(path, fresh);
        return fresh;
      } catch (error) {
        if (kept) return kept;
        throw error;
      }
    });
  }
  /** The kept place, if there is one, without fetching. */
  async keptPlace(id: string): Promise<PlaceInfo | undefined> {
    const file = Bun.file(join(this.dir, "places", `${id.replace(/[^\w-]/g, "_")}.json`));
    return (await file.exists()) ? ((await file.json()) as PlaceInfo) : undefined;
  }

  /** The leg's route; a leg with no route (across water, say) is kept as "" and drawn straight. */
  async route(leg: Leg): Promise<string> {
    const k = legKey(leg);
    const path = join(this.dir, "routes", `${new Bun.CryptoHasher("sha1").update(k).digest("hex")}.json`);
    const file = Bun.file(path);
    if (await file.exists()) return ((await file.json()) as { polyline: string }).polyline;
    return this.once(`route:${k}`, async () => {
      let polyline = "";
      try {
        polyline = await route(leg, this.key);
      } catch (error) {
        console.error(`route ${k}: ${error instanceof Error ? error.message : error}`);
        if (!/^No .* route/.test(error instanceof Error ? error.message : "")) throw error;
      }
      await this.keep(path, { key: k, polyline });
      return polyline;
    });
  }

  /** Every route the trip draws, by legKey; legs that fail are left out and drawn straight. */
  async routes(trip: Trip): Promise<Record<string, string>> {
    const { legs } = needs(trip);
    const found = await gently(legs, (leg) => this.route(leg).catch(() => ""));
    return Object.fromEntries(legs.map((leg, i) => [legKey(leg), found[i]!]).filter(([, p]) => p));
  }
  /** Every place on the trip, by place id; places that fail are left out. */
  async places(trip: Trip): Promise<Record<string, PlaceInfo>> {
    const { ids } = needs(trip);
    const found = await gently(ids, (id) =>
      this.place(id).catch((error: unknown) => {
        console.error(`place ${id}: ${error instanceof Error ? error.message : error}`);
        return undefined;
      }),
    );
    return Object.fromEntries(ids.map((id, i) => [id, found[i]]).filter(([, p]) => p));
  }
}
