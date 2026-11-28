import { mkdirSync, writeFileSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";
import { dispatch, waitReady } from "./firefox";
import { HOME_NOW, SEVEN, setOnHome, WIDGET_FOLDER, writeFixture, writeLayout, writeTile } from "./journee";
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
      await writeLayout(dataDir, SEVEN, { w: 450, h: 720 });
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
    // The shipped files (display, example) with a « later » line each, the tile's way to the detail of a source with no verdict.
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
