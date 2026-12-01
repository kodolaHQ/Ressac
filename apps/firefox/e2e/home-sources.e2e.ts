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
/** A forecast for today on this machine's clock and zone (the host's tile reads today's day and hours). */
function forecast() {
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, i) => localDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + i)));
  const hours = days.flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d}T${pad(h)}:00`));
  return {
    utc_offset_seconds: -today.getTimezoneOffset() * 60,
    current: { temperature_2m: 7.4, weather_code: 3 },
    hourly: { time: hours, temperature_2m: hours.map((_, i) => 4 + (i % 24) / 3), weather_code: hours.map(() => 3) },
    daily: { time: days, temperature_2m_max: days.map(() => 11.2), temperature_2m_min: days.map(() => 3.5), weather_code: days.map(() => 61) },
  };
}
const PLACES: Record<string, object> = {
  Bordeaux: { name: "Bordeaux", admin1: "Nouvelle-Aquitaine", country: "France", latitude: 44.84, longitude: -0.58 },
  Lyon: { name: "Lyon", admin1: "Auvergne-Rhône-Alpes", country: "France", latitude: 45.76, longitude: 4.84 },
};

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
    env: { RESSAC_OLLAMA_URL: ollama.url, RESSAC_TEST_OPEN_METEO_URL: web.url, RESSAC_TEST_LOCAL_ADDRESSES: "1" },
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
