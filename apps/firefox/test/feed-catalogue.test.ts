import { describe, expect, it } from "vitest";
import { FEED_CATALOGUE, FEED_CATEGORIES, inLanguageFirst, isAddress, searchCatalogue, type CatalogueFeed, type FeedCategory } from "../shared/feed-catalogue";

const LABEL: Record<FeedCategory, string> = Object.fromEntries(FEED_CATEGORIES.map((c) => [c, c])) as Record<FeedCategory, string>;
LABEL.economy = "Économie";
LABEL.news = "Actualités";
const label = (c: FeedCategory) => LABEL[c];
const feed = (name: string, lang: "fr" | "en", category: FeedCategory = "news"): CatalogueFeed => ({ category, name, url: `https://${name.replace(/\W/g, "")}.test/rss`, lang });

describe("the feed catalogue", () => {
  it("holds unique http(s) addresses, written as the host stores them, in every category", () => {
    const urls = FEED_CATALOGUE.map((f) => f.url);
    expect(new Set(urls).size).toBe(urls.length);
    for (const u of urls) expect(new URL(u).href).toBe(u);
    // https only: a plain-http feed's titles and links can be rewritten on a shared network.
    for (const u of urls) expect(u.startsWith("https://")).toBe(true);
    for (const c of FEED_CATEGORIES) expect(FEED_CATALOGUE.some((f) => f.category === c)).toBe(true);
  });

  it("finds sources by name or category, accents and case aside, the UI's language first", () => {
    const feeds = [feed("The Economist", "en", "economy"), feed("Les Échos", "fr", "economy"), feed("Le Monde", "fr"), feed("Monde diplomatique", "fr", "ideas"), feed("BBC News", "en")];
    expect(searchCatalogue(feeds, "echos", "fr", label).map((f) => f.name)).toEqual(["Les Échos"]);
    expect(searchCatalogue(feeds, "ÉCONOMIE", "fr", label).map((f) => f.name)).toEqual(["Les Échos", "The Economist"]);
    expect(searchCatalogue(feeds, "economie", "en", label).map((f) => f.name)).toEqual(["The Economist", "Les Échos"]);
    // A name that starts with the query before one that only holds it.
    expect(searchCatalogue(feeds, "monde", "fr", label).map((f) => f.name)).toEqual(["Monde diplomatique", "Le Monde"]);
    // Every word must match, in the name or the category.
    expect(searchCatalogue(feeds, "le actualites", "fr", label).map((f) => f.name)).toEqual(["Le Monde"]);
    expect(searchCatalogue(feeds, "m", "fr", label)).toEqual([]);
    expect(searchCatalogue(feeds, "monde", "fr", label, 1)).toHaveLength(1);
  });

  it("leaves an address to the field: no search", () => {
    for (const a of ["lemonde.fr", "https://www.lemonde.fr/rss/une.xml", "site.fr/blog", "localhost:8080"]) {
      expect(isAddress(a)).toBe(true);
      expect(searchCatalogue([feed("lemonde", "fr")], a, "fr", label)).toEqual([]);
    }
    for (const q of ["Le Monde", "tech", "jeux vidéo"]) expect(isAddress(q)).toBe(false);
  });

  it("orders a category with the UI's language first, then by name", () => {
    const feeds = [feed("Wired", "en"), feed("Numerama", "fr"), feed("Ars Technica", "en"), feed("01net", "fr")];
    expect(inLanguageFirst(feeds, "fr").map((f) => f.name)).toEqual(["01net", "Numerama", "Ars Technica", "Wired"]);
    expect(inLanguageFirst(feeds, "en").map((f) => f.name)).toEqual(["Ars Technica", "Wired", "01net", "Numerama"]);
  });
});
