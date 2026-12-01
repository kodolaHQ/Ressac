// Before a release (scripts/package.sh runs it): every feed of « Ajouter un flux »'s catalogue must answer with items,
// read by the app's own parser. Lists the dead ones and exits 1. Network only, never in the unit tests.
// `node scripts/check-feed-catalogue.ts` (Node strips the types).
import { FEED_CATALOGUE, type CatalogueFeed } from "../shared/feed-catalogue.ts";
import { parseFeed } from "../../../packages/kernel/docker/engine/feed.mjs";
// The host's own request: same headers, 20 s, 5 MB, 5 redirects, no decompression.
import { fetch as hostFetch } from "../../../packages/kernel/src/workflows/access.ts";

type Result = { why: string; transient: boolean } | null;

async function check(f: CatalogueFeed): Promise<Result> {
  let text: string;
  try {
    text = (await hostFetch(f.url, "text", null, false)) as string;
  } catch (e) {
    const why = (e as Error).message;
    // A timeout, a 5xx or a network error (a system error code) may pass; a 4xx or too many redirects will not.
    return { why, transient: /^Délai dépassé|^HTTP 5\d\d$/.test(why) || !!(e as NodeJS.ErrnoException).code };
  }
  if (!/<(rss|feed|rdf:RDF)\b/i.test(text.slice(0, 4096))) return { why: "not a feed", transient: false };
  try {
    const items = parseFeed(text).filter((i: { title: string; url: string }) => i.title && i.url);
    return items.length ? null : { why: "no item", transient: false };
  } catch (e) {
    return { why: `parse failure: ${(e as Error).message}`, transient: false };
  }
}

const dead: string[] = [];
const flaky: string[] = [];
const queue = [...FEED_CATALOGUE];
await Promise.all(
  Array.from({ length: 8 }, async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      let r = await check(f);
      // One later retry for a passing outage; one still down then only warns: a third-party site never blocks a release.
      if (r?.transient) r = await new Promise((ok) => setTimeout(ok, 10_000)).then(() => check(f));
      if (r) (r.transient ? flaky : dead).push(`${f.name} (${f.category}) ${f.url}: ${r.why}`);
    }
  }),
);
if (flaky.length) console.warn(`warning: ${flaky.length} catalogue feeds did not answer (timeout, 5xx, network), check them by hand:\n${flaky.sort().join("\n")}`);
if (dead.length) {
  console.error(
    `${dead.length} of ${FEED_CATALOGUE.length} catalogue feeds are dead (fix or remove them in shared/feed-catalogue.ts, or RESSAC_SKIP_FEED_CHECK=1 for a build that goes to nobody):\n${dead.sort().join("\n")}`,
  );
  process.exit(1);
}
console.log(`${FEED_CATALOGUE.length - flaky.length} of ${FEED_CATALOGUE.length} catalogue feeds answer with items.`);
