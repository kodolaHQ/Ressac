// One recap for the release: a table of the sides, then one section per side that came back (the per-result lines are recap.ts's).
import fs from "node:fs";
import path from "node:path";
import { LABEL, line } from "./recap.ts";
import { readResults, type Result, type Status } from "./results.ts";

export function sideStatus(dir: string): { side: string; state: "reçu" | "pas reçu"; reason?: string } {
  const side = path.basename(dir);
  if (fs.existsSync(path.join(dir, "results.jsonl"))) return { side, state: "reçu" };
  const reason = path.join(dir, "reason.txt");
  return { side, state: "pas reçu", reason: fs.existsSync(reason) ? fs.readFileSync(reason, "utf8").trim() : fs.existsSync(dir) ? "aucun résultat" : "dossier absent" };
}

type Side = { name: "Mac (packagé)" | "Mac (dev, continuité)" | "Mise à jour" | "Linux"; dir: string };

/** Same reason on more than this many ok / unverified results is one line (continuity screens: dozens with one cause). */
const GROUP_FROM = 3;
const cell = (t: string) => t.replace(/\s+/g, " ").replaceAll("|", "\\|");

function group(k: Status, rs: Result[]): string[] {
  if (k === "broken" || k === "to-accept") return rs.map(line);
  const by = new Map<string, Result[]>();
  for (const r of rs) by.set(r.reason ?? "", [...(by.get(r.reason ?? "") ?? []), r]);
  const big = [...by.values()].filter((g) => g.length > GROUP_FROM).sort((a, b) => a.length - b.length);
  const small = [...by.values()].filter((g) => g.length <= GROUP_FROM).flat();
  return [...small.map(line), ...big.map((g) => `- ${g.length} ${g.every((r) => r.id.startsWith("continuity/")) ? "écrans" : "parcours"}${g[0]!.reason ? ` : ${g[0]!.reason}` : ""}`)];
}

export function mergeRecap(sides: Side[]): string {
  const rows: string[] = [];
  const sections: string[] = [];
  const missing: string[] = [];
  let broken = 0;
  for (const s of sides) {
    const st = sideStatus(s.dir);
    if (st.state === "pas reçu") {
      missing.push(s.name);
      rows.push(`| ${s.name} | pas reçu (${cell(st.reason ?? "")}) | | | |`);
      continue;
    }
    // Shots are relative to the side's folder: the recap sits one level up.
    const results: Result[] = readResults(s.dir).map((r) => ({ ...r, shots: r.shots.map((x) => `${path.basename(s.dir)}/${x}`) }));
    if (!results.length) {
      missing.push(s.name);
      rows.push(`| ${s.name} | reçu, 0 résultat | | | |`);
      sections.push(`## ${s.name}`, "", "- aucun résultat", "");
      continue;
    }
    const n = (...ss: Status[]) => results.filter((r) => ss.includes(r.status)).length;
    broken += n("broken");
    if (n("unverified") === results.length) missing.push(s.name); // received, yet nothing on it was checked
    rows.push(`| ${s.name} | ${n("ok", "flaky")} | ${n("broken")} | ${n("unverified")} | ${n("to-accept")} |`);
    const body = (["broken", "to-accept", "unverified", "flaky", "ok"] as const).flatMap((k) => (n(k) ? [`### ${LABEL[k]}`, "", ...group(k, results.filter((r) => r.status === k)), ""] : []));
    sections.push(`## ${s.name}`, "", ...(body.length ? body : ["- aucun résultat"]));
  }
  rows.push("| Windows | pas encore outillé | | | |");
  const head = broken ? `Release bloquée : ${broken} cassé(s)` : "Aucun cassé";
  return [`${head}${missing.length ? ` ; ${missing.map((m) => `${m} non vérifié`).join(", ")}` : ""}`, "", "| Côté | OK | Cassé | Pas vérifié | À valider |", "|---|---|---|---|---|", ...rows, "", ...sections].join("\n");
}
