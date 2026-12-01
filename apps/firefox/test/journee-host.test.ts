process.env.TZ = "Europe/Paris";

import { describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_WIDGET_STATE, Resume, readFreeLayout, readHome, readWidgetState, showsData, spacePaths, type DeclarationWidget, type WidgetRead, type WidgetState } from "../../../packages/kernel/src/index";
import { addJournee, copyBuiltinWidget, pinJournee, setJourneePeriod, setOnHome, setShowData, toShownWidgets } from "../host/widgets";
import { sourcesView } from "../host/home-sources";
import { GMAIL_SIGN_IN, LINKED_BUILTINS, tileLinks } from "../ui/home-profiles";
import { createApi } from "../ui/api";
import { gestureGuard } from "../shared/widget-gesture";
import type { WindowController } from "../chrome/window/controller";
import type { ShownWidget } from "../shared/api";

const now = new Date("2026-11-28T07:40:00");

const declaration = (o: Partial<DeclarationWidget> = {}): DeclarationWidget => ({
  name: "Démo",
  description: "",
  sizes: { min: { w: 2, h: 1 }, max: { w: 12, h: 10 }, default: { w: 4, h: 2 } },
  sources: { account: [], public: [], web: false },
  ...o,
});

const widget = (o: Partial<Extract<WidgetRead, { declaration: DeclarationWidget }>> = {}): WidgetRead => ({
  id: "demo",
  folder: "/space/home/widgets/demo",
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

const verdict = (phrase: string) => Resume.parse({ verdict: { elements: "jour", phrase, trous: {}, ton: "bon" } });
const reads = Resume.parse({ a_lire: { elements: "articles", titre: "t", lien: "u" } });
const tile = (state: Partial<WidgetState> = {}) =>
  widget({ id: "journee", hasDisplay: true, declaration: declaration({ name: "Votre journée", builtin: "journee" }), state: { ...DEFAULT_WIDGET_STATE, ...state } });

const show = (widgets: WidgetRead[], placements: Array<{ id: string; x: number; y: number }> = []) =>
  toShownWidgets({ state: { widgets }, placements: placements.map((p) => ({ ...p, w: 100, h: 90 })), mtimes: {}, now }).widgets;
const journeeOf = (ws: ShownWidget[]) => ws.find((w) => w.id === "journee" && "journee" in w)! as Extract<ShownWidget, { name: string }>;

describe("the « Votre journée » tile", () => {
  it("home.read gives the builtin a journee built from visible widgets in layout order", () => {
    const ws = show(
      [tile(), widget({ id: "a", resume: verdict("Phrase de A."), data: { jour: {} }, state: { ...DEFAULT_WIDGET_STATE, onHome: true } }), widget({ id: "b", resume: verdict("Phrase de B."), data: { jour: {} }, state: { ...DEFAULT_WIDGET_STATE, onHome: true } })],
      // b above a: b comes first (y then x).
      [{ id: "journee", x: 0, y: 400 }, { id: "a", x: 0, y: 100 }, { id: "b", x: 500, y: 0 }],
    );
    const t = journeeOf(ws);
    expect(t.src).toBeNull();
    expect(t.journee?.title).toEqual({ text: "Phrase de B.", ton: "bon", widget: "b" });
    expect(t.journee?.summary).toEqual([{ text: "Phrase de A.", widget: "a" }]);
    // The tile is never a source of itself, and an ordinary widget has no model.
    const a = ws.find((w) => w.id === "a")!;
    expect("journee" in a && a.journee).toBeFalsy();
  });

  it("data.json wins over example.json", () => {
    const resume = Resume.parse({ verdict: { elements: "jour", phrase: "{x}", trous: { x: "x" } } });
    const t = journeeOf(show([tile(), widget({ id: "a", resume, data: { jour: { x: "réel" } }, example: { jour: { x: "exemple" } } })]));
    expect(t.journee?.title?.text).toBe("réel");
  });

  it("an invalid resume drops that widget only and sets a state line", () => {
    const ws = show([tile(), widget({ id: "a", resume: { errors: ["verdict : trou non déclaré"] }, data: { jour: {} } }), widget({ id: "b", resume: verdict("B."), data: { jour: {} } })]);
    expect(journeeOf(ws).journee?.title?.widget).toBe("b");
    const a = ws.find((w) => w.id === "a")!;
    expect("resumeError" in a && a.resumeError).toBe("verdict : trou non déclaré");
    expect("resumeError" in ws.find((w) => w.id === "b")!).toBe(false);
  });

  it("empty only without any resume.json: invalid ones alone make the tile quiet, not empty", () => {
    expect(journeeOf(show([tile(), widget({ id: "a" })])).journee).toMatchObject({ empty: true, quiet: false });
    const invalid = journeeOf(show([tile(), widget({ id: "a", resume: { errors: ["resume.json : JSON illisible"] } })]));
    expect(invalid.journee).toMatchObject({ empty: false, quiet: true });
    // A valid resume.json still waiting for its first data counts as well.
    expect(journeeOf(show([tile(), widget({ id: "a", resume: verdict("A.") })])).journee).toMatchObject({ empty: false, quiet: true });
  });

  it("a resolver that throws drops that widget only, with a generic state line", () => {
    // Bypasses the schema: a texte that is not a string makes the resolver throw a TypeError.
    const broken = { plus_tard: { elements: "l", date: "d", texte: 5 } } as unknown as Resume;
    const ws = show([tile(), widget({ id: "a", resume: broken, data: { l: [{ d: "2026-11-28" }] } }), widget({ id: "b", resume: verdict("B."), data: { jour: {} } })]);
    expect(journeeOf(ws).journee?.title?.widget).toBe("b");
    const a = ws.find((w) => w.id === "a")!;
    expect("resumeError" in a && a.resumeError).toBe("resume.json : résumé illisible");
  });

  it("an invalid resume sets its state line even without data or example", () => {
    const a = show([tile(), widget({ id: "a", resume: { errors: ["resume.json : JSON illisible"] } })]).find((w) => w.id === "a")!;
    expect("resumeError" in a && a.resumeError).toBe("resume.json : JSON illisible");
  });

  it("period resets to today when periodDay is not today", () => {
    expect(journeeOf(show([tile({ period: "week", periodDay: "2026-11-28" })])).journee?.period).toBe("week");
    expect(journeeOf(show([tile({ period: "week", periodDay: "2026-11-27" })])).journee?.period).toBe("today");
  });

  it("account widget: no image in the model, links only from its data", () => {
    const t = journeeOf(show([tile(), widget({ id: "a", declaration: declaration({ sources: { account: ["mail.example.com"], public: [], web: false } }), resume: reads, data: { articles: [{ t: "Lettre", u: "https://mail.example.com/1", image: "https://cdn.example.com/x.png" }] } })]));
    expect(t.journee?.links).toEqual(["https://mail.example.com/1"]);
    expect(JSON.stringify(t.journee)).not.toContain("x.png");
  });

  it("open refuses a url not in journee.links", () => {
    const t = journeeOf(show([tile(), widget({ id: "a", resume: reads, data: { articles: [{ t: "A", u: "https://example.com/a" }] } })]));
    const links = tileLinks([t, ...show([widget({ id: "z" })])]);
    expect(links.get("journee")?.has("https://example.com/a")).toBe(true);
    expect(links.get("journee")?.has("https://evil.example/")).toBe(false);
    // An ordinary widget keeps its usual path (no list).
    expect(links.has("z")).toBe(false);
  });

  it("Agenda and Mails open only the visio, event and mail links of their data", () => {
    const base = show([widget({ id: "agenda" }), widget({ id: "mails" })]);
    const [agenda, mails] = base.map((w) => ({ ...w, connections: { profile: "work", empty: false } })) as ShownWidget[];
    const links = tileLinks([
      { ...agenda!, data: { events: [{ visio: { service: "meet", url: "https://meet.google.com/abc-defg-hij" }, link: "https://calendar.example/e" }, { visio: null, link: null }] } } as ShownWidget,
      { ...mails!, data: { mails: [{ link: "https://mail.google.com/mail/u/0/#inbox/1" }] } } as ShownWidget,
    ]);
    expect([...links.get("agenda")!]).toEqual(["https://meet.google.com/abc-defg-hij", "https://calendar.example/e"]);
    expect([...links.get("mails")!]).toEqual(["https://mail.google.com/mail/u/0/#inbox/1"]);
    // No data (the empty state): nothing opens.
    expect(tileLinks([{ ...mails!, data: null } as ShownWidget]).get("mails")?.size).toBe(0);
    expect(LINKED_BUILTINS.has("mails") && LINKED_BUILTINS.has("agenda") && LINKED_BUILTINS.has("journee")).toBe(true);
  });

  it("Gmail's sign-in opens from Mails only while its data says Gmail is signed out", () => {
    const [agenda, mails] = show([widget({ id: "agenda" }), widget({ id: "mails" })]).map((w) => ({ ...w, connections: { profile: "work", empty: false } })) as ShownWidget[];
    const of = (w: ShownWidget, data: unknown) => tileLinks([{ ...w, data } as ShownWidget]).get(w.id)!;
    expect([...of(mails!, { accounts: [], gmailFailed: { signedOut: true }, mails: [] })]).toEqual([GMAIL_SIGN_IN]);
    expect([...of(mails!, { accounts: [{ provider: "gmail", address: "a@gmail.com", signedOut: true }], mails: [] })]).toEqual([GMAIL_SIGN_IN]);
    // The top-level signedOut is any account's: alone, or from an Outlook account, it is not Gmail's.
    expect(of(mails!, { signedOut: true, mails: [] }).has(GMAIL_SIGN_IN)).toBe(false);
    expect(of(mails!, { signedOut: true, accounts: [{ provider: "outlook", kind: "perso", address: "", signedOut: true }], mails: [] }).has(GMAIL_SIGN_IN)).toBe(false);
    expect(of(agenda!, { accounts: [{ provider: "gmail", signedOut: true }], gmailFailed: { signedOut: true }, events: [] }).has(GMAIL_SIGN_IN)).toBe(false);
    expect(of(mails!, { signedOut: true }).has("https://mail.google.com/mail/u/0/")).toBe(false);
  });
});

async function space() {
  const top = await mkdtemp(join(tmpdir(), "journee-"));
  const paths = spacePaths(join(top, "workspace"));
  const widgetsFolder = join(top, "widgets");
  await mkdir(paths.widgets, { recursive: true });
  return { paths, widgetsFolder };
}

describe("a link from the tile, in the chrome", () => {
  it("opens only a url of the last read's links, after a real click; nothing before any read", async () => {
    (globalThis as any).window ??= { addEventListener() {} };
    const opened: string[] = [];
    const t = journeeOf(show([tile(), widget({ id: "a", resume: reads, data: { articles: [{ t: "A", u: "https://example.com/a" }] } })]));
    const store = {
      agent: { request: async () => ({ widgets: [t] }), notify() {}, on: () => () => {} },
      state: { locale: "fr", windows: [] },
      dataDir: "/nonexistent",
      widgetGestures: gestureGuard<string>(),
      dispatch: (a: { type: string; url?: string }) => a.type === "openTab" && opened.push(a.url!),
    };
    const api = createApi({ windowId: "w1", store } as unknown as WindowController);
    const click = () => api.home.gesture("journee");
    click();
    api.home.open("https://example.com/a", "journee");
    expect(opened).toEqual([]);
    await api.home.read();
    click();
    api.home.open("https://evil.example/", "journee");
    expect(opened).toEqual([]);
    // The 1 link/s limit, started by the refused try above: move the clock past it.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 1001);
      click();
      api.home.open("https://example.com/a", "journee");
    } finally {
      vi.useRealTimers();
    }
    expect(opened).toEqual(["https://example.com/a"]);
  });

  it("Mails opens a thread link of its last read only; « Mettre à jour maintenant » names the open space", async () => {
    (globalThis as any).window ??= { addEventListener() {} };
    const opened: string[] = [];
    const notified: unknown[] = [];
    const thread = "https://mail.google.com/mail/u/0/#inbox/1";
    const [m] = show([widget({ id: "mails" })]);
    const mails = { ...m!, src: null, data: { mails: [{ link: thread }] }, connections: { profile: "work", empty: false } } as ShownWidget;
    const store = {
      agent: { request: async () => ({ widgets: [mails] }), notify: (...a: unknown[]) => notified.push(a), on: () => () => {} },
      state: { locale: "fr", windows: [{ id: "w1", activeSpace: "s-work" }] },
      dataDir: "/nonexistent",
      widgetGestures: gestureGuard<string>(),
      dispatch: (a: { type: string; url?: string }) => a.type === "openTab" && opened.push(a.url!),
    };
    const api = createApi({ windowId: "w1", store } as unknown as WindowController);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const tryOpen = (url: string) => (vi.setSystemTime(Date.now() + 1001), api.home.gesture("mails"), api.home.open(url, "mails"));
      tryOpen(thread);
      expect(opened).toEqual([]);
      await api.home.read();
      tryOpen(`https://evil.example/?q=${encodeURIComponent("Le compte rendu de jeudi")}`);
      expect(opened).toEqual([]);
      tryOpen(thread);
    } finally {
      vi.useRealTimers();
    }
    expect(opened).toEqual([thread]);
    api.home.harvest("mails");
    expect(notified.at(-1)).toEqual(["home.harvest", { id: "mails", space: "s-work" }]);
  });
});

describe("the tile's state, outside the workspace", () => {
  it("home.journee.add writes the builtin's widget.json and nothing else; a second add changes nothing", async () => {
    const { paths, widgetsFolder } = await space();
    expect(await addJournee(paths)).toBe(true);
    expect(JSON.parse(await readFile(join(paths.widgets, "journee", "widget.json"), "utf8"))).toEqual({
      name: "Votre journée",
      builtin: "journee",
      sizes: { min: { w: 4, h: 4 }, max: { w: 12, h: 10 }, default: { w: 8, h: 9 } },
      sources: { account: [], public: [], web: false },
    });
    expect(await addJournee(paths)).toBe(false);
    const read = (await readHome(paths, widgetsFolder)).widgets;
    expect(read.map((w) => ("declaration" in w ? w.declaration.builtin : w.error))).toEqual(["journee"]);
  });

  it("period is stored with today's day; a widget that is not the builtin is refused", async () => {
    const { paths, widgetsFolder } = await space();
    await addJournee(paths);
    await setJourneePeriod(paths, widgetsFolder, "journee", "tomorrow", now);
    expect(await readWidgetState(widgetsFolder, "journee")).toMatchObject({ period: "tomorrow", periodDay: "2026-11-28" });
    await expect(setJourneePeriod(paths, widgetsFolder, "journee", "year", now)).rejects.toThrow();
    await expect(setJourneePeriod(paths, widgetsFolder, "autre", "week", now)).rejects.toThrow();
  });

  it("pin persists in the tile state, null unpins", async () => {
    const { paths, widgetsFolder } = await space();
    await addJournee(paths);
    await pinJournee(paths, widgetsFolder, "journee", "peche");
    expect((await readWidgetState(widgetsFolder, "journee")).pinned).toBe("peche");
    await pinJournee(paths, widgetsFolder, "journee", null);
    expect((await readWidgetState(widgetsFolder, "journee")).pinned).toBeUndefined();
  });

  it("showData toggle writes WidgetState.showData", async () => {
    const { paths, widgetsFolder } = await space();
    await mkdir(join(paths.widgets, "meteo"));
    await writeFile(join(paths.widgets, "meteo", "widget.json"), JSON.stringify(declaration()));
    await setShowData(paths, widgetsFolder, "meteo", true);
    expect((await readWidgetState(widgetsFolder, "meteo")).showData).toBe(true);
    await setShowData(paths, widgetsFolder, "meteo", false);
    expect((await readWidgetState(widgetsFolder, "meteo")).showData).toBe(false);
    await expect(setShowData(paths, widgetsFolder, "absent", true)).rejects.toThrow();
    await expect(setShowData(paths, widgetsFolder, "meteo", "oui")).rejects.toThrow();
  });

  it("showData counts only for the sources it was ticked for: the agent adding an account unticks it", async () => {
    const { paths, widgetsFolder } = await space();
    await mkdir(join(paths.widgets, "meteo"));
    await writeFile(join(paths.widgets, "meteo", "widget.json"), JSON.stringify(declaration()));
    await setShowData(paths, widgetsFolder, "meteo", true);
    const read = async () => (await readHome(paths, widgetsFolder)).widgets.find((w) => w.id === "meteo")!;
    expect(showsData(await read())).toBe(true);
    await writeFile(join(paths.widgets, "meteo", "widget.json"), JSON.stringify(declaration({ sources: { account: ["mail.google.com"], public: [], web: false } })));
    expect(showsData(await read())).toBe(false);
  });

  it("shown again, a widget drops its old place and lands at its default size in the first free spot", async () => {
    const { paths, widgetsFolder } = await space();
    await addJournee(paths);
    await mkdir(join(paths.widgets, "peche"));
    await writeFile(join(paths.widgets, "peche", "widget.json"), JSON.stringify(declaration()));
    await writeFile(join(paths.widgets, "peche", "resume.json"), JSON.stringify({ verdict: { elements: "jour", phrase: "Belle mer.", trous: {}, ton: "bon" } }));
    await writeFile(join(paths.widgets, "peche", "example.json"), JSON.stringify({ jour: {} }));
    await writeFile(paths.layout, JSON.stringify({ version: 3, widgets: [{ id: "peche", x: 0, y: 0, w: 500, h: 90 }, { id: "journee", x: 0, y: 900, w: 667, h: 810 }] }));
    const read = async () => toShownWidgets({ state: await readHome(paths, widgetsFolder), placements: await readFreeLayout(paths), mtimes: {}, now }).widgets.find((w) => w.id === "peche")!;
    expect("hidden" in (await read())).toBe(true);
    await setOnHome(paths, widgetsFolder, "peche", true);
    expect((await readFreeLayout(paths)).map((p) => p.id)).toEqual(["journee"]);
    const shown = await read();
    expect("hidden" in shown).toBe(false);
    // Default 4 × 2 → 333 ‰ by 180 px, not the old 500 wide.
    expect(shown.placement).toMatchObject({ w: 333, h: 180 });
    await expect(setOnHome(paths, widgetsFolder, "peche", "oui")).rejects.toThrow();
    await expect(setOnHome(paths, widgetsFolder, "absent", true)).rejects.toThrow();
  });

  it("onHome writes first what takes the widget off the grid: hiding sets the state first, showing drops the place first", async () => {
    const { paths, widgetsFolder } = await space();
    await mkdir(join(paths.widgets, "peche"));
    await writeFile(join(paths.widgets, "peche", "widget.json"), JSON.stringify(declaration()));
    // An unreadable layout makes the layout write fail: what was written before it tells the order.
    await mkdir(paths.layout);
    const onHome = async () => ((await readHome(paths, widgetsFolder)).widgets[0] as { state: { onHome?: boolean } }).state.onHome;
    await expect(setOnHome(paths, widgetsFolder, "peche", false)).rejects.toThrow();
    expect(await onHome()).toBe(false);
    await expect(setOnHome(paths, widgetsFolder, "peche", true)).rejects.toThrow();
    expect(await onHome()).toBe(false);
  });
});

describe("Météo and Flux in the tile", () => {
  it("the tile composes Météo's figures and curve and Flux's 5 reads", async () => {
    const { paths, widgetsFolder } = await space();
    const folder = join(paths.root, "..", "connections");
    await addJournee(paths);
    for (const id of ["meteo-ressac", "flux"] as const) await copyBuiltinWidget(paths, id, "fr");
    await mkdir(folder, { recursive: true });
    const day = "2026-11-28";
    const hours = [7, 8, 9].map((h) => ({ at: `${day}T0${h}:00+01:00`, temperature: h - 2, code: 3 }));
    await writeFile(
      join(folder, "meteo.json"),
      JSON.stringify({ place: { name: "Bordeaux", region: null, country: "France", latitude: 44.84, longitude: -0.58 }, data: { city: "Bordeaux", current: { temperature: 6, code: 3 }, hours, days: [{ date: day, min: 4, max: 11, code: 3 }] } }),
    );
    // Old articles, undated ones too: the reads take no date filter.
    const articles = Array.from({ length: 7 }, (_, i) => ({ title: `Article ${i}`, link: `https://blog.test/${i}`, source: "Blog", date: i % 2 ? null : "2026-10-01T08:00:00.000Z", feed: "https://blog.test/feed" }));
    await writeFile(join(folder, "flux.json"), JSON.stringify({ feeds: [{ url: "https://blog.test/feed", title: "Blog" }], data: { articles } }));
    const view = await sourcesView(await readHome(paths, widgetsFolder, "fr"), folder);
    const t = journeeOf(toShownWidgets({ state: view.state, placements: [], mtimes: {}, now, sources: view.settings }).widgets).journee!;
    expect(t.figures).toEqual([
      { value: "6", unit: "°", label: "maintenant", widget: "meteo-ressac" },
      { value: "11", unit: "°", label: "max", widget: "meteo-ressac" },
      { value: "4", unit: "°", label: "min", widget: "meteo-ressac" },
    ]);
    expect(t.curve?.points).toHaveLength(3);
    expect(t.curve?.widget).toBe("meteo-ressac");
    expect(t.reads.map((r) => r.title)).toEqual(["Article 0", "Article 1", "Article 2", "Article 3", "Article 4"]);
    expect(t.reads[0]).toMatchObject({ source: "Blog", link: "https://blog.test/0", widget: "flux" });
  });
});
