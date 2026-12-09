import fs from "node:fs";
import path from "node:path";
import type { Result, Status } from "./results.ts";

const LABEL: Record<Status, string> = { ok: "OK", flaky: "OK (instable)", broken: "Cassé", unverified: "Pas vérifié", "to-accept": "Changement à valider" };

function line(r: Result): string {
  // A change to accept shows before (reference), after (capture) and the diff when there is one.
  const part = (s: string) => (r.status === "to-accept" ? (s.endsWith("-ref.png") ? "Avant : " : s.endsWith("-diff.png") ? "Écart : " : "Après : ") : "") + `![](${s})`;
  const order = r.status === "to-accept" ? [...r.shots].sort((a, b) => Number(!a.endsWith("-ref.png")) - Number(!b.endsWith("-ref.png"))) : r.shots;
  const imgs = order.map(part).join(" ");
  return `- ${r.id}${r.reason ? ` : ${r.reason}` : ""}${imgs ? `\n  ${imgs}` : ""}`;
}

export function recap(results: Result[], o: { branch: string; areas: string[]; unmapped: string[]; platform: string; noScript?: Record<string, string[]>; launchError?: string }): string {
  const by = (s: Status) => results.filter((r) => r.status === s);
  const out = [`# Passe qualité : ${o.branch}`, "", `Zones : ${o.areas.join(", ") || "aucune"} ; plateforme : ${o.platform}`, ""];
  if (o.launchError) out.push(`**Le lancement a échoué : ${o.launchError} — rien n'a été vérifié pour ces zones**`, "");
  else if (!o.areas.length || !results.length) out.push("**Aucune zone lancée : rien n'a été vérifié**", "");
  const todo = [...by("broken"), ...by("to-accept")];
  out.push("## À tester par toi", "");
  if (o.unmapped.length) out.push(`Fichiers hors carte (toutes les zones lancées) : ${o.unmapped.join(", ")}`, "");
  out.push(...(todo.length ? todo.map(line) : [results.length ? "- rien à valider à la main" : "- rien n'a tourné"]), "");
  for (const s of ["broken", "to-accept", "unverified", "flaky", "ok"] as const) {
    if (by(s).length) out.push(`## ${LABEL[s]}`, "", ...by(s).map(line), "");
  }
  const cards = Object.entries(o.noScript ?? {}).filter(([, ids]) => ids.length);
  if (cards.length) out.push("## Pas vérifié (pas encore de script)", "", ...cards.map(([a, ids]) => `- ${a} : ${ids.join(", ")}`), "");
  return out.join("\n");
}

// Per area of the run, the cards of journeys/<area>/*.md with no `script:` field (continuity screens are not cards).
export function unscriptedCards(areas: string[], journeysDir: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const area of areas) {
    const dir = path.join(journeysDir, area);
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort() : [];
    const ids = files.filter((f) => !/^script:/m.test(fs.readFileSync(path.join(dir, f), "utf8").split(/^---$/m)[1] ?? "")).map((f) => f.slice(0, -3));
    if (ids.length) out[area] = ids;
  }
  return out;
}
