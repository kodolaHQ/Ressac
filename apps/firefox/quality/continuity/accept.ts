// `node quality/continuity/accept.ts <runDir> <ids|all>`: a run's captures become the references (Node strips the types).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { qualityRoot } from "../paths.ts";

export const referencesDir = (root = qualityRoot()) => path.join(root, "references", process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux");

/**
 * Copies the run's captures (`<runDir>/continuity/<screen>-<theme>.png`) named by `ids` over the references; returns the
 * files copied. An id is a screen id (both themes), a screen with its theme, or a recap id (`continuity/…`). `all` takes
 * every screen the run recorded as to-accept (results.jsonl): never one recorded broken. A broken one named on purpose
 * is copied, with a warning.
 */
export function accept(runDir: string, ids: string[], into = referencesDir()): string[] {
  const dir = path.join(runDir, "continuity");
  const shots = fs.readdirSync(dir).filter((f) => f.endsWith(".png") && !f.endsWith("-diff.png"));
  const results = path.join(runDir, "results.jsonl");
  // Read here, not through results.ts: that one imports vitest, which a plain node script cannot load.
  const status = new Map<string, string>(
    (fs.existsSync(results) ? fs.readFileSync(results, "utf8").split("\n").filter(Boolean) : []).map((l) => {
      const r = JSON.parse(l) as { id: string; status: string };
      return [`${r.id.replace(/^continuity\//, "")}.png`, r.status];
    }),
  );
  const wanted = ids.map((i) => i.replace(/^continuity\//, ""));
  const matches = (id: string, f: string) => (id === "all" ? status.get(f) === "to-accept" : [`${id}.png`, `${id}-light.png`, `${id}-dark.png`].includes(f));
  const unknown = wanted.filter((id) => id !== "all" && !shots.some((f) => matches(id, f)));
  if (unknown.length) throw new Error(`no capture in this run for: ${unknown.join(", ")}`);
  const picked = shots.filter((f) => wanted.some((id) => matches(id, f)));
  const broken = picked.filter((f) => status.get(f) === "broken");
  if (broken.length) console.warn(`Attention : ${broken.join(", ")} étai(en)t « Cassé » dans cette passe ; accepté(s) parce que nommé(s).`);
  fs.mkdirSync(into, { recursive: true });
  for (const f of picked) fs.copyFileSync(path.join(dir, f), path.join(into, f));
  return picked;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [runDir, ...ids] = process.argv.slice(2);
  if (!runDir || !ids.length) {
    console.error("Usage : quality:accept <dossier de la passe> <écrans…|all>");
    process.exit(1);
  }
  const copied = accept(path.resolve(runDir), ids.flatMap((i) => i.split(",")).filter(Boolean));
  console.log(`${copied.length} référence(s) mise(s) à jour dans ${referencesDir()} : ${copied.join(", ")}`);
}
