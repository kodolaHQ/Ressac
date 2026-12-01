import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BROWSER_HOME_MARKER, DEFAULT_TEMPLATES, DEFAULT_WIDGET_STATE, Resume, parseResume, readHome, say, spacePaths, type DeclarationWidget, type HomeState, type WidgetRead } from "../../../packages/kernel/src/index";
import type { ShownWidget } from "../shared/api";
import { addBuiltinWidget, removeWidget, agentMeteoView, browserHomeView, meteoLeftOut, placeWidgets, dismissMigration, ensureBrowserHome, hiddenIds, migrationDismissed, migrationPrompt, oldStyleIds, setOnHome, validatePlacements, toShownWidgets } from "../host/widgets";

const declaration = (o: Partial<DeclarationWidget> = {}): DeclarationWidget => ({
  name: "Démo",
  description: "",
  sizes: { min: { w: 2, h: 1 }, max: { w: 6, h: 4 }, default: { w: 4, h: 2 } },
  sources: { account: [], public: [], web: false },
  ...o,
});

const widget = (o: Partial<Extract<WidgetRead, { declaration: DeclarationWidget }>> = {}): WidgetRead => ({
  id: "demo",
  folder: "/espace/home/widgets/demo",
  declaration: declaration(),
  state: { ...DEFAULT_WIDGET_STATE },
  data: null,
  example: null,
  resume: null,
  hasHarvest: false,
  hasWorkflow: false,
  hasDisplay: true,
  ...o,
});

const state = (widgets: WidgetRead[]): HomeState => ({ widgets });

describe("toShownWidgets", () => {
  it("returns the data, the example, the state and the display versioned by date", () => {
    const parsed = toShownWidgets({
      state: state([widget({ data: { n: 1 }, example: { n: 0 }, state: { ...DEFAULT_WIDGET_STATE, status: "running" } })]),
      placements: [],
      mtimes: { demo: 1730000000123 },
    });
    expect(parsed.widgets).toEqual([
      {
        id: "demo",
        name: "Démo",
        // 4 units wide out of 12 → 333 ‰; 2 rows of 90 px.
        placement: { id: "demo", x: 0, y: 0, w: 333, h: 180 },
        sizes: { min: { w: 2, h: 1 }, max: { w: 6, h: 4 }, default: { w: 4, h: 2 } },
        src: "resource://ressac-widget-demo/display-1730000000123.html",
        data: { n: 1 },
        example: { n: 0 },
        state: { ...DEFAULT_WIDGET_STATE, status: "running" },
        account: [],
        public: [],
        web: false,
        hasHarvest: false,
        hours: [],
        minutes: null,
        showData: false,
        canHide: false,
      },
    ]);
  });

  it("writerDown: only a failure from the local writer's own texts (error or partial warning), never another error", () => {
    const shown = (st: Partial<typeof DEFAULT_WIDGET_STATE>) => toShownWidgets({ state: state([widget({ state: { ...DEFAULT_WIDGET_STATE, ...st } })]), placements: [], mtimes: {} }).widgets[0]!;
    expect(shown({ status: "error", error: `tri : ${say("fr", "kernel-writer-local-silent")}` })).toMatchObject({ writerDown: true });
    expect(shown({ status: "error", error: say("en", "kernel-writer-local-slow", { minutes: "5" }) })).toMatchObject({ writerDown: true });
    expect(shown({ status: "ok", warning: say("fr", "kernel-writer-local-badge") })).toMatchObject({ writerDown: true });
    expect(shown({ status: "error", error: "boum" })).not.toHaveProperty("writerDown");
    expect(shown({ status: "error", error: say("fr", "kernel-writer-none") })).not.toHaveProperty("writerDown");
  });

  it("invalidWorkflow: only the kernel's own « Workflow invalide : » error", () => {
    const shown = (st: Partial<typeof DEFAULT_WIDGET_STATE>) => toShownWidgets({ state: state([widget({ state: { ...DEFAULT_WIDGET_STATE, ...st } })]), placements: [], mtimes: {} }).widgets[0]!;
    const error = `${say("fr", "workflows-invalid-prefix")} tri : bloc inconnu`;
    expect(shown({ status: "error", error, kernelError: true })).toMatchObject({ invalidWorkflow: true });
    expect(shown({ status: "error", error })).not.toHaveProperty("invalidWorkflow");
    expect(shown({ status: "error", error: "boum", kernelError: true })).not.toHaveProperty("invalidWorkflow");
  });

  it("without a display, src is null and the date is not read", () => {
    const parsed = toShownWidgets({ state: state([widget({ hasDisplay: false })]), placements: [], mtimes: {} });
    expect(parsed.widgets[0]).toMatchObject({ src: null });
  });

  it("keeps the wanted place when it comes from layout.json", () => {
    const parsed = toShownWidgets({ state: state([widget()]), placements: [{ id: "demo", x: 250, y: 360, w: 100, h: 90 }], mtimes: {} });
    expect(parsed.widgets[0]?.placement).toEqual({ id: "demo", x: 250, y: 360, w: 100, h: 90 });
  });

  it("places an unreadable widget at its default size (4 × 2)", () => {
    const parsed = toShownWidgets({
      state: state([{ id: "casse", folder: "/espace/home/widgets/casse", error: "widget.json invalide" }]),
      placements: [],
      mtimes: {},
    });
    expect(parsed.widgets).toEqual([
      { id: "casse", error: "widget.json invalide", placement: { id: "casse", x: 0, y: 0, w: 333, h: 180 } },
    ]);
  });
});

describe("widgets that feed « Votre journée »", () => {
  const verdict = Resume.parse({ verdict: { elements: "jour", phrase: "Belle mer.", trous: {}, ton: "bon" } });
  const tile = widget({ id: "journee", declaration: declaration({ name: "Votre journée", builtin: "journee", sizes: { min: { w: 4, h: 4 }, max: { w: 12, h: 10 }, default: { w: 8, h: 9 } } }) });
  const peche = (o: Partial<Extract<WidgetRead, { declaration: DeclarationWidget }>> = {}) => widget({ id: "peche", resume: verdict, data: { jour: {} }, ...o });
  const notes = widget({ id: "notes" });
  const named = (ws: ShownWidget[], id: string) => ws.find((w) => w.id === id) as Extract<ShownWidget, { name: string }>;
  const overlap = (a: ShownWidget["placement"], b: ShownWidget["placement"]) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const show = (widgets: WidgetRead[], placements: ShownWidget["placement"][] = []) =>
    toShownWidgets({ state: state(widgets), placements, mtimes: {} }).widgets;

  it("a widget with a resume is hidden while the tile exists", () => {
    const ws = show([tile, peche(), notes]);
    expect(named(ws, "peche").hidden).toBe(true);
    expect(named(ws, "notes").hidden).toBeUndefined();
    expect(named(ws, "peche").canHide).toBe(true);
    expect(named(ws, "notes").canHide).toBe(false);
    // Hidden: at its default size, never laid out; the shown ones come first.
    expect(named(ws, "peche").placement).toEqual({ id: "peche", x: 0, y: 0, w: 333, h: 180 });
    expect(ws.map((w) => w.id)).toEqual(["journee", "notes", "peche"]);
  });

  it("Agenda and Mails builtins are hidden too", () => {
    const ws = show([tile, peche({ id: "mails", declaration: declaration({ name: "Mails", builtin: "mails" }) })]);
    expect(named(ws, "mails").hidden).toBe(true);
    expect(named(ws, "mails").canHide).toBe(true);
  });

  it("an unconnected Agenda or Mails is hidden too: the home menu offers it back", () => {
    for (const kind of ["agenda", "mails"] as const) {
      const unconnected = [tile, peche({ id: kind, declaration: declaration({ name: kind, builtin: kind }), data: null, example: null })];
      expect(named(show(unconnected), kind).hidden).toBe(true);
      expect(named(show(unconnected), kind).canHide).toBe(true);
      expect(hiddenIds(state(unconnected), new Date())).toEqual(new Set([kind]));
      // Asked on the home: shown, with its « Brancher » state.
      const asked = [tile, peche({ id: kind, declaration: declaration({ name: kind, builtin: kind }), data: null, example: null, state: { ...DEFAULT_WIDGET_STATE, onHome: true } })];
      expect(named(show(asked), kind).hidden).toBeUndefined();
    }
  });

  it("a copy declaring the Agenda builtin under another id is never hidden: the home menu could not bring it back", () => {
    const copy = [tile, peche({ id: "agenda-2", declaration: declaration({ name: "Agenda", builtin: "agenda" }), data: null, example: null })];
    expect(named(show(copy), "agenda-2").hidden).toBeUndefined();
  });

  it("onHome true shows it, at the first free spot", () => {
    const ws = show([tile, peche({ state: { ...DEFAULT_WIDGET_STATE, onHome: true } }), notes]);
    expect(named(ws, "peche").hidden).toBeUndefined();
    const placed = ws.map((w) => w.placement);
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) expect(overlap(placed[i]!, placed[j]!)).toBe(false);
  });

  it("no tile: everything is shown", () => {
    const ws = show([peche({ state: { ...DEFAULT_WIDGET_STATE, onHome: false } }), notes]);
    expect(ws.every((w) => !("hidden" in w))).toBe(true);
    expect(named(ws, "peche").canHide).toBe(false);
  });

  it("an invalid resume keeps the widget on the grid", () => {
    const ws = show([tile, peche({ resume: { errors: ["x"] }, state: { ...DEFAULT_WIDGET_STATE, onHome: false } })]);
    expect(named(ws, "peche").hidden).toBeUndefined();
  });

  it("a resume that fails to resolve keeps the widget on the grid", () => {
    // Bypasses the schema: a texte that is not a string makes the resolver throw.
    const broken = { plus_tard: { elements: "l", date: "d", texte: 5 } } as unknown as Resume;
    const ws = show([tile, peche({ resume: broken, data: { l: [{ d: "2026-11-28" }] } })]);
    expect(named(ws, "peche").hidden).toBeUndefined();
    expect(named(ws, "peche").resumeError).toBeDefined();
    expect(named(ws, "peche").canHide).toBe(false);
    expect(hiddenIds(state([tile, peche({ resume: broken, data: { l: [{ d: "2026-11-28" }] } })]), new Date()).size).toBe(0);
  });

  it("a valid resume without data or example is never hidden, nor offered to hide", () => {
    const ws = show([tile, peche({ data: null, example: null })]);
    expect(named(ws, "peche").hidden).toBeUndefined();
    expect(named(ws, "peche").canHide).toBe(false);
    expect(hiddenIds(state([tile, peche({ data: null, example: null })]), new Date()).size).toBe(0);
  });

  it("canHide follows the tile's sources, whatever onHome says", () => {
    const ws = show([tile, peche({ state: { ...DEFAULT_WIDGET_STATE, onHome: true } }), peche({ id: "b", resume: { errors: ["x"] } })]);
    expect(named(ws, "peche").canHide).toBe(true);
    expect(named(ws, "b").canHide).toBe(false);
  });

  it("a stale layout entry of a hidden widget reserves no space", () => {
    const ws = show([peche(), notes, tile], [{ id: "peche", x: 0, y: 0, w: 333, h: 180 }, { id: "journee", x: 400, y: 0, w: 600, h: 810 }]);
    expect(named(ws, "notes").placement).toMatchObject({ x: 0, y: 0 });
  });

  it("hidden widgets still feed the tile, after the shown ones", () => {
    const sailing = peche({ id: "voile", state: { ...DEFAULT_WIDGET_STATE, onHome: true } });
    const ws = show([tile, peche(), sailing]);
    const journee = named(ws, "journee").journee!;
    // sailing (id voile) is shown: it comes first, so it holds the title; peche, hidden, follows.
    expect(journee.title).toMatchObject({ widget: "voile" });
    expect(journee.summary).toEqual([{ text: "Belle mer.", widget: "peche" }]);
  });

  it("a widget that needs the user (grant, lab) stays on the grid until it is back to ok; a failed update stays hidden (the tile says it)", () => {
    for (const status of ["grant-required", "lab-required"] as const) {
      const needs = [tile, peche({ state: { ...DEFAULT_WIDGET_STATE, status } })];
      expect(named(show(needs), "peche").hidden).toBeUndefined();
      expect(named(show(needs), "peche").canHide).toBe(false);
      expect(hiddenIds(state(needs), new Date()).size).toBe(0);
    }
    // Global or passing states do not keep it shown.
    for (const status of ["ok", "running", "workshop-stopped", "error"] as const) expect(named(show([tile, peche({ state: { ...DEFAULT_WIDGET_STATE, status } })]), "peche").hidden).toBe(true);
    // An invalid workflow.json (kernel's own text) cannot update until the user fixes it: it shows its card, a widget's own copy does not.
    const invalid = { ...DEFAULT_WIDGET_STATE, status: "error" as const, error: `${say("fr", "workflows-invalid-prefix")} tri : bloc inconnu` };
    expect(named(show([tile, peche({ state: { ...invalid, kernelError: true } })]), "peche").hidden).toBeUndefined();
    expect(named(show([tile, peche({ state: invalid })]), "peche").hidden).toBe(true);
  });

  it("a source whose summary yields no item stays on the grid", () => {
    // A « plus tard » case on an empty list: valid, resolved, nothing in the tile.
    const later = Resume.parse({ plus_tard: { elements: "l", date: "d", texte: "t" } });
    const empty = [tile, peche({ resume: later, data: { l: [] } })];
    expect(named(show(empty), "peche").hidden).toBeUndefined();
    expect(named(show(empty), "peche").canHide).toBe(false);
    expect(hiddenIds(state(empty), new Date()).size).toBe(0);
  });

  it("bands left empty by hidden widgets collapse: the tile comes up from y 1888", () => {
    const ws = show([tile, peche()], [{ id: "peche", x: 0, y: 0, w: 333, h: 1888 }, { id: "journee", x: 0, y: 1888, w: 667, h: 810 }]);
    expect(named(ws, "journee").placement).toMatchObject({ x: 0, y: 0 });
  });

  it("a gap made empty only by hidden widgets is removed; a band a shown widget spans is kept whole", () => {
    const placements = [
      { id: "journee", x: 0, y: 0, w: 667, h: 810 },
      { id: "peche", x: 0, y: 810, w: 333, h: 180 },
      // notes spans 900-1400: its band is not broken even though peche's band ends inside it.
      { id: "notes", x: 700, y: 900, w: 300, h: 500 },
      // d sits in the middle of notes' span, below an empty stretch of the left column: it keeps its offset to notes.
      { id: "d", x: 0, y: 1200, w: 300, h: 90 },
      { id: "c", x: 0, y: 1500, w: 300, h: 90 },
    ];
    const ws = show([tile, peche(), notes, widget({ id: "d" }), widget({ id: "c" })], placements);
    expect(named(ws, "journee").placement).toMatchObject({ y: 0 });
    // 810-900 (peche alone) and 1400-1500 (empty) go: notes moves up by 90, c by 190.
    expect(named(ws, "notes").placement).toMatchObject({ y: 810, h: 500 });
    expect(named(ws, "d").placement).toMatchObject({ y: 1110 });
    expect(named(ws, "c").placement).toMatchObject({ y: 1310 });
  });

  it("a layout with a hidden widget is refused", () => {
    const home = state([tile, peche(), notes]);
    const hidden = hiddenIds(home, new Date());
    const ids = home.widgets.map((w) => w.id).filter((id) => !hidden.has(id));
    expect(() => validatePlacements([{ id: "peche", x: 0, y: 0, w: 333, h: 180 }], ids)).toThrow(/inconnu/);
  });
});

describe("validatePlacements", () => {
  const ids = ["demo", "meteo"];
  const p = (o: Record<string, unknown> = {}) => ({ id: "demo", x: 0, y: 0, w: 500, h: 90, ...o });

  it("keeps whole placements, within the grid", () => {
    expect(validatePlacements([p(), p({ id: "meteo", x: 500 })], ids)).toEqual([p(), p({ id: "meteo", x: 500 })]);
  });

  it("refuse un nombre non entier", () => {
    expect(() => validatePlacements([p({ x: 1.5 })], ids)).toThrow();
  });

  it("refuses a position or size out of bounds, and an overflow on the right", () => {
    expect(() => validatePlacements([p({ x: -1 })], ids)).toThrow();
    expect(() => validatePlacements([p({ y: -1 })], ids)).toThrow();
    expect(() => validatePlacements([p({ w: 0 })], ids)).toThrow();
    expect(() => validatePlacements([p({ h: 0 })], ids)).toThrow();
    expect(() => validatePlacements([p({ x: 501, w: 500 })], ids)).toThrow();
  });

  it("refuse un widget inconnu", () => {
    expect(() => validatePlacements([p({ id: "inconnu" })], ids)).toThrow(/inconnu/);
  });

  it("refuses a widget placed twice", () => {
    expect(() => validatePlacements([p(), p({ x: 500 })], ids)).toThrow(/deux fois/);
  });

  it("refuses widgets that overlap (an overlapping list would erase the layout on the next read)", () => {
    expect(() => validatePlacements([p(), p({ id: "meteo", x: 100 })], ids)).toThrow(/chevauchent/);
    // Edges that touch do not overlap.
    expect(validatePlacements([p(), p({ id: "meteo", x: 500 })], ids)).toHaveLength(2);
  });

  it("refuses anything other than a list", () => {
    expect(() => validatePlacements("nope", ids)).toThrow();
  });
});

describe("widgets written before the style kit", () => {
  it("toShownWidgets flags only the ids it is given", () => {
    const parsed = toShownWidgets({ state: state([widget(), widget({ id: "neuf" })]), placements: [], mtimes: {}, oldStyle: new Set(["demo"]) });
    expect(parsed.widgets.find((w) => w.id === "demo")).toMatchObject({ oldStyle: true });
    expect(parsed.widgets.find((w) => w.id === "neuf")).not.toHaveProperty("oldStyle");
  });

  it("oldStyleIds: a display without the kit, never the tile, a kit display, a missing one or a link out of the folder", async () => {
    const root = await mkdtemp(join(tmpdir(), "ressac-old-style-"));
    try {
      const write = async (id: string, html: string | null) => {
        await mkdir(join(root, id), { recursive: true });
        if (html !== null) await writeFile(join(root, id, "display.html"), html);
        return widget({ id, folder: join(root, id), hasDisplay: html !== null });
      };
      await writeFile(join(root, "outside.html"), "<p>plain</p>");
      const linked = await write("lien", null);
      await symlink(join(root, "outside.html"), join(root, "lien", "display.html"));
      const home = state([
        await write("meteo", `<body style="background:#123"><p>12°</p></body>`),
        await write("bourse", `<p class="r-note">ok</p>`),
        { ...(await write("journee", "<p>plain</p>")), declaration: declaration({ builtin: "journee" }) } as WidgetRead,
        await write("vide", null),
        { ...linked, hasDisplay: true } as WidgetRead,
        await write("actus", `<style>body { font: 14px Arial }</style><ul></ul>`),
        { id: "casse", folder: join(root, "casse"), error: "widget.json invalide" },
      ]);
      const ids = [...(await oldStyleIds(home))].sort();
      expect(ids).toEqual(["actus", "meteo"]);
      const fr = migrationPrompt(ids, "fr");
      expect(fr).toContain("de mes widgets actus, meteo avec le kit");
      for (const other of ["bourse", "journee", "vide", "lien", "casse"]) expect(fr).not.toContain(other);
      expect(migrationPrompt(ids, "en")).toContain("of my widgets actus, meteo with the kit");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("« Plus tard » is kept in the data folder", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "ressac-migration-"));
    try {
      expect(await migrationDismissed(dataDir)).toBe(false);
      await dismissMigration(dataDir);
      expect(await migrationDismissed(dataDir)).toBe(true);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe("the home without AI (Navigateur mode)", () => {
  const space = async () => spacePaths(join(await mkdtemp(join(tmpdir(), "ressac-browser-home-")), "workspace"));

  it("ensureBrowserHome on a space without widgets makes the tile and Météo, marker first", async () => {
    const c = await space();
    await ensureBrowserHome(c, { locale: "fr", meteoRemoved: false });
    expect((await readdir(c.widgets)).sort()).toEqual(["journee", "meteo-ressac"]);
    expect(existsSync(join(c.home, BROWSER_HOME_MARKER))).toBe(true);
    expect(await readFile(join(c.widgets, "meteo-ressac", "widget.json"), "utf8")).toBe(await readFile(join(DEFAULT_TEMPLATES, "fr", "widgets", "meteo-ressac", "widget.json"), "utf8"));
    const home = await readHome(c, join(c.root, "..", "widgets"), "fr");
    expect(home.widgets.every((w) => !("error" in w))).toBe(true);
  });

  it("ensureBrowserHome keeps a removed Météo out and re-creates a missing tile", async () => {
    const c = await space();
    await mkdir(join(c.widgets, "actus-tech"), { recursive: true });
    await ensureBrowserHome(c, { locale: "fr", meteoRemoved: true });
    expect((await readdir(c.widgets)).sort()).toEqual(["actus-tech", "journee"]);
    // The user's own home: no marker.
    expect(existsSync(join(c.home, BROWSER_HOME_MARKER))).toBe(false);
    await rm(join(c.widgets, "journee"), { recursive: true });
    await ensureBrowserHome(c, { locale: "fr", meteoRemoved: true });
    expect((await readdir(c.widgets)).sort()).toEqual(["actus-tech", "journee"]);
  });

  it("ensureBrowserHome twice at once leaves one tile, no error", async () => {
    const c = await space();
    await Promise.all([ensureBrowserHome(c, { locale: "en", meteoRemoved: false }), ensureBrowserHome(c, { locale: "en", meteoRemoved: false })]);
    expect((await readdir(c.widgets)).sort()).toEqual(["journee", "meteo-ressac"]);
    expect(await readdir(join(c.widgets, "journee"))).toEqual(["widget.json"]);
  });

  it("browserHomeView keeps built-ins only and counts the others", () => {
    const builtin = (id: "journee" | "meteo-ressac" | "agenda") => widget({ id, declaration: declaration({ builtin: id }) });
    const { state: kept, aiNeeded } = browserHomeView(
      state([builtin("journee"), builtin("meteo-ressac"), builtin("agenda"), widget({ id: "meteo" }), widget({ id: "actus-tech" }), { id: "flux", folder: "/espace/home/widgets/flux", error: "abîmé" }]),
    );
    expect(kept.widgets.map((w) => w.id)).toEqual(["journee", "meteo-ressac", "agenda", "flux"]);
    expect(aiNeeded).toBe(2);
  });

  it("AI on with the agent's meteo: Météo is left out until the user adds it; Navigateur mode shows it", async () => {
    const ours = (onHome?: boolean) => widget({ id: "meteo-ressac", declaration: declaration({ builtin: "meteo-ressac" }), state: { ...DEFAULT_WIDGET_STATE, ...(onHome !== undefined ? { onHome } : {}) } });
    const tile = widget({ id: "journee", declaration: declaration({ builtin: "journee" }) });
    const ids = (s: HomeState) => s.widgets.map((w) => w.id);
    expect(ids(agentMeteoView(state([tile, ours(), widget({ id: "meteo" })])))).toEqual(["journee", "meteo"]);
    expect(ids(agentMeteoView(state([tile, ours(true), widget({ id: "meteo" })])))).toEqual(["journee", "meteo-ressac", "meteo"]);
    // Added, then « Masquer de l'accueil »: kept, under the tile, not gone.
    expect(ids(agentMeteoView(state([tile, ours(false), widget({ id: "meteo" })])))).toEqual(["journee", "meteo-ressac", "meteo"]);
    expect(ids(agentMeteoView(state([tile, ours()])))).toEqual(["journee", "meteo-ressac"]);
    expect(ids(browserHomeView(state([tile, ours(), widget({ id: "meteo" })])).state)).toEqual(["journee", "meteo-ressac"]);
    // The collector's twin of the rule.
    const c = await space();
    const states = join(c.root, "..", "states");
    expect(await meteoLeftOut(c, states)).toBe(false);
    await mkdir(join(c.widgets, "meteo"), { recursive: true });
    expect(await meteoLeftOut(c, states)).toBe(true);
    await addBuiltinWidget(c, states, "meteo-ressac", "fr");
    expect(await meteoLeftOut(c, states)).toBe(false);
    await setOnHome(c, states, "meteo-ressac", false);
    expect(await meteoLeftOut(c, states)).toBe(false);
  });

  it("an unset meteo-ressac hides under the tile; a set one with data feeds it", async () => {
    const tile = widget({ id: "journee", declaration: declaration({ name: "Votre journée", builtin: "journee" }) });
    const r = parseResume(await readFile(join(DEFAULT_TEMPLATES, "fr", "widgets", "meteo-ressac", "resume.json"), "utf8"));
    if ("errors" in r) throw new Error(r.errors.join());
    const meteo = (data: unknown) => widget({ id: "meteo-ressac", declaration: declaration({ name: "Météo", builtin: "meteo-ressac" }), resume: r, data });
    const named = (ws: ShownWidget[], id: string) => ws.find((w) => w.id === id) as Extract<ShownWidget, { name: string }>;
    const unset = toShownWidgets({ state: state([tile, meteo(null)]), placements: [], mtimes: {}, sources: { "meteo-ressac": { place: null } } }).widgets;
    expect(named(unset, "meteo-ressac")).toMatchObject({ hidden: true, meteo: { place: null } });
    const place = { name: "Bordeaux", region: null, country: "France", latitude: 44.84, longitude: -0.58 };
    const data = { city: "Bordeaux", current: { temperature: 7, code: 3 }, hours: [], days: [] };
    const set = toShownWidgets({ state: state([tile, meteo(data)]), placements: [], mtimes: {}, now: new Date("2026-12-01T10:00:00"), sources: { "meteo-ressac": { place } } }).widgets;
    expect(named(set, "meteo-ressac")).toMatchObject({ hidden: true, canHide: true, meteo: { place } });
    expect(named(set, "journee").journee?.figures).toContainEqual(expect.objectContaining({ value: "7", widget: "meteo-ressac" }));
  });

  it("a layout written without AI keeps the places of the widgets left out, unless a new place covers one", async () => {
    const c = await space();
    await mkdir(c.home, { recursive: true });
    const at = (id: string, x: number, y: number) => ({ id, x, y, w: 300, h: 180 });
    await writeFile(c.layout, JSON.stringify({ version: 3, widgets: [at("journee", 0, 0), at("actus-tech", 400, 0), at("daily-dev", 0, 400)] }));
    await placeWidgets(c, [at("journee", 0, 300)], new Set(["journee", "meteo-ressac"]));
    expect(JSON.parse(await readFile(c.layout, "utf8")).widgets).toEqual([at("journee", 0, 300), at("actus-tech", 400, 0)]);
    // AI on: the layout is the one sent.
    await placeWidgets(c, [at("journee", 0, 0)]);
    expect(JSON.parse(await readFile(c.layout, "utf8")).widgets).toEqual([at("journee", 0, 0)]);
  });

  it("addBuiltinWidget refuses an unknown id and copies flux in the space's language", async () => {
    const c = await space();
    const widgetsFolder = join(c.root, "..", "widgets");
    await mkdir(c.root, { recursive: true });
    await expect(addBuiltinWidget(c, widgetsFolder, "meteo", "fr")).rejects.toThrow();
    await expect(addBuiltinWidget(c, widgetsFolder, "../x", "fr")).rejects.toThrow();
    expect(await addBuiltinWidget(c, widgetsFolder, "flux", "en")).toBe(true);
    expect(JSON.parse(await readFile(join(c.widgets, "flux", "widget.json"), "utf8")).name).toBe("Feeds");
  });
});

describe("removeWidget", () => {
  const space = async () => spacePaths(join(await mkdtemp(join(tmpdir(), "ressac-remove-widget-")), "workspace"));

  it("moves the folder to home/widgets/.trash and forgets the widget", async () => {
    const c = await space();
    await mkdir(join(c.widgets, "notes"), { recursive: true });
    const forgotten: string[] = [];
    await removeWidget(c, "notes", async (id) => void forgotten.push(id));
    expect(existsSync(join(c.widgets, "notes"))).toBe(false);
    expect(await readdir(join(c.widgets, ".trash"))).toEqual([expect.stringMatching(/^notes-\d+$/)]);
    expect(forgotten).toEqual(["notes"]);
  });

  it("refuses an agent-planted .trash link: the folder stays, nothing lands outside", async () => {
    const c = await space();
    const outside = join(c.root, "..", "outside");
    await mkdir(outside);
    await mkdir(join(c.widgets, "notes"), { recursive: true });
    await writeFile(join(c.widgets, "notes", "SKILL.md"), "x");
    await symlink(outside, join(c.widgets, ".trash"));
    await expect(removeWidget(c, "notes", async () => {})).rejects.toThrow(/link/);
    expect(existsSync(join(c.widgets, "notes", "SKILL.md"))).toBe(true);
    expect(await readdir(outside)).toEqual([]);
  });
});
