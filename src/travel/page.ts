import { join } from "node:path";

/** The map template: index.html, map.ts and a sample trip.json. */
export const template = new URL("../../skills/travel/assets/template/", import.meta.url).pathname;

const tripTag = '<script id="trip-data" type="application/json"></script>';
const moduleTag = '<script type="module" src="./map.ts"></script>';

/** Bundles a map folder's map.ts (the viewer) for the browser. */
export async function bundleViewer(dir: string, define: Record<string, string> = {}) {
  const bundle = await Bun.build({ entrypoints: [join(dir, "map.ts")], target: "browser", minify: true, define });
  if (!bundle.success) throw new Error(bundle.logs.map(String).join("\n"));
  return bundle.outputs[0]!.text();
}

type PageOptions = {
  trip: { title: string; [field: string]: unknown };
  /** Browser Maps key. */
  key: string;
  /** The trip's API path on the site; picks are then shared, not kept in the browser. */
  api?: string;
  /** Where the site serves place cards (`<places>/<placeId>`); a built file carries them in the trip. */
  places?: string;
  /** The viewer inline (a file that opens from disk) or by URL (the site). */
  script: { inline: string } | { src: string };
  title?: string;
};

/**
 * The map page: the template's index.html with the trip, the key and the viewer filled in. Folders
 * from before the trip was in the page have no trip element; their map.ts imports trip.json.
 */
export function page(html: string, { trip, key, api, places, script, title }: PageOptions) {
  if (!html.includes(moduleTag)) throw new Error(`index.html must load the map with ${moduleTag}`);
  // "<" escaped, so nothing in the trip can end the script element.
  const json = JSON.stringify(trip).replaceAll("<", "\\u003c");
  const attrs = [
    `data-key="${Bun.escapeHTML(key)}"`,
    api ? `data-api="${Bun.escapeHTML(api)}"` : "",
    places ? `data-places="${Bun.escapeHTML(places)}"` : "",
  ].filter(Boolean);
  const viewer =
    "inline" in script
      ? `<script type="module">\n${script.inline.replaceAll("</script", "<\\/script")}\n</script>`
      : `<script type="module" src="${Bun.escapeHTML(script.src)}"></script>`;
  return html
    .replace(tripTag, () => `<script id="trip-data" type="application/json" ${attrs.join(" ")}>${json}</script>`)
    .replace(moduleTag, () => viewer)
    .replace(/<title>.*?<\/title>/, () => `<title>${Bun.escapeHTML(title ?? trip.title)}</title>`);
}
