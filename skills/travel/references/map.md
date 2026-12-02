# Map

A satellite Google map of a whole trip, published to travel.aza.network, or built as one HTML file that opens from disk. Google serves the imagery, place data and routes.

```sh
bun run travel map init /abs/trip-map          # copies the template and installs it
# write /abs/trip-map/trip.json
bun run travel map publish /abs/trip-map       # → https://travel.aza.network/<slug>, slug from the title (or --slug)
bun run travel map pull <slug>                 # the published trip, and everyone's picks as { date, name, choice, key }
bun run travel map build /abs/trip-map --title "Eclipse 2027"   # → /abs/trip-map/map.html
```

For edits, change trip.json and publish again (or rebuild to the existing HTML path with `--out`).

## The site

travel.aza.network is behind Authelia (groups `admin` and `travel`); its index lists every published trip. It runs on azalab-1 from this repository (`src/travel/site/server.ts`, the homelab's `modules/apps/travel.nix`), and keeps each trip and its picks as files in its state directory. Publishing replaces the trip and keeps its picks. Picks are shared: everyone with the trip open sees each pick as it is made.

`publish` gives every item without one a `pickKey` from its date and name and writes it back to trip.json, so picks stay with their items when items are added, removed or reordered. Keep those keys when editing a published trip. Run `map pull` before re-planning to see what was picked.

The CLI signs in as Authelia's `claude` account with HTTP Basic auth; the password is the Keychain item travel.aza.network / claude (or `TRAVEL_SITE_PASSWORD`). `TRAVEL_SITE` points the CLI at another server.

## Layout

The template is styled as a Google Maps product: Google Sans / Google Sans Text, Material 3 colour roles and motion, Material Symbols for the controls (only the glyphs it uses, subset by name in `index.html`), emoji for each step's kind, and Google's elevation shadows. On a phone the map sits on top, the trip below it, and place cards open as a sheet.

- **Left: the trip.** A header with the title, subtitle, dates and day count (on the site, ← goes back to every trip). Then one sticky header per day: the date (with a Today badge during the trip, when that day also opens on load), location pills with flags and a chevron. Days start collapsed. Click a header to expand it and fit the map to that day, then click again to collapse it. A day's plan hangs on a rail, each step with its kind's emoji on a tint of its Google Maps category colour (white for options not picked); "to book" steps carry a tag. Its options sit below under Gemini's "Ideas for this day", grouped "Pick one · <choice>". Clicking a map pin expands the day and highlights its step. Clicking a step fits the map to it and opens its place card.
- **Centre: the map.** Each country gets the next colour for its lines and pills: cyan, orange, indigo, pink, teal, amber, brown, slate. Pins are Google-style teardrops with the step's emoji, filled with its category colour; unpicked options are white with a coloured rim. Selected pins enlarge. Flights are white dashed great-circle arcs with a plane. Trains are dotted lines, ferries are light-blue dashes, and drives and walks follow real roads (kept routes, below).
- **Right: the place card only.** It's our own card, not Google's widget: a tall mosaic of four photos (click one for full size with ← / →; "N photos" swaps the card for a grid of every photo, ← or Escape goes back), name, category and price, Google's one-line summary, tiles for the hours on that step's trip date and the rating, Open in Google Maps / Website / Call, the address, every day's hours, website and phone, then reviews with avatars (click one for its full text). It shows a shimmer while loading, opens when you click a pin or a step, and closes with ✕ or Escape. Opening a day fetches its places in parallel. Trip information never goes here.
- **Keyboard**, not shown on the page: ↑/↓ move through the open days' headers and steps and show each on the map, Home/End jump to the ends, → opens a day, ← closes it, Space adds or removes an option, Enter opens a step, Escape closes the photo or the place card; ←/→ step through photos. Google's own "Keyboard shortcuts" button is hidden; the map's own shortcuts still work.

## Plan vs AI options

Each day starts with fixed logistics such as transfers, flights and stays. Sightseeing, meals and other activities start as options with a plus button, alongside suggested alternatives. Set `suggest: true` for other optional items or `suggest: false` for an explicitly fixed activity. Each option has one place. Give every item one short, useful line under its title using `detail` for planned steps or `why` for suggestions. Use the title for the stop or action and the detail line for new information, such as timing, logistics, or what to look for. The map truncates overflow with an ellipsis. None of them changes the plan until the user taps its **+** button. The option then moves into the plan, its button becomes a filled blue check and its pin fills blue. Picks are saved in the browser. The plan is ordered by time of day: morning legs first, evening legs last, everything else (picked options included) between, and the night's stay at the end. Each item's slot is worked out from its kind, time, neighbours and name (sunset, dinner, night…); set `slot: "start" | "mid" | "end"` to say it outright, or `endOfDay: true` for closing steps such as an early night.

Give mutually exclusive activities on the same day a shared `choice` label. They appear under one **Pick one** heading. Adding an option removes any other selected option in that group from the plan.

Give the user plenty to choose from: about 6–10 options on every full day, each one place with a one-line `why`. Never put several options in one card. Never suggest replacing a `booked` item.

All icons are emoji, including kind glyphs and the plane on flight arcs. The exceptions are the add/check pick button and the place panel close button, which are Material icons.

## trip.json

```json
{
  "title": "Phuket & Langkawi",
  "days": [
    {
      "date": "2026-12-02",
      "place": "Kata",
      "country": "TH",
      "locations": [{ "name": "Sydney", "country": "AU" }, { "name": "Kata", "country": "TH" }],
      "items": [
        { "kind": "flight", "name": "Sydney → Phuket", "time": "10:05", "detail": "JQ27 · arrives 16:00", "booking": "booked",
          "from": { "name": "Sydney Airport", "placeId": "ChIJ…", "lat": -33.95, "lng": 151.18, "country": "AU" },
          "to": { "name": "Phuket International Airport", "placeId": "ChIJ…", "lat": 8.105, "lng": 98.305 } },
        { "kind": "sight", "name": "Big Buddha", "choice": "Afternoon", "detail": "Hilltop views over southern Phuket.", "places": [{ "name": "Phuket Big Buddha", "placeId": "ChIJ…", "lat": 7.83, "lng": 98.31 }] },
        { "kind": "market", "name": "Old Phuket Town", "suggest": true, "choice": "Afternoon", "why": "Sino-Portuguese shophouses and cafés.", "places": [ … ] },
        { "kind": "sight", "name": "Promthep Cape", "suggest": true, "choice": "Sunset", "why": "…", "places": [ … ] },
        { "kind": "sight", "name": "Karon Viewpoint", "suggest": true, "choice": "Sunset", "why": "…", "places": [ … ] }
      ]
    }
  ]
}
```

- **Trip:** `title`, optional `subtitle` (shown on the site's index) and `days`.
- **Day:** `date` (ISO; optional for undated sections such as "Where to stay"), `place` (fallback header location), `country` (default ISO 3166 alpha-2 for flags and colours), optional `title` and `items` in time order. For travel days, use `locations` in route order with a `name` and `country` for each stop shown in the header. Older `place` strings with arrows split into pills using the day's country.
- **Item:** `kind`, `name`, plus optional `time`, `detail` (flight number, duration, nights), `price` (short string with currency and basis), `booking` (`"booked"` or `"to book"`; not shown, but booked items are never replaced), `suggest`, `endOfDay`, `slot`, `choice`, `why` (one line, for suggestions) and `pickKey` (set by `publish`). Older trips with `id` and `replaces` still load: each replacement and its target become one `choice` group.
- **Movement items** (`kind` flight, train, ferry, drive, walk) have `from` and `to` places, which are drawn as a line. For other items, write one stop per entry with a single place in `places`. The template also splits older multi-place entries into separate rows with their own pins and place cards. Shared notes appear on the first row. Set `detail` on each subsequent place to give its row a distinct subtitle.
- **Place:** `name`, `lat`, `lng`, `placeId` (opens Google's card) and optional `country` (defaults to the day's country; set it on the departure airport of an international flight). For a place without a Google place ID, such as a private rental, give an authored HTML `description` with a dated listing link instead. Coordinates may be approximate; say so in the description.
- `kind` sets the emoji: flight ✈️, train 🚆, ferry ⛴️, boat 🚤, drive 🚗, walk 🚶, stay 🛏️, beach 🏖️, hike 🥾, sight 🏛️, museum 🏺, mosque 🕌, church ⛪, castle 🏰, view 🌅, park 🌳, village 🏘️, market 🛍️, food 🍽️, cafe ☕, bar 🍸, bath 🛁, tour 🧭, event ⭐, eclipse 🌑, dive 🤿, stars 🌌.
- Only drive between road-connected places. A failed route falls back to a dashed straight line and is logged in the browser console.
- `?place=<placeId>` opens a card on load. Edit the folder's `map.ts`/`index.html` freely; `build` bundles them. The site serves the template's own, so a change meant for the site goes in `skills/travel/assets/template`.

Report fetch dates, stay dates and inclusions for prices alongside the delivered file, not on the map.

## Place cards and roads

A map asks Google for the map tiles and nothing else. A place card's data (`src/travel/place-info.ts`) comes from Google Maps' own web data: the place page names the preview request the Maps app makes, which answers without a key or a charge. It is undocumented; when it fails or changes shape, the Places API answers instead (the log says which, and each card records its `source`). Roads for drive and walk legs come from the Routes API once and never again. Both are kept on disk: places for a week (hours and reviews change), roads for good.

- The site keeps them under its state folder (`cache/`), fetches a trip's roads and places when it is published, puts the roads in the page and serves cards at `/api/places/<placeId>`. A trip's card on the index shows the landscape photo of its best-known sight (the kept place with the most ratings; airports and stations aren't sights).
- `map build` keeps them in `~/.cache/travel` and writes every road and card into the file.
- `places details <placeId> [--source maps|api]` prints one card's data.

Photos are Google's own image URLs, sized by suffix; the page loads them with no referrer, which Google requires for them.

## Google Cloud

Project `trip-maps-512505` (account plarza@plarza.com; manage with `gcloud services api-keys`). An AUD 1 budget alert is set.

- `trip-maps-local`, in the repository .env, for the CLI and built files. On 23 October 2026 the user approved removing its website restrictions so that files opened from disk work. It is restricted to `maps-backend` (Maps JavaScript), `places`, `routes` and `placewidgets` (Google's old place card widget; no longer used). The key is visible in the built HTML, so don't commit or publish built maps.
- `travel-site`, for travel.aza.network only (`GOOGLE_MAPS_BROWSER_KEY` in the homelab's `travel_env` secret on azalab-1): restricted to `https://travel.aza.network/*` and to `maps-backend`, `places` and `routes`. The site's server uses `trip-maps-local` (`GOOGLE_MAPS_API_KEY` in the same secret) for roads and the Places API fallback.
