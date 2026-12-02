/// <reference types="google.maps" />
export {}; // a module: it awaits at the top level

// See references/map.md for every trip.json field.
type Place = {
  name: string;
  detail?: string;
  placeId?: string;
  lat: number;
  lng: number;
  country?: string;
  description?: string;
};
type Item = {
  kind: string;
  name: string;
  time?: string;
  detail?: string;
  price?: string;
  /** Not shown on the map; booked items are never replaced. */
  booking?: "booked" | "to book";
  suggest?: boolean;
  endOfDay?: boolean;
  /** Where the item falls in its day's plan; worked out from the item when absent. */
  slot?: "start" | "mid" | "end";
  /** Keeps a pick attached to this item when items around it are added or removed. */
  pickKey?: string;
  choice?: string;
  /** Older trips: an `id` target that a suggestion `replaces`, imported as a shared `choice`. */
  id?: string;
  replaces?: string;
  why?: string;
  places?: Place[];
  from?: Place;
  to?: Place;
};
type DayLocation = { name: string; country: string };
type Day = { date?: string; title?: string; place: string; country: string; locations?: DayLocation[]; items: Item[] };
/** A place card's data, as src/travel/place-info.ts keeps it. */
type PlaceInfo = {
  id: string;
  name: string;
  category?: string;
  shortAddress?: string;
  address?: string;
  summary?: string;
  rating?: number;
  ratings?: number;
  price?: string;
  phone?: string;
  website?: string;
  url: string;
  hours?: string[];
  photos: { src: string; author?: string; authorUrl?: string }[];
  reviews: { author: string; authorUrl?: string; avatar?: string; rating?: number; when?: string; text: string }[];
};
type Trip = {
  title: string;
  subtitle?: string;
  days: Day[];
  /** Drive and walk legs' roads, by leg key, as encoded polylines. */
  routes?: Record<string, string>;
  /** Place cards, by place id, in a map built to one file. */
  placeData?: Record<string, PlaceInfo>;
};

// The page carries the trip: `travel map build` writes it into the file with its routes and
// place cards; the site writes it in with its routes and serves place cards from data-places.
// With data-api, picks are shared on the site; without, they stay in this browser.
const tripTag = document.getElementById("trip-data")!;
const trip = JSON.parse(tripTag.textContent!) as Trip;
const mapsKey = tripTag.dataset.key;
const api = tripTag.dataset.api;
const placesApi = tripTag.dataset.places;

// Country colours avoid the Gemini blue reserved for AI suggestions.
const vivid = ["#00acc1", "#fb8c00", "#3949ab", "#d81b60", "#00897b", "#f4b400", "#6d4c41", "#546e7a"];
// Each kind's emoji and Google Maps category colour (the tint behind it, and its pin).
const transit = "#5b6b7d";
const food = "#e8710a";
const sights = "#12939a";
const nature = "#188038";
const water = "#1a73a8";
const kinds: Record<string, [emoji: string, color: string]> = {
  flight: ["✈️", transit],
  train: ["🚆", transit],
  ferry: ["⛴️", transit],
  boat: ["🚤", water],
  drive: ["🚗", transit],
  walk: ["🚶", transit],
  stay: ["🛏️", "#c5487b"],
  beach: ["🏖️", water],
  hike: ["🥾", nature],
  sight: ["🏛️", sights],
  museum: ["🏺", sights],
  mosque: ["🕌", "#6a6fb3"],
  church: ["⛪", "#6a6fb3"],
  castle: ["🏰", sights],
  view: ["🌅", nature],
  park: ["🌳", nature],
  village: ["🏘️", sights],
  market: ["🛍️", "#5a64c8"],
  food: ["🍽️", food],
  cafe: ["☕", food],
  bar: ["🍸", food],
  bath: ["🛁", water],
  tour: ["🧭", sights],
  event: ["⭐", "#a142f4"],
  eclipse: ["🌑", "#3c4043"],
  dive: ["🤿", water],
  stars: ["🌌", "#3c4043"],
};
const kindOf = (kind: string) => kinds[kind] ?? ["📍", "#ea4335"];
const moving = new Set(["flight", "train", "ferry", "drive", "walk"]);
const activityKinds = new Set([
  "boat",
  "beach",
  "hike",
  "sight",
  "museum",
  "mosque",
  "church",
  "castle",
  "view",
  "park",
  "village",
  "market",
  "food",
  "cafe",
  "bar",
  "bath",
  "tour",
  "eclipse",
  "dive",
  "stars",
]);

const esc = (value = "") =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const icon = (name: string, cls = "") => `<span class="ms${cls ? ` ${cls}` : ""}" aria-hidden="true">${name}</span>`;
const flag = (code: string) =>
  /^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0))) : "";
const parseDate = (d: string) => new Date(`${d}T00:00:00Z`);
const fmt = (d: string, o: Intl.DateTimeFormatOptions) =>
  parseDate(d).toLocaleDateString("en-AU", { timeZone: "UTC", ...o });
const localToday = (() => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
})();

// Countries in order of first appearance; each gets the next Vivid colour.
const countries: string[] = [];
const addCountry = (c?: string) => c && !countries.includes(c) && countries.push(c);
for (const day of trip.days) addCountry(day.country);
for (const day of trip.days)
  for (const item of day.items) for (const p of [...(item.places ?? []), item.from, item.to]) addCountry(p?.country);
for (const day of trip.days) for (const p of day.locations ?? []) addCountry(p.country);
const colorOf = (c: string) => vivid[countries.indexOf(c) % vivid.length] ?? vivid[0]!;

// Item keys and the options picked: on the site, shared by everyone on the trip; from a file, in
// this browser.
const keyOf = new Map<Item, string>();
const dayOf = new Map<Item, number>();
const storeKey = `trip:${trip.title}:picked`;
async function loadPicks(): Promise<string[]> {
  if (!api) return JSON.parse(localStorage.getItem(storeKey) ?? "[]");
  const response = await fetch(`${api}/picks`);
  if (!response.ok) throw new Error(`Loading picks: HTTP ${response.status}`);
  return ((await response.json()) as { picked: string[] }).picked;
}
const picked = new Set<string>(await loadPicks());
trip.days.forEach((day, dayIndex) => {
  const byId = new Map(day.items.filter((item) => item.id).map((item) => [item.id!, item]));
  for (const item of day.items) {
    const target = item.replaces ? byId.get(item.replaces) : undefined;
    if (target) target.choice = item.choice = target.choice ?? item.choice ?? target.name;
  }
  day.items = day.items.flatMap((item, itemIndex) => {
    const optionalByDefault = item.suggest === undefined && activityKinds.has(item.kind);
    if (optionalByDefault) item.suggest = true;
    const positionKey = `${dayIndex}:${itemIndex}`;
    const itemKey = item.pickKey ?? (optionalByDefault ? `activity:${positionKey}` : positionKey);
    const places = item.places ?? [];
    if (places.length <= 1 || item.from || item.to) {
      keyOf.set(item, itemKey);
      dayOf.set(item, dayIndex);
      return [item];
    }

    const wasPicked = !!item.suggest && picked.delete(itemKey);
    return places.map((place, index) => {
      const stop: Item = { ...item, name: place.name, places: [place] };
      if (index > 0) {
        delete stop.time;
        delete stop.detail;
        delete stop.why;
        delete stop.price;
      }
      if (place.detail) stop.detail = place.detail;
      const stopKey = `${itemKey}:place:${index}`;
      keyOf.set(stop, stopKey);
      dayOf.set(stop, dayIndex);
      if (wasPicked && (!item.choice || index === 0)) picked.add(stopKey);
      return stop;
    });
  });
});
/** Keeps one pick per `choice` group: two people can pick in the same group at once. */
function oneChoiceEach() {
  for (const day of trip.days) {
    const selectedChoices = new Map<string, string>();
    for (const item of day.items) {
      if (!item.suggest || !item.choice) continue;
      const itemKey = keyOf.get(item)!;
      if (!picked.has(itemKey)) continue;
      const previous = selectedChoices.get(item.choice);
      if (previous) picked.delete(previous);
      selectedChoices.set(item.choice, itemKey);
    }
  }
}
oneChoiceEach();
const isPicked = (item: Item) => picked.has(keyOf.get(item)!);
function togglePick(item: Item) {
  const k = keyOf.get(item)!;
  const add: string[] = [];
  const remove: string[] = [];
  if (picked.has(k)) remove.push(k);
  else {
    add.push(k);
    // Picking one option of a group unpicks the others.
    if (item.choice)
      for (const other of trip.days[dayOf.get(item)!]!.items)
        if (other !== item && other.choice === item.choice && picked.has(keyOf.get(other)!))
          remove.push(keyOf.get(other)!);
  }
  for (const r of remove) picked.delete(r);
  for (const a of add) picked.add(a);
  refresh();
  if (!api) return localStorage.setItem(storeKey, JSON.stringify([...picked]));
  // Only the change is sent, so two people picking on different days never undo each other.
  fetch(`${api}/picks`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ add, remove }),
  })
    .then((response) => {
      if (!response.ok) throw new Error(`Saving picks: HTTP ${response.status}`);
    })
    .catch((error: unknown) => {
      console.error(error);
      alert("That pick didn’t save. The plan now shows what is saved.");
      reloadPicks();
    });
}
/** Replaces the picks with the saved ones, after someone else picks or a save fails. */
function showPicks(keys: string[]) {
  picked.clear();
  for (const k of keys) picked.add(k);
  oneChoiceEach();
  refresh();
}
const reloadPicks = () => loadPicks().then(showPicks, (error: unknown) => console.error(error));

/* ---------- The trip's header ---------- */
{
  const dates = trip.days
    .map((day) => day.date)
    .filter((d): d is string => !!d)
    .sort();
  const [first, last] = [dates[0], dates.at(-1)];
  const range =
    first && last
      ? `${fmt(first, { day: "numeric", month: "short", ...(first.slice(0, 4) === last.slice(0, 4) ? {} : { year: "numeric" }) })} – ${fmt(last, { day: "numeric", month: "short", year: "numeric" })}`
      : "";
  const meta = [trip.subtitle, [range, `${trip.days.length} days`].filter(Boolean).join(" · ")].filter(Boolean);
  // On the site, the arrow goes back to every trip.
  document.getElementById("trip-head")!.innerHTML = `
    ${api ? `<a class="icon-btn" href="/" aria-label="All trips" title="All trips">${icon("arrow_back")}</a>` : ""}
    <div><h1>${esc(trip.title)}</h1>${meta.map((m) => `<div class="meta">${esc(m)}</div>`).join("")}</div>`;
  document.title = trip.title;
}

// Google's bootstrap loader: the script defines google.maps.importLibrary once it has loaded.
if (!mapsKey) throw new Error("No Maps key; build with `bun run travel map build <folder>`.");
const mapsLoaded = new Promise<void>((resolve, reject) => {
  const callback = "__tripMapsLoaded";
  (window as unknown as Record<string, () => void>)[callback] = resolve;
  const script = document.createElement("script");
  script.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({ key: mapsKey, v: "weekly", loading: "async", callback })}`;
  script.onerror = () => reject(new Error("The Google Maps JavaScript API couldn’t load."));
  document.head.append(script);
});
await mapsLoaded;
const importLibrary = google.maps.importLibrary;
// Only the map itself comes from Google here: places and routes arrive with the trip.
const [{ Map: GoogleMap, Polyline }, { AdvancedMarkerElement }, { LatLngBounds }, { spherical, encoding }] =
  await Promise.all([
    importLibrary("maps") as Promise<google.maps.MapsLibrary>,
    importLibrary("marker") as Promise<google.maps.MarkerLibrary>,
    importLibrary("core") as Promise<google.maps.CoreLibrary>,
    importLibrary("geometry") as Promise<google.maps.GeometryLibrary>,
  ]);

const mapElement = document.getElementById("map")!;
const map = new GoogleMap(mapElement, {
  mapId: "DEMO_MAP_ID",
  mapTypeId: "hybrid",
  streetViewControl: false,
  fullscreenControl: false,
  clickableIcons: false,
});
const updateOverview = () => {
  mapElement.classList.toggle("map-overview", (map.getZoom() ?? 0) < 9);
};
map.addListener("zoom_changed", updateOverview);
updateOverview();

/* ---------- Right panel: the place card ---------- */
// Built from the place's kept data (Google Maps' own, fetched once by the site or the build), not
// Google's card widget, so it looks like the rest of the page and costs nothing to open.
const placePanel = document.getElementById("place")!;
const placeBody = document.getElementById("place-body")!;
document.getElementById("place-close")!.onclick = () => (placePanel.hidden = true);
const placeData = new Map<string, Promise<PlaceInfo>>();
function fetchPlace(id: string) {
  let request = placeData.get(id);
  if (!request) {
    const inline = trip.placeData?.[id];
    request = inline
      ? Promise.resolve(inline)
      : placesApi
        ? fetch(`${placesApi}/${encodeURIComponent(id)}`).then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return response.json() as Promise<PlaceInfo>;
          })
        : Promise.reject(new Error("This map has no place details; build it again."));
    // A failed fetch is tried again the next time the place opens.
    request.catch(() => placeData.delete(id));
    placeData.set(id, request);
  }
  return request;
}
/** A day's places are fetched when it opens, so each card is ready by the time it's clicked. */
function preloadPlace(p: Place) {
  if (p.description || !p.placeId) return;
  fetchPlace(p.placeId).catch((error: unknown) => console.error("place", p.placeId, error));
}

// Google photo URLs take a size: fit within w×h, JPEG. Google refuses them with another site as
// the referrer, so every photo is fetched without one (the Maps key itself still needs it).
const photoUrl = (src: string, w: number, h: number) => `${src}=w${w}-h${h}-k-no-rj`;
const starRow = (rating: number) =>
  `<span class="stars" aria-label="${rating.toFixed(1)} stars">${[1, 2, 3, 4, 5]
    .map((n) => (rating >= n - 0.25 ? icon("star") : rating >= n - 0.75 ? icon("star_half") : icon("star", "off")))
    .join("")}</span>`;
const compact = (n: number) => new Intl.NumberFormat("en-AU", { notation: "compact" }).format(n);
const grouped = (n: number) => new Intl.NumberFormat("en-AU").format(n);
const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

function placeCard(place: PlaceInfo, date?: string) {
  // One tall photo and up to three beside it.
  const photos = place.photos.slice(0, 4);
  const weekday = date ? parseDate(date).getUTCDay() : undefined;
  const hours = place.hours;
  const hoursLabel = date ? fmt(date, { weekday: "short", day: "numeric", month: "short" }) : "Hours";
  const hoursThen = hours && weekday !== undefined ? hours[weekday] : undefined;
  const reviews = place.reviews.slice(0, 5);
  const sub = [place.category, place.price].filter(Boolean).join(" · ");
  // Monday first, as Google lists them.
  const week = [1, 2, 3, 4, 5, 6, 0];
  const card = document.createElement("article");
  card.className = "place-card";
  card.innerHTML = `
    ${
      photos.length
        ? `<div class="place-photos n${photos.length}">${photos
            .map(
              (photo, index) =>
                `<button type="button" class="place-photo" data-index="${index}" aria-label="Photo ${index + 1} of ${place.photos.length}"><img src="${esc(index ? photoUrl(photo.src, 400, 340) : photoUrl(photo.src, 880, 800))}" alt="" referrerpolicy="no-referrer" ${index ? 'loading="lazy"' : ""} /></button>`,
            )
            .join("")}
          ${place.photos.length > 1 ? `<button type="button" class="see-photos">${icon("photo_library")}${place.photos.length} photos</button>` : ""}
        </div>`
        : ""
    }
    <header class="place-head">
      <h2>${esc(place.name)}</h2>
      ${sub ? `<div class="place-sub">${esc(sub)}</div>` : ""}
      ${place.summary ? `<p class="place-summary">${esc(place.summary)}</p>` : ""}
    </header>
    <div class="place-facts">${
      hours
        ? `<div class="place-fact"><small>${icon("schedule")}${esc(hoursLabel)}</small><span class="value ${hoursThen === "Closed" ? "closed" : "open"}">${esc(hoursThen ?? "See hours")}</span></div>`
        : ""
    }${
      place.rating
        ? `<div class="place-fact"><small>${icon("star")}Rating</small><span class="value">${place.rating.toFixed(1)} ${starRow(place.rating)}</span>${place.ratings ? `<span class="muted">${compact(place.ratings)} reviews</span>` : ""}</div>`
        : ""
    }</div>
    <div class="place-chips">
      <a class="chip fill" href="${esc(place.url)}" target="_blank" rel="noopener">${icon("map")}Open in Google Maps</a>
      ${place.website ? `<a class="chip" href="${esc(place.website)}" target="_blank" rel="noopener">${icon("language")}Website</a>` : ""}
      ${place.phone ? `<a class="chip" href="tel:${esc(place.phone.replace(/\s/g, ""))}">${icon("call")}Call</a>` : ""}
    </div>
    <ul class="place-info">
      ${place.address ? `<li>${icon("location_on")}<span>${esc(place.address)}</span></li>` : ""}
      ${
        hours
          ? `<li>${icon("schedule")}<details class="place-more"><summary>Opening hours ${icon("expand_more")}</summary><table class="place-hours">${week
              .map(
                (d) =>
                  `<tr${d === weekday ? ' class="today"' : ""}><td>${weekdays[d]}</td><td>${esc(hours[d] ?? "")}</td></tr>`,
              )
              .join("")}</table></details></li>`
          : ""
      }
      ${place.website ? `<li>${icon("language")}<a href="${esc(place.website)}" target="_blank" rel="noopener">${esc(hostOf(place.website))}</a></li>` : ""}
      ${place.phone ? `<li>${icon("call")}<a href="tel:${esc(place.phone.replace(/\s/g, ""))}">${esc(place.phone)}</a></li>` : ""}
    </ul>
    ${
      reviews.length
        ? `<section class="place-reviews"><h3>Reviews${place.ratings ? ` <span class="muted">· ${grouped(place.ratings)}</span>` : ""}</h3>${reviews
            .map(
              (review) => `<div class="review">
          <div class="review-head">
            ${review.avatar ? `<img class="avatar" src="${esc(review.avatar)}" alt="" referrerpolicy="no-referrer" />` : `<span class="avatar">${esc(review.author.slice(0, 1).toUpperCase())}</span>`}
            <b>${esc(review.author)}</b>
            <span class="review-meta">${review.rating ? starRow(review.rating) : ""}${esc(review.when ?? "")}</span>
          </div>
          <p>${esc(review.text)}</p>
        </div>`,
            )
            .join("")}</section>`
        : ""
    }
    <p class="place-source">Photos, reviews and hours from Google Maps</p>`;
  for (const button of card.querySelectorAll<HTMLButtonElement>(".place-photo"))
    button.onclick = () => openPhoto(place.photos, Number(button.dataset.index));
  const all = card.querySelector<HTMLButtonElement>(".see-photos");
  if (all) all.onclick = (event) => (event.stopPropagation(), openGallery(place, card));
  // A review opens to its full text when clicked.
  for (const review of card.querySelectorAll<HTMLElement>(".review"))
    review.onclick = () => review.classList.toggle("open");
  return card;
}

// "N photos" swaps the card for every photo in a grid; ← (or Escape) goes back to the card.
let gallery: { card: HTMLElement; scroll: number } | undefined;
function openGallery(place: PlaceInfo, card: HTMLElement) {
  gallery = { card, scroll: placeBody.scrollTop };
  const view = document.createElement("section");
  view.className = "gallery";
  view.innerHTML = `
    <header class="gallery-head">
      <button type="button" class="icon-btn gallery-back" aria-label="Back to ${esc(place.name)}">${icon("arrow_back")}</button>
      <div><h2>Photos</h2><div class="muted">${esc(place.name)}</div></div>
    </header>
    <div class="gallery-grid">${place.photos
      .map(
        (photo, index) =>
          `<button type="button" class="gallery-photo${index % 5 === 0 ? " wide" : ""}" data-index="${index}" aria-label="Photo ${index + 1} of ${place.photos.length}"><img src="${esc(photoUrl(photo.src, index % 5 === 0 ? 880 : 440, index % 5 === 0 ? 560 : 440))}" alt="" referrerpolicy="no-referrer" loading="lazy" /></button>`,
      )
      .join("")}</div>`;
  view.querySelector<HTMLButtonElement>(".gallery-back")!.onclick = closeGallery;
  for (const button of view.querySelectorAll<HTMLButtonElement>(".gallery-photo"))
    button.onclick = () => openPhoto(place.photos, Number(button.dataset.index));
  placeBody.replaceChildren(view);
  placeBody.scrollTop = 0;
}
function closeGallery() {
  if (!gallery) return;
  placeBody.replaceChildren(gallery.card);
  placeBody.scrollTop = gallery.scroll;
  gallery = undefined;
}

// Photos open full size over the page; ← and → step through them, Escape closes.
const lightbox = document.getElementById("lightbox")!;
let lightboxPhotos: PlaceInfo["photos"] = [];
let lightboxIndex = 0;
function openPhoto(photos: PlaceInfo["photos"], index: number) {
  lightboxPhotos = photos;
  lightboxIndex = (index + photos.length) % photos.length;
  const photo = photos[lightboxIndex]!;
  const many = photos.length > 1;
  lightbox.innerHTML = `
    <div class="lb-bar"><span>${many ? `${lightboxIndex + 1} of ${photos.length}` : ""}</span>
      <button class="icon-btn lb-close" aria-label="Close">${icon("close")}</button></div>
    ${many ? `<button class="icon-btn lb-nav" data-step="-1" aria-label="Previous photo">${icon("chevron_left")}</button>` : "<span></span>"}
    <img src="${esc(photoUrl(photo.src, 2048, 1536))}" alt="" referrerpolicy="no-referrer" />
    ${many ? `<button class="icon-btn lb-nav" data-step="1" aria-label="Next photo">${icon("chevron_right")}</button>` : "<span></span>"}
    <div class="lb-foot">${photo.author ? `<a class="credit" href="${esc(photo.authorUrl ?? "#")}" target="_blank" rel="noopener">Photo: ${esc(photo.author)}</a>` : ""}</div>`;
  lightbox.hidden = false;
}
lightbox.onclick = (event) => {
  const target = event.target as HTMLElement;
  const step = target.closest<HTMLElement>("[data-step]");
  if (step) openPhoto(lightboxPhotos, lightboxIndex + Number(step.dataset.step));
  else if (target === lightbox || target.closest(".lb-close") || target.classList.contains("lb-bar"))
    lightbox.hidden = true;
};

const skeleton = `<div class="skeleton" role="status" aria-label="Loading"><i class="s-photo"></i><i class="s-title"></i><i class="s-line"></i><div class="s-tiles"><i></i><i></i></div></div>`;
let shownPlace: string | undefined;
function showPlace(p: Place, date?: string) {
  if (!p.description && !p.placeId) return;
  placePanel.hidden = false;
  const shown = `${p.placeId ?? p.name}@${date ?? ""}`;
  if (shownPlace === shown && placeBody.firstChild) return;
  shownPlace = shown;
  gallery = undefined;
  placeBody.scrollTop = 0;
  if (p.description) {
    placeBody.innerHTML = `<div class="authored"><h2>${esc(p.name)}</h2>${p.description}</div>`;
    return;
  }
  placeBody.innerHTML = skeleton;
  fetchPlace(p.placeId!).then(
    (place) => {
      if (shownPlace === shown) placeBody.replaceChildren(placeCard(place, date));
    },
    (error: unknown) => {
      console.error("place", p.placeId, error);
      if (shownPlace === shown)
        placeBody.innerHTML = `<div class="place-status" role="status">Details for ${esc(p.name)} couldn’t load. <a href="https://www.google.com/maps/place/?q=place_id:${esc(p.placeId)}" target="_blank" rel="noopener">Open in Google Maps</a></div>`;
    },
  );
}

/* ---------- Map layers ---------- */
type Layer = { dim(on: boolean): void; select(on: boolean): void; pick?(on: boolean): void };
const layers = new Map<Item, Layer[]>();
const rows = new Map<Item, HTMLElement>();
const all = new LatLngBounds();
const placesOf = (item: Item) => [item.from, ...(item.places ?? []), item.to].filter((p): p is Place => !!p);
const fit = (ps: Place[]) => {
  if (!ps.length) return;
  if (ps.length === 1) return (map.panTo(ps[0]!), map.setZoom(Math.max(map.getZoom() ?? 0, 14)));
  const b = new LatLngBounds();
  for (const p of ps) b.extend(p);
  map.fitBounds(b, 80);
};

const pinShape = `<svg viewBox="0 0 30 38" aria-hidden="true"><path d="M15 1.5C7.5 1.5 1.5 7.4 1.5 14.8c0 9.8 13.5 21.7 13.5 21.7s13.5-11.9 13.5-21.7C28.5 7.4 22.5 1.5 15 1.5z"/></svg>`;
function marker(item: Item, p: Place) {
  const [glyph, color] = kindOf(item.kind);
  const pin = document.createElement("div");
  pin.className = item.suggest ? "map-pin option" : "map-pin";
  pin.style.setProperty("--k", color);
  pin.innerHTML = `${pinShape}<span class="map-pin-glyph" aria-hidden="true">${glyph}</span>`;
  const m = new AdvancedMarkerElement({
    map,
    position: p,
    title: p.name,
    content: pin,
    gmpClickable: true,
  });
  m.addEventListener("gmp-click", () => {
    showPlace(p, trip.days[dayOf.get(item)!]?.date);
    dayLists[dayOf.get(item)!]?.setExpanded(true);
    const row = rows.get(item);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
    select(row);
  });
  all.extend(p);
  let dimmed = false;
  let selected = false;
  const updateMarker = () => {
    m.style.opacity = dimmed && !selected ? "0.4" : "";
    m.zIndex = selected ? 1000 : null;
    pin.classList.toggle("selected", selected);
  };
  return {
    dim: (on: boolean) => {
      dimmed = on;
      updateMarker();
    },
    select: (on: boolean) => {
      selected = on;
      updateMarker();
    },
    pick: (on: boolean) => pin.classList.toggle("option", !on),
  };
}

/** The key a leg's road is kept under, as src/travel/place-info.ts makes it. */
const legKey = (a: Place, b: Place, mode: string) =>
  `${mode}:${a.lat.toFixed(4)},${a.lng.toFixed(4)}>${b.lat.toFixed(4)},${b.lng.toFixed(4)}`;

function line(item: Item, country: string): Layer | undefined {
  const { from: a, to: b, kind } = item;
  if (!a || !b) return;
  const color = colorOf(b.country ?? country);
  const opacity = item.suggest ? 0.65 : 1;
  const dash = (path: string, scale: number, repeat: string, stroke: string) => ({
    icon: { path, strokeOpacity: opacity, strokeColor: stroke, scale },
    offset: "0",
    repeat,
  });
  let polys: google.maps.Polyline[] = [];
  let dimmed = false;
  let selected = false;
  const straight = (icons: google.maps.IconSequence[], geodesic = true) =>
    (polys = [new Polyline({ map, path: [a, b], geodesic, strokeOpacity: 0, icons })]);
  if (kind === "flight") {
    straight([dash("M 0,-1 0,1", 2.5, "14px", "#fff")]);
    // ✈️ at the arc's midpoint, turned to the flight's heading.
    const mid = spherical.interpolate(a, b, 0.5);
    // The wrapper centres the plane on the point; only the inner glyph rotates, so the turn can't shift it off the arc.
    const el = document.createElement("div");
    el.className = "plane";
    el.innerHTML = "<span>✈️</span>";
    // The emoji itself points north-east.
    (el.firstElementChild as HTMLElement).style.rotate = `${spherical.computeHeading(mid, b) - 45}deg`;
    new AdvancedMarkerElement({ map, position: mid, content: el, zIndex: -1 });
  } else if (kind === "train")
    straight(
      [
        {
          icon: {
            path: 0 /* SymbolPath.CIRCLE */,
            fillColor: color,
            fillOpacity: opacity,
            strokeWeight: 0,
            scale: 2.5,
          },
          repeat: "10px",
        },
      ],
      false,
    );
  else if (kind === "ferry") straight([dash("M 0,-1 0,1", 2.5, "12px", "#8ab4f8")], false);
  else {
    // The road comes with the trip; a leg without one (no road, or not fetched yet) is drawn straight.
    const road = trip.routes?.[legKey(a, b, kind === "walk" ? "WALK" : "DRIVE")];
    if (road)
      polys = [
        new Polyline({
          map,
          path: encoding.decodePath(road),
          strokeColor: color,
          strokeWeight: 5,
          strokeOpacity: 0.9 * opacity,
        }),
      ];
    else straight([dash("M 0,-1 0,1", 2.5, "10px", color)], false);
  }
  const layer = {
    dim: (on: boolean) => {
      dimmed = on;
      const f = selected ? 1 / opacity : on ? 0.35 : 1;
      for (const p of polys) {
        p.setOptions({ zIndex: selected ? 1000 : 0 });
        const icons = p.get("icons") as google.maps.IconSequence[] | undefined;
        if (!icons?.length) p.setOptions({ strokeOpacity: 0.9 * opacity * f, strokeWeight: selected ? 9 : 5 });
        else
          p.setOptions({
            icons: icons.map((s) => {
              const i = s.icon as google.maps.Symbol;
              return {
                ...s,
                icon: {
                  ...i,
                  scale: selected ? 4 : 2.5,
                  strokeOpacity: i.strokeWeight === 0 ? 0 : opacity * f,
                  fillOpacity: i.fillOpacity ? opacity * f : 0,
                },
              };
            }),
          });
      }
    },
    select: (on: boolean) => {
      selected = on;
      layer.dim(dimmed);
    },
  };
  return layer;
}

/* ---------- Left panel: timeline ---------- */
const timeline = document.getElementById("timeline")!;
let active: HTMLElement | undefined;
let activeItem: Item | undefined;
function select(row?: HTMLElement) {
  active?.classList.remove("active");
  if (activeItem) for (const layer of layers.get(activeItem) ?? []) layer.select(false);
  active = row;
  row?.classList.add("active");
  activeItem = row ? itemsByRow.get(row) : undefined;
  if (activeItem) for (const layer of layers.get(activeItem) ?? []) layer.select(true);
}
const itemsByRow = new WeakMap<HTMLElement, Item>();

function itemRow(item: Item, country: string) {
  const row = document.createElement("div");
  row.className = item.suggest ? "item suggestion" : "item";
  const ps = placesOf(item);
  const single = item.places?.length === 1 ? item.places[0] : !moving.has(item.kind) ? ps[0] : undefined;
  const detail = esc([item.time, item.detail, item.why].filter(Boolean).join(" · "));
  const [glyph, color] = kindOf(item.kind);
  row.style.setProperty("--k", color);
  row.innerHTML = `
    <span class="icon" aria-hidden="true">${glyph}</span>
    <span class="body">
      <span class="line1"><span class="name" title="${esc(item.name)}">${esc(item.name)}</span>${item.price ? `<span class="price">${esc(item.price)}</span>` : ""}</span>
      ${detail ? `<span class="detail" title="${detail}">${detail}</span>` : ""}
      ${item.booking === "to book" ? `<span class="booking to-book">To book</span>` : ""}
    </span>`;
  if (item.suggest) {
    const pick = document.createElement("button");
    pick.className = "pick";
    pick.onclick = (e) => (e.stopPropagation(), togglePick(item));
    row.append(pick);
  }
  row.tabIndex = 0;
  row.onclick = () => {
    select(row);
    fit(ps);
    if (single && (single.placeId || single.description)) showPlace(single, trip.days[dayOf.get(item)!]?.date);
  };
  row.onkeydown = (e) => e.key === "Enter" && row.click();
  rows.set(item, row);
  itemsByRow.set(row, item);
  const ls: Layer[] = ps.map((p) => marker(item, p));
  const l = line(item, country);
  if (l) ls.push(l);
  layers.set(item, ls);
  return row;
}

// Each day lists its plan, then its AI options. Picking an option (+ → ✓) moves it into the plan.
const dayLists: {
  day: Day;
  plan: HTMLElement;
  options: HTMLElement;
  head: HTMLElement;
  setExpanded: (expanded: boolean) => void;
}[] = [];
for (const [index, day] of trip.days.entries()) {
  const section = document.createElement("section");
  section.className = "day";
  const head = document.createElement("button");
  head.type = "button";
  head.className = "day-head";
  const date = day.date ? fmt(day.date, { weekday: "short", day: "numeric", month: "short" }) : `Day ${index + 1}`;
  const locations = day.locations?.length
    ? day.locations
    : day.place.split("→").map((name) => ({ name: name.trim(), country: day.country }));
  const pills = locations
    .map(
      ({ name, country }, position) => `<span class="day-location">
    ${position ? icon("chevron_right", "day-route-arrow") : ""}
    <span class="day-where" style="--c:${colorOf(country)}"><span>${flag(country)}</span><span>${esc(name)}</span></span>
  </span>`,
    )
    .join("");
  head.innerHTML = `<span class="day-title">
      <span class="day-when">${esc(date)}</span>${day.date === localToday ? '<span class="day-today">Today</span>' : ""}
      <span class="day-locations">${pills}</span>
      ${day.title ? `<span class="day-sub">${esc(day.title)}</span>` : ""}
    </span>${icon("expand_more", "day-chevron")}`;
  const content = document.createElement("div");
  content.className = "day-content";
  content.id = `day-content-${index + 1}`;
  head.setAttribute("aria-controls", content.id);
  const setExpanded = (expanded: boolean) => {
    content.hidden = !expanded;
    head.setAttribute("aria-expanded", String(expanded));
    if (expanded) for (const place of day.items.flatMap(placesOf)) preloadPlace(place);
  };
  setExpanded(false);
  head.onclick = () => {
    const expanded = content.hidden === true;
    setExpanded(expanded);
    if (expanded) fit(day.items.flatMap(placesOf));
  };
  const plan = document.createElement("div");
  plan.className = "items";
  const options = document.createElement("div");
  options.className = "options";
  content.append(plan, options);
  section.append(head, content);
  timeline.append(section);
  for (const item of day.items) itemRow(item, day.country);
  dayLists.push({ day, plan, options, head, setExpanded });
}

const optionsHead = () => {
  const head = document.createElement("div");
  head.className = "options-head";
  head.innerHTML = `${icon("auto_awesome")}<span>Ideas for this day</span>`;
  return head;
};

/**
 * A day's plan in order: morning legs first, evening legs last, and everything else, picked
 * options included, between. An item can say `slot` (or `endOfDay`); otherwise its slot is
 * worked out from its kind, time, neighbours and name.
 */
function orderPlan(items: Item[]): Item[] {
  const START = 0;
  const MID = 1;
  const END = 2;
  const named = { start: START, mid: MID, end: END };
  const hour = (time?: string) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(time?.trim() ?? "");
    return m ? Number(m[1]) + Number(m[2]) / 60 : undefined;
  };
  const slot = new Map<Item, number>();
  for (const item of items)
    if (item.slot) slot.set(item, named[item.slot]);
    else if (item.endOfDay) slot.set(item, END);
  for (const item of items) {
    const h = moving.has(item.kind) && !slot.has(item) ? hour(item.time) : undefined;
    if (h !== undefined) slot.set(item, h < 12 ? START : END);
  }
  // An untimed leg goes with the timed leg beside it: the transfer to an evening flight is evening too.
  for (let pass = 0; pass < 3; pass++)
    items.forEach((item, i) => {
      if (slot.has(item) || !moving.has(item.kind)) return;
      const neighbour = [items[i - 1], items[i + 1]].find((n) => n && moving.has(n.kind) && slot.has(n));
      if (neighbour) slot.set(item, slot.get(neighbour)!);
    });
  // Fixed steps after an evening flight or train happen that evening.
  let late = false;
  for (const item of items) {
    if ((item.kind === "flight" || item.kind === "train") && slot.get(item) === END) late = true;
    else if (late && !item.suggest && !moving.has(item.kind) && !slot.has(item)) slot.set(item, END);
  }
  const evening = /\b(sunset|dusk|stargaz\w*|night|dinner)\b/i;
  for (const item of items)
    if (
      !slot.has(item) &&
      (["Dinner", "Sunset", "Sunset spot"].includes(item.choice ?? "") ||
        evening.test(item.name) ||
        /\b(sunset|dusk|stargaz\w*)\b/i.test(item.why ?? ""))
    )
      slot.set(item, END);
  // The night's stay closes the day.
  const rank = (item: Item) => {
    const s = slot.get(item) ?? MID;
    return s === END && item.kind === "stay" ? END + 1 : s;
  };
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index)
    .map(({ item }) => item);
}

/** Places each row in its day's plan or options and applies picks to rows and pins. */
function refresh() {
  for (const { day, plan, options } of dayLists) {
    const groups = new Map<string, HTMLElement>();
    const taken = new Set(day.items.filter((item) => item.suggest && isPicked(item)).map((item) => item.choice));
    const inPlanItems: Item[] = [];
    options.replaceChildren();
    for (const item of day.items) {
      const row = rows.get(item)!;
      const inPlan = !item.suggest || isPicked(item);
      const passed = !!item.choice && !inPlan && taken.has(item.choice);
      let destination = inPlan ? plan : options;
      if (!inPlan && item.choice) {
        let group = groups.get(item.choice);
        if (!group) {
          group = document.createElement("section");
          const heading = document.createElement("h3");
          heading.className = "choice-heading";
          heading.textContent = `Pick one · ${item.choice}`;
          group.append(heading);
          options.append(group);
          groups.set(item.choice, group);
        }
        destination = group;
      }
      if (inPlan) inPlanItems.push(item);
      else destination.append(row);
      row.classList.toggle("passed", passed);
      row.classList.toggle("picked", inPlan);
      const pick = row.querySelector<HTMLButtonElement>(".pick");
      if (pick) {
        pick.innerHTML = icon(inPlan ? "check" : "add");
        pick.classList.toggle("on", inPlan);
        pick.title = inPlan ? "Remove from plan" : "Add to plan";
        pick.setAttribute("aria-label", `${pick.title}: ${item.name}`);
        pick.setAttribute("aria-pressed", String(inPlan));
      }
      for (const l of layers.get(item)!) {
        l.dim(passed);
        if (item.suggest) l.pick?.(inPlan);
      }
    }
    if (options.childElementCount) options.prepend(optionsHead());
    plan.append(...orderPlan(inPlanItems).map((item) => rows.get(item)!));
  }
}
refresh();
map.fitBounds(all, 60);
if (api) {
  // Everyone's picks arrive as they are made; coming back to the tab catches up after a sleep.
  new EventSource(`${api}/events`).onmessage = (event) =>
    showPicks((JSON.parse(event.data as string) as { picked: string[] }).picked);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && reloadPicks());
}

// During the trip, today's day opens on load.
const today = dayLists.find((list) => list.day.date === localToday);
if (today) {
  today.setExpanded(true);
  today.head.scrollIntoView({ block: "start" });
  fit(today.day.items.flatMap(placesOf));
}

// ?place=<placeId> opens that place's card on load.
const initial = new URLSearchParams(location.search).get("place");
if (initial) showPlace({ name: "", placeId: initial, lat: 0, lng: 0 });

/* ---------- Keyboard ---------- */
// ↑/↓ move through the open days' headers and steps and show each on the map, Home/End jump to
// the ends, → opens a day (or a step's place), ← closes the day, Space adds or removes an option,
// Escape closes the photo or the place card. Nothing on the page lists them.
const rowSelector = ".day-head, .item";
const visibleRows = () =>
  [...timeline.querySelectorAll<HTMLElement>(rowSelector)].filter((row) => !row.closest("[hidden]"));
const dayListOf = (el: HTMLElement) => dayLists[[...timeline.children].indexOf(el.closest(".day")!)];
const headOf = (el: HTMLElement) => el.closest(".day")!.querySelector<HTMLElement>(".day-head")!;
const isOpen = (head: HTMLElement) => head.getAttribute("aria-expanded") === "true";
// One row at a time is in the tab order (a roving tabindex), so Tab leaves the list in one step.
let current: HTMLElement | undefined;
const setCurrent = (row: HTMLElement) => {
  if (current && current !== row) current.tabIndex = -1;
  current = row;
  row.tabIndex = 0;
};
for (const row of timeline.querySelectorAll<HTMLElement>(rowSelector)) row.tabIndex = -1;
for (const button of timeline.querySelectorAll<HTMLElement>(".pick")) button.tabIndex = -1;
setCurrent(timeline.querySelector<HTMLElement>(".day-head")!);
timeline.addEventListener("focusin", (event) => {
  const row = (event.target as HTMLElement).closest<HTMLElement>(rowSelector);
  if (row) setCurrent(row);
});
// Holding a key down previews only where it stops.
let previewTimer: ReturnType<typeof setTimeout> | undefined;
const preview = (row: HTMLElement) => {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    if (row.classList.contains("item")) row.click();
    else {
      const list = dayListOf(row);
      if (list) fit(list.day.items.flatMap(placesOf));
    }
  }, 90);
};
const go = (row: HTMLElement | undefined, show = true) => {
  if (!row) return;
  row.focus();
  if (show) preview(row);
};
timeline.addEventListener("keydown", (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target as HTMLElement;
  const row = target.closest<HTMLElement>(rowSelector);
  if (!row || target.classList.contains("pick")) return;
  const list = visibleRows();
  const i = list.indexOf(row);
  const head = row.classList.contains("day-head");
  switch (event.key) {
    case "ArrowDown":
      event.preventDefault();
      go(list[Math.min(i + 1, list.length - 1)]);
      break;
    case "ArrowUp":
      event.preventDefault();
      go(list[Math.max(i - 1, 0)]);
      break;
    case "Home":
      event.preventDefault();
      go(list[0]);
      break;
    case "End":
      event.preventDefault();
      go(list[list.length - 1]);
      break;
    case "ArrowRight":
      event.preventDefault();
      if (head && isOpen(row)) go(list[i + 1]);
      else row.click();
      break;
    case "ArrowLeft": {
      event.preventDefault();
      const dayHead = headOf(row);
      if (isOpen(dayHead)) dayHead.click();
      go(dayHead);
      break;
    }
    case " ": {
      if (head) break;
      event.preventDefault();
      const item = itemsByRow.get(row);
      if (item?.suggest) {
        togglePick(item);
        // Picking moves the row between the options and the plan; keep focus on it.
        requestAnimationFrame(() => go(row, false));
      } else row.click();
      break;
    }
  }
});
document.addEventListener("keydown", (event) => {
  if (!lightbox.hidden) {
    if (event.key === "Escape") lightbox.hidden = true;
    else if (event.key === "ArrowRight") openPhoto(lightboxPhotos, lightboxIndex + 1);
    else if (event.key === "ArrowLeft") openPhoto(lightboxPhotos, lightboxIndex - 1);
    else return;
    event.preventDefault();
  } else if (event.key === "Escape" && gallery) closeGallery();
  else if (event.key === "Escape" && !placePanel.hidden) placePanel.hidden = true;
});
