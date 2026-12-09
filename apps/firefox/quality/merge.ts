// One recap for the release: a table of the sides, then one section per side that came back (the per-result lines are recap.ts's).
import path from "node:path";
import { sideStatus } from "./release.ts";
import { LABEL, line } from "./recap.ts";
import { readResults, type Result, type Status } from "./results.ts";

type Side = { name: "Mac (packagé)" | "Mac (dev, continuité)" | "Mise à jour" | "Linux"; dir: string };

export function mergeRecap(sides: Side[]): string {
  const rows: string[] = [];
  const sections: string[] = [];
  const missing: string[] = [];
  let broken = 0;
  for (const s of sides) {
    const st = sideStatus(s.dir);
    if (st.state === "pas reçu") {
      missing.push(s.name);
      rows.push(`| ${s.name} | pas reçu (${st.reason}) | | | |`);
      continue;
    }
    // Shots are relative to the side's folder: the recap sits one level up.
    const results: Result[] = readResults(s.dir).map((r) => ({ ...r, shots: r.shots.map((x) => `${path.basename(s.dir)}/${x}`) }));
    const n = (...ss: Status[]) => results.filter((r) => ss.includes(r.status)).length;
    broken += n("broken");
    rows.push(`| ${s.name} | ${n("ok", "flaky")} | ${n("broken")} | ${n("unverified")} | ${n("to-accept")} |`);
    const body = (["broken", "to-accept", "unverified", "flaky", "ok"] as const).flatMap((k) => (n(k) ? [`### ${LABEL[k]}`, "", ...results.filter((r) => r.status === k).map(line), ""] : []));
    sections.push(`## ${s.name}`, "", ...(body.length ? body : ["- aucun résultat"]));
  }
  rows.push("| Windows | pas encore outillé | | | |");
  const head = broken ? `Release bloquée : ${broken} cassé(s)` : "Aucun cassé";
  return [`${head}${missing.length ? ` ; ${missing.map((m) => `${m} non vérifié`).join(", ")}` : ""}`, "", "| Côté | OK | Cassé | Pas vérifié | À valider |", "|---|---|---|---|---|", ...rows, "", ...sections].join("\n");
}
