// travel.aza.network: every published trip's map, with picks shared by everyone signed in.
//
// Authelia stands in front (the homelab's front door), so everyone who reaches this server is
// signed in, and Remote-User / Remote-Name say who. Trips arrive from `travel map publish`; each
// is a file, and so are its picks, under TRAVEL_STATE. Place cards and roads are fetched once and
// kept there too (place-info.ts), so opening a map asks Google for nothing but the map.
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { bundleViewer, page, template } from "../page.ts";
import { type PlaceInfo, Store, needs } from "../place-info.ts";

type Trip = {
  title: string;
  subtitle?: string;
  days: (Parameters<typeof needs>[0]["days"][number] & {
    date?: string;
    country?: string;
    locations?: { country: string }[];
  })[];
};
type Picks = { picked: string[]; updatedAt?: string; updatedBy?: string };

const state = process.env.TRAVEL_STATE ?? join(process.cwd(), "data/travel-site");
const port = Number(process.env.TRAVEL_PORT ?? 8099);
const mapsKey = process.env.GOOGLE_MAPS_BROWSER_KEY;
if (!mapsKey) throw new Error("GOOGLE_MAPS_BROWSER_KEY is not set");
// The server's own key, for the Places API when Google Maps' web data fails, and for roads.
const store = new Store(join(state, "cache"), process.env.GOOGLE_MAPS_API_KEY);

await mkdir(join(state, "trips"), { recursive: true });
await mkdir(join(state, "picks"), { recursive: true });

// The viewer is bundled once, when the server starts; its URL changes with its contents.
const viewer = await bundleViewer(template);
const viewerPath = `/app.${new Bun.CryptoHasher("sha256").update(viewer).digest("hex").slice(0, 12)}.js`;
const html = await Bun.file(join(template, "index.html")).text();

const slugPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const tripFile = (slug: string) => join(state, "trips", `${slug}.json`);
const picksFile = (slug: string) => join(state, "picks", `${slug}.json`);

/** Written beside and renamed into place, so a reader never sees half a file. */
async function save(path: string, value: unknown) {
  await Bun.write(`${path}.tmp`, JSON.stringify(value, null, 2));
  await rename(`${path}.tmp`, path);
}
const load = async <T>(path: string): Promise<T | undefined> => {
  const file = Bun.file(path);
  return (await file.exists()) ? ((await file.json()) as T) : undefined;
};

// Picks are held in memory and changed in one step, so two picks at once can't lose either.
const picks = new Map<string, Picks>();
async function picksOf(slug: string) {
  let p = picks.get(slug);
  if (!p) {
    p = (await load<Picks>(picksFile(slug))) ?? { picked: [] };
    picks.set(slug, picks.get(slug) ?? p);
  }
  return picks.get(slug)!;
}

// Everyone with the trip open hears each pick as it's made.
const listeners = new Map<string, Set<ReadableStreamDefaultController<string>>>();
function broadcast(slug: string, value: Picks) {
  for (const listener of listeners.get(slug) ?? [])
    try {
      listener.enqueue(`data: ${JSON.stringify(value)}\n\n`);
    } catch {
      listeners.get(slug)!.delete(listener); // closed while nobody noticed
    }
}

function isTrip(value: unknown): value is Trip {
  const trip = value as Trip;
  return !!trip && typeof trip.title === "string" && Array.isArray(trip.days);
}

const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "cache-control": "no-store" } });
const notFound = () => json({ error: "not found" }, 404);
const htmlResponse = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });

const moving = new Set(["flight", "train", "ferry", "drive", "walk", "stay"]);
/**
 * The trip card's photo: the landscape photo of its best-known sight (the kept place with the
 * most ratings that has one), cropped to the card. Airports and stations aren't sights.
 */
async function coverOf(trip: Trip) {
  const ids = new Set(
    trip.days.flatMap((day) =>
      day.items
        .filter((item) => !moving.has(item.kind))
        .flatMap((item) => (item.places ?? []).map((p) => p.placeId).filter((id): id is string => !!id)),
    ),
  );
  const wide = (place: PlaceInfo) =>
    place.photos.find((photo) => photo.width && photo.height && photo.width / photo.height >= 1.3);
  const sights = (await Promise.all([...ids].map((id) => store.keptPlace(id)))).filter(
    (p): p is PlaceInfo => !!p && !!wide(p) && !/airport|station|terminal/i.test(p.category ?? ""),
  );
  const best = sights.sort((a, b) => (b.ratings ?? 0) - (a.ratings ?? 0))[0];
  return best && `${wide(best)!.src}=w960-h540-p-k-no-rj`;
}

async function summaries() {
  const files = (await readdir(join(state, "trips"))).filter((f) => f.endsWith(".json"));
  const trips = await Promise.all(
    files.map(async (file) => {
      const slug = file.slice(0, -5);
      const trip = (await load<Trip>(tripFile(slug)))!;
      const dates = trip.days
        .map((d) => d.date)
        .filter((d): d is string => !!d)
        .sort();
      const countries = [
        ...new Set(trip.days.flatMap((d) => [d.country, ...(d.locations ?? []).map((l) => l.country)]).filter(Boolean)),
      ] as string[];
      return {
        slug,
        title: trip.title,
        subtitle: trip.subtitle,
        start: dates[0],
        end: dates.at(-1),
        days: trip.days.length,
        countries,
        cover: await coverOf(trip),
      };
    }),
  );
  return trips.sort((a, b) => (a.start ?? "9999").localeCompare(b.start ?? "9999"));
}

const flag = (code: string) =>
  /^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0))) : "";
const day = (d: string, o: Intl.DateTimeFormatOptions) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", ...o });
function dateRange(start?: string, end?: string) {
  if (!start || !end) return "";
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  return `${day(start, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) })} – ${day(end, { day: "numeric", month: "short", year: "numeric" })}`;
}
/** "In 8 months", "In 12 days", "Tomorrow", "Now", or nothing once it's over. */
function countdown(start: string | undefined, end: string | undefined, today: string) {
  if (!start || !end || end < today) return "";
  if (start <= today) return "Now";
  const days = Math.round((Date.parse(start) - Date.parse(today)) / 86_400_000);
  if (days === 1) return "Tomorrow";
  if (days < 60) return `In ${days} days`;
  return `In ${Math.round(days / 30.4)} months`;
}

// The site's own pages share Google's look: Google Sans, Material 3 roles, Material Symbols.
const head = (title: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="#f8fafd" />
    <title>${Bun.escapeHTML(title)}</title>
    <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'%3E%3Cpath fill='%230b57d0' d='M24 2C14.6 2 7 9.6 7 19c0 12.8 17 27 17 27s17-14.2 17-27C41 9.6 33.4 2 24 2z'/%3E%3Ccircle cx='24' cy='19' r='6.5' fill='white'/%3E%3C/svg%3E" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Google+Sans:wght@400;500&family=Google+Sans+Text:wght@400;500&display=swap" rel="stylesheet" />
    <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@20..24,400,0..1,0&icon_names=calendar_month,logout,travel_explore&display=block" rel="stylesheet" />
    <style>
      :root { --surface: #fff; --bg: #f8fafd; --container: #f0f4f9; --ink: #1f1f1f; --ink-2: #444746; --muted: #5e5e5e; --outline-variant: #c4c7c5;
        --primary: #0b57d0; --primary-container: #d3e3fd; --on-primary-container: #041e49; --ease: cubic-bezier(0.2, 0, 0, 1);
        --sans: "Google Sans", Roboto, Arial, sans-serif; --text: "Google Sans Text", "Google Sans", Roboto, Arial, sans-serif; }
      * { box-sizing: border-box; }
      body { margin: 0; background: var(--bg); color: var(--ink); font: 14px/20px var(--text); -webkit-font-smoothing: antialiased; }
      .ms { font-family: "Material Symbols Rounded"; font-size: 20px; line-height: 1; font-feature-settings: "liga"; -webkit-font-smoothing: antialiased; user-select: none; }
      .bar { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 12px; height: 64px; padding: 0 16px 0 20px; background: var(--bg); }
      .bar.scrolled { box-shadow: 0 1px 0 #e1e3e1; }
      .logo { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 12px; background: var(--primary); color: #fff; }
      .logo .ms { font-size: 24px; font-variation-settings: "FILL" 1; }
      .bar h1 { margin: 0; font: 400 22px/28px var(--sans); }
      .who { margin-left: auto; display: flex; align-items: center; gap: 4px; }
      .avatar { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: #7cacf8; color: #fff; font: 500 15px/1 var(--sans); }
      .icon-btn { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; color: var(--ink-2); text-decoration: none; transition: background-color 150ms var(--ease); }
      .icon-btn:hover { background: rgba(31, 31, 31, 0.08); }
      main { max-width: 1120px; margin: 0 auto; padding: 8px 24px 64px; }
      h2 { margin: 24px 4px 12px; font: 500 16px/24px var(--sans); color: var(--ink-2); }
      .trips { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 16px; }
      .trip { display: flex; flex-direction: column; overflow: hidden; border-radius: 16px; background: var(--surface); color: inherit; text-decoration: none;
        box-shadow: 0 1px 2px rgba(60, 64, 67, 0.3), 0 1px 3px 1px rgba(60, 64, 67, 0.15); transition: box-shadow 200ms var(--ease), translate 200ms var(--ease); }
      .trip:hover { box-shadow: 0 1px 3px rgba(60, 64, 67, 0.3), 0 4px 8px 3px rgba(60, 64, 67, 0.15); translate: 0 -1px; }
      .trip:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
      .cover { position: relative; aspect-ratio: 16 / 9; background: linear-gradient(135deg, #d3e3fd, #c2e7ff 50%, #e9ddff); }
      .cover img { display: block; width: 100%; height: 100%; object-fit: cover; }
      .cover .flags { position: absolute; inset: 0; display: grid; place-items: center; font-size: 40px; letter-spacing: 6px; }
      .badge { position: absolute; top: 12px; left: 12px; padding: 0 10px; border-radius: 8px; background: rgba(255, 255, 255, 0.94); color: var(--on-primary-container);
        font: 500 12px/24px var(--sans); box-shadow: 0 1px 2px rgba(60, 64, 67, 0.3); }
      .badge.now { background: var(--primary); color: #fff; }
      .info { display: grid; gap: 4px; padding: 14px 18px 18px; }
      .title { font: 400 20px/26px var(--sans); }
      .sub { color: var(--ink-2); }
      .when { display: flex; align-items: center; gap: 6px; margin-top: 6px; color: var(--muted); }
      .when .ms { font-size: 18px; }
      .cover .countries { position: absolute; top: 12px; right: 12px; padding: 0 8px; border-radius: 8px; background: rgba(255, 255, 255, 0.94);
        font-size: 14px; line-height: 24px; letter-spacing: 3px; box-shadow: 0 1px 2px rgba(60, 64, 67, 0.3); }
      .past .trip { opacity: 0.72; }
      .empty { display: grid; justify-items: center; gap: 8px; margin-top: 15vh; color: var(--muted); text-align: center; }
      .empty .ms { font-size: 48px; color: var(--outline-variant); }
      .empty b { color: var(--ink); font: 400 22px/28px var(--sans); }
      code { padding: 1px 6px; border-radius: 6px; background: var(--container); font-size: 13px; }
      @media (max-width: 600px) { main { padding: 4px 16px 48px; } .bar { padding-left: 16px; } }
    </style>
  </head>`;

async function indexPage(name: string | null) {
  const trips = await summaries();
  const today = new Date().toISOString().slice(0, 10);
  const card = (t: (typeof trips)[number]) => {
    const soon = countdown(t.start, t.end, today);
    const flags = t.countries.map(flag).join(" ");
    return `
    <a class="trip" href="/${t.slug}">
      <span class="cover">
        ${t.cover ? `<img src="${Bun.escapeHTML(t.cover)}" alt="" referrerpolicy="no-referrer" />` : `<span class="flags">${flags}</span>`}
        ${soon ? `<span class="badge${soon === "Now" ? " now" : ""}">${soon === "Now" ? "On the trip now" : soon}</span>` : ""}
        ${t.cover ? `<span class="countries">${flags}</span>` : ""}
      </span>
      <span class="info">
        <span class="title">${Bun.escapeHTML(t.title)}</span>
        ${t.subtitle ? `<span class="sub">${Bun.escapeHTML(t.subtitle)}</span>` : ""}
        <span class="when"><span class="ms">calendar_month</span>${Bun.escapeHTML(dateRange(t.start, t.end) || `${t.days} days`)}${t.start ? ` · ${t.days} days` : ""}</span>
      </span>
    </a>`;
  };
  const upcoming = trips.filter((t) => !t.end || t.end >= today);
  const past = trips.filter((t) => t.end && t.end < today).reverse();
  const section = (title: string, list: typeof trips, cls = "") =>
    list.length
      ? `<section class="${cls}"><h2>${title}</h2><div class="trips">${list.map(card).join("")}</div></section>`
      : "";
  return `${head("Trips")}
  <body>
    <header class="bar">
      <span class="logo"><span class="ms">travel_explore</span></span>
      <h1>Trips</h1>
      ${
        name
          ? `<span class="who"><span class="avatar" title="${Bun.escapeHTML(name)}">${Bun.escapeHTML(name.slice(0, 1).toUpperCase())}</span>
        <a class="icon-btn" href="https://auth.aza.network/logout" title="Sign out" aria-label="Sign out"><span class="ms">logout</span></a></span>`
          : ""
      }
    </header>
    <main>
      ${
        trips.length
          ? section("Upcoming", upcoming) + section("Past", past, "past")
          : `<div class="empty"><span class="ms">travel_explore</span><b>No trips yet</b><span>Publish one with <code>travel map publish</code>.</span></div>`
      }
    </main>
    <script>addEventListener("scroll", () => document.querySelector(".bar").classList.toggle("scrolled", scrollY > 0), { passive: true });</script>
  </body>
</html>`;
}

const notFoundPage = () => `${head("Not found")}
  <body>
    <main><div class="empty"><span class="ms">travel_explore</span><b>No trip here</b><span><a href="/" style="color: var(--primary)">See all trips</a></span></div></main>
  </body>
</html>`;

function events(slug: string, request: Request, server: Bun.Server<undefined>) {
  // An open stream is not idle, however long it waits for the next pick.
  server.timeout(request, 0);
  let controller: ReadableStreamDefaultController<string>;
  let heartbeat: ReturnType<typeof setInterval>;
  const close = () => {
    clearInterval(heartbeat);
    listeners.get(slug)?.delete(controller);
  };
  const stream = new ReadableStream<string>({
    start(c) {
      controller = c;
      if (!listeners.has(slug)) listeners.set(slug, new Set());
      listeners.get(slug)!.add(c);
      c.enqueue(": open\n\n");
      // Keeps proxies from closing a quiet stream.
      heartbeat = setInterval(() => c.enqueue(": ping\n\n"), 25_000);
    },
    cancel: close,
  });
  request.signal.addEventListener("abort", close);
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
}

async function api(request: Request, server: Bun.Server<undefined>, parts: string[]) {
  const [slug, sub] = parts;
  if (!slug) return request.method === "GET" ? json(await summaries()) : notFound();
  if (!slugPattern.test(slug)) return json({ error: "a trip's slug is lowercase letters, digits and dashes" }, 400);
  const exists = await Bun.file(tripFile(slug)).exists();
  if (!sub) {
    if (request.method === "GET") return exists ? json(await load(tripFile(slug))) : notFound();
    if (request.method === "PUT") {
      const trip = await request.json().catch(() => undefined);
      if (!isTrip(trip)) return json({ error: "a trip has a title and days" }, 400);
      await save(tripFile(slug), trip);
      // Its roads and places are fetched now, so the first person to open it waits for nothing.
      void store
        .routes(trip)
        .then(() => store.places(trip))
        .catch((error: unknown) => console.error(`warming ${slug}:`, error));
      return json({ slug, url: `/${slug}` }, exists ? 200 : 201);
    }
    if (request.method === "DELETE") {
      if (!exists) return notFound();
      await rm(tripFile(slug));
      await rm(picksFile(slug), { force: true });
      picks.delete(slug);
      return json({ slug, deleted: true });
    }
    return json({ error: "method not allowed" }, 405);
  }
  if (!exists) return notFound();
  if (sub === "picks" && request.method === "GET") return json(await picksOf(slug));
  if (sub === "picks" && request.method === "POST") {
    const change = (await request.json().catch(() => undefined)) as { add?: unknown; remove?: unknown } | undefined;
    const list = (v: unknown) =>
      Array.isArray(v) && v.every((k) => typeof k === "string") ? (v as string[]) : undefined;
    const add = list(change?.add ?? []);
    const remove = list(change?.remove ?? []);
    if (!add || !remove) return json({ error: "send { add: string[], remove: string[] }" }, 400);
    const current = await picksOf(slug);
    const set = new Set(current.picked);
    for (const k of remove) set.delete(k);
    for (const k of add) set.add(k);
    const next: Picks = {
      picked: [...set],
      updatedAt: new Date().toISOString(),
      updatedBy: request.headers.get("remote-user") ?? undefined,
    };
    picks.set(slug, next);
    await save(picksFile(slug), next);
    broadcast(slug, next);
    return json(next);
  }
  if (sub === "events" && request.method === "GET") return events(slug, request, server);
  return notFound();
}

export const server = Bun.serve({
  port,
  hostname: process.env.TRAVEL_HOST ?? "127.0.0.1",
  async fetch(request, server) {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/healthz") return new Response("ok");
    if (parts[0] === "api" && parts[1] === "trips") return api(request, server, parts.slice(2));
    if (parts[0] === "api" && parts[1] === "places" && parts.length === 3 && request.method === "GET") {
      const id = decodeURIComponent(parts[2]!);
      if (!/^[\w-]{10,300}$/.test(id)) return json({ error: "not a place id" }, 400);
      try {
        // Kept a week on the server; an hour in the browser.
        return Response.json(await store.place(id), { headers: { "cache-control": "private, max-age=3600" } });
      } catch (error) {
        console.error(`place ${id}:`, error);
        return json({ error: "Google has no details for this place right now" }, 502);
      }
    }
    if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
    if (url.pathname === viewerPath)
      return new Response(viewer, {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "private, max-age=31536000, immutable",
        },
      });
    if (url.pathname === "/") return htmlResponse(await indexPage(request.headers.get("remote-name")));
    const [slug] = parts;
    if (parts.length === 1 && slugPattern.test(slug!)) {
      const trip = await load<Trip>(tripFile(slug!));
      if (trip)
        return htmlResponse(
          page(html, {
            trip: { ...trip, routes: await store.routes(trip) },
            key: mapsKey,
            api: `/api/trips/${slug}`,
            places: "/api/places",
            script: { src: viewerPath },
          }),
        );
    }
    return htmlResponse(notFoundPage(), 404);
  },
});
console.log(`travel site on http://${server.hostname}:${server.port}, trips in ${state}`);
