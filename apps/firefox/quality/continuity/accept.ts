// `node quality/continuity/accept.ts <runDir> <ids|all>`: a run's captures become the references (Node strips the types).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { qualityRoot } from "../paths.ts";

export const referencesDir = (root = qualityRoot()) => path.join(root, "references", process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux");

/**
 * Copies the run's captures (`<runDir>/continuity/<screen>-<theme>.png`) named by `ids` over the references; returns the
 * files copied. An id is a screen id (both themes), a screen with its theme, or a recap id (`continuity/…`); `all` takes every capture.
 */
export function accept(runDir: string, ids: string[], into = referencesDir()): string[] {
  const dir = path.join(runDir, "continuity");
  const shots = fs.readdirSync(dir).filter((f) => f.endsWith(".png") && !f.endsWith("-diff.png"));
  const wanted = ids.map((i) => i.replace(/^continuity\//, ""));
  const matches = (id: string, f: string) => id === "all" || [`${id}.png`, `${id}-light.png`, `${id}-dark.png`].includes(f);
  const unknown = wanted.filter((id) => !shots.some((f) => matches(id, f)));
  if (unknown.length) throw new Error(`no capture in this run for: ${unknown.join(", ")}`);
  const picked = shots.filter((f) => wanted.some((id) => matches(id, f)));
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
