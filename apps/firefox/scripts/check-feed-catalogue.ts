// Before a release (scripts/package.sh runs it): every feed of « Ajouter un flux »'s catalogue must answer with items,
// read by the app's own parser. Lists the dead ones and exits 1. Network only, never in the unit tests.
// `node scripts/check-feed-catalogue.ts` (Node strips the types).
import { FEED_CATALOGUE, type CatalogueFeed } from "../shared/feed-catalogue.ts";
import { parseFeed } from "../../../packages/kernel/docker/engine/feed.mjs";

async function check(f: CatalogueFeed): Promise<string | null> {
  try {
    // The host's request (packages/kernel/src/workflows/access.ts): same headers, delay and 5 MB cap.
    const r = await fetch(f.url, { signal: AbortSignal.timeout(20_000), headers: { "user-agent": "node", accept: "*/*" } });
    if (!r.ok) return `HTTP ${r.status}`;
    const text = await r.text();
    if (text.length > 5 * 1024 * 1024) return "over 5 MB";
    if (!/<(rss|feed|rdf:RDF)\b/i.test(text.slice(0, 4096))) return "not a feed";
    const items = parseFeed(text).filter((i: { title: string; url: string }) => i.title && i.url);
    return items.length ? null : "no item";
  } catch (e) {
    return (e as Error).name === "TimeoutError" ? "timeout" : (e as Error).message;
  }
}

const dead: string[] = [];
const queue = [...FEED_CATALOGUE];
await Promise.all(
  Array.from({ length: 8 }, async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      // One retry: a site's passing hiccup does not block a release.
      const why = (await check(f)) && (await check(f));
      if (why) dead.push(`${f.name} (${f.category}) ${f.url}: ${why}`);
    }
  }),
);
if (dead.length) {
  console.error(`${dead.length} of ${FEED_CATALOGUE.length} catalogue feeds are dead (fix or remove them in shared/feed-catalogue.ts):\n${dead.sort().join("\n")}`);
  process.exit(1);
}
console.log(`All ${FEED_CATALOGUE.length} catalogue feeds answer with items.`);
