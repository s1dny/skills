import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type Browser, chromium, type Page } from "playwright-core";

// travel.aza.network as it runs: the site server on a fresh store, trips published with the
// CLI, and the map in a real browser against Google's live APIs (GOOGLE_MAPS_API_KEY in .env).
const root = new URL("..", import.meta.url).pathname;
const port = 18000 + Math.floor(Math.random() * 1000);
const site = `http://127.0.0.1:${port}`;
let state: string;
let folder: string;
let server: Bun.Subprocess<"ignore", "pipe", "inherit">;
let browser: Browser;

async function run(...args: string[]) {
  const proc = Bun.spawn(["bun", "run", "travel", ...args], {
    cwd: root,
    env: { ...process.env, TRAVEL_SITE: site, TRAVEL_SITE_PASSWORD: "" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`travel ${args.join(" ")}: ${err}`);
  return JSON.parse(out);
}

beforeAll(async () => {
  if (!process.env.GOOGLE_MAPS_API_KEY) throw new Error("GOOGLE_MAPS_API_KEY is not set (repository .env)");
  state = await mkdtemp(join(tmpdir(), "travel-site-"));
  folder = join(state, "trip");
  await cp(join(root, "skills/travel/assets/template"), folder, { recursive: true });
  server = Bun.spawn(["bun", "src/travel/site/server.ts"], {
    cwd: root,
    env: {
      ...process.env,
      TRAVEL_STATE: join(state, "store"),
      TRAVEL_PORT: String(port),
      GOOGLE_MAPS_BROWSER_KEY: process.env.GOOGLE_MAPS_API_KEY,
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  // The server prints its address once it listens.
  const reader = server.stdout.getReader();
  const { value } = await reader.read();
  expect(new TextDecoder().decode(value)).toContain(`:${port}`);
  reader.releaseLock();
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  server?.kill();
  await rm(state, { recursive: true, force: true });
});

// Opening a map asks Google for the map and nothing else: places and roads come with the trip.
const paidCalls: string[] = [];
async function open(path: string) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (/places\.googleapis|routes\.googleapis|PlaceService|DirectionsService/.test(request.url()))
      paidCalls.push(request.url());
  });
  await page.goto(path.startsWith("file:") ? path : `${site}${path}`);
  await page.waitForSelector(".day-head");
  expect(errors).toEqual([]);
  return page;
}

/**
 * Opens the second day (Phuket) from the keyboard: ↓ to its header, → to open it. On the day
 * itself it is already open (today's day opens on load).
 */
async function openSecondDay(page: Page) {
  await page.locator(".day-head").first().focus();
  await page.keyboard.press("ArrowDown");
  if ((await page.locator(".day-head").nth(1).getAttribute("aria-expanded")) !== "true")
    await page.keyboard.press("ArrowRight");
  await page.waitForSelector(".item:has-text('Promthep Cape')");
}

describe("travel site", () => {
  test("publish puts the trip on the site and the index lists it", async () => {
    const published = await run("map", "publish", folder);
    expect(published).toEqual({ url: `${site}/phuket-langkawi`, slug: "phuket-langkawi" });
    const trips = await (await fetch(`${site}/api/trips`)).json();
    expect(trips).toEqual([
      expect.objectContaining({ slug: "phuket-langkawi", title: "Phuket & Langkawi", start: "2026-12-01" }),
    ]);
    const index = await (await fetch(`${site}/`, { headers: { "remote-name": "Aiden" } })).text();
    expect(index).toContain('href="/phuket-langkawi"');
    expect(index).toContain("Aiden");
    // The trip's page carries its drive's road, fetched once by the server.
    expect(await (await fetch(`${site}/phuket-langkawi`)).text()).toMatch(/"routes":\{"DRIVE:[^"]+":"[^"]+"/);
  });

  test("publishing again keeps picks with their items when items move", async () => {
    const trip = await Bun.file(join(folder, "trip.json")).json();
    const cenang = trip.days[2].items.find((item: { name: string }) => item.name === "SkyCab & Sky Bridge");
    expect(cenang.pickKey).toBe("2026-12-03:skycab-sky-bridge");
    const pick = await fetch(`${site}/api/trips/phuket-langkawi/picks`, {
      method: "POST",
      body: JSON.stringify({ add: [cenang.pickKey] }),
    });
    expect(pick.ok).toBe(true);
    // A new first item on that day moves SkyCab down one; its pick stays with it.
    trip.days[2].items.unshift({ kind: "cafe", name: "Breakfast", suggest: true, places: [] });
    await Bun.write(join(folder, "trip.json"), JSON.stringify(trip));
    await run("map", "publish", folder);
    const pulled = await run("map", "pull", "phuket-langkawi");
    expect(pulled.picks.map((p: { name: string }) => p.name)).toEqual(["SkyCab & Sky Bridge"]);
    await fetch(`${site}/api/trips/phuket-langkawi/picks`, {
      method: "POST",
      body: JSON.stringify({ remove: [cenang.pickKey] }),
    });
  });

  test("bad slugs, missing trips and malformed picks are refused", async () => {
    expect((await fetch(`${site}/api/trips/Not_A_Slug`)).status).toBe(400);
    expect((await fetch(`${site}/api/trips/nowhere/picks`)).status).toBe(404);
    expect((await fetch(`${site}/nowhere`)).status).toBe(404);
    const bad = await fetch(`${site}/api/trips/phuket-langkawi/picks`, { method: "POST", body: '{"add":[1]}' });
    expect(bad.status).toBe(400);
    const notTrip = await fetch(`${site}/api/trips/x`, { method: "PUT", body: '{"days":"no"}' });
    expect(notTrip.status).toBe(400);
  });

  test("a pick made with Space shows for everyone with the trip open, and pull reads it back", async () => {
    const [a, b] = [await open("/phuket-langkawi"), await open("/phuket-langkawi")];
    await openSecondDay(a);
    await openSecondDay(b);
    // ↓ through the day to Promthep Cape, then Space adds it.
    const row = a.locator(".item:has-text('Promthep Cape')");
    while (!(await row.evaluate((el) => el === el.ownerDocument.activeElement))) await a.keyboard.press("ArrowDown");
    await a.keyboard.press("Space");
    await a.waitForSelector(".item:has-text('Promthep Cape') .pick.on");
    // Page b hears it over its event stream; picking one Sunset option dims the other there too.
    await b.waitForSelector(".item:has-text('Promthep Cape') .pick.on");
    await b.waitForSelector(".item.passed:has-text('Karon Viewpoint')");
    // And a reload still has it: picks live on the server, not in the browser.
    await b.reload();
    await openSecondDay(b);
    await b.waitForSelector(".item:has-text('Promthep Cape') .pick.on");

    const pulled = await run("map", "pull", "phuket-langkawi");
    expect(pulled.picks).toEqual([
      { date: "2026-12-02", name: "Promthep Cape", choice: "Sunset", key: "2026-12-02:promthep-cape" },
    ]);

    // Picking the other Sunset option swaps them, for both.
    await b.locator(".item:has-text('Karon Viewpoint') .pick").click();
    await a.waitForSelector(".item.passed:has-text('Promthep Cape')");
    const { picked } = (await (await fetch(`${site}/api/trips/phuket-langkawi/picks`)).json()) as { picked: string[] };
    expect(picked).toEqual(["2026-12-02:karon-viewpoint"]);
    await Promise.all([a.close(), b.close()]);
  });

  test("a place opens our own card, with hours for the trip day, and Escape closes it", async () => {
    const page = await open("/phuket-langkawi");
    await openSecondDay(page);
    await page.locator(".item:has-text('Promthep Cape')").click();
    const card = page.locator("#place .place-card");
    await card.waitFor({ timeout: 20_000 });
    expect(await card.locator("h2").textContent()).toContain("Promthep");
    expect(await card.locator(".place-fact small").first().textContent()).toContain("Wed, 2 Dec");
    expect(await card.locator(".place-photo").count()).toBeGreaterThan(0);
    // The photos load: Google serves them because the page sends no referrer for them.
    await page.waitForFunction(
      "[...document.querySelectorAll('.place-photo img')].every((img) => img.naturalWidth > 0)",
      null,
      { timeout: 20_000 },
    );
    // The main button opens the place in Google Maps.
    expect(await card.locator("a.chip.fill").textContent()).toContain("Open in Google Maps");
    expect(await card.locator("a.chip.fill").getAttribute("href")).toContain("place_id:");
    // Steps show their kind as an emoji.
    expect(await page.locator(".item:has-text('Promthep Cape') .icon").textContent()).toBe("🏛️");
    // No Google place widget, no shortcut hints, and Google's own shortcuts button is hidden.
    expect(await page.locator("gmp-place-details").count()).toBe(0);
    expect(await page.locator(".kbd-hint").count()).toBe(0);
    await page.waitForSelector(".gm-style");
    await page.waitForSelector('button[aria-label="Keyboard shortcuts"]', { state: "attached" });
    expect(await page.locator('button[aria-label="Keyboard shortcuts"]').filter({ visible: true }).count()).toBe(0);
    // "N photos" shows every photo in a grid; Escape goes back to the card.
    const shown = Number((await card.locator(".see-photos").textContent())!.match(/\d+/)![0]);
    await card.locator(".see-photos").click();
    expect(await page.locator("#place .gallery-photo").count()).toBe(shown);
    await page.keyboard.press("Escape");
    await card.waitFor();
    // A photo opens over the page; Escape closes it, then the card.
    await card.locator(".place-photo").first().click();
    await page.waitForSelector("#lightbox img");
    await page.keyboard.press("Escape");
    expect(await page.locator("#lightbox").isHidden()).toBe(true);
    await page.keyboard.press("Escape");
    expect(await page.locator("#place").isHidden()).toBe(true);
    await page.close();
    expect(paidCalls).toEqual([]);
  });

  test("the site keeps each place after its first fetch and serves it from then on", async () => {
    const trip = await Bun.file(join(folder, "trip.json")).json();
    const id = trip.days[1].items.find((item: { name: string }) => item.name === "Promthep Cape").places[0].placeId;
    type Kept = { id: string; photos: unknown[]; hours: string[]; fetched: string };
    const first = (await (await fetch(`${site}/api/places/${id}`)).json()) as Kept;
    expect(first).toMatchObject({ id, name: expect.stringContaining("Promthep"), source: "maps" });
    expect(first.photos.length).toBeGreaterThan(0);
    expect(first.hours).toHaveLength(7);
    const again = (await (await fetch(`${site}/api/places/${id}`)).json()) as Kept;
    expect(again.fetched).toBe(first.fetched);
    expect((await fetch(`${site}/api/places/not%20an%20id`)).status).toBe(400);
  });

  test("a place's details come from Google Maps' web data, and the Places API answers the same", async () => {
    const id = "ChIJgcxFcQWZ4jARLsIR9Qia9H0"; // Wat Pho, Bangkok
    const [maps, api] = await Promise.all([
      run("places", "details", id, "--source", "maps"),
      run("places", "details", id, "--source", "api"),
    ]);
    for (const place of [maps, api]) {
      expect(place.name).toContain("Wat Phra Chetuphon");
      expect(place.rating).toBeGreaterThan(4);
      expect(place.hours).toHaveLength(7);
      expect(place.photos.length).toBeGreaterThan(0);
      expect(place.reviews.length).toBeGreaterThan(0);
    }
    expect([maps.source, api.source]).toEqual(["maps", "places-api"]);
  });

  test("map build still makes one file that opens from disk, with picks kept in the browser", async () => {
    const built = await run("map", "build", folder);
    expect(built.places).toBe(10); // every place on the sample trip
    const html = await Bun.file(built.out).text();
    expect(html).toContain('<script id="trip-data" type="application/json" data-key=');
    expect(html).not.toContain("data-api=");
    expect(html).toMatch(/"routes":\{"DRIVE:[^"]+":"[^"]+"/);
    const page = await open(pathToFileURL(built.out).href);
    await openSecondDay(page);
    // The card comes from the file itself.
    await page.locator(".item:has-text('Promthep Cape')").click();
    await page.locator("#place .place-card h2").waitFor();
    await page.locator(".item:has-text('Old Phuket Town') .pick").click();
    await page.reload();
    await openSecondDay(page);
    await page.waitForSelector(".item:has-text('Old Phuket Town') .pick.on");
    await page.close();
    expect(paidCalls).toEqual([]);
  });
});
