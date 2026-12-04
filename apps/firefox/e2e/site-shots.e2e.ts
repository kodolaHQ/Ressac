import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, it } from "vitest";
import { dispatch, state, waitReady } from "./firefox";
import { HOME_NOW, setOnHome, writeFixture, writeLayout } from "./journee";
import { launchRessac, type LaunchedRessac } from "./launch";
import type { Marionette } from "./marionette";
import { click, inUi, keyDown, keyUp, pressKeys, typeText, waitUi } from "./ui";

/**
 * The website's pictures, in one language per run, on a throwaway profile with the machine's real agent tools (its own
 * container and ports). Run by hand only: RESSAC_SITE_SHOTS=en|fr, RESSAC_SITE_STEP=shots|film|all, RESSAC_SITE_AURA=aube|lagon|verger|glacier|braise
 * (the first space's aura, so the window's; default aube). Output: dist/site-shots/<lang>/, each file named with its aura.
 * Only Wikipedia pages and « Your day » fed with made-up sources: no third-party news or logos.
 */
const lang = process.env.RESSAC_SITE_SHOTS as "en" | "fr" | undefined;
const step = process.env.RESSAC_SITE_STEP ?? "all";
const AURAS = ["aube", "lagon", "verger", "glacier", "braise"] as const;
const aura = (process.env.RESSAC_SITE_AURA ?? "aube") as (typeof AURAS)[number];
if (!AURAS.includes(aura)) throw new Error(`RESSAC_SITE_AURA: one of ${AURAS.join(", ")}`);
const OUT = path.resolve(import.meta.dirname, "../dist/site-shots", lang ?? "none");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const T = {
  en: {
    wiki: "en", pages: ["Bordeaux", "Garonne", "Tidal_bore", "Dune_of_Pilat"], search: "bordeaux",
    spaces: [["Personal", "🏠"], ["Work", "💼", "lagon"], ["Travel", "🌍", "glacier"]],
    prompt: "Compare the three biggest tidal bores in the world (height, speed, best season) and make me a recap.",
  },
  fr: {
    wiki: "fr", pages: ["Bordeaux", "Garonne", "Mascaret", "Dune_du_Pilat"], search: "bordeaux",
    spaces: [["Perso", "🏠"], ["Travail", "💼", "lagon"], ["Voyage", "🌍", "glacier"]],
    prompt: "Compare les trois plus grands mascarets du monde (hauteur, vitesse, meilleure saison) et fais-moi un récap.",
  },
}[lang ?? "fr"];

/** A day of late 2026 around HOME_NOW (2026-11-28 07:40): 31 is 1 December. */
const day = (d: number, h = 0) => `2026-${d < 31 ? "11" : "12"}-${String(d < 31 ? d : d - 30).padStart(2, "0")}T${String(h).padStart(2, "0")}:00:00`;
const surfDay = (good: boolean, d: number, spot: string) =>
  good ? { date: day(d).slice(0, 10), ok: "1", spot, debut: day(d, 8), fin: day(d, 10), metres: 1.4 } : { date: day(d).slice(0, 10), ok: "0", spot, metres: 0.6 };
const JOURNEE = {
  en: {
    tile: "Your day",
    meteo: { name: "Weather", now: "now" },
    surf: { name: "Surf", yes: "Good waves at {spot}, between {debut} and {fin}.", no: "Flat at {spot}: a day for the city.", spot: "Lacanau", unit: "waves" },
    lecture: { name: "Reading", articles: [["A browser that tidies its own tabs", "The Code Journal"], ["Local models now fit on a laptop", "Bytes"], ["The web without third-party cookies, a year on", "The Code Journal"]] },
    sorties: { name: "Going out", later: "Concert at {lieu}", place: "Quai des Sons" },
  },
  fr: {
    tile: "Votre journée",
    meteo: { name: "Météo", now: "maintenant" },
    surf: { name: "Surf", yes: "Belles vagues à {spot}, entre {debut} et {fin}.", no: "Plat à {spot} : journée en ville.", spot: "Lacanau", unit: "vagues" },
    lecture: { name: "À lire", articles: [["Un navigateur qui range ses onglets tout seul", "Le Journal du Code"], ["Les modèles locaux tiennent sur un portable", "Octets"], ["Le web sans cookies tiers, un an après", "Le Journal du Code"]] },
    sorties: { name: "Sorties", later: "Concert au {lieu}", place: "Quai des Sons" },
  },
}[lang ?? "fr"];

/** « Your day » across the home, fed by four made-up sources hidden under it (their default): weather, surf, reading, going out. */
async function seedJournee(dataDir: string): Promise<void> {
  const tile = path.join(dataDir, "workspace/home/widgets/journee");
  mkdirSync(tile, { recursive: true });
  const sizes = { min: { w: 4, h: 4 }, max: { w: 12, h: 10 }, default: { w: 8, h: 9 } };
  writeFileSync(path.join(tile, "widget.json"), JSON.stringify({ name: JOURNEE.tile, builtin: "journee", sizes, sources: { account: [], public: [], web: false } }));
  const { meteo, surf, lecture, sorties } = JOURNEE;
  const temps = [4, 6, 10, 11, 8, 6, 5];
  await writeFixture(dataDir, "meteo", {
    name: meteo.name,
    example: {
      actuel: { temperature: 6 },
      jours: [28, 29, 30, 31, 32].map((d, i) => ({ date: day(d).slice(0, 10), min: [4, 5, 7, 6, 3][i], max: [11, 12, 13, 10, 9][i] })),
      heures: [6, 9, 12, 15, 18, 21, 23].map((h, i) => ({ heure: day(28, h), temperature: temps[i]! })),
    },
    resume: {
      chiffres: [
        { valeur: "actuel.temperature", unite: "°C", libelle: meteo.now },
        { elements: "jours", date: "date", valeur: "max", unite: "°", libelle: "max" },
        { elements: "jours", date: "date", valeur: "min", unite: "°", libelle: "min" },
      ],
      courbe: { points: "heures", quand: "heure", valeur: "temperature", unite: "°" },
    },
  });
  const tone = { champ: "ok", table: { "1": "bon", "0": "mauvais" } };
  await writeFixture(dataDir, "surf", {
    name: surf.name,
    example: { jours: [true, false, true, false, true].map((good, i) => surfDay(good, 28 + i, surf.spot)) },
    resume: {
      verdict: { elements: "jours", date: "date", phrase: surf.yes, trous: { spot: "spot", debut: "debut", fin: "fin" }, si: { champ: "ok", egal: "1" }, sinon: surf.no, ton: tone },
      chiffres: [{ elements: "jours", date: "date", valeur: "metres", unite: " m", libelle: surf.unit }],
      moments: { elements: "jours", debut: "debut", fin: "fin", titre: "spot", ton: tone },
    },
  });
  await writeFixture(dataDir, "lecture", {
    name: lecture.name,
    example: { articles: lecture.articles.map(([title, source], i) => ({ title, source, url: `https://lecture.exemple.invalid/${i}` })) },
    resume: { a_lire: { elements: "articles", titre: "title", source: "source", lien: "url", max: 3 } },
  });
  await writeFixture(dataDir, "sorties", {
    name: sorties.name,
    // Tonight on the timeline, the next concert in « Plus tard » alone: one list each, or both show it twice.
    example: { ce_soir: [{ date: day(28, 20), fin: day(28, 23), lieu: sorties.place }], a_venir: [{ date: day(33, 20), lieu: sorties.place }] },
    resume: { moments: { elements: "ce_soir", debut: "date", fin: "fin", titre: "lieu" }, plus_tard: { elements: "a_venir", date: "date", texte: sorties.later } },
  });
  for (const id of ["meteo", "surf", "lecture", "sorties"]) await setOnHome(dataDir, id, undefined);
  await writeLayout(dataDir, [], { w: 1000, h: 640 });
  // No « nouveau style » offer over the picture.
  writeFileSync(path.join(dataDir, "home-migration-dismissed"), "");
}

let w: LaunchedRessac | undefined;
afterAll(async () => w?.close());

async function shoot(m: Marionette, name: string): Promise<void> {
  await sleep(900);
  const png = (await m.command<{ value: string }>("WebDriver:TakeScreenshot", { full: false, hash: false })).value;
  writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(png, "base64"));
}

describe.skipIf(!lang)("site shots", () => {
  it("captures and films", { timeout: 45 * 60_000 }, async () => {
    mkdirSync(OUT, { recursive: true });
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-site-"));
    await seedJournee(dataDir);
    // The agent's CLI is downloaded on first use, per data folder: take the one the maintainer's Ressac already has.
    cpSync(path.join(os.homedir(), "Ressac/workspace/.ressac/cli/claude"), path.join(dataDir, "workspace/.ressac/cli/claude"), { recursive: true });
    w = await launchRessac({
      dataDir,
      width: 1440,
      height: 900,
      realTools: true,
      prefs: { "ui.systemUsesDarkTheme": 1, "ui.prefersReducedMotion": 0 },
      env: { RESSAC_CONTAINER: "ressac-workshop-readme", RESSAC_CONTAINER_PORTS: "5340-5359", RESSAC_TEST_MAC_LANGUAGES: lang === "en" ? "en-US" : "fr-FR", RESSAC_TEST_HOME_NOW: HOME_NOW },
    });
    const m = w.marionette;
    await m.setContext("chrome");
    await waitReady(m);
    await dispatch(m, { type: "chooseLanguage", language: lang! });
    await dispatch(m, { type: "setHintsEnabled", enabled: false });
    await dispatch(m, { type: "chooseEngine", engine: "duckduckgo" });
    const s0 = await state(m);
    const windowId = s0.windows[0]!.id;
    const home = s0.spaces[0]!;
    const [first, ...others] = T.spaces;
    await dispatch(m, { type: "updateSpace", id: home.id, name: first![0]!, icon: first![1]!, private: false, profile: home.profile, aura });
    for (const [name, icon, aura] of others) await dispatch(m, { type: "createSpace", name: name!, icon: icon!, aura: aura as "lagon" | "glacier", private: false, profile: "default", windowId });
    await dispatch(m, { type: "activateSpace", windowId, id: home.id });
    const open = async (url: string) => {
      const before = new Set(Object.keys((await state(m)).tabs));
      const s = await dispatch(m, { type: "openTab", windowId, url });
      return Object.keys(s.tabs).find((id) => !before.has(id))!;
    };

    if (step !== "film") {
      // Your way: the space's home (shown only while it has no tab) with « Your day », and its spaces at the foot of the sidebar.
      await waitUi(m, "return !!doc.querySelector('[data-testid=\"journee-timeline\"]')", [], 30_000);
      await sleep(3000);
      await shoot(m, `your-way-${lang}-${aura}`);

      // Day one: a calm page, a few tabs, ⌘T with a search.
      const wiki = (p: string) => `https://${T.wiki}.wikipedia.org/wiki/${p}?vectornightmode=1`;
      const pinned = await open(`https://${T.wiki}.wikipedia.org/?vectornightmode=1`);
      for (const p of T.pages.slice(1)) await open(wiki(p));
      const bordeaux = await open(wiki(T.pages[0]!));
      await sleep(8000);
      await dispatch(m, { type: "pinTab", id: pinned });
      // Each tab shown once, so the ⌃Tab switcher has a preview of it.
      for (const id of Object.keys((await state(m)).tabs).filter((id) => id !== bordeaux)) {
        await dispatch(m, { type: "activateTab", id });
        await sleep(1500);
      }
      await dispatch(m, { type: "activateTab", id: bordeaux });
      await sleep(2000);
      await shoot(m, `day-one-plain-${lang}-${aura}`);
      await pressKeys(m, "Meta+t");
      await waitUi(m, "return doc.activeElement?.dataset.testid === 'command-input'");
      await typeText(m, T.search);
      await sleep(1500);
      await shoot(m, `day-one-${lang}-${aura}`);
      await pressKeys(m, "Escape");

      // Bonus: the ⌃Tab switcher, held open.
      await keyDown(m, "Control");
      await pressKeys(m, "Tab");
      await sleep(600);
      await pressKeys(m, "Tab");
      await shoot(m, `your-way-ctrltab-${lang}-${aura}`);
      await pressKeys(m, "Escape");
      await keyUp(m, "Control");
      for (const id of Object.keys((await state(m)).tabs)) await dispatch(m, { type: "closeTab", id });
    }

    if (step === "shots") return;
    // The live recap: the agent searches in its tab, its thumbnail turns, the recap fills in.
    const terminal = () => inUi<string>(m, "return (doc.querySelector('.xterm-rows')?.textContent ?? '').replace(/\\u00a0/g, ' ')", [], "agent");
    // The agent starts beside a page; past two spaces its button is folded into ⋯, so the panel opens by its action.
    await open(`https://${T.wiki}.wikipedia.org/wiki/${T.pages[2]}?vectornightmode=1`);
    await sleep(4000);
    await dispatch(m, { type: "toggleAgentPanel", windowId });
    for (const end = Date.now() + 120_000; !/❯/.test(await terminal().catch(() => "")) && Date.now() < end; ) await sleep(1000);
    await sleep(3000);
    await click(m, ".xterm-screen", { frame: "agent" });
    // Accents are not keys the test keyboard knows: the request goes down the panel's own terminal channel.
    await inUi(m, "ui.ressac.agent.write(arguments[0]); return true;", [T.prompt], "agent");
    const frames = path.join(OUT, `frames-${aura}`);
    mkdirSync(frames, { recursive: true });
    let n = 0, onRecap = false, last = "", turnsBefore = -1, still = 0;
    const frame = async () => {
      const png = (await m.command<{ value: string }>("WebDriver:TakeScreenshot", { full: false, hash: false })).value;
      writeFileSync(path.join(frames, `${String(n++).padStart(5, "0")}.png`), Buffer.from(png, "base64"));
    };
    for (let i = 0; i < 3; i++, await sleep(700)) await frame();
    await inUi(m, "ui.ressac.agent.write('\\r'); return true;", [], "agent");
    for (const end = Date.now() + 35 * 60_000; Date.now() < end; await sleep(1500)) {
      await frame();
      // No decision model here: the agent asks before an address it wrote itself; the viewer would say yes.
      if (await inUi<boolean>(m, "return !!doc.querySelector('[data-testid=\"request-modal\"][data-armed] button.allow')").catch(() => false))
        await click(m, "[data-testid=\"request-modal\"] button.allow").catch(() => {});
      const recap = Object.values((await state(m)).tabs).find((t) => t.url.startsWith("ressac://recap/"));
      if (recap && !onRecap) {
        onRecap = true;
        await dispatch(m, { type: "activateTab", id: recap.id });
      }
      // Done: the recap is shown, no « Thinking… (12s · …) » spinner, and no new « done 5:20 PM » turn for 30 s (the rest of the terminal keeps moving).
      const t = await terminal().catch(() => last);
      const turns = (t.match(/done \d+:\d+/g) ?? []).length;
      still = turns > 0 && turns === turnsBefore && !/…\s*\(\d+[sm]/.test(t) ? still + 1 : 0;
      [last, turnsBefore] = [t, turns];
      if (onRecap && still > 20) break;
    }
    writeFileSync(path.join(OUT, `agent-end-${aura}.txt`), last);
  });
});
