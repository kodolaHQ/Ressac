import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  changeWidgetState,
  DATA_MAX_SIZE,
  DEFAULT_TEMPLATES,
  fetchPublic,
  ordinaryFile,
  queued,
  readWidgetState,
  writeAtomic,
  writeWidgetState,
  type HomeState,
  type SpacePaths,
  type WidgetRead,
} from "../../../packages/kernel/src/index.ts";
import { parseFeed } from "../../../packages/kernel/docker/engine/feed.mjs";
import { builtinFor } from "./connections.ts";

// Météo and Flux: collected here, on the Mac, from open-meteo and the user's feeds. No model, no VM: they work with AI
// off. Their data lives in `<dataDir>/connections/{meteo,flux}.json`, never in a widget's data.json (like Agenda/Mails):
// the agent's widget tools never read it, and an agent widget in those folders never gets it.

export type SourceId = "meteo-ressac" | "flux";
export const SOURCE_IDS: readonly SourceId[] = ["meteo-ressac", "flux"];
export type Place = { name: string; region: string | null; country: string | null; latitude: number; longitude: number };
export type MeteoData = {
  city: string;
  current: { temperature: number; code: number };
  /** Every forecast hour, `at` an ISO local time with the place's offset (« 2026-12-01T14:00+01:00 »). */
  hours: Array<{ at: string; temperature: number; code: number }>;
  /** `date` « YYYY-MM-DD », 7 days from today. */
  days: Array<{ date: string; min: number; max: number; code: number }>;
};
export type Feed = { url: string; title: string };
export type Article = { title: string; link: string; source: string; date: string | null; feed: string };
export type FluxData = { articles: Article[] };
/** What the UI needs to draw the settings, per built-in id. */
export type SourceSettings = { "meteo-ressac"?: { place: Place | null }; flux?: { feeds: Feed[] } };

type MeteoFile = { place: Place | null; carried?: string; data: MeteoData | null; at?: string };
type FluxFile = { feeds: Feed[]; data: FluxData | null; at?: string };

const FILES: Record<SourceId, string> = { "meteo-ressac": "meteo.json", flux: "flux.json" };
const EVERY_MS = 30 * 60_000;
const MAX_FEEDS = 20;
const MAX_ARTICLES = 50;
const GEOCODING = "https://geocoding-api.open-meteo.com";
const FORECAST = "https://api.open-meteo.com";

const cap = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const textOrNull = (v: unknown) => (typeof v === "string" && v.length <= 100 ? v : null);
const inRange = (v: unknown, limit: number): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= limit;

/** A place from the UI or the geocoding, or null when anything is off. */
function asPlace(v: unknown): Place | null {
  const p = v as Partial<Place> | null;
  if (!p || typeof p !== "object" || !isText(p.name, 100) || !inRange(p.latitude, 90) || !inRange(p.longitude, 180)) return null;
  if ((p.region != null && typeof p.region !== "string") || (p.country != null && typeof p.country !== "string")) return null;
  return { name: p.name, region: textOrNull(p.region), country: textOrNull(p.country), latitude: p.latitude, longitude: p.longitude };
}

/** A source's file, or null if absent, damaged or too big. */
async function readSource(folder: string, id: SourceId): Promise<Partial<MeteoFile & FluxFile> | null> {
  try {
    const text = await readFile(join(folder, FILES[id]), "utf8");
    const j = Buffer.byteLength(text) > DATA_MAX_SIZE ? null : JSON.parse(text);
    return j && typeof j === "object" ? j : null;
  } catch {
    return null;
  }
}
const meteoFile = async (folder: string): Promise<MeteoFile> => {
  const j = await readSource(folder, "meteo-ressac");
  return { place: asPlace(j?.place), ...(typeof j?.carried === "string" ? { carried: j.carried } : {}), data: (j?.data as MeteoData) ?? null, ...(typeof j?.at === "string" ? { at: j.at } : {}) };
};
const fluxFile = async (folder: string): Promise<FluxFile> => {
  const j = await readSource(folder, "flux");
  const feeds = Array.isArray(j?.feeds) ? j.feeds.filter((f): f is Feed => !!f && typeof f.url === "string" && typeof f.title === "string") : [];
  const articles = Array.isArray(j?.data?.articles) ? j.data.articles : null;
  return { feeds, data: articles ? { articles } : null, ...(typeof j?.at === "string" ? { at: j.at } : {}) };
};

/** The choices that sync for a source: the place, or the feed list. */
export type SyncedSource = { place: Place | null } | { feeds: Feed[] };

/** This device's current choice for a source, read from its file. */
export async function sourceSettings(folder: string, id: SourceId): Promise<SyncedSource> {
  return id === "meteo-ressac" ? { place: (await meteoFile(folder)).place } : { feeds: (await fluxFile(folder)).feeds };
}

/** Another device's record checked before use, with the caps `addFeed` applies; null when anything is off. */
export function syncedSource(id: SourceId, data: unknown): SyncedSource | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as { place?: unknown; feeds?: unknown };
  if (id === "meteo-ressac") {
    if (d.place === null) return { place: null };
    const place = asPlace(d.place);
    return place ? { place } : null;
  }
  if (!Array.isArray(d.feeds) || d.feeds.length > MAX_FEEDS) return null;
  const feeds: Feed[] = [];
  for (const f of d.feeds as Partial<Feed>[]) {
    if (!f || typeof f !== "object" || typeof f.url !== "string" || feedAddress(f.url) !== f.url || !isText(f.title, 200)) return null;
    if (feeds.some((x) => x.url === f.url)) return null;
    feeds.push({ url: f.url, title: f.title });
  }
  return { feeds };
}

/** Writes another device's choice into the source's file: the old city's forecast goes, the articles stay until the refetch (none when no feed is left). */
export function writeSynced(folder: string, id: SourceId, s: SyncedSource): Promise<void> {
  const file = join(folder, FILES[id]);
  return queued(file, async () => {
    const next = "place" in s ? { ...(await meteoFile(folder)), place: s.place, data: null } : { ...(await fluxFile(folder)), feeds: s.feeds, ...(s.feeds.length ? {} : { data: null }) };
    await writeAtomic(file, JSON.stringify(next));
  });
}

/** The address of the feed a page declares (`<link rel="alternate" type="application/rss+xml|atom+xml">`), first one. */
export function findFeedLink(html: string, base: string): string | null {
  for (const [tag] of html.matchAll(/<link\b[^<>]*>/gi)) {
    const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag)?.slice(1).find((x) => x !== undefined) ?? null;
    const rel = attr("rel")?.toLowerCase().split(/\s+/) ?? [];
    // A media type may carry parameters: « application/rss+xml; charset=utf-8 ».
    const type = attr("type")?.split(";")[0]!.trim().toLowerCase();
    const href = attr("href");
    if (!rel.includes("alternate") || (type !== "application/rss+xml" && type !== "application/atom+xml") || !href) continue;
    try {
      return new URL(href.replace(/&amp;/g, "&"), base).href;
    } catch {
      continue;
    }
  }
  return null;
}

const looksLikeFeed = (text: string) => /<(rss|feed|rdf:RDF)\b/i.test(text.slice(0, 4096));

/** The feed's own title: the first `<title>` before its first item, decoded by the same reader as the items. */
function feedTitle(xml: string): string {
  const head = xml.split(/<(?:item|entry)\b/i)[0] ?? "";
  return parseFeed(`<item>${head}</item>`)[0]?.title ?? "";
}

/** An http(s) address resolved against `base`, or null. */
function httpLink(raw: string, base: string): string | null {
  try {
    const u = new URL(raw.trim(), base);
    return (u.protocol === "http:" || u.protocol === "https:") && u.href.length <= 2000 ? u.href : null;
  } catch {
    return null;
  }
}

/** A feed's items as articles: only http(s) links, dates ISO or null. */
function articlesOf(xml: string, feed: Feed, now: Date): Article[] {
  const out: Article[] = [];
  for (const item of parseFeed(xml)) {
    const link = httpLink(item.url, feed.url);
    const title = cap(item.title.trim(), 200);
    if (!link || !title) continue;
    // A date in the future (2099) would keep this feed's items first forever: none is later than now.
    const n = Math.min(Date.parse(item.date), now.getTime());
    out.push({ title, link, source: feed.title, date: Number.isFinite(n) ? new Date(n).toISOString() : null, feed: feed.url });
  }
  return out;
}

/** Newest first, undated last, each link once, at most 50. */
function merged(articles: Article[]): Article[] {
  const time = (a: Article) => (a.date ? Date.parse(a.date) : -Infinity);
  const seen = new Set<string>();
  return [...articles]
    .sort((a, b) => time(b) - time(a))
    .filter((a) => !seen.has(a.link) && !!seen.add(a.link))
    .slice(0, MAX_ARTICLES);
}

/** An address as pasted: a bare « site.fr/blog » is read over https. Null: not an http(s) address without credentials. */
function feedAddress(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const raw = v.trim();
  if (!raw || raw.length > 2000) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

export function startHomeSources(o: {
  /** `<dataDir>/connections`. */
  folder: string;
  /** `<dataDir>/widgets`: the widgets' states (errors show on the pill and the tile). */
  widgetsFolder: string;
  /** To read an agent `meteo`'s `config.ville` once. */
  space: SpacePaths;
  fetch?: (url: string, format: "text" | "json") => Promise<unknown>;
  localAddresses?: boolean;
  /** One base for both open-meteo APIs (tests). */
  openMeteo?: string;
  /** Geocoding language. */
  locale: () => string;
  say: (id: string, args?: Record<string, string>) => string;
  clock?: () => Date;
  onChange: () => void;
  /** A choice made here, once written (sync): changed, a feed added, or Flux removed from this home. */
  chose?: (id: SourceId, how: "changed" | "added" | "removed") => void;
  shown: (id: SourceId) => Promise<boolean>;
}) {
  const clock = o.clock ?? (() => new Date());
  const get = o.fetch ?? ((url: string, format: "text" | "json") => fetchPublic(url, format, null, !!o.localAddresses));
  const geocoding = o.openMeteo ?? GEOCODING;
  const forecast = o.openMeteo ?? FORECAST;

  /** Read, change and write one source's file in series; `f` returns null: nothing written. */
  const change = <F>(id: SourceId, read: () => Promise<F>, f: (file: F) => Promise<F | null> | F | null) =>
    queued(join(o.folder, FILES[id]), async () => {
      const next = await f(await read());
      if (!next) return;
      const text = JSON.stringify(next);
      if (Buffer.byteLength(text) > DATA_MAX_SIZE) throw new Error(`${id}: data too big`);
      await writeAtomic(join(o.folder, FILES[id]), text);
      o.onChange();
    });
  const changeMeteo = (f: (m: MeteoFile) => Promise<MeteoFile | null> | MeteoFile | null) => change("meteo-ressac", () => meteoFile(o.folder), f);
  const changeFlux = (f: (m: FluxFile) => Promise<FluxFile | null> | FluxFile | null) => change("flux", () => fluxFile(o.folder), f);

  const succeeded = (id: SourceId, warning?: string) => {
    const now = clock().toISOString();
    return writeWidgetState(o.widgetsFolder, id, { status: "ok", lastUpdate: now, lastAttempt: now, ...(warning ? { warning } : {}) });
  };
  const failed = async (id: SourceId, error: string) => {
    const { lastUpdate } = await readWidgetState(o.widgetsFolder, id);
    await writeWidgetState(o.widgetsFolder, id, { status: "error", error, lastUpdate, lastAttempt: clock().toISOString() });
  };

  async function geocode(name: string, count: number): Promise<Place[]> {
    const q = new URLSearchParams({ name, count: String(count), language: o.locale() === "fr" ? "fr" : "en", format: "json" });
    const r = (await get(`${geocoding}/v1/search?${q}`, "json")) as { results?: unknown } | null;
    const list = Array.isArray(r?.results) ? r.results : [];
    return list
      .map((x: { name?: unknown; admin1?: unknown; country?: unknown; latitude?: unknown; longitude?: unknown }) =>
        asPlace({ name: x?.name, region: x?.admin1 ?? null, country: x?.country ?? null, latitude: x?.latitude, longitude: x?.longitude }),
      )
      .filter((p): p is Place => p !== null)
      .slice(0, count);
  }

  /** The city of the agent's own `meteo` widget, if it set one. */
  async function agentCity(): Promise<string | null> {
    const content = await ordinaryFile(join(o.space.widgets, "meteo", "widget.json"));
    if (!content || content.byteLength > 65_536) return null;
    try {
      const ville = (JSON.parse(content.toString("utf8")) as { config?: { ville?: unknown } })?.config?.ville;
      return isText(ville, 100) ? ville.trim() || null : null;
    } catch {
      return null;
    }
  }

  async function meteo(): Promise<void> {
    let { place, carried } = await meteoFile(o.folder);
    if (!place) {
      // Once per city: a city open-meteo does not know is not asked again at every run.
      const city = await agentCity();
      if (!city || city === carried) return;
      let found: Place | undefined;
      try {
        [found] = await geocode(city, 1);
      } catch (e) {
        console.error("[ressac] city not found:", (e as Error).name);
        return failed("meteo-ressac", o.say("host-sources-meteo-failed"));
      }
      await changeMeteo((m) => (m.place ? null : { ...m, place: found ?? null, carried: city }));
      if (!found) return failed("meteo-ressac", o.say("host-sources-city-not-found", { city }));
      place = found;
    }
    const at = place;
    let data: MeteoData;
    try {
      const url =
        `${forecast}/v1/forecast?latitude=${at.latitude}&longitude=${at.longitude}` +
        "&current=temperature_2m,weather_code&hourly=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,weather_code&timezone=auto&forecast_days=7";
      data = forecastOf((await get(url, "json")) as Forecast, at.name);
    } catch (e) {
      console.error("[ressac] weather not read:", (e as Error).name);
      return failed("meteo-ressac", o.say("host-sources-meteo-failed"));
    }
    // A place changed meanwhile: this forecast is another city's.
    await changeMeteo((m) => (m.place && m.place.latitude === at.latitude && m.place.longitude === at.longitude ? { ...m, data, at: clock().toISOString() } : null));
    await succeeded("meteo-ressac");
  }

  /** Reads one feed: its articles, or why not. */
  async function readFeed(feed: Feed): Promise<Article[]> {
    return articlesOf(String(await get(feed.url, "text")), feed, clock());
  }

  /** The feeds the last run could not read: a removed one takes its share of the warning with it. */
  let unread = new Set<string>();

  async function flux(): Promise<void> {
    const { feeds } = await fluxFile(o.folder);
    if (!feeds.length) return;
    const reads = await Promise.all(
      feeds.map((f) =>
        readFeed(f).catch((e) => {
          console.error("[ressac] feed not read:", (e as Error).name);
          return null;
        }),
      ),
    );
    unread = new Set(feeds.filter((_, i) => reads[i] === null).map((f) => f.url));
    const misses = unread.size;
    if (misses === feeds.length) return failed("flux", o.say("host-sources-feeds-failed"));
    const fresh = new Map(feeds.map((f, i) => [f.url, reads[i]]));
    await changeFlux((m) => {
      // Every feed removed meanwhile (the widget « Retirer »): nothing comes back.
      if (!m.feeds.length) return null;
      // A feed removed meanwhile brings nothing back; a failed one keeps its last articles.
      const kept = (m.data?.articles ?? []).filter((a) => m.feeds.some((f) => f.url === a.feed) && !fresh.get(a.feed));
      const got = m.feeds.flatMap((f) => fresh.get(f.url) ?? []);
      return { ...m, data: { articles: merged([...got, ...kept]) }, at: clock().toISOString() };
    });
    await succeeded("flux", misses ? o.say("host-sources-feeds-some-failed", { n: String(misses) }) : undefined);
  }

  // Any other failure (a write, data too big) shows on the pill too.
  const logged = (id: SourceId) => (e: unknown) => {
    console.error(`[ressac] ${id} not collected:`, (e as Error).name);
    return failed(id, o.say(id === "meteo-ressac" ? "host-sources-meteo-failed" : "host-sources-feeds-failed")).catch(() => {});
  };
  const running = new Map<SourceId, Promise<void>>();
  /** One source's run, never doubled, never rejected; nothing is read while its widget is off the home, unless `always`. */
  const run = (id: SourceId, always = false) => {
    const r =
      running.get(id) ??
      (async () => {
        if (!always && !(await o.shown(id))) return;
        await (id === "meteo-ressac" ? meteo() : flux());
      })()
        .catch(logged(id))
        .finally(() => running.delete(id));
    running.set(id, r);
    return r;
  };

  /**
   * After a change of choice: a run already reading the old one writes nothing for the new one, so this one starts after it.
   * Read even with the widget off this home (a choice received from another device): its data is ready once it is added.
   */
  const refetch = async (id: SourceId): Promise<void> => {
    await running.get(id);
    await run(id, true);
  };

  const timers = SOURCE_IDS.map((id) => setInterval(() => void run(id), EVERY_MS));
  for (const t of timers) t.unref?.();
  const started = Promise.all(SOURCE_IDS.map((id) => run(id))).then(() => {});

  return {
    /** At launch, every 30 min, and on a change of settings or a « Mettre à jour ». */
    async refresh(id?: SourceId): Promise<void> {
      await Promise.all((id ? [id] : SOURCE_IDS).map((id) => run(id)));
    },
    /** « Votre ville ? »: up to 5 places; a query under 2 or over 100 characters asks nothing. */
    async searchCity(query: unknown): Promise<Place[]> {
      const q = typeof query === "string" ? query.trim() : "";
      if (q.length < 2 || q.length > 100) return [];
      return geocode(q, 5);
    },
    async setPlace(v: unknown): Promise<void> {
      const place = asPlace(v);
      if (!place) throw new Error("invalid place");
      // The last forecast is another city's: it goes with the old place.
      await changeMeteo((m) => ({ ...m, place, data: null }));
      // Told before the forecast is read: a record arriving during the read must not override this choice.
      o.chose?.("meteo-ressac", "changed");
      await refetch("meteo-ressac");
    },
    refetch,
    /** A feed's address or a site's (its declared feed is found). Its articles join at once. */
    async addFeed(v: unknown): Promise<{ ok: true; feed: Feed } | { ok: false; error: string }> {
      const address = feedAddress(v);
      if (!address) return { ok: false, error: o.say("host-sources-feed-none") };
      const { feeds } = await fluxFile(o.folder);
      const known = feeds.find((f) => f.url === address);
      // Known (received from another device, its widget off this home): read now, so the widget the host adds shows it.
      if (known) return await refetch("flux"), { ok: true, feed: known };
      if (feeds.length >= MAX_FEEDS) return { ok: false, error: o.say("host-sources-feed-limit") };
      let url = address;
      let text: string;
      try {
        text = String(await get(url, "text"));
        if (!looksLikeFeed(text)) {
          const declared = findFeedLink(text, url);
          if (!declared) return { ok: false, error: o.say("host-sources-feed-none") };
          url = declared;
          text = String(await get(url, "text"));
          if (!looksLikeFeed(text)) return { ok: false, error: o.say("host-sources-feed-none") };
        }
      } catch (e) {
        console.error("[ressac] feed not added:", (e as Error).name);
        return { ok: false, error: o.say("host-sources-feed-unreachable") };
      }
      const feed: Feed = { url, title: cap(feedTitle(text), 200) || new URL(url).hostname };
      const articles = articlesOf(text, feed, clock());
      let result: { ok: true; feed: Feed } | { ok: false; error: string } = { ok: true, feed };
      let written = false;
      await changeFlux((m) => {
        const same = m.feeds.find((f) => f.url === url);
        if (same) return (result = { ok: true, feed: same }), null;
        if (m.feeds.length >= MAX_FEEDS) return (result = { ok: false, error: o.say("host-sources-feed-limit") }), null;
        written = true;
        return { ...m, feeds: [...m.feeds, feed], data: { articles: merged([...articles, ...(m.data?.articles ?? [])]) } };
      });
      if (written) o.chose?.("flux", "added");
      return result;
    },
    /** « Retirer »: the feed and its articles go. */
    async removeFeed(url: unknown): Promise<void> {
      if (typeof url !== "string") return;
      let last = false;
      let removed = false;
      await changeFlux((m) => {
        if (!m.feeds.some((f) => f.url === url)) return null;
        removed = true;
        const feeds = m.feeds.filter((f) => f.url !== url);
        last = !feeds.length;
        // No feed left: no data, so Flux hides under the tile again; its old failure goes with it.
        return { ...m, feeds, data: last ? null : { articles: (m.data?.articles ?? []).filter((a) => a.feed !== url) } };
      });
      if (removed) o.chose?.("flux", "changed");
      if (last) {
        unread.clear();
        await succeeded("flux");
      } else if (unread.delete(url)) {
        // « 1 flux n'a pas pu être lu » about this feed: recounted now, not at the next run in 30 min.
        const n = unread.size;
        await changeWidgetState(o.widgetsFolder, "flux", ({ warning, ...rest }) =>
          rest.status !== "ok" || !warning ? null : n ? { ...rest, warning: o.say("host-sources-feeds-some-failed", { n: String(n) }) } : rest,
        );
      }
    },
    /** The Flux widget « Retirer »: its feeds and articles go too, so a new first feed starts alone. */
    async forgetFeeds(): Promise<void> {
      await changeFlux((m) => (m.feeds.length || m.data ? { feeds: [], data: null } : null));
      o.chose?.("flux", "removed");
      unread.clear();
      await succeeded("flux");
    },
    /** The first run, done (tests). */
    started,
    stop(): void {
      for (const t of timers) clearInterval(t);
    },
  };
}

type Forecast = {
  utc_offset_seconds?: unknown;
  current?: { temperature_2m?: unknown; weather_code?: unknown };
  hourly?: { time?: unknown; temperature_2m?: unknown; weather_code?: unknown };
  daily?: { time?: unknown; temperature_2m_max?: unknown; temperature_2m_min?: unknown; weather_code?: unknown };
};

/** open-meteo's answer as the widget's data; throws when its current weather is missing. */
function forecastOf(f: Forecast, city: string): MeteoData {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const temperature = num(f?.current?.temperature_2m);
  const code = num(f?.current?.weather_code);
  if (temperature === null || code === null) throw new Error("forecast without current weather");
  const offset = num(f.utc_offset_seconds) ?? 0;
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(Math.round(offset / 60));
  const zone = `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
  const hourly = f.hourly ?? {};
  const hours: MeteoData["hours"] = [];
  list(hourly.time).forEach((t, i) => {
    const temp = num(list(hourly.temperature_2m)[i]);
    const c = num(list(hourly.weather_code)[i]);
    if (typeof t === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t) && temp !== null && c !== null) hours.push({ at: `${t}${zone}`, temperature: Math.round(temp), code: c });
  });
  const daily = f.daily ?? {};
  const days: MeteoData["days"] = [];
  list(daily.time).forEach((d, i) => {
    const max = num(list(daily.temperature_2m_max)[i]);
    const min = num(list(daily.temperature_2m_min)[i]);
    const c = num(list(daily.weather_code)[i]);
    if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && max !== null && min !== null && c !== null) days.push({ date: d, min: Math.round(min), max: Math.round(max), code: c });
  });
  return { city, current: { temperature: Math.round(temperature), code }, hours, days };
}

/**
 * The home with each shipped Météo and Flux given its collected data (never its example), and their settings for the UI.
 * A widget in those folders that is not the shipped one gets no data at all; its settings stay listed.
 */
export async function sourcesView(state: HomeState, folder: string, models = DEFAULT_TEMPLATES): Promise<{ state: HomeState; settings: SourceSettings }> {
  const settings: SourceSettings = {};
  const widgets = await Promise.all(
    state.widgets.map(async (w): Promise<WidgetRead> => {
      if ("error" in w || !SOURCE_IDS.includes(w.id as SourceId) || w.declaration.builtin !== w.id) return w;
      const id = w.id as SourceId;
      let data: unknown;
      if (id === "meteo-ressac") {
        const m = await meteoFile(folder);
        settings[id] = { place: m.place };
        data = m.data;
      } else {
        const m = await fluxFile(folder);
        settings[id] = { feeds: m.feeds };
        data = m.data;
      }
      return { ...w, data: (await builtinFor(w, models)) === id ? (data ?? null) : null, example: null };
    }),
  );
  return { state: { widgets }, settings };
}
