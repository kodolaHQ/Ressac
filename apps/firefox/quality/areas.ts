import path from "node:path";

// areas.json globs starting with packages/ are repo-relative, all others relative to apps/firefox/.
const APP_PREFIX = "apps/firefox/";

// Not product code: docs, lockfiles, the tests themselves. They select no area and are never "unmapped".
function isIgnored(file: string): boolean {
  if (file.startsWith("packages/")) return false;
  if (!file.startsWith(APP_PREFIX)) return true;
  // The app root's runner files (tsconfig, vitest configs) are tooling, like the folders above.
  return /^(test|e2e|quality)\/|^(tsconfig\.json|vitest\.[^/]*\.config\.ts)$/.test(file.slice(APP_PREFIX.length));
}

export function areasFor(changed: string[], map: Record<string, string[]>): { areas: string[]; unmapped: string[] } {
  const unmapped: string[] = [];
  const hit = new Set<string>();
  for (const file of changed) {
    if (isIgnored(file)) continue;
    const rel = file.startsWith(APP_PREFIX) ? file.slice(APP_PREFIX.length) : file;
    const found = Object.keys(map).filter((area) => (map[area] ?? []).some((g) => path.matchesGlob(rel, g)));
    if (found.length === 0) unmapped.push(file);
    for (const a of found) hit.add(a);
  }
  // An unmapped file may touch anything: run every area rather than miss one.
  const areas = unmapped.length > 0 ? Object.keys(map) : Object.keys(map).filter((a) => hit.has(a));
  return { areas, unmapped };
}

// Seconds since epoch. null = no build found.
export function buildIsFresh(buildTime: number | null, lastSourceCommit: number): boolean {
  return buildTime !== null && buildTime >= lastSourceCommit;
}
