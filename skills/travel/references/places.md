# Places

Google Places API (New) with `GOOGLE_MAPS_API_KEY` from the repository `.env`.

- `places search --query` → name, placeId, lat/lng, types, rating, reviews, priceLevel, address, mapsUrl. Check the name and types match before using a result.
- `places nearby --lat --lng` → up to 20 places within `--radius` metres (default 1500), filtered by `--types` (Google place types such as `cafe`, `restaurant`, `market`, `tourist_attraction`, `hiking_area`, `beach`, `night_club`, `spa`), ranked by `popularity` or `distance`, with `km` from the centre.
- `places details <placeId>` → a place card's data: category, address, Google's summary, rating and count, price, phone, website, hours by weekday (0 Sunday), up to 12 photos and up to 8 reviews. It comes from Google Maps' own web data (no key, no charge) and falls back to the Places API; `--source maps|api` asks one. Use it to check opening hours and read reviews without spending API calls.

Popular times (busy hours) aren't available: the API doesn't return them and Google Maps hides them from signed-out visitors.
