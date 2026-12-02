import { cp, lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { key } from "./google.ts";
import { bundleViewer, page, template } from "./page.ts";
import { Store } from "./place-info.ts";

/** Places and routes fetched for built maps, kept between builds. */
const store = () =>
  new Store(join(process.env.XDG_CACHE_HOME ?? join(process.env.HOME ?? ".", ".cache"), "travel"), key);

export const site = process.env.TRAVEL_SITE ?? "https://travel.aza.network";

export const help = `  bun run travel map init <folder>     # copy the satellite map template and install it; then write <folder>/trip.json
  bun run travel map build <folder> [--title "Langkawi vs Krabi"] [--out <file.html>]   # single self-contained HTML (default <folder>/map.html)
  bun run travel map publish <folder> [--slug tubman-2027]   # put the trip on ${site}/<slug>, picks shared by everyone on it
  bun run travel map pull <slug>       # the published trip and everyone's picks`;

const sh = async (cmd: string[], cwd: string) => {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if ((await proc.exited) !== 0) throw new Error(`${cmd.join(" ")} failed: ${await new Response(proc.stderr).text()}`);
};

async function init(folder: string) {
  const target = resolve(folder);
  if (await lstat(target).catch(() => null)) throw new Error(`Destination already exists: ${target}`);
  await cp(template, target, { recursive: true, filter: (p) => !p.includes("node_modules") });
  await sh(["bun", "install"], target);
  return { path: target, edit: join(target, "trip.json"), next: `bun run travel map build ${target}` };
}

/**
 * Bundles map.ts, trip.json, its places' cards, its roads and the browser Maps key into one HTML
 * file that opens straight from disk and asks Google for nothing but the map.
 */
async function build(folder: string, args: string[]) {
  const { values } = parseArgs({ args, options: { title: { type: "string" }, out: { type: "string" } }, strict: true });
  if (!key) throw new Error("GOOGLE_MAPS_API_KEY is not set (repository .env)");
  const dir = resolve(folder);
  const pkg = (await Bun.file(join(dir, "package.json")).json()) as { dependencies?: object };
  // Folders from before the viewer loaded Maps itself import @googlemaps/js-api-loader.
  if (pkg.dependencies && !(await Bun.file(join(dir, "node_modules/.bin")).exists())) await sh(["bun", "install"], dir);
  const trip = await Bun.file(join(dir, "trip.json")).json();
  const kept = store();
  const [routes, placeData] = await Promise.all([kept.routes(trip), kept.places(trip)]);
  const js = await bundleViewer(dir, { "process.env.GOOGLE_MAPS_API_KEY": JSON.stringify(key) });
  const html = page(await Bun.file(join(dir, "index.html")).text(), {
    trip: { ...trip, routes, placeData },
    key,
    script: { inline: js },
    title: values.title,
  });
  const out = resolve(values.out ?? join(dir, "map.html"));
  await Bun.write(out, html);
  return { out, bytes: html.length, places: Object.keys(placeData).length, routes: Object.keys(routes).length };
}

export const slugOf = (title: string) =>
  title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);

/**
 * The site is behind Authelia, which takes the `claude` account's password as HTTP Basic auth:
 * TRAVEL_SITE_PASSWORD, or the Keychain item travel.aza.network / claude.
 */
async function authorization(): Promise<Record<string, string>> {
  let password = process.env.TRAVEL_SITE_PASSWORD;
  if (password === undefined) {
    const proc = Bun.spawn(["security", "find-generic-password", "-s", "travel.aza.network", "-a", "claude", "-w"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if ((await proc.exited) !== 0)
      throw new Error(
        "No password for travel.aza.network: set TRAVEL_SITE_PASSWORD or add the Keychain item travel.aza.network / claude",
      );
    password = (await new Response(proc.stdout).text()).trim();
  }
  return password ? { authorization: `Basic ${btoa(`claude:${password}`)}` } : {};
}

async function call(path: string, init: RequestInit = {}) {
  const response = await fetch(`${site}${path}`, {
    ...init,
    redirect: "manual",
    headers: { ...(await authorization()), "content-type": "application/json", ...init.headers },
  });
  if (response.status >= 300 && response.status < 400)
    throw new Error(`${site} asked to sign in (HTTP ${response.status}): the claude password was refused`);
  const body = await response.text();
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${site}${path}: HTTP ${response.status} ${body}`);
  return JSON.parse(body) as unknown;
}

type Item = {
  name: string;
  kind: string;
  choice?: string;
  suggest?: boolean;
  pickKey?: string;
  places?: { name: string }[];
};
type Trip = { title: string; days: { date?: string; items: Item[] }[] };

/**
 * Gives every item a pickKey from its day and name, so a pick stays with its item when a later
 * publish adds, removes or reorders items around it. Items that already have one keep it.
 */
function keyItems(trip: Trip) {
  const taken = new Set(trip.days.flatMap((day) => day.items.map((item) => item.pickKey).filter(Boolean)));
  trip.days.forEach((day, d) => {
    for (const item of day.items) {
      if (item.pickKey) continue;
      const base = `${day.date ?? `day${d}`}:${slugOf(item.name) || item.kind}`;
      let key = base;
      for (let n = 2; taken.has(key); n++) key = `${base}-${n}`;
      taken.add(key);
      item.pickKey = key;
    }
  });
}

async function publish(folder: string, args: string[]) {
  const { values } = parseArgs({ args, options: { slug: { type: "string" } }, strict: true });
  const file = join(resolve(folder), "trip.json");
  const trip = (await Bun.file(file).json()) as Trip;
  keyItems(trip);
  // The keys are written back, so the next edit of trip.json starts from them.
  await Bun.write(file, `${JSON.stringify(trip, null, 2)}\n`);
  const slug = values.slug ?? slugOf(trip.title);
  await call(`/api/trips/${slug}`, { method: "PUT", body: JSON.stringify(trip) });
  return { url: `${site}/${slug}`, slug };
}

async function pull(slug: string) {
  const trip = (await call(`/api/trips/${slug}`)) as Trip;
  const { picked } = (await call(`/api/trips/${slug}/picks`)) as { picked: string[] };
  // Picks are the viewer's item keys: pickKey, or `<day>:<item>` (`activity:` for activities, which
  // are options by default), with `:place:<n>` for one stop of a multi-place item.
  const chosen = new Set(picked);
  const picks = trip.days.flatMap((day, d) =>
    day.items.flatMap((item, i) => {
      const keys = item.pickKey ? [item.pickKey] : [`activity:${d}:${i}`, `${d}:${i}`];
      const key = keys.find((k) => chosen.has(k));
      if (key) return [{ date: day.date, name: item.name, choice: item.choice, key }];
      return (item.places ?? []).flatMap((place, n) => {
        const stop = keys.map((k) => `${k}:place:${n}`).find((k) => chosen.has(k));
        return stop ? [{ date: day.date, name: place.name, choice: item.choice, key: stop }] : [];
      });
    }),
  );
  return { url: `${site}/${slug}`, trip, picked, picks };
}

export async function main([command, target, ...args]: string[]) {
  if (!target) throw new Error(help);
  if (command === "init") return init(target);
  if (command === "build") return build(target, args);
  if (command === "publish") return publish(target, args);
  if (command === "pull") return pull(target);
  throw new Error(help);
}
