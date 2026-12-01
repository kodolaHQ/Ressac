import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { DEFAULT_TEMPLATES } from "../../../packages/kernel/src/index";
import { initialState } from "../core/state/initial-state";
import { FIRST_TIME, type FirstTimeId } from "../shared/hints";
import { listen, tid, type TestServer } from "./actions";
import { WIDGET_DATA, WIDGET_FOLDER, setOnHome, tileText, writeTile } from "./journee";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { startServer } from "./server";
import { click, inUi, waitUi } from "./ui";

// Météo and Flux collected by Ressac itself, with AI off and on. No real web: open-meteo and the feeds are this server.

let ollama: TestServer;
let web: Awaited<ReturnType<typeof startServer>>;
/** Every open-meteo request, with its query. */
const asked: string[] = [];
let w: LaunchedRessac | undefined;
let m: Marionette;
let dataDir: string | undefined;

const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** A forecast for today on this machine's clock and zone (the host's tile reads today's day and hours). Like open-meteo's, each day's max and min are its hours' (the headline and the curve agree). */
function forecast() {
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, i) => localDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + i)));
  const hours = days.flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d}T${pad(h)}:00`));
  return {
    utc_offset_seconds: -today.getTimezoneOffset() * 60,
    current: { temperature_2m: 7.4, weather_code: 3 },
    hourly: { time: hours, temperature_2m: hours.map((_, i) => 4 + ((i % 24) / 23) * 7.2), weather_code: hours.map(() => 3) },
    daily: { time: days, temperature_2m_max: days.map(() => 11.2), temperature_2m_min: days.map(() => 3.5), weather_code: days.map(() => 61) },
  };
}
const PLACES: Record<string, object> = {
  Bordeaux: { name: "Bordeaux", admin1: "Nouvelle-Aquitaine", country: "France", latitude: 44.84, longitude: -0.58 },
  Lyon: { name: "Lyon", admin1: "Auvergne-Rhône-Alpes", country: "France", latitude: 45.76, longitude: 4.84 },
};

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Le Fil</title><link>https://exemple.test/</link>${Array.from(
  { length: 7 },
  (_, i) => `<item><title>Article RSS ${i + 1}</title><link>https://exemple.test/rss/${i + 1}</link><pubDate>${hoursAgo(2 * i + 1).toUTCString()}</pubDate></item>`,
).join("")}</channel></rss>`;
const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Le Carnet</title>${[1, 2]
  .map((i) => `<entry><title>Billet Atom ${i}</title><link href="https://exemple.test/atom/${i}"/><updated>${hoursAgo(i * 0.5).toISOString()}</updated></entry>`)
  .join("")}</feed>`;

/** « Ajouter un flux »'s known sources for the run: this server's feeds, never the real web. */
const catalogue = () => [
  { category: "news", name: "Le Fil", url: `${web.url}/feed.xml`, lang: "fr" },
  { category: "tech", name: "Byte Tide", url: `${web.url}/tide.xml`, lang: "en" },
  { category: "tech", name: "Le Carnet", url: `${web.url}/atom.xml`, lang: "fr" },
];

beforeAll(async () => {
  ollama = await listen((_req, res) => res.writeHead(200, { "Content-Type": "application/json" }).end('{"models":[]}'));
  const json = (res: import("node:http").ServerResponse, body: unknown) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  web = await startServer({
    routes: {
      "/v1/search": (req, res) => {
        asked.push(req.url!);
        const name = new URL(req.url!, "http://x").searchParams.get("name") ?? "";
        json(res, { results: Object.entries(PLACES).filter(([k]) => k.startsWith(name)).map(([, p]) => p) });
      },
      "/v1/forecast": (req, res) => {
        asked.push(req.url!);
        json(res, forecast());
      },
      // Feeds: item links on a non-local host (the tile keeps no local link).
      "/feed.xml": (_req, res) => res.writeHead(200, { "Content-Type": "application/rss+xml" }).end(RSS),
      "/blog": (_req, res) => res.writeHead(200, { "Content-Type": "text/html" }).end('<html><head><title>Blog</title><link rel="alternate" type="application/atom+xml" href="/atom.xml"></head><body>Blog</body></html>'),
      "/atom.xml": (_req, res) => res.writeHead(200, { "Content-Type": "application/atom+xml" }).end(ATOM),
      "/page": (_req, res) => res.writeHead(200, { "Content-Type": "text/html" }).end("<html><head><title>Rien</title></head><body>Pas de flux</body></html>"),
    },
  });
});
afterAll(async () => {
  await ollama?.close();
  await web?.close();
});
afterEach(async () => {
  await w?.close();
  w = undefined;
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
  dataDir = undefined;
});

/** A session that starts on the home page; `prepare` writes into the data folder before the launch. */
async function launch(ai: boolean, prepare?: (dataDir: string) => Promise<void>, again = false): Promise<void> {
  if (!again) {
    dataDir = await mkdtemp(join(os.tmpdir(), "ressac-data-"));
    const s = initialState();
    s.settings.hints.seen = Object.keys(FIRST_TIME) as FirstTimeId[];
    s.settings.startOnHome = true;
    s.settings.language = "fr";
    s.settings.agentView = "terminal";
    await writeFile(join(dataDir, "session.json"), JSON.stringify(s));
  }
  await prepare?.(dataDir!);
  // AI off: no starter widgets seeded (a fresh space has none until AI is on).
  w = await launchRessac({
    ai,
    dataDir,
    starterHarvests: !ai,
    width: 1440,
    height: 1000,
    env: { RESSAC_OLLAMA_URL: ollama.url, RESSAC_TEST_OPEN_METEO_URL: web.url, RESSAC_TEST_LOCAL_ADDRESSES: "1", RESSAC_TEST_FEED_CATALOGUE: JSON.stringify(catalogue()) },
  });
  m = w.marionette;
  await m.setContext("chrome");
  await has(tid("widget-journee"), 30_000);
}

const has = (selector: string, ms = 15_000) => waitUi(m, "return !!doc.querySelector(arguments[0])", [selector], ms);
const gone = (selector: string, ms = 15_000) => waitUi(m, "return !doc.querySelector(arguments[0])", [selector], ms);
const present = (selector: string) => inUi<boolean>(m, "return !!doc.querySelector(arguments[0])", [selector]);
/** Types into a field as a person would: its value, then the input event Svelte listens to. */
const type = (selector: string, text: string) =>
  inUi(m, "const f = doc.querySelector(arguments[0]); f.focus(); f.value = arguments[1]; f.dispatchEvent(new ui.Event('input', { bubbles: true }));", [selector, text]);
const meteoFile = () => readFile(join(dataDir!, "connections", "meteo.json"), "utf8").then((t) => JSON.parse(t), () => null);
const TILE_CITY = `${tid("journee")} ${tid("city-search")}`;

async function chooseBordeaux(): Promise<void> {
  await type(`${TILE_CITY} ${tid("city-input")}`, "Bord");
  await click(m, `${TILE_CITY} ${tid("city-option")}`, { text: "Bordeaux, Nouvelle-Aquitaine, France" });
}

it("AI off: a fresh home shows the tile and asks for the city", async () => {
  await launch(false);
  await has(TILE_CITY);
  expect(await present(tid("ai-asleep-widgets"))).toBe(false);
  expect(await present(tid("home-ai-needed"))).toBe(false);
  // The browser-made home: its marker lets the first AI start still place the AI starters.
  expect(existsSync(join(dataDir!, "workspace", "home", ".browser-home"))).toBe(true);
});

it("choosing a city fills the tile", async () => {
  await launch(false);
  await chooseBordeaux();
  expect(await tileText(m, "7° maintenant")).toContain("11° max");
  await has(`${tid("journee")} .curve`);
  await gone(TILE_CITY);
  await expect.poll(async () => (await meteoFile())?.place?.name, { timeout: 15_000 }).toBe("Bordeaux");
});

it("widgets that need AI are left out and counted", async () => {
  await launch(false, async (d) => {
    await cp(join(DEFAULT_TEMPLATES, "fr", "widgets", "actus-tech"), join(d, "workspace", "home", "widgets", "actus-tech"), { recursive: true });
  });
  await has(tid("home-ai-needed"));
  expect(await inUi(m, "return doc.querySelector(arguments[0]).textContent", [tid("home-ai-needed")])).toContain("1 widget demande l'IA");
  expect(await present(tid("widget-actus-tech"))).toBe(false);
  await click(m, tid("home-ai-needed-open"));
  await waitUi(m, "return doc.querySelector(arguments[0])?.getAttribute('aria-current') === 'page'", [tid("settings-nav-agent")]);
});

it("removing Météo in Navigateur mode keeps it removed; the menu adds it back", { timeout: 120_000 }, async () => {
  // Shown on the grid (« Afficher sur l'accueil »): its card has the menu with « Retirer ».
  await launch(false, (d) => setOnHome(d, "meteo-ressac", true));
  const card = tid("widget-meteo-ressac");
  await has(`${card} ${tid("city-search")}`);
  await click(m, `${card} button[aria-label="Options du widget"]`);
  await click(m, `${card} [role="menuitem"]`, { text: "Retirer" });
  await click(m, `${tid("removal-confirmation")} .main`);
  await gone(card);
  await expect.poll(() => existsSync(WIDGET_FOLDER(dataDir!, "meteo-ressac")), { timeout: 15_000 }).toBe(false);
  await w!.close();
  w = undefined;
  // Relaunched on the same data: the home is read again, Météo stays out and is offered.
  await launch(false, undefined, true);
  await click(m, tid("home-options"));
  await has(tid("home-add-meteo-ressac"));
  expect(await present(card)).toBe(false);
  expect(existsSync(WIDGET_FOLDER(dataDir!, "meteo-ressac"))).toBe(false);
  await click(m, tid("home-add-meteo-ressac"));
  await has(`${card} ${tid("city-search")}`, 20_000);
  expect(existsSync(join(dataDir!, "connections", "meteo-removed"))).toBe(false);
});

it("AI on: a home with an agent meteo offers « Ajouter la météo » and never adds it by itself", { timeout: 120_000 }, async () => {
  const before = asked.length;
  await launch(true, async (d) => {
    const folder = join(d, "workspace", "home", "widgets", "meteo");
    await cp(join(DEFAULT_TEMPLATES, "fr", "widgets", "meteo"), folder, { recursive: true });
    const { harvest: _, ...decl } = JSON.parse(await readFile(join(folder, "widget.json"), "utf8"));
    await writeFile(join(folder, "widget.json"), JSON.stringify({ ...decl, config: { ville: "Lyon" } }));
    // A tile, so Météo's figures have a place to show.
    await writeTile(d);
  });
  await has(tid("widget-meteo"));
  // The home is read: nothing added, no city asked of open-meteo.
  expect(await present(tid("widget-meteo-ressac"))).toBe(false);
  expect(existsSync(WIDGET_FOLDER(dataDir!, "meteo-ressac"))).toBe(false);
  expect(asked.slice(before).filter((u) => u.startsWith("/v1/search"))).toEqual([]);
  await click(m, tid("home-options"));
  await click(m, tid("home-add-meteo-ressac"));
  await has(tid("widget-meteo-ressac"), 20_000);
  // The agent's city carried, asked once; no « Votre ville ? ».
  await expect.poll(async () => (await meteoFile())?.data?.city, { timeout: 20_000 }).toBe("Lyon");
  expect(asked.slice(before).filter((u) => u.startsWith("/v1/search"))).toEqual(["/v1/search?name=Lyon&count=1&language=fr&format=json"]);
  expect(await present(tid("city-search"))).toBe(false);
  expect(existsSync(join(WIDGET_DATA(dataDir!, "meteo-ressac"), "state.json"))).toBe(true);
});

const fluxFile = () => readFile(join(dataDir!, "connections", "flux.json"), "utf8").then((t) => JSON.parse(t), () => null);
const DIALOG = tid("feed-dialog");
/** « Ajouter un flux » from the home's menu, an address typed and sent. */
async function addFeed(address: string): Promise<void> {
  await click(m, tid("home-options"));
  await click(m, tid("home-add-flux"));
  await has(`${DIALOG} ${tid("feed-address")}`);
  await type(`${DIALOG} ${tid("feed-address")}`, address);
  await click(m, `${DIALOG} ${tid("feed-add")}`);
}
const reads = () => inUi<string[]>(m, `return [...doc.querySelectorAll('${tid("journee")} ${tid("journee-read")} .what')].map((e) => e.textContent.trim());`);

it("adding a feed address shows its articles in the tile", async () => {
  await launch(false);
  await addFeed(`${web.url}/feed.xml`);
  await gone(DIALOG);
  await tileText(m, "Article RSS 1");
  await expect.poll(reads, { timeout: 15_000 }).toEqual(["Article RSS 1", "Article RSS 2", "Article RSS 3", "Article RSS 4", "Article RSS 5"]);
  // The widget is there, hidden under the tile: no card on the grid.
  expect(existsSync(WIDGET_FOLDER(dataDir!, "flux"))).toBe(true);
  expect(await present(tid("widget-flux"))).toBe(false);
});

it("the tile invites to a first feed; its own field adds it and the invitation leaves", async () => {
  await launch(false);
  const invite = tid("journee-invite-flux");
  const field = `${invite} ${tid("feed-address")}`;
  // « Annuler », then Escape on the empty field, close it back to the invitation.
  await click(m, tid("journee-invite-flux-go"));
  await click(m, `${invite} ${tid("feed-cancel")}`);
  await has(tid("journee-invite-flux-go"));
  await click(m, tid("journee-invite-flux-go"));
  await inUi(m, "doc.querySelector(arguments[0]).dispatchEvent(new ui.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));", [field]);
  await has(tid("journee-invite-flux-go"));
  await click(m, tid("journee-invite-flux-go"));
  await has(field);
  await type(field, `${web.url}/feed.xml`);
  await click(m, `${invite} ${tid("feed-add")}`);
  await tileText(m, "Article RSS 1");
  await gone(invite);
});

it("the cross hides an invitation for good: gone at once, still gone once the home is read again", { timeout: 120_000 }, async () => {
  await launch(false);
  const invite = tid("journee-invite-flux");
  await click(m, tid("journee-invite-flux-hide"));
  await gone(invite);
  await expect.poll(() => readFile(join(dataDir!, "home-invites-dismissed"), "utf8").catch(() => ""), { timeout: 15_000 }).toBe('["flux"]');
  await w!.close();
  w = undefined;
  // Relaunched on the same data: the home's first read asks the city and shows the invitations in the same render.
  await launch(false, undefined, true);
  await has(`${tid("journee")} ${tid("city-search")}`, 30_000);
  expect(await present(invite)).toBe(false);
  // « ··· › Ajouter un flux » stays.
  await click(m, tid("home-options"));
  await has(tid("home-add-flux"));
});

it("a known source is found by name and added in one click; the catalogue then shows it added", async () => {
  await launch(false);
  await click(m, tid("home-options"));
  await click(m, tid("home-add-flux"));
  await type(`${DIALOG} ${tid("feed-address")}`, "le fil");
  await waitUi(m, "return [...doc.querySelectorAll(arguments[0])].map((e) => e.textContent).join('|').includes('Le Fil')", [`${DIALOG} ${tid("feed-result")}`]);
  // The option itself adds (no button inside it).
  await click(m, `${DIALOG} ${tid("feed-result")}`, { text: "Le Fil" });
  await gone(DIALOG);
  await tileText(m, "Article RSS 1");
  expect((await fluxFile()).feeds).toEqual([{ url: `${web.url}/feed.xml`, title: "Le Fil" }]);
  // Back in the dialog, « Parcourir » opens on Actualités: Le Fil is there, added.
  await click(m, tid("home-options"));
  await click(m, tid("home-add-flux"));
  await click(m, `${DIALOG} ${tid("feed-browse")}`);
  await waitUi(m, "const r = [...doc.querySelectorAll(arguments[0])].find((e) => e.textContent.includes('Le Fil')); return !!r?.querySelector(arguments[1]);", [`${DIALOG} ${tid("feed-source")}`, tid("feed-source-added")]);
});

it("Parcourir from the tile's invitation: a category lists its sources, the UI's language first, and « Ajouter » adds one", async () => {
  await launch(false);
  const invite = tid("journee-invite-flux");
  await click(m, tid("journee-invite-flux-go"));
  await click(m, `${invite} ${tid("feed-browse")}`);
  await click(m, `${invite} ${tid("feed-category")}`, { text: "Tech" });
  const names = () => inUi<string[]>(m, "return [...doc.querySelectorAll(arguments[0])].map((e) => e.querySelector('.name').textContent.trim());", [`${invite} ${tid("feed-source")}`]);
  await expect.poll(names, { timeout: 10_000 }).toEqual(["Le Carnet", "Byte Tide"]);
  await click(m, `${invite} [aria-label="Ajouter Le Carnet"]`);
  await tileText(m, "Billet Atom 1");
  await gone(invite);
  expect((await fluxFile()).feeds).toEqual([{ url: `${web.url}/atom.xml`, title: "Le Carnet" }]);
});

it("adding a site finds its declared feed", async () => {
  await launch(false);
  const before = web.paths.length;
  await addFeed(`${web.url}/blog`);
  await gone(DIALOG);
  await tileText(m, "Billet Atom 1");
  expect(web.paths.slice(before)).toContain("/atom.xml");
  expect((await fluxFile()).feeds).toEqual([{ url: `${web.url}/atom.xml`, title: "Le Carnet" }]);
});

it("a page without feed says so", async () => {
  await launch(false);
  await addFeed(`${web.url}/page`);
  await waitUi(m, "return doc.querySelector(arguments[0])?.textContent.trim() === arguments[1]", [`${DIALOG} ${tid("feed-error")}`, "Aucun flux trouvé à cette adresse."]);
  // The field, disabled while it read, has the focus back (not the page).
  await waitUi(m, "return doc.activeElement === doc.querySelector(arguments[0])", [`${DIALOG} ${tid("feed-address")}`]);
  expect((await fluxFile())?.feeds ?? []).toEqual([]);
  expect(existsSync(WIDGET_FOLDER(dataDir!, "flux"))).toBe(false);
});

it("the detail lists feeds and removes one; removing Flux itself forgets every feed", { timeout: 120_000 }, async () => {
  await launch(false);
  await addFeed(`${web.url}/feed.xml`);
  await gone(DIALOG);
  await addFeed(`${web.url}/blog`);
  await gone(DIALOG);
  await tileText(m, "Billet Atom 1");
  await click(m, `${tid("journee")} ${tid("journee-heading")}`);
  await has(`${tid("journee-detail")} ${tid("feed-row")}`);
  expect(await inUi<number>(m, "return doc.querySelectorAll(arguments[0]).length", [`${tid("journee-detail")} ${tid("feed-row")}`])).toBe(2);
  await click(m, `${tid("journee-detail")} ${tid("feed-remove")}`);
  await waitUi(m, "return doc.querySelectorAll(arguments[0]).length === 1", [`${tid("journee-detail")} ${tid("feed-row")}`]);
  await click(m, tid("journee-back"));
  await expect.poll(reads, { timeout: 15_000 }).toEqual(["Billet Atom 1", "Billet Atom 2"]);
  // « Retirer » on Flux itself: its saved feeds go too, the tile invites to a first feed again.
  await click(m, `${tid("journee")} ${tid("journee-heading")}`);
  await click(m, `${tid("journee-detail")} ${tid("journee-remove")}`);
  await click(m, `${tid("removal-confirmation")} .main`);
  await expect.poll(fluxFile, { timeout: 15_000 }).toMatchObject({ feeds: [], data: null });
  await has(tid("journee-invite-flux"));
  expect(existsSync(WIDGET_FOLDER(dataDir!, "flux"))).toBe(false);
  // A new first feed comes alone: the old one does not come back with it.
  await addFeed(`${web.url}/feed.xml`);
  await gone(DIALOG);
  await expect.poll(reads, { timeout: 15_000 }).toEqual(["Article RSS 1", "Article RSS 2", "Article RSS 3", "Article RSS 4", "Article RSS 5"]);
  expect((await fluxFile()).feeds).toEqual([{ url: `${web.url}/feed.xml`, title: "Le Fil" }]);
});
