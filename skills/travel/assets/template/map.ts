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
type Trip = { title: string; subtitle?: string; days: Day[] };

// The page carries the trip: `travel map build` writes it into the file, and the site writes it
// in when it serves the page, with the trip's API path in data-api. Without one, picks stay in
// this browser.
const tripTag = document.getElementById("trip-data")!;
const trip = JSON.parse(tripTag.textContent!) as Trip;
const mapsKey = tripTag.dataset.key;
const api = tripTag.dataset.api;

// Country colours avoid the Gemini blue reserved for AI suggestions.
const vivid = ["#00acc1", "#fb8c00", "#3949ab", "#d81b60", "#00897b", "#f4b400", "#6d4c41", "#546e7a"];
const gemini = "#4285f4";
const glyphs: Record<string, string> = {
  flight: "✈️",
  train: "🚆",
  ferry: "⛴️",
  boat: "🚤",
  drive: "🚗",
  walk: "🚶",
  stay: "🛏️",
  beach: "🏖️",
  hike: "🥾",
  sight: "🏛️",
  museum: "🏺",
  mosque: "🕌",
  church: "⛪",
  castle: "🏰",
  view: "🌅",
  park: "🌳",
  village: "🏘️",
  market: "🛍️",
  food: "🍽️",
  cafe: "☕",
  bar: "🍸",
  bath: "🛁",
  tour: "🧭",
  event: "⭐",
  eclipse: "🌑",
  dive: "🤿",
  stars: "🌌",
};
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
const flag = (code: string) =>
  /^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0))) : "";
const parseDate = (d: string) => new Date(`${d}T00:00:00Z`);
const fmt = (d: string, o: Intl.DateTimeFormatOptions) =>
  parseDate(d).toLocaleDateString("en-AU", { timeZone: "UTC", ...o });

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
const [
  { Map: GoogleMap, Polyline },
  { AdvancedMarkerElement },
  { Place: GooglePlace },
  { Route },
  { LatLngBounds },
  { spherical },
] = await Promise.all([
  importLibrary("maps") as Promise<google.maps.MapsLibrary>,
  importLibrary("marker") as Promise<google.maps.MarkerLibrary>,
  importLibrary("places") as Promise<google.maps.PlacesLibrary>,
  importLibrary("routes") as Promise<google.maps.RoutesLibrary>,
  importLibrary("core") as Promise<google.maps.CoreLibrary>,
  importLibrary("geometry") as Promise<google.maps.GeometryLibrary>,
]);

const mapElement = document.getElementById("map")!;
const map = new GoogleMap(mapElement, {
  mapId: "DEMO_MAP_ID",
  mapTypeId: "hybrid",
  streetViewControl: false,
  fullscreenControl: false,
});
const updateOverview = () => {
  mapElement.classList.toggle("map-overview", (map.getZoom() ?? 0) < 9);
};
map.addListener("zoom_changed", updateOverview);
updateOverview();

/* ---------- Right panel: the place card ---------- */
// Built from the place's own data (Places API through the Maps JavaScript API), not Google's
// card widget, so it can look like the rest of the page.
const placePanel = document.getElementById("place")!;
const placeBody = document.getElementById("place-body")!;
document.getElementById("place-close")!.onclick = () => (placePanel.hidden = true);
const placeFields = [
  "displayName",
  "primaryTypeDisplayName",
  "shortFormattedAddress",
  "formattedAddress",
  "rating",
  "userRatingCount",
  "regularOpeningHours",
  "utcOffsetMinutes",
  "websiteURI",
  "internationalPhoneNumber",
  "nationalPhoneNumber",
  "googleMapsURI",
  "photos",
  "reviews",
];
const placeData = new Map<string, Promise<google.maps.places.Place>>();
function fetchPlace(id: string) {
  let request = placeData.get(id);
  if (!request) {
    request = new GooglePlace({ id }).fetchFields({ fields: placeFields }).then(({ place }) => place);
    // A failed fetch is tried again the next time the place opens.
    request.catch(() => placeData.delete(id));
    placeData.set(id, request);
  }
  return request;
}
/** The place itself is fetched when its day opens, so its card is ready by the time it's clicked. */
function preloadPlace(p: Place) {
  if (p.description || !p.placeId) return;
  fetchPlace(p.placeId).catch((error: unknown) => console.error("place", p.placeId, error));
}

const two = (n: number) => String(n).padStart(2, "0");
const clock = (point: google.maps.places.OpeningHoursPoint) => `${two(point.hour)}:${two(point.minute)}`;
/** Opening hours on one weekday (0 is Sunday), in the place's own time. */
function hoursOn(hours: google.maps.places.OpeningHours, weekday: number) {
  const periods = hours.periods.filter((period) => period.open.day === weekday);
  if (!periods.length) return "Closed";
  if (periods.length === 1 && !periods[0]!.close) return "Open 24 hours";
  return periods.map((period) => `${clock(period.open)}–${period.close ? clock(period.close) : "late"}`).join(", ");
}
const stars = (rating: number) => "★★★★★".slice(0, Math.round(rating)) + "☆☆☆☆☆".slice(0, 5 - Math.round(rating));
const compact = (n: number) => new Intl.NumberFormat("en-AU", { notation: "compact" }).format(n);
const linkIcon = {
  directions: `<svg viewBox="0 0 24 24" width="18" height="18"><path d="M21.71 11.29 12.7 2.29a1 1 0 0 0-1.41 0l-9 9a1 1 0 0 0 0 1.41l9 9a1 1 0 0 0 1.41 0l9-9a1 1 0 0 0 .01-1.41zM14 14.5V12h-4v3H8v-4a1 1 0 0 1 1-1h5V7.5l3.5 3.5z"/></svg>`,
};

function placeCard(place: google.maps.places.Place, date?: string) {
  const photos = (place.photos ?? []).slice(0, 3);
  const weekday = date ? parseDate(date).getUTCDay() : undefined;
  const hours = place.regularOpeningHours;
  const hoursLabel = date ? fmt(date, { weekday: "short", day: "numeric", month: "short" }) : "Hours";
  const hoursNow = hours && weekday !== undefined ? hoursOn(hours, weekday) : undefined;
  const directions = `https://www.google.com/maps/dir/?${new URLSearchParams({
    api: "1",
    destination: place.displayName ?? "",
    destination_place_id: place.id,
  })}`;
  const phone = place.internationalPhoneNumber ?? place.nationalPhoneNumber;
  const reviews = (place.reviews ?? []).filter((review) => review.text).slice(0, 5);
  const card = document.createElement("article");
  card.className = "place-card";
  card.innerHTML = `
    ${
      photos.length
        ? `<div class="place-photos n${photos.length}">${photos
            .map(
              (
                photo,
                index,
              ) => `<button type="button" class="place-photo" data-index="${index}" aria-label="Photo ${index + 1}"
          style="background-image:url('${esc(photo.getURI({ maxWidth: index ? 400 : 800 }))}')"></button>`,
            )
            .join("")}</div>`
        : ""
    }
    <header class="place-head">
      <h2>${esc(place.displayName ?? "")}</h2>
      <div class="place-sub">${esc([place.primaryTypeDisplayName, place.shortFormattedAddress].filter(Boolean).join(" · "))}</div>
    </header>
    <div class="place-facts">
      ${hours ? `<div class="place-fact"><small>${esc(hoursLabel)}</small><span class="${hoursNow === "Closed" ? "closed" : "open"}">${esc(hoursNow ?? (hours.weekdayDescriptions.length ? "See below" : ""))}</span></div>` : ""}
      ${place.rating ? `<div class="place-fact"><small>Rating</small><b>${place.rating.toFixed(1)}</b> <span class="star">★</span> <span class="muted">${place.userRatingCount ? compact(place.userRatingCount) : ""}</span></div>` : ""}
    </div>
    <div class="place-chips">
      <a class="chip fill" href="${esc(directions)}" target="_blank" rel="noopener">${linkIcon.directions}Directions</a>
      ${place.websiteURI ? `<a class="chip" href="${esc(place.websiteURI)}" target="_blank" rel="noopener">Website</a>` : ""}
      ${phone ? `<a class="chip" href="tel:${esc(phone.replace(/\s/g, ""))}">Call</a>` : ""}
      ${place.googleMapsURI ? `<a class="chip" href="${esc(place.googleMapsURI)}" target="_blank" rel="noopener">Google Maps</a>` : ""}
    </div>
    <details class="place-more">
      <summary>${hours ? "Other days · address" : "Address"}</summary>
      ${
        hours
          ? `<table class="place-hours">${hours.weekdayDescriptions
              .map((line, index) => {
                const [day, ...rest] = line.split(": ");
                // weekdayDescriptions start on Monday.
                const today = weekday !== undefined && (index + 1) % 7 === weekday;
                return `<tr${today ? ' class="today"' : ""}><td>${esc(day)}</td><td>${esc(rest.join(": "))}</td></tr>`;
              })
              .join("")}</table>`
          : ""
      }
      ${place.formattedAddress ? `<p>${esc(place.formattedAddress)}</p>` : ""}
      ${phone ? `<p>${esc(phone)}</p>` : ""}
    </details>
    ${
      reviews.length
        ? `<section class="place-reviews">${reviews
            .map(
              (review) => `<div class="review">
          <div><b>${esc(review.authorAttribution?.displayName ?? "")}</b> <span class="star">${review.rating ? stars(review.rating) : ""}</span>
          <span class="muted">${esc(review.relativePublishTimeDescription ?? "")}</span></div>
          <p>${esc(review.text ?? "")}</p>
        </div>`,
            )
            .join("")}</section>`
        : ""
    }`;
  for (const button of card.querySelectorAll<HTMLButtonElement>(".place-photo"))
    button.onclick = () => openPhoto(photos, Number(button.dataset.index));
  // A review opens to its full text when clicked.
  for (const review of card.querySelectorAll<HTMLElement>(".review"))
    review.onclick = () => review.classList.toggle("open");
  return card;
}

// Photos open full size over the page; ← and → step through them, Escape closes.
const lightbox = document.getElementById("lightbox")!;
let lightboxPhotos: google.maps.places.Photo[] = [];
let lightboxIndex = 0;
function openPhoto(photos: google.maps.places.Photo[], index: number) {
  lightboxPhotos = photos;
  lightboxIndex = (index + photos.length) % photos.length;
  const photo = photos[lightboxIndex]!;
  const author = photo.authorAttributions[0];
  lightbox.innerHTML = `<img src="${esc(photo.getURI({ maxWidth: 1600 }))}" alt="" />
    ${author ? `<a class="credit" href="${esc(author.uri ?? "#")}" target="_blank" rel="noopener">${esc(author.displayName)}</a>` : ""}`;
  lightbox.hidden = false;
}
lightbox.onclick = (event) => {
  if (!(event.target as HTMLElement).closest(".credit")) lightbox.hidden = true;
};

let shownPlace: string | undefined;
function showPlace(p: Place, date?: string) {
  if (!p.description && !p.placeId) return;
  placePanel.hidden = false;
  const shown = p.placeId ?? p.name;
  if (shownPlace === shown && placeBody.firstChild) return;
  shownPlace = shown;
  placeBody.scrollTop = 0;
  if (p.description) {
    placeBody.innerHTML = `<div class="authored"><h2>${esc(p.name)}</h2>${p.description}</div>`;
    return;
  }
  placeBody.innerHTML = `<div class="place-status" role="status">Loading ${esc(p.name)}…</div>`;
  fetchPlace(p.placeId!).then(
    (place) => {
      if (shownPlace === shown) placeBody.replaceChildren(placeCard(place, date));
    },
    (error: unknown) => {
      console.error("place", p.placeId, error);
      if (shownPlace === shown)
        placeBody.innerHTML = `<div class="place-status" role="status">Google Maps details for ${esc(p.name)} couldn’t load.</div>`;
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

function marker(item: Item, p: Place) {
  const s = item.suggest;
  const pin = document.createElement("div");
  pin.className = "map-pin";
  const glyph = document.createElement("span");
  glyph.className = "map-pin-glyph";
  glyph.setAttribute("aria-hidden", "true");
  glyph.textContent = glyphs[item.kind] ?? "📍";
  pin.append(glyph);
  pin.style.setProperty("--pin-fill", s ? "#fff" : gemini);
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
    pick: (on: boolean) => {
      pin.style.setProperty("--pin-fill", on ? gemini : "#fff");
    },
  };
}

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
    // ✈️ emoji at the arc's midpoint, turned to the flight's heading (the emoji itself points north-east).
    const mid = spherical.interpolate(a, b, 0.5);
    // The wrapper centres the emoji on the point; only the inner span rotates, so the turn can't shift it off the arc.
    const el = document.createElement("div");
    el.className = "plane";
    const glyph = document.createElement("span");
    glyph.textContent = "✈️";
    glyph.style.rotate = `${spherical.computeHeading(mid, b) - 45}deg`;
    el.append(glyph);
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
    const travelMode = kind === "walk" ? "WALKING" : "DRIVING";
    Route.computeRoutes({ origin: a, destination: b, travelMode, fields: ["path"] })
      .then(({ routes }) => {
        const path = routes?.[0]?.path;
        if (!path) throw new Error(`No route ${a.name} → ${b.name}`);
        polys = [new Polyline({ map, path, strokeColor: color, strokeWeight: 5, strokeOpacity: 0.9 * opacity })];
      })
      .catch((e: unknown) => {
        console.error(item.name, e);
        straight([dash("M 0,-1 0,1", 2.5, "10px", color)], false);
      })
      .then(() => layer.dim(dimmed));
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
              const icon = s.icon as google.maps.Symbol;
              return {
                ...s,
                icon: {
                  ...icon,
                  scale: selected ? 4 : 2.5,
                  strokeOpacity: icon.strokeWeight === 0 ? 0 : opacity * f,
                  fillOpacity: icon.fillOpacity ? opacity * f : 0,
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
  row.innerHTML = `
    <span class="icon">${glyphs[item.kind] ?? "📍"}</span>
    <span class="body">
      <span class="line1"><span class="name">${esc(item.name)}</span>${item.price ? `<span class="price">${esc(item.price)}</span>` : ""}</span>
      ${detail ? `<span class="detail" title="${detail}">${detail}</span>` : ""}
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
  setExpanded: (expanded: boolean) => void;
}[] = [];
for (const [index, day] of trip.days.entries()) {
  const section = document.createElement("section");
  section.className = "day";
  const head = document.createElement("button");
  head.type = "button";
  head.className = "day-head";
  const date = day.date ? fmt(day.date, { weekday: "short", day: "numeric", month: "short" }) : "";
  const when = [date, day.title].filter(Boolean).join(" · ");
  const locations = day.locations?.length
    ? day.locations
    : day.place.split("→").map((name) => ({ name: name.trim(), country: day.country }));
  const pills = locations
    .map(
      ({ name, country }, position) => `<span class="day-location">
    ${position ? '<span class="day-route-arrow" aria-hidden="true">→</span>' : ""}
    <span class="day-where" style="--c:${colorOf(country)}"><span>${flag(country)}</span><span>${esc(name)}</span></span>
  </span>`,
    )
    .join("");
  head.innerHTML = `<span class="day-when">${esc(when)}</span><span class="day-locations">${pills}</span>`;
  const content = document.createElement("div");
  content.id = `day-content-${index + 1}`;
  head.setAttribute("aria-controls", content.id);
  const setExpanded = (expanded: boolean) => {
    content.hidden = !expanded;
    head.setAttribute("aria-expanded", String(expanded));
  };
  setExpanded(false);
  head.onclick = () => {
    const expanded = content.hidden === true;
    setExpanded(expanded);
    if (expanded) {
      const places = day.items.flatMap(placesOf);
      fit(places);
      for (const place of places) preloadPlace(place);
    }
  };
  const plan = document.createElement("div");
  plan.className = "items";
  const options = document.createElement("div");
  options.className = "options";
  content.append(plan, options);
  section.append(head, content);
  timeline.append(section);
  for (const item of day.items) itemRow(item, day.country);
  dayLists.push({ day, plan, options, setExpanded });
}

// Material Symbols "add" and "check" (the pick button is the one non-emoji icon).
const addIcon = `<svg viewBox="0 0 24 24" width="20" height="20"><path d="M11 13H5v-2h6V5h2v6h6v2h-6v6h-2z"/></svg>`;
const checkIcon = `<svg viewBox="0 0 24 24" width="20" height="20"><path d="m9.55 18-5.7-5.7 1.43-1.43 4.27 4.28 9.18-9.18 1.42 1.43z"/></svg>`;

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
          heading.textContent = `Pick one: ${item.choice}`;
          group.append(heading);
          options.append(group);
          groups.set(item.choice, group);
        }
        destination = group;
      }
      if (inPlan) inPlanItems.push(item);
      else destination.append(row);
      row.classList.toggle("passed", passed);
      const pick = row.querySelector<HTMLButtonElement>(".pick");
      if (pick) {
        pick.innerHTML = inPlan ? checkIcon : addIcon;
        pick.classList.toggle("on", inPlan);
        pick.title = inPlan ? "Remove from plan" : "Add to plan";
      }
      for (const l of layers.get(item)!) {
        l.dim(passed);
        if (item.suggest) l.pick?.(inPlan);
      }
    }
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
  } else if (event.key === "Escape" && !placePanel.hidden) placePanel.hidden = true;
});
