process.env.TZ = "Europe/Paris";

import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_TEMPLATES, readHome, readWidgetState, spacePaths, writeWidgetState, type SpacePaths } from "../../../packages/kernel/src/index";
import { builtinFor } from "../host/connections";
import { findFeedLink, sourcesView, startHomeSources, type MeteoData, type SourceId } from "../host/home-sources";

const NOW = new Date("2026-12-01T10:00:00.000Z");
const BASE = "https://meteo.test";
const say = (id: string, a?: Record<string, string>) => (a ? `${id}(${Object.values(a).join(",")})` : id);

let dir: string;
let c: SpacePaths;
let widgetsFolder: string;
let folder: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ressac-sources-"));
  c = spacePaths(join(dir, "workspace"));
  widgetsFolder = join(dir, "widgets");
  folder = join(dir, "connections");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

type Answer = unknown | Error | (() => unknown);
/** A fetch answering per URL; an unknown URL rejects. Every request is logged. */
function fakeFetch(answers: Record<string, Answer>) {
  const asked: string[] = [];
  const fetch = vi.fn(async (url: string) => {
    asked.push(url);
    if (!Object.hasOwn(answers, url)) throw new Error(`unexpected ${url}`);
    const a = answers[url];
    if (a instanceof Error) throw a;
    return typeof a === "function" ? (a as () => unknown)() : a;
  });
  return { fetch, asked };
}

function sources(answers: Record<string, Answer>, shown: (id: SourceId) => boolean = () => true) {
  const f = fakeFetch(answers);
  const onChange = vi.fn();
  const chose = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const s = startHomeSources({ folder, widgetsFolder, space: c, fetch: f.fetch, openMeteo: BASE, locale: () => "fr", say, clock: () => NOW, onChange, chose, shown: async (id) => shown(id) });
  return { ...f, s, onChange, chose };
}
const file = async (name: string) => JSON.parse(await readFile(join(folder, name), "utf8"));

const BORDEAUX = { name: "Bordeaux", region: "Nouvelle-Aquitaine", country: "France", latitude: 44.84, longitude: -0.58 };
const FORECAST_URL = `${BASE}/v1/forecast?latitude=44.84&longitude=-0.58&current=temperature_2m,weather_code&hourly=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,weather_code&timezone=auto&forecast_days=7`;
const FORECAST = {
  utc_offset_seconds: 3600,
  current: { temperature_2m: 7.4, weather_code: 3 },
  hourly: { time: ["2026-12-01T00:00", "2026-12-01T01:00", "2026-12-01T02:00"], temperature_2m: [5.6, 5.2, 4.9], weather_code: [3, 3, 61] },
  daily: { time: ["2026-12-01", "2026-12-02"], temperature_2m_max: [11.2, 9.6], temperature_2m_min: [3.5, 2.4], weather_code: [61, 3] },
};
const EXPECTED: MeteoData = {
  city: "Bordeaux",
  current: { temperature: 7, code: 3 },
  hours: [
    { at: "2026-12-01T00:00+01:00", temperature: 6, code: 3 },
    { at: "2026-12-01T01:00+01:00", temperature: 5, code: 3 },
    { at: "2026-12-01T02:00+01:00", temperature: 5, code: 61 },
  ],
  days: [
    { date: "2026-12-01", min: 4, max: 11, code: 61 },
    { date: "2026-12-02", min: 2, max: 10, code: 3 },
  ],
};
const geocodingUrl = (name: string, count: number) => `${BASE}/v1/search?name=${name}&count=${count}&language=fr&format=json`;
const geo = (...names: string[]) => ({ results: names.map((n) => ({ ...BORDEAUX, name: n, admin1: BORDEAUX.region, id: 1 })) });

const rss = (title: string, items: string[]) => `<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title><link>https://a.test/</link>${items.join("")}</channel></rss>`;
const item = (title: string, link: string, date?: string) => `<item><title>${title}</title><link>${link}</link>${date ? `<pubDate>${date}</pubDate>` : ""}</item>`;

it("searchCity returns up to 5 places from the geocoding", async () => {
  const { s, asked } = sources({ [geocodingUrl("Bordeaux", 5)]: geo("Bordeaux", "Bordeaux-Saint-Clair", "B3", "B4", "B5", "B6") });
  const places = await s.searchCity(" Bordeaux ");
  expect(places).toHaveLength(5);
  expect(places[0]).toEqual(BORDEAUX);
  expect(asked).toEqual([geocodingUrl("Bordeaux", 5)]);
  expect(await s.searchCity("B")).toEqual([]);
  expect(await s.searchCity("x".repeat(101))).toEqual([]);
  expect(await s.searchCity(42)).toEqual([]);
  expect(asked).toHaveLength(1);
  s.stop();
});

it("setPlace refuses a bad place", async () => {
  const { s } = sources({});
  await s.started;
  for (const bad of [{ ...BORDEAUX, latitude: 91 }, { ...BORDEAUX, longitude: "1" }, { ...BORDEAUX, name: "x".repeat(101) }, null]) await expect(s.setPlace(bad)).rejects.toThrow();
  expect(existsSync(join(folder, "meteo.json"))).toBe(false);
  s.stop();
});

it("meteo collects the forecast", async () => {
  const { s, asked, onChange } = sources({ [FORECAST_URL]: FORECAST });
  await s.started;
  await s.setPlace(BORDEAUX);
  expect(asked).toEqual([FORECAST_URL]);
  const m = await file("meteo.json");
  expect(m.place).toEqual(BORDEAUX);
  expect(m.data).toEqual(EXPECTED);
  expect(await readWidgetState(widgetsFolder, "meteo-ressac")).toMatchObject({ status: "ok", lastUpdate: NOW.toISOString() });
  expect(onChange).toHaveBeenCalled();
  s.stop();
});

it("meteo without a place takes an agent meteo's city once", async () => {
  await cp(join(DEFAULT_TEMPLATES, "fr", "widgets", "meteo"), join(c.widgets, "meteo"), { recursive: true });
  const decl = JSON.parse(await readFile(join(c.widgets, "meteo", "widget.json"), "utf8"));
  await writeFile(join(c.widgets, "meteo", "widget.json"), JSON.stringify({ ...decl, config: { ville: "Lyon" } }));
  const { s, asked } = sources({ [geocodingUrl("Lyon", 1)]: geo("Bordeaux"), [FORECAST_URL]: FORECAST });
  await s.started;
  expect(asked).toEqual([geocodingUrl("Lyon", 1), FORECAST_URL]);
  expect((await file("meteo.json")).carried).toBe("Lyon");
  expect((await file("meteo.json")).data.city).toBe("Bordeaux");
  s.stop();

  // A city open-meteo does not know: asked once, never again.
  await rm(folder, { recursive: true });
  const again = sources({ [geocodingUrl("Lyon", 1)]: { results: [] } });
  await again.s.started;
  expect(await readWidgetState(widgetsFolder, "meteo-ressac")).toMatchObject({ status: "error", error: "host-sources-city-not-found(Lyon)" });
  await again.s.refresh("meteo-ressac");
  expect(again.asked).toEqual([geocodingUrl("Lyon", 1)]);
  again.s.stop();
});

it("nothing is read while the widget is not on the home", async () => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "meteo.json"), JSON.stringify({ place: BORDEAUX, data: null }));
  await writeFile(join(folder, "flux.json"), JSON.stringify({ feeds: [{ url: "https://a.test/feed", title: "A" }], data: null }));
  const { s, asked } = sources({}, () => false);
  await s.started;
  await s.refresh();
  expect(asked).toEqual([]);
  s.stop();
});

it("addFeed reads a feed address", async () => {
  const url = "https://a.test/feed.xml";
  const { s, asked } = sources({ [url]: rss("Le Blog &amp; Co", [item("Un", "https://a.test/1", "Mon, 30 Nov 2026 08:00:00 GMT")]) });
  await s.started;
  expect(await s.addFeed(url)).toEqual({ ok: true, feed: { url, title: "Le Blog & Co" } });
  expect(await s.addFeed(url)).toEqual({ ok: true, feed: { url, title: "Le Blog & Co" } });
  const f = await file("flux.json");
  expect(f.feeds).toEqual([{ url, title: "Le Blog & Co" }]);
  expect(f.data.articles).toEqual([{ title: "Un", link: "https://a.test/1", source: "Le Blog & Co", date: "2026-11-30T08:00:00.000Z", feed: url }]);
  // The second add of a known feed reads it again (it may have come from another device, unread).
  expect(asked).toEqual([url, url]);
  s.stop();
});

it("addFeed discovers the feed a site declares", async () => {
  const page = `<html><head><link rel="stylesheet" href="/s.css"><link rel="alternate" type="application/atom+xml" title="Atom" href="/feed.atom"></head></html>`;
  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Site</title><entry><title>Billet</title><link href="/billet"/><updated>2026-11-29T10:00:00Z</updated></entry></feed>`;
  const { s, asked } = sources({ "https://site.test/blog/": page, "https://site.test/feed.atom": atom });
  await s.started;
  expect(await s.addFeed("site.test/blog/")).toEqual({ ok: true, feed: { url: "https://site.test/feed.atom", title: "Site" } });
  expect(asked).toEqual(["https://site.test/blog/", "https://site.test/feed.atom"]);
  expect((await file("flux.json")).data.articles[0]).toMatchObject({ title: "Billet", link: "https://site.test/billet" });
  s.stop();
});

it("findFeedLink: first declared feed, relative href resolved, none → null", () => {
  const two = `<link rel="alternate" type="application/rss+xml" href="rss.xml"><link rel="alternate" type="application/atom+xml" href="/atom.xml">`;
  expect(findFeedLink(two, "https://s.test/blog/")).toBe("https://s.test/blog/rss.xml");
  expect(findFeedLink(`<LINK TYPE='application/atom+xml' REL='alternate' HREF='https://f.test/a?x=1&amp;y=2'>`, "https://s.test/")).toBe("https://f.test/a?x=1&y=2");
  expect(findFeedLink(`<link data-rel="alternate" type="application/rss+xml" href="/x"><link rel="alternate" type="text/html" href="/en">`, "https://s.test/")).toBeNull();
  expect(findFeedLink("<p>rien</p>", "https://s.test/")).toBeNull();
});

it("findFeedLink: a media type with parameters is still a feed", () => {
  expect(findFeedLink(`<link rel="alternate" type="Application/RSS+XML; charset=utf-8" href="/rss">`, "https://s.test/")).toBe("https://s.test/rss");
  expect(findFeedLink(`<link rel="alternate" type="application/atom+xml ;charset=UTF-8" href="/atom">`, "https://s.test/")).toBe("https://s.test/atom");
  expect(findFeedLink(`<link rel="alternate" type="text/html; charset=utf-8" href="/en">`, "https://s.test/")).toBeNull();
});

it("addFeed refuses a page without feed, a bad address and a 21st feed", async () => {
  const { s, asked } = sources({ "https://site.test/": "<html><p>Bonjour</p></html>", "https://down.test/": new Error("HTTP 500") });
  await s.started;
  expect(await s.addFeed("https://site.test/")).toEqual({ ok: false, error: "host-sources-feed-none" });
  expect(await s.addFeed("https://down.test/")).toEqual({ ok: false, error: "host-sources-feed-unreachable" });
  asked.length = 0;
  for (const bad of ["file:///etc", "http://user:pw@a.test/", "", 7]) expect(await s.addFeed(bad)).toMatchObject({ ok: false });
  expect(asked).toEqual([]);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "flux.json"), JSON.stringify({ feeds: Array.from({ length: 20 }, (_, i) => ({ url: `https://f.test/${i}`, title: "F" })), data: null }));
  expect(await s.addFeed("https://new.test/feed")).toEqual({ ok: false, error: "host-sources-feed-limit" });
  expect(asked).toEqual([]);
  s.stop();
});

it("flux merges real-world items", async () => {
  const one = "https://one.test/feed";
  const two = "https://two.test/rss";
  const many = Array.from({ length: 60 }, (_, i) => item(`Vieux ${i}`, `https://two.test/old/${i}`, `2026-01-01T00:${String(i).padStart(2, "0")}:00Z`));
  const answers = {
    [one]: rss("Un &amp; Deux", [
      item("Daté RFC", "https://one.test/a", "Mon, 30 Nov 2026 08:00:00 GMT"),
      item("Sans date", "https://one.test/b"),
      item("Piège", "javascript:alert(1)", "Tue, 01 Dec 2026 09:00:00 GMT"),
      item("Relatif", "/c", "Sun, 29 Nov 2026 08:00:00 +0100"),
      item("Doublon", "https://shared.test/x", "2026-11-28T08:00:00Z"),
    ]),
    [two]: `<rss><channel><item><title>Nouveau</title><link>https://two.test/n</link><pubDate>2026-12-01T07:00:00+01:00</pubDate></item>${item("Doublon", "https://shared.test/x", "2026-11-28T08:00:00Z")}${many.join("")}</channel></rss>`,
  };
  const { s } = sources(answers);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "flux.json"), JSON.stringify({ feeds: [{ url: one, title: "Un & Deux" }, { url: two, title: "two.test" }], data: null }));
  await s.refresh("flux");
  const { articles } = (await file("flux.json")).data;
  expect(articles).toHaveLength(50);
  expect(articles.slice(0, 5)).toEqual([
    { title: "Nouveau", link: "https://two.test/n", source: "two.test", date: "2026-12-01T06:00:00.000Z", feed: two },
    { title: "Daté RFC", link: "https://one.test/a", source: "Un & Deux", date: "2026-11-30T08:00:00.000Z", feed: one },
    { title: "Relatif", link: "https://one.test/c", source: "Un & Deux", date: "2026-11-29T07:00:00.000Z", feed: one },
    { title: "Doublon", link: "https://shared.test/x", source: "Un & Deux", date: "2026-11-28T08:00:00.000Z", feed: one },
    expect.objectContaining({ title: "Vieux 59" }),
  ]);
  expect(articles.some((a: { link: string }) => a.link.startsWith("javascript:"))).toBe(false);
  expect(articles.filter((a: { link: string }) => a.link === "https://shared.test/x")).toHaveLength(1);
  // 1 new + 3 dated of one + 1 duplicate + 60 old = undated « Sans date » falls past the 50.
  expect(articles.some((a: { title: string }) => a.title === "Sans date")).toBe(false);
  s.stop();
});

it("undated articles come last", async () => {
  const one = "https://one.test/feed";
  const { s } = sources({ [one]: rss("Un", [item("Sans date", "https://one.test/b"), item("Daté", "https://one.test/a", "2026-11-30T08:00:00Z")]) });
  await s.started;
  await s.addFeed(one);
  expect((await file("flux.json")).data.articles.map((a: { title: string; date: string | null }) => [a.title, a.date])).toEqual([["Daté", "2026-11-30T08:00:00.000Z"], ["Sans date", null]]);
  s.stop();
});

it("keeps last data on failure", async () => {
  // Météo: the forecast fails, the last data stays.
  const previous = { ...EXPECTED, city: "Avant" };
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "meteo.json"), JSON.stringify({ place: BORDEAUX, data: previous }));
  await writeWidgetState(widgetsFolder, "meteo-ressac", { status: "ok", lastUpdate: "2026-11-30T10:00:00.000Z", lastAttempt: null });
  const one = "https://one.test/feed";
  const two = "https://two.test/feed";
  const answers: Record<string, Answer> = { [FORECAST_URL]: new Error("Délai dépassé (20 s)"), [one]: rss("Un", [item("Neuf", "https://one.test/new", "2026-12-01T08:00:00Z")]), [two]: new Error("HTTP 500") };
  const { s } = sources(answers, (id) => id === "meteo-ressac");
  await expect(s.refresh()).resolves.toBeUndefined();
  expect((await file("meteo.json")).data).toEqual(previous);
  expect(await readWidgetState(widgetsFolder, "meteo-ressac")).toMatchObject({ status: "error", error: "host-sources-meteo-failed", lastUpdate: "2026-11-30T10:00:00.000Z" });
  s.stop();

  // Flux: one of two feeds fails, its last articles stay.
  const old = (feed: string, title: string) => ({ title, link: `${feed}/${title}`, source: "S", date: "2026-11-30T08:00:00.000Z", feed });
  await writeFile(join(folder, "flux.json"), JSON.stringify({ feeds: [{ url: one, title: "Un" }, { url: two, title: "Deux" }], data: { articles: [old(one, "ancien"), old(two, "garde")] } }));
  const flux = sources(answers, (id) => id === "flux");
  await flux.s.started;
  expect((await file("flux.json")).data.articles.map((a: { title: string }) => a.title)).toEqual(["Neuf", "garde"]);
  expect(await readWidgetState(widgetsFolder, "flux")).toMatchObject({ status: "ok", warning: "host-sources-feeds-some-failed(1)" });

  // Every feed fails: error, articles unchanged.
  answers[one] = new Error("HTTP 500");
  await expect(flux.s.refresh("flux")).resolves.toBeUndefined();
  expect((await file("flux.json")).data.articles.map((a: { title: string }) => a.title)).toEqual(["Neuf", "garde"]);
  expect(await readWidgetState(widgetsFolder, "flux")).toMatchObject({ status: "error", error: "host-sources-feeds-failed", lastUpdate: NOW.toISOString() });
  flux.s.stop();
});

it("removeFeed drops the feed and its articles", async () => {
  const one = "https://one.test/feed";
  const two = "https://two.test/feed";
  const { s } = sources({ [one]: rss("Un", [item("A", "https://one.test/a")]), [two]: rss("Deux", [item("B", "https://two.test/b")]) });
  await s.started;
  await s.addFeed(one);
  await s.addFeed(two);
  await s.removeFeed(one);
  const f = await file("flux.json");
  expect(f.feeds.map((x: { url: string }) => x.url)).toEqual([two]);
  expect(f.data.articles.map((a: { title: string }) => a.title)).toEqual(["B"]);
  s.stop();
});

it("removing a failing feed recounts the « flux pas lus » warning at once", async () => {
  const one = "https://one.test/feed";
  const two = "https://two.test/feed";
  const three = "https://three.test/feed";
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "flux.json"), JSON.stringify({ feeds: [one, two, three].map((url) => ({ url, title: url })), data: null }));
  const { s } = sources({ [one]: rss("Un", [item("A", "https://one.test/a")]), [two]: new Error("HTTP 500"), [three]: new Error("HTTP 500") });
  await s.started;
  expect(await readWidgetState(widgetsFolder, "flux")).toMatchObject({ status: "ok", warning: "host-sources-feeds-some-failed(2)" });
  // A working feed removed: the count stays.
  await s.removeFeed(one);
  expect(await readWidgetState(widgetsFolder, "flux")).toMatchObject({ status: "ok", warning: "host-sources-feeds-some-failed(2)" });
  await s.removeFeed(two);
  expect(await readWidgetState(widgetsFolder, "flux")).toMatchObject({ status: "ok", warning: "host-sources-feeds-some-failed(1)", lastUpdate: NOW.toISOString() });
  s.stop();

  // The last failing one removed, a working one left: no warning.
  await writeFile(join(folder, "flux.json"), JSON.stringify({ feeds: [one, two].map((url) => ({ url, title: url })), data: null }));
  const again = sources({ [one]: rss("Un", [item("A", "https://one.test/a")]), [two]: new Error("HTTP 500") });
  await again.s.started;
  expect((await readWidgetState(widgetsFolder, "flux")).warning).toBe("host-sources-feeds-some-failed(1)");
  await again.s.removeFeed(two);
  const state = await readWidgetState(widgetsFolder, "flux");
  expect(state.status).toBe("ok");
  expect(state.warning).toBeUndefined();
  again.s.stop();
});

it("forgetFeeds (the Flux widget removed) drops every feed, its articles and its old failure", async () => {
  const one = "https://one.test/feed";
  const two = "https://two.test/feed";
  const { s } = sources({ [one]: rss("Un", [item("A", "https://one.test/a")]), [two]: rss("Deux", [item("B", "https://two.test/b")]) });
  await s.started;
  await s.addFeed(one);
  await s.addFeed(two);
  await writeWidgetState(widgetsFolder, "flux", { status: "error", error: "x", lastUpdate: null, lastAttempt: null });
  await s.forgetFeeds();
  expect(await file("flux.json")).toMatchObject({ feeds: [], data: null });
  expect((await readWidgetState(widgetsFolder, "flux")).status).toBe("ok");
  // A run after it brings nothing back.
  await s.refresh("flux");
  expect(await file("flux.json")).toMatchObject({ feeds: [], data: null });
  // A new first feed starts alone.
  await s.addFeed(two);
  expect((await file("flux.json")).feeds.map((f: { url: string }) => f.url)).toEqual([two]);
  s.stop();
});

it("sourcesView gives data only to the shipped widget", async () => {
  for (const id of ["flux", "meteo-ressac"]) await cp(join(DEFAULT_TEMPLATES, "fr", "widgets", id), join(c.widgets, id), { recursive: true });
  await mkdir(folder, { recursive: true });
  const articles = [{ title: "A", link: "https://a.test/", source: "A", date: null, feed: "https://a.test/f" }];
  await writeFile(join(folder, "flux.json"), JSON.stringify({ feeds: [{ url: "https://a.test/f", title: "A" }], data: { articles } }));
  await writeFile(join(folder, "meteo.json"), JSON.stringify({ place: BORDEAUX, data: EXPECTED }));
  const home = () => readHome(c, widgetsFolder, "fr");
  const shipped = await sourcesView(await home(), folder);
  const byId = Object.fromEntries(shipped.state.widgets.map((w) => [w.id, w as { data: unknown; example: unknown }]));
  expect(byId.flux!.data).toEqual({ articles });
  expect(byId["meteo-ressac"]!.data).toEqual(EXPECTED);
  expect(shipped.settings).toEqual({ flux: { feeds: [{ url: "https://a.test/f", title: "A" }] }, "meteo-ressac": { place: BORDEAUX } });

  await writeFile(join(c.widgets, "flux", "display.html"), "<p>restyled</p>");
  const edited = await sourcesView(await home(), folder);
  const flux = edited.state.widgets.find((w) => w.id === "flux") as { data: unknown; example: unknown };
  expect([flux.data, flux.example]).toEqual([null, null]);
  expect(edited.settings.flux).toEqual({ feeds: [{ url: "https://a.test/f", title: "A" }] });
});

it("builtinFor knows the shipped Météo and Flux, display included, in each language", async () => {
  for (const lang of ["fr", "en"]) {
    await rm(c.widgets, { recursive: true, force: true });
    for (const id of ["flux", "meteo-ressac"]) {
      await cp(join(DEFAULT_TEMPLATES, lang, "widgets", id), join(c.widgets, id), { recursive: true });
      expect(existsSync(join(c.widgets, id, "display.html")), `${lang}/${id}`).toBe(true);
    }
    const { widgets } = await readHome(c, widgetsFolder, lang);
    expect(await Promise.all(widgets.map((w) => builtinFor(w)))).toEqual(["flux", "meteo-ressac"]);
  }
});

it("setPlace during a slow read of the old city still reads the new one", async () => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "meteo.json"), JSON.stringify({ place: { ...BORDEAUX, name: "Avant", latitude: 1, longitude: 2 }, data: null }));
  const oldUrl = FORECAST_URL.replace("latitude=44.84&longitude=-0.58", "latitude=1&longitude=2");
  let release!: () => void;
  const slow = new Promise<void>((r) => (release = r));
  const { s, asked } = sources({ [oldUrl]: () => slow.then(() => FORECAST), [FORECAST_URL]: FORECAST }, (id) => id === "meteo-ressac");
  await vi.waitFor(() => expect(asked).toEqual([oldUrl]));
  const placed = s.setPlace(BORDEAUX);
  release();
  await placed;
  expect(asked).toEqual([oldUrl, FORECAST_URL]);
  expect((await file("meteo.json")).data).toEqual(EXPECTED);
  s.stop();
});

it("removing the last feed leaves no data and clears an old failure", async () => {
  const one = "https://one.test/feed";
  const { s } = sources({ [one]: rss("Un", [item("A", "https://one.test/a")]) });
  await s.started;
  await s.addFeed(one);
  await writeWidgetState(widgetsFolder, "flux", { status: "error", error: "x", lastUpdate: null, lastAttempt: null });
  await s.removeFeed(one);
  expect(await file("flux.json")).toMatchObject({ feeds: [], data: null });
  expect((await readWidgetState(widgetsFolder, "flux")).status).toBe("ok");
  s.stop();
});

it("the real fetch never reaches a local address", async () => {
  const { createServer } = await import("node:http");
  let hits = 0;
  const server = createServer((_q, r) => (hits++, r.end(rss("Local", [item("A", "https://a.test/a")]))));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  vi.spyOn(console, "error").mockImplementation(() => {});
  const s = startHomeSources({ folder, widgetsFolder, space: c, locale: () => "fr", say, clock: () => NOW, onChange: () => {}, shown: async () => false });
  try {
    expect(await s.addFeed(`http://127.0.0.1:${port}/`)).toEqual({ ok: false, error: "host-sources-feed-unreachable" });
    expect(hits).toBe(0);
  } finally {
    s.stop();
    await new Promise((r) => server.close(r));
  }
});

it("a failure that is not the network shows on the pill too", async () => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "meteo.json"), JSON.stringify({ place: BORDEAUX, data: null }));
  // The forecast is read, but its write fails: the data is too big.
  const huge = { ...FORECAST, hourly: { time: Array.from({ length: 40_000 }, () => "2026-12-01T00:00"), temperature_2m: Array(40_000).fill(1), weather_code: Array(40_000).fill(1) } };
  const { s } = sources({ [FORECAST_URL]: huge }, (id) => id === "meteo-ressac");
  await s.started;
  expect(await readWidgetState(widgetsFolder, "meteo-ressac")).toMatchObject({ status: "error", error: "host-sources-meteo-failed" });
  s.stop();
});

it("an article dated in the future is dated now, so it never holds the top", async () => {
  const one = "https://one.test/feed";
  const { s } = sources({ [one]: rss("Un", [item("Futur", "https://one.test/f", "2099-01-01T00:00:00Z"), item("Hier", "https://one.test/h", "2026-11-30T08:00:00Z")]) });
  await s.started;
  await s.addFeed(one);
  expect((await file("flux.json")).data.articles.map((a: { title: string; date: string }) => [a.title, a.date])).toEqual([["Futur", NOW.toISOString()], ["Hier", "2026-11-30T08:00:00.000Z"]]);
  s.stop();
});

it("a choice made here is told once written, a city before its forecast is read; a no-op tells nothing", async () => {
  let release!: () => void;
  const slow = new Promise<void>((r) => (release = r));
  const feed = "https://one.test/feed";
  const { s, chose, asked } = sources({ [FORECAST_URL]: () => slow.then(() => FORECAST), [feed]: rss("Un", [item("A", "https://one.test/a")]) });
  await s.started;
  const placed = s.setPlace(BORDEAUX);
  await vi.waitFor(() => expect(asked).toContain(FORECAST_URL));
  expect(chose.mock.calls).toEqual([["meteo-ressac", "changed"]]);
  release();
  await placed;
  chose.mockClear();
  await s.addFeed(feed);
  await s.addFeed(feed); // already there
  await s.removeFeed("https://none.test/feed"); // not there
  await s.removeFeed(feed);
  await s.forgetFeeds();
  expect(chose.mock.calls).toEqual([
    ["flux", "added"],
    ["flux", "changed"],
    ["flux", "removed"],
  ]);
  s.stop();
});

it("refetch reads a choice received for a widget that is not on this home (data ready when it is added)", async () => {
  const feed = "https://one.test/feed";
  const { s, asked } = sources({ [FORECAST_URL]: FORECAST, [feed]: rss("Un", [item("A", "https://one.test/a")]) }, () => false);
  await s.started;
  expect(asked).toEqual([]);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "meteo.json"), JSON.stringify({ place: BORDEAUX, data: null }));
  await writeFile(join(folder, "flux.json"), JSON.stringify({ feeds: [{ url: feed, title: "Un" }], data: null }));
  await s.refetch("meteo-ressac");
  await s.refetch("flux");
  expect((await file("meteo.json")).data).toEqual(EXPECTED);
  expect((await file("flux.json")).data.articles.map((a: { title: string }) => a.title)).toEqual(["A"]);
  // The timer and the launch still read nothing for a widget off the home.
  await s.refresh();
  expect(asked).toEqual([FORECAST_URL, feed]);
  s.stop();
});

it("addFeed with a feed already known (received from another device) reads its articles", async () => {
  const feed = "https://one.test/feed";
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "flux.json"), JSON.stringify({ feeds: [{ url: feed, title: "Un" }], data: null }));
  const { s } = sources({ [feed]: rss("Un", [item("A", "https://one.test/a")]) }, () => false);
  await s.started;
  expect(await s.addFeed(feed)).toEqual({ ok: true, feed: { url: feed, title: "Un" } });
  expect((await file("flux.json")).data.articles.map((a: { title: string }) => a.title)).toEqual(["A"]);
  s.stop();
});
