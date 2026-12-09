import fs from "node:fs";
import path from "node:path";
import { suggestGlob } from "./areas.ts";
import type { Result, Status } from "./results.ts";

const LABEL: Record<Status, string> = { ok: "OK", flaky: "OK (instable)", broken: "Cassé", unverified: "Pas vérifié", "to-accept": "Changement à valider" };

function line(r: Result): string {
  // A change to accept shows before (reference), after (capture) and the diff when there is one.
  const part = (s: string) => (r.status === "to-accept" ? (s.endsWith("-ref.png") ? "Avant : " : s.endsWith("-diff.png") ? "Écart : " : "Après : ") : "") + `![](${s})`;
  const order = r.status === "to-accept" ? [...r.shots].sort((a, b) => Number(!a.endsWith("-ref.png")) - Number(!b.endsWith("-ref.png"))) : r.shots;
  const imgs = order.map(part).join(" ");
  return `- ${r.id}${r.reason ? ` : ${r.reason}` : ""}${imgs ? `\n  ${imgs}` : ""}`;
}

/** This many changed captures (to-accept only: a broken one stays on its own line) in one run is one cause (a font, a theme, an engine), not as many findings. */
export const GLOBAL_CHANGE_FROM = 8;

function globalBlock(changed: Result[]): string[] {
  const big = [...changed].sort((a, b) => b.changed! - a.changed!).slice(0, 3);
  return [`### Changement global (${changed.length} captures)`, "", changed.map((r) => r.id).join(", "), "", "Les trois plus grands écarts :", ...big.map(line), ""];
}

export function recap(results: Result[], o: { branch: string; areas: string[]; unmapped: string[]; platform: string; noScript?: Record<string, string[]>; e2e?: Record<string, string[]>; launchError?: string; map?: Record<string, string[]>; packaged?: { version: string; app: string } }): string {
  const by = (s: Status) => results.filter((r) => r.status === s);
  const out = [`# Passe qualité : ${o.branch}`, "", `Zones : ${o.areas.join(", ") || "aucune"} ; plateforme : ${o.platform}`, "", o.packaged ? `Build packagé ${o.packaged.version} (${o.packaged.app})` : "Build de dev", ""];
  if (o.launchError) out.push(`**Le lancement a échoué : ${o.launchError} — rien n'a été vérifié pour ces zones**`, "");
  else if (!o.areas.length || !results.length) out.push("**Aucune zone lancée : rien n'a été vérifié**", "");
  const changedScreens = results.filter((r) => r.status === "to-accept" && r.changed !== undefined);
  const grouped = changedScreens.length >= GLOBAL_CHANGE_FROM ? new Set(changedScreens) : new Set<Result>();
  const rest = (s: Status) => by(s).filter((r) => !grouped.has(r));
  const todo = [...rest("broken"), ...rest("to-accept")];
  out.push("## À tester par toi", "");
  if (o.unmapped.length) out.push(`Fichiers hors carte (toutes les zones lancées) : ${o.unmapped.join(", ")}`, ...(o.map ? o.unmapped.map((f) => { const s = suggestGlob(f, o.map!); return `- ${f} → suggestion : "${s.glob.replace(/^apps\/firefox\//, "")}": [${s.area ? `"${s.area}"` : ""}]`; }) : []), "");
  if (grouped.size) out.push(...globalBlock(changedScreens));
  out.push(...(todo.length || grouped.size ? todo.map(line) : [results.length ? "- rien à valider à la main" : "- rien n'a tourné"]), "");
  for (const s of ["broken", "to-accept", "unverified", "flaky", "ok"] as const) {
    if (rest(s).length) out.push(`## ${LABEL[s]}`, "", ...rest(s).map(line), "");
  }
  const cards = Object.entries(o.noScript ?? {}).filter(([, ids]) => ids.length);
  if (cards.length) out.push("## Pas vérifié (pas encore de script)", "", ...cards.map(([a, ids]) => `- ${a} : ${ids.join(", ")}`), "");
  const covered = Object.entries(o.e2e ?? {}).filter(([, ids]) => ids.length);
  if (covered.length) out.push("## Couvert par e2e (non lancé par cette passe : voir le résumé de l'agent)", "", ...covered.map(([a, ids]) => `- ${a} : ${ids.join(", ")}`), "");
  return out.join("\n");
}

// Per area of the run, `pick` on each card of journeys/<area>/*.md (its front matter, its id); null leaves it out.
function cardsWith(areas: string[], journeysDir: string, pick: (fm: string, id: string) => string | null): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const area of areas) {
    const dir = path.join(journeysDir, area);
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort() : [];
    const ids = files.flatMap((f) => pick(fs.readFileSync(path.join(dir, f), "utf8").split(/^---$/m)[1] ?? "", f.slice(0, -3)) ?? []);
    if (ids.length) out[area] = ids;
  }
  return out;
}

// The cards with neither a `script:` nor an `e2e:` field (continuity screens are not cards).
export const unscriptedCards = (areas: string[], journeysDir: string) => cardsWith(areas, journeysDir, (fm, id) => (/^(script|e2e):/m.test(fm) ? null : id));

// The cards an e2e file covers (`e2e:` field), as « id (file) ».
export const e2eCards = (areas: string[], journeysDir: string) => cardsWith(areas, journeysDir, (fm, id) => {
  const file = /^e2e:\s*(.+)$/m.exec(fm)?.[1]?.trim();
  return file ? `${id} (${file})` : null;
});
