// « Ajouter un flux »'s known sources, shipped with the app: found by name or category without the network.
// Checked before each release by scripts/check-feed-catalogue.ts (every feed must answer with items, to the host's
// own request: TechCrunch refuses it, 403, so it is not here; France Inter has no music-only feed).

export const FEED_CATEGORIES = ["news", "world", "economy", "tech", "science", "health", "environment", "culture", "ideas", "screen", "music", "games", "sport", "food", "travel", "motoring"] as const;
export type FeedCategory = (typeof FEED_CATEGORIES)[number];
export type CatalogueFeed = { category: FeedCategory; name: string; url: string; lang: "fr" | "en" };

/** Category, name, feed address (as `new URL().href` writes it: the host stores it so), language. */
const ROWS: Array<[FeedCategory, string, string, "fr" | "en"]> = [
  ["news", "20 Minutes", "https://www.20minutes.fr/feeds/rss-une.xml", "fr"],
  ["news", "franceinfo", "https://www.francetvinfo.fr/titres.rss", "fr"],
  ["news", "Le Figaro", "https://www.lefigaro.fr/rss/figaro_actualites.xml", "fr"],
  ["news", "Le Monde", "https://www.lemonde.fr/rss/une.xml", "fr"],
  ["news", "Le Parisien", "https://feeds.leparisien.fr/leparisien/rss", "fr"],
  ["news", "Libération", "https://www.liberation.fr/arc/outboundfeeds/rss-all/?outputType=xml", "fr"],
  ["news", "Ouest-France", "https://www.ouest-france.fr/rss/une", "fr"],
  ["motoring", "Electrek", "https://electrek.co/feed/", "en"],
  ["motoring", "Automobile Propre", "https://www.automobile-propre.com/feed/", "fr"],
  ["motoring", "Caradisiac", "https://www.caradisiac.com/rss.xml", "fr"],
  ["screen", "AlloCiné", "https://www.allocine.fr/rss/news.xml", "fr"],
  ["screen", "Écran Large", "https://www.ecranlarge.com/rss", "fr"],
  ["screen", "Numerama Pop", "https://www.numerama.com/pop-culture/feed/", "fr"],
  ["screen", "Première", "https://www.premiere.fr/rss.xml", "fr"],
  ["screen", "Variety", "https://variety.com/feed/", "en"],
  ["food", "Le Monde Gastronomie", "https://www.lemonde.fr/gastronomie/rss_full.xml", "fr"],
  ["food", "Smitten Kitchen", "https://smittenkitchen.com/feed/", "en"],
  ["food", "Bon Appétit", "https://www.bonappetit.com/feed/rss", "en"],
  ["food", "Chocolate & Zucchini", "https://cnz.to/feed/", "fr"],
  ["food", "Le Figaro Cuisine", "https://www.lefigaro.fr/rss/figaro_gastronomie.xml", "fr"],
  ["culture", "Konbini", "https://www.konbini.com/fr/feed/", "fr"],
  ["culture", "Le Monde Culture", "https://www.lemonde.fr/culture/rss_full.xml", "fr"],
  ["culture", "Les Inrocks", "https://www.lesinrocks.com/feed/", "fr"],
  ["culture", "Télérama", "https://www.telerama.fr/rss/une.xml", "fr"],
  ["economy", "Alternatives Économiques", "https://www.alternatives-economiques.fr/rss.xml", "fr"],
  ["economy", "BFM Business", "https://www.bfmtv.com/rss/economie/", "fr"],
  ["economy", "Capital", "https://feed.prismamediadigital.com/v1/cap/rss", "fr"],
  ["economy", "La Tribune", "https://www.latribune.fr/feed.xml", "fr"],
  ["economy", "Le Monde Économie", "https://www.lemonde.fr/economie/rss_full.xml", "fr"],
  ["environment", "Bon Pote", "https://bonpote.com/feed/", "fr"],
  ["environment", "Le Monde Planète", "https://www.lemonde.fr/planete/rss_full.xml", "fr"],
  ["environment", "Reporterre", "https://reporterre.net/spip.php?page=backend", "fr"],
  ["environment", "Vert", "https://vert.eco/feed", "fr"],
  ["ideas", "AOC", "https://aoc.media/feed/", "fr"],
  ["ideas", "Le Grand Continent", "https://legrandcontinent.eu/fr/feed/", "fr"],
  ["ideas", "Le Monde Idées", "https://www.lemonde.fr/idees/rss_full.xml", "fr"],
  ["world", "BBC News", "https://feeds.bbci.co.uk/news/world/rss.xml", "en"],
  ["world", "Courrier international", "https://www.courrierinternational.com/feed/all/rss.xml", "fr"],
  ["world", "France 24", "https://www.france24.com/fr/rss", "fr"],
  ["world", "RFI", "https://www.rfi.fr/fr/rss", "fr"],
  ["world", "The New York Times", "https://rss.nytimes.com/services/xml/rss/nyt/World.xml", "en"],
  ["world", "Al Jazeera", "https://www.aljazeera.com/xml/rss/all.xml", "en"],
  ["games", "Gameblog", "https://www.gameblog.fr/rssmap/rss_all.xml", "fr"],
  ["games", "Gamekult", "https://www.gamekult.com/feed.xml", "fr"],
  ["games", "IGN", "https://feeds.feedburner.com/ign/all", "en"],
  ["games", "Jeuxvideo.com", "https://www.jeuxvideo.com/rss/rss.xml", "fr"],
  ["games", "Polygon", "https://www.polygon.com/rss/index.xml", "en"],
  ["music", "Pitchfork", "https://pitchfork.com/feed/feed-news/rss", "en"],
  ["music", "Rolling Stone", "https://www.rollingstone.com/music/feed/", "en"],
  ["music", "Tsugi", "https://www.tsugi.fr/feed/", "fr"],
  ["health", "franceinfo Santé", "https://www.francetvinfo.fr/sante.rss", "fr"],
  ["health", "Le Monde Santé", "https://www.lemonde.fr/sante/rss_full.xml", "fr"],
  ["health", "Santé Magazine", "https://www.santemagazine.fr/feeds/rss", "fr"],
  ["science", "CNRS Le journal", "https://lejournal.cnrs.fr/rss", "fr"],
  ["science", "Futura", "https://www.futura-sciences.com/rss/actualites.xml", "fr"],
  ["science", "Le Monde Sciences", "https://www.lemonde.fr/sciences/rss_full.xml", "fr"],
  ["science", "NASA", "https://www.nasa.gov/feed/", "en"],
  ["science", "Pour la Science", "https://www.pourlascience.fr/rss.xml", "fr"],
  ["science", "Quanta Magazine", "https://www.quantamagazine.org/feed/", "en"],
  ["science", "Sciences et Avenir", "https://www.sciencesetavenir.fr/rss.xml", "fr"],
  ["science", "The Conversation", "https://theconversation.com/fr/articles.atom", "fr"],
  ["sport", "franceinfo Sport", "https://www.francetvinfo.fr/sports.rss", "fr"],
  ["sport", "L'Équipe", "https://dwh.lequipe.fr/api/edito/rss?path=/", "fr"],
  ["sport", "Le Monde Sport", "https://www.lemonde.fr/sport/rss_full.xml", "fr"],
  ["sport", "Foot Mercato", "https://www.footmercato.net/flux-rss", "fr"],
  ["sport", "RMC Sport Foot", "https://rmcsport.bfmtv.com/rss/football/", "fr"],
  ["sport", "Rugbyrama", "https://www.rugbyrama.fr/rss.xml", "fr"],
  ["sport", "So Foot", "https://www.sofoot.com/rss", "fr"],
  ["tech", "01net", "https://www.01net.com/actualites/feed/", "fr"],
  ["tech", "Ars Technica", "https://feeds.arstechnica.com/arstechnica/index", "en"],
  ["tech", "Clubic", "https://www.clubic.com/feed/news.rss", "fr"],
  ["tech", "Frandroid", "https://www.frandroid.com/feed", "fr"],
  ["tech", "Hacker News", "https://hnrss.org/frontpage", "en"],
  ["tech", "Journal du Geek", "https://www.journaldugeek.com/feed/", "fr"],
  ["tech", "Korben", "https://korben.info/feed", "fr"],
  ["tech", "Next", "https://next.ink/feed/", "fr"],
  ["tech", "Numerama", "https://www.numerama.com/feed/", "fr"],
  ["tech", "The Verge", "https://www.theverge.com/rss/index.xml", "en"],
  ["travel", "Condé Nast Traveller", "https://www.cntraveller.com/feed/rss", "en"],
  ["travel", "Le Monde Voyage", "https://www.lemonde.fr/m-voyage/rss_full.xml", "fr"],
  ["motoring", "Autocar", "https://www.autocar.co.uk/rss", "en"],
  ["motoring", "Jalopnik", "https://jalopnik.com/rss", "en"],
  ["motoring", "The Drive", "https://www.thedrive.com/feed", "en"],
  ["culture", "Aeon", "https://aeon.co/feed.rss", "en"],
  ["culture", "Colossal", "https://www.thisiscolossal.com/feed/", "en"],
  ["culture", "Open Culture", "https://www.openculture.com/feed", "en"],
  ["culture", "The Atlantic", "https://www.theatlantic.com/feed/all/", "en"],
  ["culture", "The New Yorker", "https://www.newyorker.com/feed/everything", "en"],
  ["economy", "Bloomberg", "https://feeds.bloomberg.com/markets/news.rss", "en"],
  ["economy", "Business Insider", "https://feeds.businessinsider.com/custom/all", "en"],
  ["economy", "CNBC", "https://www.cnbc.com/id/100003114/device/rss/rss.html", "en"],
  ["economy", "Financial Times", "https://www.ft.com/rss/home", "en"],
  ["economy", "MarketWatch", "https://feeds.content.dowjones.io/public/rss/mw_topstories", "en"],
  ["economy", "The Economist Finance", "https://www.economist.com/finance-and-economics/rss.xml", "en"],
  ["environment", "BBC Science & Environment", "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml", "en"],
  ["environment", "Carbon Brief", "https://www.carbonbrief.org/feed/", "en"],
  ["environment", "Grist", "https://grist.org/feed/", "en"],
  ["environment", "Inside Climate News", "https://insideclimatenews.org/feed/", "en"],
  ["screen", "Deadline", "https://deadline.com/feed/", "en"],
  ["screen", "IndieWire", "https://www.indiewire.com/feed/", "en"],
  ["screen", "The Hollywood Reporter", "https://www.hollywoodreporter.com/feed/", "en"],
  ["food", "Budget Bytes", "https://www.budgetbytes.com/feed/", "en"],
  ["food", "Eater", "https://www.eater.com/rss/index.xml", "en"],
  ["food", "The Kitchn", "https://www.thekitchn.com/main.rss", "en"],
  ["health", "BBC Health", "https://feeds.bbci.co.uk/news/health/rss.xml", "en"],
  ["health", "NYT Well", "https://rss.nytimes.com/services/xml/rss/nyt/Well.xml", "en"],
  ["health", "STAT", "https://www.statnews.com/feed/", "en"],
  ["ideas", "Big Think", "https://bigthink.com/feed/", "en"],
  ["ideas", "Noema", "https://www.noemamag.com/feed/", "en"],
  ["ideas", "Project Syndicate", "https://www.project-syndicate.org/rss", "en"],
  ["ideas", "Vox", "https://www.vox.com/rss/index.xml", "en"],
  ["world", "Deutsche Welle", "https://rss.dw.com/rdf/rss-en-all", "en"],
  ["world", "Foreign Policy", "https://foreignpolicy.com/feed/", "en"],
  ["world", "Politico Europe", "https://www.politico.eu/feed/", "en"],
  ["world", "The Economist", "https://www.economist.com/international/rss.xml", "en"],
  ["music", "Billboard", "https://www.billboard.com/feed/", "en"],
  ["music", "Consequence", "https://consequence.net/feed/", "en"],
  ["music", "NME", "https://www.nme.com/feed", "en"],
  ["music", "Stereogum", "https://www.stereogum.com/feed/", "en"],
  ["news", "ABC News", "https://abcnews.go.com/abcnews/topstories", "en"],
  ["news", "CNN", "http://rss.cnn.com/rss/edition.rss", "en"],
  ["news", "NPR", "https://feeds.npr.org/1001/rss.xml", "en"],
  ["news", "Sky News", "https://feeds.skynews.com/feeds/rss/world.xml", "en"],
  ["news", "The Washington Post", "https://feeds.washingtonpost.com/rss/world", "en"],
  ["science", "Ars Technica Science", "https://feeds.arstechnica.com/arstechnica/science", "en"],
  ["science", "Nature", "https://www.nature.com/nature.rss", "en"],
  ["science", "Science News", "https://www.sciencenews.org/feed", "en"],
  ["science", "Scientific American", "http://rss.sciam.com/ScientificAmerican-Global", "en"],
  ["science", "Space.com", "https://www.space.com/feeds/all", "en"],
  ["sport", "BBC Sport", "https://feeds.bbci.co.uk/sport/rss.xml", "en"],
  ["sport", "ESPN", "https://www.espn.com/espn/rss/news", "en"],
  ["sport", "Formula 1", "https://www.formula1.com/en/latest/all.xml", "en"],
  ["sport", "Sky Sports", "https://www.skysports.com/rss/12040", "en"],
  ["sport", "The Athletic", "https://www.nytimes.com/athletic/rss/news/", "en"],
  ["tech", "9to5Mac", "https://9to5mac.com/feed/", "en"],
  ["tech", "Daring Fireball", "https://daringfireball.net/feeds/main", "en"],
  ["tech", "Engadget", "https://www.engadget.com/rss.xml", "en"],
  ["tech", "MIT Technology Review", "https://www.technologyreview.com/feed/", "en"],
  ["tech", "Stratechery", "https://stratechery.com/feed/", "en"],
  ["tech", "Wired", "https://www.wired.com/feed/rss", "en"],
  ["travel", "Atlas Obscura", "https://www.atlasobscura.com/feeds/latest", "en"],
  ["travel", "Nomadic Matt", "https://www.nomadicmatt.com/feed/", "en"],
  ["travel", "The Points Guy", "https://thepointsguy.com/feed/", "en"],
  ["games", "Eurogamer", "https://www.eurogamer.net/feed", "en"],
  ["games", "GameSpot", "https://www.gamespot.com/feeds/mashup/", "en"],
  ["games", "Kotaku", "https://kotaku.com/rss", "en"],
  ["games", "PC Gamer", "https://www.pcgamer.com/rss/", "en"],
  ["games", "Rock Paper Shotgun", "https://www.rockpapershotgun.com/feed", "en"],
];

export const FEED_CATALOGUE: CatalogueFeed[] = ROWS.map(([category, name, url, lang]) => ({ category, name, url, lang }));

/** Lower case, no accents: « Économie » finds « economie ». */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Typed text that reads as an address (« lemonde.fr », a pasted URL): the field adds it as before, no search. */
export const isAddress = (text: string): boolean => /^\S+$/.test(text.trim()) && /[./:]/.test(text);

/** Sources in the UI's language first, then by name. */
export function inLanguageFirst(feeds: CatalogueFeed[], lang: string): CatalogueFeed[] {
  return [...feeds].sort((a, b) => Number(b.lang === lang) - Number(a.lang === lang) || a.name.localeCompare(b.name, lang));
}

/**
 * The sources whose name or category label holds every word of `query` (accent and case aside): the UI's language
 * first, then names that start with the query, then the rest by name. None for an address or a single letter.
 */
export function searchCatalogue(feeds: CatalogueFeed[], query: string, lang: string, label: (c: FeedCategory) => string, limit = 8): CatalogueFeed[] {
  const q = fold(query.trim());
  if (q.length < 2 || isAddress(query)) return [];
  const words = q.split(/\s+/);
  const rank = (f: CatalogueFeed) => (fold(f.name).startsWith(q) ? 0 : fold(f.name).includes(q) ? 1 : 2);
  return feeds
    .filter((f) => words.every((w) => fold(`${f.name} ${label(f.category)}`).includes(w)))
    .sort((a, b) => Number(b.lang === lang) - Number(a.lang === lang) || rank(a) - rank(b) || a.name.localeCompare(b.name, lang))
    .slice(0, limit);
}
