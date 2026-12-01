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

async function open(path: string) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(path.startsWith("file:") ? path : `${site}${path}`);
  await page.waitForSelector(".day-head");
  expect(errors).toEqual([]);
  return page;
}

/** Opens the second day (Phuket) from the keyboard: ↓ to its header, → to open it. */
async function openSecondDay(page: Page) {
  await page.locator(".day-head").first().focus();
  await page.keyboard.press("ArrowDown");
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
    expect(await card.locator(".place-fact small").first().textContent()).toBe("Wed, 2 Dec");
    expect(await card.locator(".place-photo").count()).toBeGreaterThan(0);
    expect(await card.locator("a.chip", { hasText: "Directions" }).getAttribute("href")).toContain(
      "destination_place_id=",
    );
    // No Google place widget, no shortcut hints, and Google's own shortcuts button is hidden.
    expect(await page.locator("gmp-place-details").count()).toBe(0);
    expect(await page.locator(".kbd-hint").count()).toBe(0);
    await page.waitForSelector(".gm-style");
    await page.waitForSelector('button[aria-label="Keyboard shortcuts"]', { state: "attached" });
    expect(await page.locator('button[aria-label="Keyboard shortcuts"]').filter({ visible: true }).count()).toBe(0);
    // A photo opens over the page; Escape closes it, then the card.
    await card.locator(".place-photo").first().click();
    await page.waitForSelector("#lightbox img");
    await page.keyboard.press("Escape");
    expect(await page.locator("#lightbox").isHidden()).toBe(true);
    await page.keyboard.press("Escape");
    expect(await page.locator("#place").isHidden()).toBe(true);
    await page.close();
  });

  test("map build still makes one file that opens from disk, with picks kept in the browser", async () => {
    const { out } = await run("map", "build", folder);
    const html = await Bun.file(out).text();
    expect(html).toContain('<script id="trip-data" type="application/json" data-key=');
    expect(html).not.toContain("data-api=");
    const page = await open(pathToFileURL(out).href);
    await openSecondDay(page);
    await page.locator(".item:has-text('Old Phuket Town') .pick").click();
    await page.reload();
    await openSecondDay(page);
    await page.waitForSelector(".item:has-text('Old Phuket Town') .pick.on");
    await page.close();
  });
});
