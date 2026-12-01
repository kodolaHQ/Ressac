import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dispatch, state, waitReady } from "./firefox";
import { FIXTURES, HOME_NOW, SEVEN, WIDGET_DATA, WIDGET_FOLDER, resetHome, setOnHome, texts, tileText, writeFixture, writeLayout, writeTile } from "./journee";
import { launchRessac, type LaunchedRessac } from "./launch";
import { callTool } from "./mcp";
import type { Marionette } from "./marionette";
import { agentPanelReady, click, inFrame, inUi, pressKeys, waitUi } from "./ui";

// « Votre journée », the built-in home tile, on a fixed clock (Saturday 28 November 2026, 07:40): empty, one source, the
// seven fixtures (title, line of hours, reads, later), the data turning to « Non », an invalid summary, the detail and the
// way back, the periods, the narrow list, the pin, its links and « Montrer les données à l'agent ».

const TODAY_TITLE = "Ça mord à Andernos, entre 7h et 9h.";
const OPTIONS = (id: string) => `[data-testid="widget-${id}"] button[aria-label="Options du widget"]`;

async function launch(dataDir: string): Promise<LaunchedRessac> {
  const w = await launchRessac({ dataDir, width: 1440, height: 1000, env: { RESSAC_TEST_HOME_NOW: HOME_NOW } });
  await w.marionette.setContext("chrome");
  await waitReady(w.marionette);
  return w;
}

describe("Votre journée, on a home without sources", () => {
  let dataDir: string;
  let w: LaunchedRessac;
  let m: Marionette;

  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-journee-vide-"));
    await writeTile(dataDir);
    await writeLayout(dataDir, []);
    w = await launch(dataDir);
    m = w.marionette;
  });
  afterAll(async () => {
    await w?.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("empty tile shows the hint", async () => {
    await rm(WIDGET_FOLDER(dataDir, "peche"), { recursive: true, force: true });
    await waitUi(m, `return !!doc.querySelector('[data-testid="journee-empty"]') && !doc.querySelector('[data-testid="widget-peche"]');`, [], 15_000);
    expect(await inUi(m, `return doc.querySelector('[data-testid="journee-empty"]').textContent;`)).toBe("Demandez à l'agent d'ajouter un widget à Votre journée.");
    expect(await inUi(m, `return doc.querySelector('[data-testid="widget-journee"] [data-testid="widget-title"]').textContent;`)).toBe("Votre journée");
  });

  it("one widget with a verdict fills the title", async () => {
    await writeFixture(dataDir, "peche");
    try {
      await waitUi(m, `return doc.querySelector('[data-testid="journee-title"]')?.textContent.includes(arguments[0]);`, [TODAY_TITLE], 15_000);
      expect(await inUi(m, `return !!doc.querySelector('[data-testid="journee-empty"]');`)).toBe(false);
      // The verdict's tone is on the clause after the first comma.
      expect(await inUi(m, `return doc.querySelector('[data-testid="journee-title"] .tone-bon')?.textContent;`)).toBe(" entre 7h et 9h.");
    } finally {
      await rm(WIDGET_FOLDER(dataDir, "peche"), { recursive: true, force: true });
    }
  });
});

describe("Votre journée, with seven widgets", () => {
  let dataDir: string;
  let w: LaunchedRessac;
  let m: Marionette;

  const tabSelected = (p: string) => waitUi(m, `return doc.querySelector('[data-testid="journee-tab-' + arguments[0] + '"]')?.getAttribute("aria-selected") === "true";`, [p], 15_000);
  /** Tabs opened by a link (an essential keeps its own). */
  const openedUrls = async () => Object.values((await state(m)).tabs).filter((o) => !o.link).map((o) => o.url);

  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-journee-"));
    await writeTile(dataDir);
    // Shown on the grid as well, as « Afficher sur l'accueil » leaves them: these tests use their cards' menus.
    for (const id of SEVEN) {
      await writeFixture(dataDir, id);
      await setOnHome(dataDir, id, true);
    }
    await writeLayout(dataDir, SEVEN);
    w = await launch(dataDir);
    m = w.marionette;
  });
  afterAll(async () => {
    await w?.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  // Every test starts on the seeded home: today, unpinned, wide, the fishing data on its example, no detail open.
  beforeEach(async () => {
    await resetHome(dataDir, SEVEN);
    await waitUi(
      m,
      `const t = doc.querySelector('[data-testid="journee"]');
       return !!t && !t.querySelector('[data-testid="journee-detail"]') && !!t.querySelector('[data-testid="journee-timeline"]')
         && t.querySelector('[data-testid="journee-tab-today"]')?.getAttribute("aria-selected") === "true"
         && t.querySelectorAll('[data-testid="journee-title"]').length === 1 && t.querySelector('[data-testid="journee-title"]').textContent === arguments[0];`,
      [TODAY_TITLE],
      15_000,
    );
  });

  it("seven widgets: title, timeline items, reads, later", async () => {
    expect(await texts(m, '[data-testid="journee-title"]')).toEqual([TODAY_TITLE]);
    // Every source renders from the same model, but wait on the last list rather than read it once.
    await waitUi(m, `return doc.querySelectorAll('[data-testid="journee-read"]').length === 5;`, [], 15_000);
    // The other verdict of the day, and the day's figures in home order.
    const summary = await inUi<string>(m, `return doc.querySelector('[data-testid="journee"] .summary').textContent;`);
    expect(summary).toContain("France – Japon à 21h10.");
    expect(summary).toContain("71/100 pêche · 6°C maintenant · 11° max · 4° min.");
    // Today's moments on the line of hours, by start; tomorrow's are « Plus tard ».
    const moments = await texts(m, '[data-testid="journee-timeline"] [data-testid="journee-moment"]');
    expect(moments).toHaveLength(2);
    expect(moments[0]).toContain("Coup du matin à Andernos");
    expect(moments[0]).toContain("Pêche");
    expect(moments[1]).toContain("France – Japon");
    expect(moments[1]).toContain("TF1");
    expect(await inUi(m, `return !!doc.querySelector('[data-testid="journee-timeline"] .curve');`), "the weather's curve").toBe(true);
    // « Pour le café »: three tech news with their site's name, two dev posts with their host name.
    const reads = await texts(m, '[data-testid="journee-read"]');
    expect(reads).toHaveLength(5);
    expect(reads[0]).toBe("Un navigateur qui range ses onglets tout seulLe Journal du Code");
    expect(reads.join("|")).not.toContain("Quatrième article");
    expect(reads[3]).toBe("Svelte 6 : ce qui change pour les runesdevfeed.exemple.invalid");
    const later = await texts(m, '[data-testid="journee-later"]');
    expect(later[0]).toBe("Demain · Coup du matin à Arcachon");
    for (const l of ["Demain · France – Afrique du Sud", "Sortie de Firefox 161.0.2", "Toulouse – Leinster", "Sortie de Firefox 162", "Sortie de GTA VI"]) expect(later.join("|")).toContain(l);
    // Each source keeps its own card below the tile.
    expect(await inUi(m, `return [...doc.querySelectorAll('[data-testid="widget-title"]')].map((e) => e.textContent);`)).toEqual([
      "Votre journée",
      ...SEVEN.map((id) => FIXTURES[id]!.name),
    ]);
  });

  it("verdict switches to sinon when the data says Non", async () => {
    // « Mettre à jour maintenant »: the harvest writes data.json, whose today says « Non ».
    await click(m, OPTIONS("peche"));
    await click(m, '[role="menuitem"]', { text: "Mettre à jour maintenant" });
    const data = path.join(WIDGET_DATA(dataDir, "peche"), "data.json");
    await expect.poll(() => readFile(data, "utf8").then((t) => JSON.parse(t).jours[0].reponse, () => null), { timeout: 20_000 }).toBe("Non");
    await waitUi(m, `return doc.querySelector('[data-testid="journee-title"]')?.textContent === "Ça ne mord pas à Andernos, restez au chaud.";`, [], 15_000);
    expect(await inUi(m, `return doc.querySelector('[data-testid="journee-title"] .tone-mauvais')?.textContent;`)).toBe(" restez au chaud.");
    // Same layout: the line of hours, the reads, the later items are all still there; a « Non » day has no window.
    expect(await texts(m, '[data-testid="journee-timeline"] [data-testid="journee-moment"]')).toHaveLength(1);
    expect(await texts(m, '[data-testid="journee-read"]')).toHaveLength(5);
  });

  it("invalid resume: the tile still renders the others", async () => {
    await writeFixture(dataDir, "casse", { name: "Cassé", example: { jours: [] }, resume: '{ "verdict": { "elements": "jours" } }' });
    try {
      const badge = await waitUi<string>(m, `return doc.querySelector('[data-testid="widget-casse"] [data-testid="resume-error"]')?.textContent ?? "";`, [], 15_000);
      expect(badge).toContain("Ignoré par Votre journée");
      expect(await texts(m, '[data-testid="journee-title"]')).toEqual([TODAY_TITLE]);
      expect(await texts(m, '[data-testid="journee-read"]')).toHaveLength(5);
      expect(await texts(m, '[data-testid="journee-timeline"] [data-testid="journee-moment"]')).toHaveLength(2);
    } finally {
      await rm(WIDGET_FOLDER(dataDir, "casse"), { recursive: true, force: true });
    }
  });

  it("click an item opens the widget detail, back returns", async () => {
    await click(m, '[data-testid="journee-timeline"] [data-testid="journee-moment"]', { text: "France – Japon" });
    await waitUi(m, `return !!doc.querySelector('[data-testid="journee-detail"]') && !doc.querySelector('[data-testid="journee-title"]');`);
    // The source's own display, at the tile's place, told the clicked day.
    const frame = '[data-testid="journee-detail"] browser';
    await expect.poll(() => inFrame<string>(m, frame, `document.getElementById("day")?.textContent ?? ""`).catch(() => "")).toBe("2026-11-28");
    expect(await inFrame<string>(m, frame, `document.getElementById("data").textContent`)).toContain("France – Japon");
    // The frame takes the tile's room: the tile has no height of its own since it grows with its content.
    expect(await inUi<number>(m, `return doc.querySelector(arguments[0]).getBoundingClientRect().height;`, [frame])).toBeGreaterThan(200);
    await click(m, '[data-testid="journee-back"]');
    await waitUi(m, `return !doc.querySelector('[data-testid="journee-detail"]') && doc.querySelector('[data-testid="journee-title"]')?.textContent === arguments[0];`, [TODAY_TITLE]);
  });

  it("a widget display gets the kit: transparent body, Geist", async () => {
    const folder = WIDGET_FOLDER(dataDir, "matchs");
    await writeFile(path.join(folder, "display.html"), `<!doctype html><meta charset="utf-8"><h1 class="r-title" id="t">Titre</h1><p class="r-body" id="b">Texte</p>`);
    try {
      await click(m, '[data-testid="journee-timeline"] [data-testid="journee-moment"]', { text: "France – Japon" });
      const frame = '[data-testid="journee-detail"] browser';
      const css = (expr: string) => inFrame<string>(m, frame, expr).catch(() => "");
      // The kit's own signal: the title font and the --r-text token, both set only once the kit is injected.
      await expect.poll(() => css(`getComputedStyle(document.getElementById("t")).fontFamily + "|" + getComputedStyle(document.documentElement).getPropertyValue("--r-text").trim()`)).toMatch(/^"?Funnel Display[^|]*\|.+/);
      expect(await css(`getComputedStyle(document.body).backgroundColor`)).toBe("rgba(0, 0, 0, 0)");
      expect(await css(`getComputedStyle(document.getElementById("b")).fontFamily`)).toMatch(/Geist/);
      // The frame follows the browser's colour scheme.
      expect(await css(`String(matchMedia("(prefers-color-scheme: dark)").matches)`)).toBe(await inUi<string>(m, `return String(ui.matchMedia("(prefers-color-scheme: dark)").matches);`));
    } finally {
      // Back out of the detail so the next test starts on the tile.
      await click(m, '[data-testid="journee-back"]').catch(() => {});
      await writeFixture(dataDir, "matchs");
    }
  });

  it("Esc from the detail gives the focus back to the item that opened it", async () => {
    await inUi(m, `ui.focus();`);
    await waitUi(m, `return Services.focus.focusedWindow === ui;`);
    const key = await inUi<string>(m, `return [...doc.querySelectorAll('[data-testid="journee-later"]')].find((e) => e.textContent.includes("France – Afrique du Sud")).dataset.key;`);
    await click(m, '[data-testid="journee-later"]', { text: "France – Afrique du Sud" });
    // The way back takes the keyboard when the detail opens.
    await waitUi(m, `return doc.activeElement?.dataset.testid === "journee-back";`);
    await pressKeys(m, "Escape");
    await waitUi(m, `return !doc.querySelector('[data-testid="journee-detail"]') && doc.activeElement?.dataset.key === arguments[0];`, [key]);
    expect(key).toMatch(/^matchs:later:/);
  });

  it("the Mails heading and each read group's heading open their widget's detail; Esc gives the focus back to the heading", async () => {
    const mails = WIDGET_FOLDER(dataDir, "mails");
    const template = path.join(import.meta.dirname, "../../../packages/kernel/templates/fr/widgets/mails");
    const connection = path.join(dataDir, "connections", "mails.json");
    await cp(template, mails, { recursive: true });
    // The connection's data, as a Gmail read leaves it for the default profile: the template's own example.
    await mkdir(path.dirname(connection), { recursive: true });
    await writeFile(connection, JSON.stringify({ profiles: { default: JSON.parse(await readFile(path.join(template, "example.json"), "utf8")) } }));
    try {
      await writeLayout(dataDir, [...SEVEN, "mails"]);
      await waitUi(m, `return doc.querySelectorAll('[data-testid="journee-mail"]').length > 0;`, [], 15_000);
      // Two read sources: one heading each, by the widget's name, in the order their reads come.
      const headings = await texts(m, '[data-testid="journee-heading"]');
      expect(headings).toEqual(["Mails", "Actus tech", "daily.dev"]);
      await inUi(m, `ui.focus();`);
      await waitUi(m, `return Services.focus.focusedWindow === ui;`);
      const frame = '[data-testid="journee-detail"] browser';
      for (const [name, key, shows] of [["Mails", "mails:heading", "Votre billet de train"], ["daily.dev", "daily-dev:heading", "Svelte 6"]] as const) {
        await click(m, '[data-testid="journee-heading"]', { text: name });
        await waitUi(m, `return doc.activeElement?.dataset.testid === "journee-back";`);
        await expect.poll(() => inFrame<string>(m, frame, `document.body.textContent`).catch(() => "")).toContain(shows);
        await pressKeys(m, "Escape");
        await waitUi(m, `return !doc.querySelector('[data-testid="journee-detail"]') && doc.activeElement?.dataset.key === arguments[0];`, [key]);
      }
    } finally {
      await rm(mails, { recursive: true, force: true });
      await rm(connection, { force: true });
      await rm(WIDGET_DATA(dataDir, "mails"), { recursive: true, force: true });
    }
  });

  it("Demain and Semaine tabs show the next day and 7 columns", async () => {
    await click(m, '[data-testid="journee-tab-tomorrow"]');
    await tabSelected("tomorrow");
    await waitUi(m, `const t = doc.querySelectorAll('[data-testid="journee-title"]'); return t.length === 1 && t[0].textContent === "Ça mord à Arcachon, entre 8h et 10h.";`, [], 15_000);
    expect(await tileText(m, "dimanche 29 novembre")).toContain("76/100 pêche · 12° max · 5° min.");
    const moments = await texts(m, '[data-testid="journee-timeline"] [data-testid="journee-moment"]');
    expect(moments.join("|")).toContain("France – Afrique du Sud");
    expect(moments.join("|")).toContain("Coup du matin à Arcachon");

    await click(m, '[data-testid="journee-tab-week"]');
    await tabSelected("week");
    // The leaving period fades out over the arriving one: wait until it is gone.
    await waitUi(m, `return doc.querySelectorAll('[data-testid="journee-week-day"]').length === 7 && doc.querySelectorAll('[data-testid="journee-title"]').length === 1;`, [], 15_000);
    const title = await inUi<string>(m, `return doc.querySelector('[data-testid="journee-title"]').textContent.trim();`);
    expect(title).toBe("Pêche : meilleur jour aujourd'hui.");
    // The column head: the weather's max and min only (the curve's source), not the fishing index.
    const head = await inUi<string>(m, `return doc.querySelector('[data-testid="journee-week-day"] .figures')?.textContent ?? "";`);
    expect(head.replace(/\s+/g, "")).toBe("max11°min4°");
    const days = await inUi<string[]>(m, `return [...doc.querySelectorAll('[data-testid="journee-week-day"]')].map((e) => e.getAttribute("aria-label"));`);
    expect(days).toEqual(["Aujourd'hui", "Demain", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi"]);
    const tuesday = await inUi<string>(m, `return doc.querySelectorAll('[data-testid="journee-week-day"]')[3].textContent;`);
    expect(tuesday).toContain("Ça ne mord pas à Arcachon, restez au chaud.");
    expect(tuesday).toContain("Sortie de Firefox 161.0.2");
    // Thursday: the weather has nothing for it, and says so.
    expect(await inUi<string>(m, `return doc.querySelectorAll('[data-testid="journee-week-day"]')[5].textContent;`)).toContain("météo");
    // Saturday to Wednesday sit inside every source's covered range (matches reach 6 December): nothing « missing ».
    expect(await inUi<boolean>(m, `return [...doc.querySelectorAll('[data-testid="journee-week-day"]')].slice(0, 5).every((d) => !d.querySelector(".missing"));`)).toBe(true);
    // The tile never scrolls inside: it grows with the week, full width, and no widget sits on it (the home scrolls).
    const fits = `const t = doc.querySelector('[data-testid="journee"]'), c = doc.querySelector('[data-testid="widget-journee"]').getBoundingClientRect(), g = doc.querySelector('[data-testid="home"] .grid').getBoundingClientRect();
      const others = [...doc.querySelectorAll('.case > article:not([data-testid="widget-journee"])')].map((e) => e.getBoundingClientRect());
      return t.scrollHeight <= t.clientHeight && c.width >= g.width - 20 && others.length > 0 && others.every((r) => r.top >= c.bottom - 1);`;
    expect(await waitUi(m, fits)).toBe(true);
    // A week item's detail fills the tile: its frame reaches the tile's bottom, the tile at least its min height.
    await click(m, '[data-testid="journee-week"] [data-testid="journee-moment"]', { text: "France – Afrique du Sud" });
    const filled = `const d = doc.querySelector('[data-testid="journee-detail"]'); if (!d) return null;
      const c = d.closest(".case"), card = d.closest("article").getBoundingClientRect(), f = d.querySelector("browser").getBoundingClientRect();
      return { frame: f.height, gap: card.bottom - f.bottom, card: card.height, min: parseFloat(c.style.minHeight) - 12 };`;
    await expect.poll(() => inUi<{ frame: number; gap: number; card: number; min: number } | null>(m, filled).then((r) => r && r.frame > 0 && r.gap <= 40 && r.card >= r.min)).toBe(true);
    await click(m, '[data-testid="journee-back"]');
    await waitUi(m, `return !doc.querySelector('[data-testid="journee-detail"]');`);
    const later = (await texts(m, '[data-testid="journee-later"]')).join("|");
    expect(later).toContain("Toulouse – Leinster");
    expect(later).toContain("Sortie de Firefox 162");
  });

  it("ArrowRight moves Aujourd'hui → Demain → Semaine", async () => {
    await inUi(m, `ui.focus();`);
    await waitUi(m, `return Services.focus.focusedWindow === ui;`);
    await inUi(m, `doc.querySelector('[data-testid="journee-tab-today"]').focus();`);
    await waitUi(m, `return doc.activeElement?.dataset.testid === "journee-tab-today";`);
    await pressKeys(m, "ArrowRight");
    await tabSelected("tomorrow");
    await waitUi(m, `return doc.activeElement?.dataset.testid === "journee-tab-tomorrow";`);
    await pressKeys(m, "ArrowRight");
    await tabSelected("week");
    await waitUi(m, `return doc.activeElement?.dataset.testid === "journee-tab-week" && doc.querySelectorAll('[data-testid="journee-week-day"]').length === 7;`);
  });

  it("a narrow tile shows the vertical list", async () => {
    // The tile takes the home's full width: a narrow window makes it narrow.
    await m.execute("window.resizeTo(760, 800)");
    try {
      await waitUi(m, `return !!doc.querySelector('[data-testid="journee-list"]') && !doc.querySelector('[data-testid="journee-timeline"]');`, [], 15_000);
      expect(await inUi<number>(m, `return doc.querySelector('[data-testid="journee"]').clientWidth;`)).toBeLessThan(720);
      const items = await texts(m, '[data-testid="journee-list"] [data-testid="journee-moment"]');
      expect(items).toHaveLength(2);
      expect(items[0]).toContain("Coup du matin à Andernos");
      expect(items[1]).toContain("France – Japon");
    } finally {
      await m.execute("window.resizeTo(1280, 800)");
    }
  });

  it("pin keeps the title on the pinned widget", async () => {
    await click(m, OPTIONS("journee"));
    await click(m, '[role="menuitemradio"]', { text: "Matchs" });
    await waitUi(m, `return doc.querySelector('[data-testid="journee-title"]')?.textContent === "France – Japon à 21h10.";`, [], 15_000);
    // The fishing verdict, which would win on its tone, goes to the summary.
    expect(await inUi<string>(m, `return doc.querySelector('[data-testid="journee"] .summary').textContent;`)).toContain(TODAY_TITLE);
    await expect.poll(() => readFile(path.join(WIDGET_DATA(dataDir, "journee"), "state.json"), "utf8").then((t) => JSON.parse(t).pinned, () => null)).toBe("matchs");
    // Tomorrow too.
    await click(m, '[data-testid="journee-tab-tomorrow"]');
    await waitUi(m, `return doc.querySelector('[data-testid="journee-title"]')?.textContent === "France – Afrique du Sud à 16h10.";`, [], 15_000);
  });

  it("Toujours en titre lists every widget with a verdict in the next 7 days", async () => {
    await click(m, OPTIONS("journee"));
    await waitUi(m, `return doc.querySelectorAll('[data-testid="widget-journee"] [role="menuitemradio"]').length > 0;`);
    const choices = await inUi<string[]>(m, `return [...doc.querySelectorAll('[data-testid="widget-journee"] [role="menuitemradio"]')].map((e) => e.textContent.replace("✓", "").trim());`);
    // Firefox's verdict is on Tuesday only: offered all the same.
    expect(choices).toEqual(["Pêche", "Matchs", "Versions de Firefox", "Aucun"]);
    expect(await inUi(m, `return [...doc.querySelectorAll('[data-testid="widget-journee"] [role="menuitemradio"]')].map((e) => e.getAttribute("aria-checked"));`)).toEqual(["false", "false", "false", "true"]);
    await click(m, OPTIONS("journee"));
    await waitUi(m, `return !doc.querySelector('[data-testid="widget-journee"] [role="menu"]');`);
  });

  it("a read link opens a tab; a forged link is refused", async () => {
    const forged = "https://forge.exemple.invalid/x";
    // The UI's own call, gesture included, with a link the tile never rendered: refused by ui/api.ts (home.open).
    await inUi(m, `ui.ressac.home.gesture("journee"); ui.ressac.home.open(arguments[0], "journee");`, [forged]);
    await click(m, '[data-testid="journee-read"]', { text: "Un navigateur qui range" });
    await expect.poll(openedUrls).toContain("https://code.exemple.invalid/onglets");
    // The forged call ran before the real click's tab was opened: it would be there by now.
    expect(await openedUrls()).not.toContain(forged);
    const [tab, opened] = Object.entries((await state(m)).tabs).find(([, o]) => o.url === "https://code.exemple.invalid/onglets")!;
    // « Actus tech » is a widget the agent may have written: its link stays the agent's (only Agenda and Mails links are the user's, connections.e2e).
    expect(opened.agentReached).toBe(true);
    await dispatch(m, { type: "closeTab", id: tab });
    await waitUi(m, `return !!doc.querySelector('[data-testid="journee"]');`, [], 15_000);
  });

  it("widget menu toggles Montrer les données à l'agent", async () => {
    const stateFile = path.join(WIDGET_DATA(dataDir, "meteo"), "state.json");
    const shown = () => readFile(stateFile, "utf8").then((t) => JSON.parse(t).showData === true, () => false);
    const item = '[data-testid="widget-meteo"] [data-testid="widget-show-data"]';
    const before = await shown();
    for (const on of [!before, before]) {
      await click(m, OPTIONS("meteo"));
      await click(m, item);
      await expect.poll(shown).toBe(on);
      await click(m, OPTIONS("meteo"));
      await waitUi(m, `return doc.querySelector(arguments[0])?.getAttribute("aria-checked") === String(arguments[1]);`, [item, on]);
      await click(m, OPTIONS("meteo"));
    }
    // The tile's own menu has no such entry: it shows no data of its own.
    await click(m, OPTIONS("journee"));
    // The menu is open (its « Retirer » is there) before a missing entry means anything.
    await waitUi(m, `return [...doc.querySelectorAll('[data-testid="widget-journee"] [role="menuitem"]')].some((b) => b.textContent.trim() === "Retirer");`, [], 15_000);
    expect(await inUi(m, `return !!doc.querySelector('[data-testid="widget-journee"] [data-testid="widget-show-data"]');`)).toBe(false);
    await click(m, OPTIONS("journee"));
  });
});

describe("Votre journée, a source under the tile only", () => {
  let dataDir: string;
  let w: LaunchedRessac;
  let m: Marionette;
  const cards = () => inUi<string[]>(m, `return [...doc.querySelectorAll('[data-testid="home"] .case > article.widget')].map((e) => e.dataset.testid);`);
  const onHome = () => readFile(path.join(WIDGET_DATA(dataDir, "peche"), "state.json"), "utf8").then((t) => JSON.parse(t).onHome ?? null, () => null);

  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-journee-seule-"));
    await writeTile(dataDir);
    await writeFixture(dataDir, "peche");
    await writeLayout(dataDir, []);
    w = await launch(dataDir);
    m = w.marionette;
  });
  afterAll(async () => {
    await w?.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("a widget with a summary is not on the grid, its detail offers Afficher sur l'accueil", async () => {
    await setOnHome(dataDir, "peche", undefined);
    await writeLayout(dataDir, []);
    await waitUi(m, `return doc.querySelector('[data-testid="journee-title"]')?.textContent === arguments[0];`, [TODAY_TITLE], 15_000);
    await expect.poll(cards).toEqual(["widget-journee"]);
    await click(m, '[data-testid="journee-timeline"] [data-testid="journee-moment"]', { text: "Coup du matin à Andernos" });
    await waitUi(m, `return !!doc.querySelector('[data-testid="journee-detail"] [data-testid="journee-show"]');`);
    expect(await inUi(m, `return doc.querySelector('[data-testid="journee-detail"] .crumb')?.textContent;`)).toMatch(/^Pêche · mis à jour à /);
    // Svelte runs its transitions with element.animate: note every card that starts one.
    await inUi(m, `ui.risen = []; const animate = ui.Element.prototype.animate;
      ui.Element.prototype.animate = function (...a) { if (this.classList.contains("case")) ui.risen.push(this.querySelector("article")?.dataset.testid); return animate.apply(this, a); };`);
    await click(m, '[data-testid="journee-show"]');
    await expect.poll(cards, { timeout: 15_000 }).toEqual(["widget-journee", "widget-peche"]);
    // The re-shown card rose in (Svelte may call animate more than once for one transition); the tile, kept, did not.
    await expect.poll(() => inUi<string[]>(m, `return [...new Set(ui.risen)];`)).toEqual(["widget-peche"]);
    // The keyboard stays on the bar once the button has gone.
    await waitUi(m, `return !!doc.querySelector('[data-testid="journee-detail"]') && !doc.querySelector('[data-testid="journee-show"]') && doc.activeElement?.dataset.testid === "journee-back";`);
    expect(await onHome()).toBe(true);
    await click(m, '[data-testid="journee-back"]');
    await waitUi(m, `return !doc.querySelector('[data-testid="journee-detail"]');`);
  });

  it("a hidden source's detail updates it now and removes it (after the home's confirmation)", async () => {
    await setOnHome(dataDir, "peche", undefined);
    await writeLayout(dataDir, []);
    await waitUi(m, `return doc.querySelector('[data-testid="journee-title"]')?.textContent === arguments[0];`, [TODAY_TITLE], 15_000);
    const data = path.join(WIDGET_DATA(dataDir, "peche"), "data.json");
    try {
      await click(m, '[data-testid="journee-timeline"] [data-testid="journee-moment"]', { text: "Coup du matin à Andernos" });
      await click(m, '[data-testid="journee-update"]');
      // The harvest writes data.json, whose today says « Non ».
      await expect.poll(() => readFile(data, "utf8").then((t) => JSON.parse(t).jours[0].reponse, () => null), { timeout: 20_000 }).toBe("Non");
      await click(m, '[data-testid="journee-back"]');
      await waitUi(m, `return doc.querySelector('[data-testid="journee-title"]')?.textContent === "Ça ne mord pas à Andernos, restez au chaud.";`, [], 15_000);
      await click(m, '[data-testid="journee-title"] button');
      await click(m, '[data-testid="journee-remove"]');
      await click(m, '[data-testid="removal-confirmation"] button.main');
      // Gone from the space, its detail closed by itself: the tile has no source left.
      await expect.poll(() => readFile(path.join(WIDGET_FOLDER(dataDir, "peche"), "widget.json")).then(() => true, () => false), { timeout: 15_000 }).toBe(false);
      await waitUi(m, `return !doc.querySelector('[data-testid="journee-detail"]') && !!doc.querySelector('[data-testid="journee-empty"]');`, [], 15_000);
    } finally {
      await rm(data, { force: true });
      await writeFixture(dataDir, "peche");
      await writeLayout(dataDir, []);
    }
    // Recreated under the same id, it comes back in the tile with its detail closed.
    await waitUi(m, `return doc.querySelector('[data-testid="journee-title"]')?.textContent === arguments[0] && !doc.querySelector('[data-testid="journee-detail"]');`, [TODAY_TITLE], 15_000);
  });

  it("Masquer de l'accueil puts it back in the tile only", async () => {
    await setOnHome(dataDir, "peche", true);
    await writeLayout(dataDir, []);
    await expect.poll(cards, { timeout: 15_000 }).toEqual(["widget-journee", "widget-peche"]);
    // The tile has no such entry: it cannot leave the home that way.
    await click(m, OPTIONS("journee"));
    // The menu is open (its « Retirer » is there) before a missing entry means anything.
    await waitUi(m, `return [...doc.querySelectorAll('[data-testid="widget-journee"] [role="menuitem"]')].some((b) => b.textContent.trim() === "Retirer");`, [], 15_000);
    expect(await inUi(m, `return !!doc.querySelector('[data-testid="widget-journee"] [data-testid="widget-hide"]');`)).toBe(false);
    await click(m, OPTIONS("journee"));
    await click(m, OPTIONS("peche"));
    await click(m, '[data-testid="widget-peche"] [data-testid="widget-hide"]');
    await expect.poll(cards, { timeout: 15_000 }).toEqual(["widget-journee"]);
    await expect.poll(onHome).toBe(false);
    // Still a source of the tile.
    await waitUi(m, `return doc.querySelector('[data-testid="journee-title"]')?.textContent === arguments[0];`, [TODAY_TITLE], 15_000);
  });
});

describe("Votre journée, « Toujours pour ce widget » on the data card", () => {
  let dataDir: string;
  let w: LaunchedRessac | undefined;
  let m: Marionette;
  const CARD = '[data-testid="widget-data-request"]';
  const DATA = { actuel: { temperature: 6 }, jours: [{ date: "2026-11-28", min: 4, max: 11 }] };

  /** Launched with the agent's session up: its start takes back every grant, so a call before it could lose one. */
  async function start() {
    w = await launch(dataDir);
    m = w.marionette;
    await agentPanelReady(m);
  }

  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-journee-toujours-"));
    await writeTile(dataDir);
    await writeFixture(dataDir, "meteo");
    await writeLayout(dataDir, ["meteo"]);
    await mkdir(WIDGET_DATA(dataDir, "meteo"), { recursive: true });
    await writeFile(path.join(WIDGET_DATA(dataDir, "meteo"), "data.json"), JSON.stringify(DATA));
  });
  afterAll(async () => {
    await w?.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("ticks showData; a new conversation reads the data with no card", { timeout: 120_000 }, async () => {
    await start();
    const first = callTool(dataDir, "widget_data", { id: "meteo" });
    await waitUi(m, `return !!doc.querySelector(arguments[0]);`, [`${CARD} [data-testid="widget-data-always"]`], 15_000);
    await click(m, `${CARD} [data-testid="widget-data-always"]`);
    expect((await first).text).toContain('"max": 11');
    const stateFile = path.join(WIDGET_DATA(dataDir, "meteo"), "state.json");
    await expect.poll(() => readFile(stateFile, "utf8").then((t) => JSON.parse(t).showData, () => null), { timeout: 15_000 }).toBe(true);

    // A relaunch is a new conversation: no grant carried over, only the setting.
    await w!.close();
    w = undefined;
    await start();
    let done = false;
    const second = callTool(dataDir, "widget_data", { id: "meteo" }).finally(() => (done = true));
    // A card would hold the call: watch for one until the call answers.
    let card = false;
    while (!done && !card) card = await inUi<boolean>(m, `return !!doc.querySelector(arguments[0]);`, [CARD]);
    expect(card).toBe(false);
    expect((await second).text).toContain('"max": 11');
  });
});

describe("widgets written before the style kit", () => {
  let dataDir: string;
  let w: LaunchedRessac;
  let m: Marionette;
  const OLD_DISPLAY = `<!doctype html><meta charset="utf-8"><style>html, body { background: #e33; font: 14px "Courier New", monospace; }</style><p id="bare">Ancien</p><b id="own" style="font-family: serif">x</b>`;
  const writeWidget = async (id: string, display: string) => {
    const folder = WIDGET_FOLDER(dataDir, id);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "widget.json"), JSON.stringify({ name: id, description: "", sizes: { min: { w: 2, h: 1 }, max: { w: 6, h: 4 }, default: { w: 3, h: 2 } }, sources: { account: [], public: [], web: false } }));
    await writeFile(path.join(folder, "display.html"), display);
  };

  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-journee-ancien-"));
    await writeTile(dataDir);
    await writeWidget("ancien", OLD_DISPLAY);
    await writeWidget("neuf", `<!doctype html><meta charset="utf-8"><p class="r-note">Neuf</p>`);
    await writeLayout(dataDir, ["ancien", "neuf"]);
    w = await launch(dataDir);
    m = w.marionette;
  });
  afterAll(async () => {
    await w?.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("an old-style display is served on a transparent page, in the kit's font, its own font kept", async () => {
    const frame = '[data-testid="widget-ancien"] browser';
    const css = (expr: string) => inFrame<string>(m, frame, expr).catch(() => "");
    // Waits for the served copy: the kit's token is set only once it is injected.
    await expect.poll(() => css(`getComputedStyle(document.documentElement).getPropertyValue("--r-text").trim()`), { timeout: 20_000 }).not.toBe("");
    expect(await css(`getComputedStyle(document.body).backgroundColor`)).toBe("rgba(0, 0, 0, 0)");
    expect(await css(`getComputedStyle(document.documentElement).backgroundColor`)).toBe("rgba(0, 0, 0, 0)");
    expect(await css(`getComputedStyle(document.getElementById("bare")).fontFamily`)).toMatch(/Geist/);
    expect(await css(`getComputedStyle(document.getElementById("own")).fontFamily`)).toBe("serif");
  });

  it("the card asks the agent for exactly the old-style ids; « Plus tard » hides it for good", { timeout: 90_000 }, async () => {
    await waitUi(m, `return !!doc.querySelector('[data-testid="home-migration"]');`, [], 20_000);
    await click(m, '[data-testid="home-migration-ask"]');
    // The terminal wraps the request: compared without whitespace.
    const asked = await waitUi<string>(m, "const t = (doc.querySelector('.xterm-rows')?.textContent ?? '').replace(/\\s+/g, ''); return t.includes('aveclekit') ? t : '';", [], 20_000, "agent");
    expect(asked).toContain("demeswidgetsancienaveclekit");
    expect(asked).not.toContain("neuf");

    await click(m, '[data-testid="home-migration-later"]');
    await waitUi(m, `return !doc.querySelector('[data-testid="home-migration"]');`);
    await expect.poll(() => readFile(path.join(dataDir, "home-migration-dismissed")).then(() => true, () => false), { timeout: 15_000 }).toBe(true);
    // Another old-style widget makes the home read again: once it shows, the card would be back if « Plus tard » did not hold.
    await writeWidget("ancien-2", OLD_DISPLAY);
    await writeLayout(dataDir, ["ancien", "neuf", "ancien-2"]);
    await waitUi(m, `return !!doc.querySelector('[data-testid="widget-ancien-2"]');`, [], 20_000);
    expect(await inUi(m, `return !!doc.querySelector('[data-testid="home-migration"]');`)).toBe(false);
  });
});

describe("Votre journée, every widget's failed update said at the top", () => {
  let dataDir: string;
  let w: LaunchedRessac;
  let m: Marionette;
  const PILL = '[data-testid="widget-journee"] [data-testid="journee-failures"]';
  const LOCAL = "tri : Votre modèle local ne répond pas : rien n'est envoyé à un modèle en ligne à sa place. Vérifiez qu'il tourne (Réglages › Agent)";
  /** A widget's last update, as the kernel writes it; the layout write makes the home read it. */
  async function setState(id: string, s: { status: "ok" } | { status: "error"; error: string; kernelError?: true }) {
    const at = new Date().toISOString();
    await mkdir(WIDGET_DATA(dataDir, id), { recursive: true });
    // Pêche hidden under the tile (« Masquer de l'accueil »), Matchs on the grid.
    await writeFile(path.join(WIDGET_DATA(dataDir, id), "state.json"), JSON.stringify({ ...s, lastUpdate: "2026-11-27T22:00:00.000Z", lastAttempt: at, onHome: id !== "peche" }));
  }
  const pill = () => inUi<{ text: string; title: string } | null>(m, `const p = doc.querySelector(arguments[0]); return p ? { text: p.textContent.trim(), title: p.title } : null;`, [PILL]);

  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "ressac-journee-echecs-"));
    await writeTile(dataDir);
    for (const id of ["peche", "matchs"]) await writeFixture(dataDir, id);
    await writeLayout(dataDir, []);
    w = await launch(dataDir);
    m = w.marionette;
  });
  afterAll(async () => {
    await w?.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("two hidden widgets fail: one pill counts them, lists each in its tooltip and opens the first; one left names it and opens its detail; the local writer's cause once, to Réglages; a success clears", async () => {
    await waitUi(m, `return doc.querySelector('[data-testid="journee-title"]')?.textContent === arguments[0];`, [TODAY_TITLE], 15_000);
    expect(await pill()).toBeNull();
    await setState("matchs", { status: "error", error: "boum" });
    await setState("peche", { status: "error", error: "plouf" });
    await writeLayout(dataDir, []);
    await expect.poll(pill, { timeout: 15_000 }).toMatchObject({ text: "2 widgets pas à jour" });
    expect((await pill())!.title.split("\n").sort()).toEqual(["Matchs : boum", "Pêche : plouf"]);
    // The first one is on the grid, below the fold: the click brings its card into view.
    await click(m, PILL);
    await waitUi(m, `const r = doc.querySelector('[data-testid="widget-matchs"]')?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= ui.innerHeight;`, [], 15_000);

    // One left, hidden under the tile: named, and the click opens its detail.
    await setState("matchs", { status: "ok" });
    await writeLayout(dataDir, []);
    await expect.poll(pill, { timeout: 15_000 }).toMatchObject({ text: "Pêche pas à jour" });
    await expect.poll(() => inUi<boolean>(m, `return !doc.querySelector('[data-testid="widget-peche"]');`)).toBe(true);
    await click(m, PILL);
    await waitUi(m, `return (doc.querySelector('[data-testid="journee-detail"] .crumb')?.textContent ?? "").startsWith("Pêche · ");`, [], 15_000);
    await click(m, '[data-testid="journee-back"]');
    await waitUi(m, `return !doc.querySelector('[data-testid="journee-detail"]');`);

    // Only « Votre modèle » not answering: said once, and the click opens Réglages › Agent. An invalid workflow.json
    // is not counted: its card, never hidden under the tile, says it.
    await setState("peche", { status: "error", error: LOCAL });
    await setState("matchs", { status: "error", error: "Workflow invalide : étape « x » inconnue", kernelError: true });
    await writeLayout(dataDir, []);
    await waitUi(m, `return !!doc.querySelector('[data-testid="widget-matchs"] [data-testid="workflow-invalid"]');`, [], 15_000);
    await expect.poll(pill, { timeout: 15_000 }).toMatchObject({ text: "Pas à jour : votre modèle ne répond pas", title: `Pêche : ${LOCAL}` });
    await click(m, PILL);
    await waitUi(m, `return !!doc.querySelector('[data-testid="settings-agent"]');`, [], 15_000);
    const settings = Object.entries((await state(m)).tabs).find(([, t]) => t.url === "ressac://settings")?.[0];
    if (settings) await dispatch(m, { type: "closeTab", id: settings });

    await setState("peche", { status: "ok" });
    await writeLayout(dataDir, []);
    await expect.poll(pill, { timeout: 15_000 }).toBeNull();
  });
});
