// travel.aza.network: every published trip's map, with picks shared by everyone signed in.
//
// Authelia stands in front (the homelab's front door), so everyone who reaches this server is
// signed in, and Remote-User / Remote-Name say who. Trips arrive from `travel map publish`; each
// is a file, and so are its picks, under TRAVEL_STATE.
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { bundleViewer, page, template } from "../page.ts";

type Trip = {
  title: string;
  subtitle?: string;
  days: { date?: string; country?: string; locations?: { country: string }[] }[];
};
type Picks = { picked: string[]; updatedAt?: string; updatedBy?: string };

const state = process.env.TRAVEL_STATE ?? join(process.cwd(), "data/travel-site");
const port = Number(process.env.TRAVEL_PORT ?? 8099);
const mapsKey = process.env.GOOGLE_MAPS_BROWSER_KEY;
if (!mapsKey) throw new Error("GOOGLE_MAPS_BROWSER_KEY is not set");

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

async function indexPage(name: string | null) {
  const trips = await summaries();
  const today = new Date().toISOString().slice(0, 10);
  const card = (t: (typeof trips)[number]) => `
    <a class="trip${t.end && t.end < today ? " past" : ""}" href="/${t.slug}">
      <span class="flags">${t.countries.map(flag).join(" ")}</span>
      <span class="title">${Bun.escapeHTML(t.title)}</span>
      ${t.subtitle ? `<span class="sub">${Bun.escapeHTML(t.subtitle)}</span>` : ""}
      <span class="when">${Bun.escapeHTML(dateRange(t.start, t.end))}${t.start ? " · " : ""}${t.days} days</span>
    </a>`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Trips</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Google+Sans:wght@400;500;700&family=Google+Sans+Text:wght@400;500&display=swap" rel="stylesheet" />
    <style>
      :root { --ink: #1f1f1f; --muted: #5e5e5e; --line: #e8eaed; --blue: #0b57d0; --sans: "Google Sans", Roboto, Arial, sans-serif; --text: "Google Sans Text", Roboto, Arial, sans-serif; }
      body { margin: 0; background: #f8fafd; color: var(--ink); font: 14px/20px var(--text); -webkit-font-smoothing: antialiased; }
      main { max-width: 720px; margin: 0 auto; padding: 48px 16px; }
      header { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 24px; }
      h1 { margin: 0; font: 500 28px/36px var(--sans); }
      header span { color: var(--muted); }
      header a { color: var(--blue); text-decoration: none; }
      .trips { display: grid; gap: 12px; }
      .trip { display: grid; gap: 2px; padding: 18px 20px; border-radius: 16px; background: #fff; color: inherit; text-decoration: none;
        box-shadow: 0 1px 2px rgba(60, 64, 67, 0.3), 0 1px 3px 1px rgba(60, 64, 67, 0.15); }
      .trip:hover { box-shadow: 0 1px 3px rgba(60, 64, 67, 0.3), 0 4px 8px 3px rgba(60, 64, 67, 0.15); }
      .trip.past { opacity: 0.6; }
      .flags { font-size: 20px; line-height: 28px; }
      .title { font: 500 20px/28px var(--sans); }
      .sub, .when { color: var(--muted); }
      .empty { color: var(--muted); }
    </style>
  </head>
  <body>
    <main>
      <header>
        <h1>Trips</h1>
        ${name ? `<span>${Bun.escapeHTML(name)} · <a href="https://auth.aza.network/logout">Sign out</a></span>` : ""}
      </header>
      <div class="trips">${trips.map(card).join("") || '<p class="empty">No trips yet. Publish one with <code>travel map publish</code>.</p>'}</div>
    </main>
  </body>
</html>`;
}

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
        return htmlResponse(page(html, { trip, key: mapsKey, api: `/api/trips/${slug}`, script: { src: viewerPath } }));
    }
    return htmlResponse('<!doctype html><title>Not found</title><p>No trip here. <a href="/">All trips</a></p>', 404);
  },
});
console.log(`travel site on http://${server.hostname}:${server.port}, trips in ${state}`);
