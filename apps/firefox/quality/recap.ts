import type { Result, Status } from "./results.ts";

const LABEL: Record<Status, string> = { ok: "OK", flaky: "OK (instable)", broken: "Cassé", unverified: "Pas vérifié", "to-accept": "Changement à valider" };

function line(r: Result): string {
  const imgs = r.shots.map((s) => `![](${s})`).join(" ");
  return `- ${r.id}${r.reason ? ` : ${r.reason}` : ""}${imgs ? `\n  ${imgs}` : ""}`;
}

export function recap(results: Result[], o: { branch: string; areas: string[]; unmapped: string[]; platform: string; noScript?: string[]; launchError?: string }): string {
  const by = (s: Status) => results.filter((r) => r.status === s);
  const out = [`# Passe qualité : ${o.branch}`, "", `Zones : ${o.areas.join(", ") || "aucune"} ; plateforme : ${o.platform}`, ""];
  if (o.launchError) out.push(`**Le lancement a échoué : ${o.launchError} — rien n'a été vérifié pour ces zones**`, "");
  const todo = [...by("broken"), ...by("to-accept")];
  out.push("## À tester par toi", "");
  if (o.unmapped.length) out.push(`Fichiers hors carte (toutes les zones lancées) : ${o.unmapped.join(", ")}`, "");
  out.push(...(todo.length ? todo.map(line) : ["- rien à valider à la main"]), "");
  for (const s of ["broken", "to-accept", "unverified", "flaky", "ok"] as const) {
    if (by(s).length) out.push(`## ${LABEL[s]}`, "", ...by(s).map(line), "");
  }
  if (o.noScript?.length) out.push("## Pas vérifié (pas encore de script)", "", ...o.noScript.map((a) => `- ${a}`), "");
  return out.join("\n");
}

// Areas of the run with no journey script: continuity screens are not journeys, an area with only screens still shows here.
export const noScriptAreas = (areas: string[], results: Result[]): string[] => areas.filter((a) => !results.some((r) => r.area === a && !r.id.startsWith("continuity/")));
