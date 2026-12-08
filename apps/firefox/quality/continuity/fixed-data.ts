import type { ServerResponse } from "node:http";
import { dispatch, state, waitFor } from "../../e2e/firefox.ts";
import { writeFixture, writeLayout, writeTile } from "../../e2e/journee.ts";
import type { Marionette } from "../../e2e/marionette.ts";
import { startServer } from "../../e2e/server.ts";

// The fixed test profile of the continuity screens: invented pages, spaces and widgets, never an owner's data nor a real site.

/** A fixed port: tab addresses are on screen (⌘T's results), a random one would change them every run. Outside the e2e and quality machine ranges. */
const PORT = 5420;
const WIDGETS = ["meteo", "matchs"];

/** Pages by space; the first space is the default « Perso ». */
const SPACES: { name?: string; icon?: string; pages: string[] }[] = [
  { pages: ["Recette du far breton", "Marées de la semaine", "Liste de courses", "Plan du sentier côtier"] },
  { name: "Travail", icon: "💼", pages: ["Compte rendu de réunion", "Feuille de route", "Notes de version"] },
  { name: "Lecture", icon: "📚", pages: ["Chroniques du large"] },
];
export const PAGE_TITLES = SPACES.flatMap((s) => s.pages);

const page = (res: ServerResponse, title: string) =>
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(
    `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:16px/1.5 Georgia,serif;margin:48px auto;max-width:640px;color:#222;background:#fbfaf7}</style>` +
      `<h1>${title}</h1><p>Une page de test locale, toujours la même, pour comparer les écrans d'une version à l'autre.</p>`,
  );

/** The local pages, one per title at /<n>.html. */
export function startPages() {
  return startServer({ port: PORT, routes: Object.fromEntries(PAGE_TITLES.map((t, i) => [`/${i + 1}.html`, (_req: unknown, res: ServerResponse) => page(res, t)])) });
}

/** Before launch: the home's « Votre journée » tile and two widgets on their example data (no harvest: never the web). */
export async function seedHome(dataDir: string): Promise<void> {
  await writeTile(dataDir);
  for (const id of WIDGETS) await writeFixture(dataDir, id);
  await writeLayout(dataDir, WIDGETS);
}

/** After launch: three spaces, eight tabs, all loaded; the first space ends on its home. */
export async function seedTabs(m: Marionette, url: string): Promise<void> {
  const windowId = (await state(m)).windows[0]!.id;
  const first = (await state(m)).windows[0]!.activeSpace;
  let n = 0;
  for (const [i, s] of SPACES.entries()) {
    if (i > 0) await dispatch(m, { type: "createSpace", name: s.name!, icon: s.icon!, private: false, profile: "default", windowId });
    const spaceId = (await state(m)).windows[0]!.activeSpace;
    // Opened in front, one at a time: a background tab is not loaded until shown (its address as title, no icon).
    for (const title of s.pages) {
      await dispatch(m, { type: "openTab", windowId, spaceId, url: `${url}/${++n}.html`, agentReached: false });
      await waitFor(m, "const b = gBrowser.selectedBrowser; return b.webProgress.isLoadingDocument ? null : b.contentTitle", (t) => t === title, 15_000);
    }
  }
  // No tip card: which tip shows is not fixed.
  await dispatch(m, { type: "setHintsEnabled", enabled: false });
  await dispatch(m, { type: "activateSpace", windowId, id: first });
  await dispatch(m, { type: "showBlankPage", windowId });
  // Every tab keeps its page's title.
  await waitFor(m, `return (async () => Object.values((await ChromeUtils.importESModule("chrome://browser/content/ressac/store.sys.mjs").ready).state.tabs).map((t) => t.title).sort())()`, (t: string[]) => JSON.stringify(t) === JSON.stringify([...PAGE_TITLES].sort()), 30_000);
}
