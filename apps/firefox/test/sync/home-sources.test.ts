import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { sourceSettings, syncedSource, writeSynced } from "../../host/home-sources";

const PARIS = { name: "Paris", region: "Île-de-France", country: "France", latitude: 48.85, longitude: 2.35 };
const feed = (i: number) => ({ url: `https://site${i}.fr/feed.xml`, title: `Site ${i}` });

it("a synced place: valid or null kept, anything off refused", () => {
  expect(syncedSource("meteo-ressac", { place: PARIS })).toEqual({ place: PARIS });
  expect(syncedSource("meteo-ressac", { place: null })).toEqual({ place: null });
  expect(syncedSource("meteo-ressac", { place: { ...PARIS, latitude: 91 } })).toBeNull();
  expect(syncedSource("meteo-ressac", { place: { ...PARIS, name: "" } })).toBeNull();
  expect(syncedSource("meteo-ressac", {})).toBeNull();
  expect(syncedSource("meteo-ressac", null)).toBeNull();
  expect(syncedSource("meteo-ressac", { feeds: [] })).toBeNull();
});

it("synced feeds: http(s) urls with titles, at most 20, each once; else the whole record is refused", () => {
  expect(syncedSource("flux", { feeds: [feed(1), feed(2)] })).toEqual({ feeds: [feed(1), feed(2)] });
  expect(syncedSource("flux", { feeds: [] })).toEqual({ feeds: [] });
  expect(syncedSource("flux", { feeds: [feed(1), { url: "file:///etc/passwd", title: "x" }] })).toBeNull();
  expect(syncedSource("flux", { feeds: [{ url: "https://u:p@site.fr/feed", title: "x" }] })).toBeNull();
  expect(syncedSource("flux", { feeds: [{ url: "https://site.fr/feed", title: "" }] })).toBeNull();
  expect(syncedSource("flux", { feeds: [{ url: "https://site.fr/feed", title: "x".repeat(201) }] })).toBeNull();
  expect(syncedSource("flux", { feeds: [{ url: "https://site.fr/feed", title: 3 }] })).toBeNull();
  expect(syncedSource("flux", { feeds: [feed(1), feed(1)] })).toBeNull();
  expect(syncedSource("flux", { feeds: Array.from({ length: 21 }, (_, i) => feed(i)) })).toBeNull();
  expect(syncedSource("flux", { feeds: "x" })).toBeNull();
  expect(syncedSource("flux", { place: PARIS })).toBeNull();
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "home-sources-sync-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

it("writeSynced replaces the place (its old forecast goes) or the feeds (articles kept until the refetch, none when no feed is left)", async () => {
  expect(await sourceSettings(dir, "meteo-ressac")).toEqual({ place: null });
  expect(await sourceSettings(dir, "flux")).toEqual({ feeds: [] });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "meteo.json"), JSON.stringify({ place: null, data: { city: "Lyon" }, at: "t" }));
  await writeFile(join(dir, "flux.json"), JSON.stringify({ feeds: [feed(1)], data: { articles: [{ title: "a" }] } }));
  await writeSynced(dir, "meteo-ressac", { place: PARIS });
  await writeSynced(dir, "flux", { feeds: [feed(1), feed(2)] });
  // The old city's forecast goes, as setPlace drops it.
  expect(JSON.parse(await readFile(join(dir, "meteo.json"), "utf8"))).toEqual({ place: PARIS, data: null, at: "t" });
  expect(JSON.parse(await readFile(join(dir, "flux.json"), "utf8"))).toEqual({ feeds: [feed(1), feed(2)], data: { articles: [{ title: "a" }] } });
  expect(await sourceSettings(dir, "meteo-ressac")).toEqual({ place: PARIS });
  await writeSynced(dir, "flux", { feeds: [] });
  expect(JSON.parse(await readFile(join(dir, "flux.json"), "utf8"))).toEqual({ feeds: [], data: null });
});
