import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initialState } from "../core/state/initial-state";
import { FIRST_TIME, type FirstTimeId } from "../shared/hints";
import type { SyncRecord } from "../shared/sync";
import type { Action } from "../shared/api";
import { URL_SETTINGS } from "../shared/model";
import { createSync, type Sync } from "../host/sync/engine";
import { newStore } from "../test/sync/harness";
import { dispatch, state, waitReady } from "./firefox";
import { WIDGET_FOLDER, tileText } from "./journee";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { startServer } from "./server";
import { click, inUi, missingApi, waitUi } from "./ui";

// The home's Météo place and Flux feeds across devices: « Mac » is an engine in this test process that made the vault
// with its city in it; the app joins with the recovery words. No real web: open-meteo and the feed are this server.

let w: LaunchedRessac | undefined;
let m: Marionette;
let other: Sync | undefined;
let web: Awaited<ReturnType<typeof startServer>> | undefined;
const temps: string[] = [];
afterEach(async () => {
  try {
    if (w) expect(await missingApi(m)).toEqual([]);
  } finally {
    other?.stop();
    other = undefined;
    await w?.close();
    w = undefined;
    await web?.close();
    web = undefined;
    for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
  }
});

const tid = (id: string) => `[data-testid="${id}"]`;
const has = (sel: string, ms = 10_000) => waitUi(m, "return !!doc.querySelector(arguments[0])", [sel], ms);
const shows = (sel: string, wanted: string, ms = 10_000) =>
  waitUi(m, "return doc.querySelector(arguments[0])?.textContent.replace(/\\s+/g, ' ').includes(arguments[1])", [sel, wanted], ms);
const fill = (sel: string, value: string) =>
  inUi(m, "const el = doc.querySelector(arguments[0]); el.focus(); el.value = arguments[1]; el.dispatchEvent(new ui.Event('input', { bubbles: true }));", [sel, value]);

const BORDEAUX = { name: "Bordeaux", region: "Nouvelle-Aquitaine", country: "France", latitude: 44.84, longitude: -0.58 };
const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Le Fil</title><item><title>Un article</title><link>https://exemple.test/1</link></item></channel></rss>`;
/** Every open-meteo forecast asked, with its query. */
const forecasts: string[] = [];
let got: SyncRecord[] = [];

/** « Mac » makes a vault with its Météo city (and `feeds`, if given) in it, and polls it; its recovery words. */
async function macVault(feeds?: { url: string; title: string }[]) {
  const root = mkdtempSync(join(tmpdir(), "ressac-sync-home-"));
  temps.push(root);
  const folder = join(root, "cloud");
  mkdirSync(folder);
  got = [];
  other = createSync({ dataDir: join(root, "mac"), appVersion: "1.0.0", key: newStore(), apply: (r) => got.push(...r), pollMs: 500, device: { name: "Mac", platform: "darwin" } });
  await other.enable(folder);
  await other.put([{ kind: "home-source", id: "meteo-ressac", data: { place: BORDEAUX } }, ...(feeds ? [{ kind: "home-source", id: "flux", data: { feeds } }] : [])]);
  await other.scan();
  const words = await other.createRecovery();
  await other.start();
  return { root, folder, words };
}

async function serve() {
  web = await startServer({
    routes: {
      "/v1/forecast": (req, res) => {
        forecasts.push(req.url!);
        // No current weather: the forecast is asked (what this test checks), its tile stays empty.
        res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
      },
      "/feed.xml": (_req, res) => res.writeHead(200, { "Content-Type": "application/rss+xml" }).end(RSS),
    },
  });
  return web;
}

let dataDir: string;
async function launch(root: string, folder: string) {
  web ??= await serve();
  // AI off, on the home: Météo is there (the browser-made home), so its forecast is read.
  dataDir = join(root, "data");
  mkdirSync(dataDir);
  const s = initialState();
  s.settings.hints.seen = Object.keys(FIRST_TIME) as FirstTimeId[];
  s.settings.startOnHome = true;
  s.settings.language = "fr";
  s.settings.agentView = "terminal";
  writeFileSync(join(dataDir, "session.json"), JSON.stringify(s));
  w = await launchRessac({
    ai: false,
    dataDir,
    starterHarvests: true,
    env: {
      RESSAC_TEST_REAUTH: "pass",
      RESSAC_TEST_SYNC_PICK: folder,
      RESSAC_TEST_KEYCHAIN: join(root, "keychain"),
      RESSAC_TEST_OPEN_METEO_URL: web.url,
      RESSAC_TEST_LOCAL_ADDRESSES: "1",
    },
  });
  m = w.marionette;
  await m.setContext("chrome");
  await waitReady(m);
  await has(tid("widget-journee"), 30_000);
}

/** Réglages › Synchronisation › the folder › « Clé de secours » (as in sync-spaces.e2e.ts). */
async function joinWithWords(words: string[]) {
  await click(m, tid("settings-button"));
  await has(tid("settings-page"));
  await click(m, tid("settings-nav-sync"));
  await click(m, tid("sync-join-pick"));
  await click(m, tid("sync-recover-open"));
  await waitUi(m, "return doc.querySelectorAll(arguments[0]).length === 24", [tid("sync-recover-word")]);
  await fill(tid("sync-recover-word"), words.join(" "));
  await click(m, tid("sync-recover"));
  await shows(`${tid("sync-device")}[data-self="true"]`, "Clé de secours, non confirmé", 30_000);
}

/** The Météo place the home's settings show here. */
const placeHere = () => inUi<string | null>(m, "return (await ui.ressac.home.read()).widgets.find((w) => w.id === 'meteo-ressac')?.meteo?.place?.name ?? null");
const dataOf = (r: SyncRecord) => (r.del ? {} : (r.data as Record<string, unknown>));

describe("sync: home sources", () => {
  it("the other device's city shows here and is read; a feed added here reaches it", { timeout: 240_000 }, async () => {
    const { root, folder, words } = await macVault();
    await launch(root, folder);
    expect(await placeHere()).toBeNull();
    await joinWithWords(words);
    await expect.poll(placeHere, { timeout: 60_000 }).toBe("Bordeaux");
    // The source read the new city again (its refresh), from this device.
    await expect.poll(() => forecasts.some((u) => u.includes("latitude=44.84")), { timeout: 30_000 }).toBe(true);

    const url = `${web!.url}/feed.xml`;
    const added = await inUi<{ ok: boolean }>(m, "return await ui.ressac.home.flux.add(arguments[0])", [url]);
    expect(added.ok).toBe(true);
    await expect
      .poll(() => got.some((r) => r.kind === "home-source" && r.id === "flux" && JSON.stringify(dataOf(r).feeds) === JSON.stringify([{ url, title: "Le Fil" }])), { timeout: 60_000 })
      .toBe(true);
    // Mac's city was applied here, never put back: such a put would sit in this device's log before the feed, so Mac would have it by now.
    expect(got.filter((r) => r.kind === "home-source" && r.id === "meteo-ressac")).toEqual([]);
  });

  it("a feed received while Flux is off this home is read; adding Flux shows its articles at once", { timeout: 240_000 }, async () => {
    const url = `${(await serve()).url}/feed.xml`;
    const { root, folder, words } = await macVault([{ url, title: "Le Fil" }]);
    await launch(root, folder);
    expect(existsSync(WIDGET_FOLDER(dataDir, "flux"))).toBe(false);
    await joinWithWords(words);
    const flux = () => {
      try {
        return JSON.parse(readFileSync(join(dataDir, "connections", "flux.json"), "utf8")) as { feeds: unknown[]; data: { articles: { title: string }[] } | null };
      } catch {
        return null;
      }
    };
    // Received and read, though no Flux widget is on this home; the widget is not put back by the sync.
    await expect.poll(() => flux()?.data?.articles.map((a) => a.title), { timeout: 60_000 }).toEqual(["Un article"]);
    expect(existsSync(WIDGET_FOLDER(dataDir, "flux"))).toBe(false);

    // Back on the home (settings closed), the tile's « Ajouter un flux » with that address: the articles show at once.
    const [settings] = Object.entries((await state(m)).tabs).find(([, t]) => t.url === URL_SETTINGS)!;
    await dispatch(m, { type: "closeTab", id: settings } as Action);
    const invite = tid("journee-invite-flux");
    await click(m, tid("journee-invite-flux-go"));
    await fill(`${invite} ${tid("feed-address")}`, url);
    await click(m, `${invite} ${tid("feed-add")}`);
    await tileText(m, "Un article", 30_000);
  });
});
