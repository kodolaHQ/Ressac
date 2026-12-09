import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { mergeRecap } from "../../quality/merge.ts";

const side = (root: string, name: string, lines: object[] | string) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  if (typeof lines === "string") fs.writeFileSync(path.join(dir, "reason.txt"), lines);
  else fs.writeFileSync(path.join(dir, "results.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
};
const r = (id: string, status: string) => ({ id, area: "a", status, shots: [] });

it("a table row per side, then one section per side", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const out = mergeRecap([
    { name: "Mac (packagé)", dir: side(root, "mac-packaged", [r("a/1", "ok"), r("a/2", "unverified")]) },
    { name: "Mise à jour", dir: side(root, "update", [r("u/1", "to-accept")]) },
  ]);
  expect(out).toContain("| Mac (packagé) | 1 | 0 | 1 | 0 |");
  expect(out).toContain("| Mise à jour | 0 | 0 | 0 | 1 |");
  expect(out).toContain("## Mac (packagé)");
  expect(out).toContain("## Mise à jour");
  expect(out).toContain("| Windows | pas encore outillé");
  expect(out.split("\n")[0]).toBe("Aucun cassé");
});

it("a missing Linux says why and is not verified", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const out = mergeRecap([{ name: "Linux", dir: side(root, "linux", "ssh: connexion refusée\n") }]);
  expect(out).toContain("| Linux | pas reçu (ssh: connexion refusée) |");
  expect(out.split("\n")[0]).toContain("Linux non vérifié");
});

it("any broken result blocks the release", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const out = mergeRecap([
    { name: "Mac (packagé)", dir: side(root, "mac-packaged", [r("a/1", "broken")]) },
    { name: "Mise à jour", dir: side(root, "update", [r("u/1", "broken")]) },
  ]);
  expect(out.split("\n")[0]).toBe("Release bloquée : 2 cassé(s)");
});
