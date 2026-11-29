import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";
import { dispatch, state, waitReady } from "./firefox";
import { FIXTURES, HOME_NOW, SEVEN, setOnHome, WIDGET_FOLDER, writeFixture, writeLayout, writeTile } from "./journee";
import { launchRessac } from "./launch";
import type { Marionette } from "./marionette";
import { click, waitUi } from "./ui";

/**
 * « Votre journée » with the seven fixtures, to compare with the mockups: today, tomorrow, the week, a detail and the
 * narrow list. Run by hand only: RESSAC_JOURNEE_SHOTS=1 (RESSAC_JOURNEE_SHOTS_DIR, default dist/journee-shots/).
 */
const OUT = process.env.RESSAC_JOURNEE_SHOTS_DIR ?? path.resolve(import.meta.dirname, "../dist/journee-shots");
const TEMPLATES = path.resolve(import.meta.dirname, "../../../packages/kernel/templates/fr/widgets");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function shoot(m: Marionette, name: string): Promise<void> {
  // Pictures, not checks: the arriving view's spring has settled.
  await sleep(900);
  const png = (await m.command<{ value: string }>("WebDriver:TakeScreenshot", { full: false, hash: false })).value;
  writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(png, "base64"));
}

describe.skipIf(!process.env.RESSAC_JOURNEE_SHOTS)("Votre journée shots", () => {
  it("captures the periods, a detail and the narrow list", { timeout: 300_000 }, async () => {
    mkdirSync(OUT, { recursive: true });
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-journee-shots-"));
    await writeTile(dataDir);
    for (const id of SEVEN) await writeFixture(dataDir, id);
    await writeLayout(dataDir, SEVEN, { w: 1000, h: 720 });
    const w = await launchRessac({ dataDir, width: 1440, height: 1000, prefs: { "ui.prefersReducedMotion": 0 }, env: { RESSAC_TEST_HOME_NOW: HOME_NOW } });
    try {
      const m = w.marionette;
      await m.setContext("chrome");
      await waitReady(m);
      // No hint card above the home.
      await dispatch(m, { type: "setHintsEnabled", enabled: false });
      await waitUi(m, `return !!doc.querySelector('[data-testid="journee-timeline"]');`, [], 15_000);
      await shoot(m, "aujourdhui");
      await click(m, '[data-testid="journee-tab-tomorrow"]');
      await waitUi(m, `return doc.querySelector('[data-testid="journee-tab-tomorrow"]').getAttribute("aria-selected") === "true";`, [], 15_000);
      await shoot(m, "demain");
      await click(m, '[data-testid="journee-tab-week"]');
      await waitUi(m, `return doc.querySelectorAll('[data-testid="journee-week-day"]').length === 7;`, [], 15_000);
      await shoot(m, "semaine");
      await click(m, '[data-testid="journee-tab-today"]');
      // The week fades out over today: its title must be gone before today's is pressed.
      await waitUi(m, `return !!doc.querySelector('[data-testid="journee-timeline"]') && doc.querySelectorAll('[data-testid="journee-title"]').length === 1;`, [], 15_000);
      await click(m, '[data-testid="journee-title"] button');
      await waitUi(m, `return !!doc.querySelector('[data-testid="journee-detail"] browser');`, [], 15_000);
      await shoot(m, "detail");
      await click(m, '[data-testid="journee-back"]');
      // The tile always takes the home's width: the window narrows.
      await m.command("WebDriver:SetWindowRect", { width: 820, height: 1000 });
      await waitUi(m, `return !!doc.querySelector('[data-testid="journee-list"]');`, [], 15_000);
      await shoot(m, "etroite");
    } finally {
      await w.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("captures the shipped templates in the tile's detail, and the tile alone", { timeout: 300_000 }, async () => {
    mkdirSync(OUT, { recursive: true });
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-journee-shots-tpl-"));
    await writeTile(dataDir);
    // The shipped files (display, example) with one dated line each in the days after today: the tile's way to the detail
    // of a source with no verdict. The example gets the string fields that line reads.
    const later = (elements: string) => ({ plus_tard: { elements, date: "day", texte: "{label}" } });
    const examples = { meteo: "jours", "actus-tech": "articles" } as const;
    for (const [id, elements] of Object.entries(examples)) {
      const folder = WIDGET_FOLDER(dataDir, id);
      await cp(path.join(TEMPLATES, id), folder, { recursive: true });
      const example = JSON.parse(await readFile(path.join(folder, "example.json"), "utf8"));
      example[elements] = example[elements].map((e: object, i: number) => ({ ...e, day: `2026-11-${29 + (i % 5)}`, label: `${id} ${i + 1}` }));
      await writeFile(path.join(folder, "example.json"), JSON.stringify(example));
      await writeFile(path.join(folder, "resume.json"), JSON.stringify(later(elements)));
    }
    await writeLayout(dataDir, [], { w: 1000, h: 720 });
    const w = await launchRessac({ dataDir, width: 1440, height: 1000, prefs: { "ui.prefersReducedMotion": 0 }, env: { RESSAC_TEST_HOME_NOW: HOME_NOW } });
    try {
      const m = w.marionette;
      await m.setContext("chrome");
      await waitReady(m);
      await dispatch(m, { type: "setHintsEnabled", enabled: false });
      await waitUi(m, `return !!doc.querySelector('[data-testid="journee"] [data-key^="meteo:"]');`, [], 15_000);
      await shoot(m, "grille-tuile");
      for (const id of ["meteo", "actus-tech"]) {
        // The detail opens from the tile's own item of that widget (the key starts with its id).
        await waitUi(m, `return !!doc.querySelector('[data-testid="journee"] [data-key^="' + arguments[0] + ':"]');`, [id], 15_000);
        await click(m, `[data-testid="journee"] [data-key^="${id}:"]`);
        await waitUi(m, `return !!doc.querySelector('[data-testid="journee-detail"] browser');`, [], 15_000);
        await shoot(m, `detail-${id}`);
        await click(m, '[data-testid="journee-back"]');
        await waitUi(m, `return !doc.querySelector('[data-testid="journee-detail"]');`, [], 15_000);
      }
      // Mails is a connection widget: no line in the tile, its card on the grid is what to look at.
      await cp(path.join(TEMPLATES, "mails"), WIDGET_FOLDER(dataDir, "mails"), { recursive: true });
      await setOnHome(dataDir, "mails", true);
      await writeLayout(dataDir, ["mails"], { w: 1000, h: 500 });
      await waitUi(m, `return !!doc.querySelector('[data-testid="widget-mails"]');`, [], 15_000);
      await shoot(m, "grille-mails");
    } finally {
      await w.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

/** The README's sample day in English: the fixtures' texts translated, their dates and numbers kept. */
function english(): Record<string, (typeof FIXTURES)[string]> {
  const tr = (o: unknown, words: Record<string, string>): unknown => JSON.parse(Object.entries(words).reduce((t, [fr, en]) => t.split(fr).join(en), JSON.stringify(o)));
  const words: Record<string, string> = {
    "Coup du matin à": "Morning bite at", "Marée du matin à": "Morning tide at", "Ça mord à {spot}, entre {debut} et {fin}.": "Fish are biting at {spot}, between {debut} and {fin}.",
    "Ça ne mord pas à {spot}, restez au chaud.": "Nothing biting at {spot}, stay warm.", '"pêche"': '"fishing"', "{affiche} à {heure}.": "{affiche} at {heure}.",
    "France – Japon": "France – Japan", "France – Afrique du Sud": "France – South Africa", '"TF1"': '"BBC One"', '"France 2"': '"ITV"',
    "Un navigateur qui range ses onglets tout seul": "A browser that tidies its own tabs", "Les modèles locaux tiennent sur un portable": "Local models now fit on a laptop",
    "Le web sans cookies tiers, un an après": "The web without third-party cookies, a year on", "Le Journal du Code": "The Code Journal", "Octets": "Bytes",
    "Svelte 6 : ce qui change pour les runes": "Svelte 6: what changes for runes", "Écrire des tests e2e qui tiennent sous la charge": "Writing e2e tests that hold under load",
    "Firefox {version} sort aujourd'hui.": "Firefox {version} ships today.", "Sortie de Firefox {version}": "Firefox {version} release", "Sortie de {jeu}": "{jeu} release",
    '"maintenant"': '"now"', '"libelle":"max"': '"libelle":"high"', '"libelle":"min"': '"libelle":"low"', ".exemple.invalid": ".example.invalid",
  };
  const names: Record<string, string> = { matchs: "Matches", peche: "Fishing", "actus-tech": "Tech news", firefox: "Firefox releases", meteo: "Weather", jeux: "Game releases" };
  return Object.fromEntries(SEVEN.map((id) => {
    const f = FIXTURES[id]!;
    return [id, { name: names[id] ?? f.name, example: tr(f.example, words), resume: tr(f.resume, words) }];
  }));
}

describe.skipIf(!process.env.RESSAC_README_JOURNEE)("README: Votre journée", () => {
  it.each(["fr", "en"] as const)("captures the tile in %s", { timeout: 300_000 }, async (lang) => {
    mkdirSync(OUT, { recursive: true });
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-readme-journee-"));
    await writeTile(dataDir);
    if (lang === "en") await writeFile(join(WIDGET_FOLDER(dataDir, "journee"), "widget.json"), JSON.stringify({ ...JSON.parse(await readFile(join(WIDGET_FOLDER(dataDir, "journee"), "widget.json"), "utf8")), name: "Your day" }));
    const en = english();
    for (const id of SEVEN) await writeFixture(dataDir, id, lang === "en" ? en[id] : undefined);
    await writeLayout(dataDir, SEVEN, { w: 1000, h: 720 });
    // No « nouveau style » offer over the picture.
    await writeFile(join(dataDir, "home-migration-dismissed"), "");
    const w = await launchRessac({
      dataDir,
      width: 1440,
      height: 900,
      prefs: { "ui.systemUsesDarkTheme": 1, "ui.prefersReducedMotion": 0 },
      env: { RESSAC_TEST_HOME_NOW: HOME_NOW, RESSAC_TEST_MAC_LANGUAGES: lang === "en" ? "en-US" : "fr-FR" },
    });
    try {
      const m = w.marionette;
      await m.setContext("chrome");
      await waitReady(m);
      await dispatch(m, { type: "chooseLanguage", language: lang });
      await dispatch(m, { type: "setHintsEnabled", enabled: false });
      // The first space was named in the profile's first language.
      const space = (await state(m)).spaces[0]!;
      await dispatch(m, { type: "updateSpace", id: space.id, name: lang === "en" ? "Personal" : "Perso", icon: space.icon, private: false, profile: space.profile, aura: space.aura });
      await waitUi(m, `return !!doc.querySelector('[data-testid="journee-timeline"]');`, [], 15_000);
      await sleep(2000);
      await shoot(m, `readme-${lang}`);
    } finally {
      await w.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
