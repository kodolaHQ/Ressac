import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { mergeRecap } from "../../quality/merge.ts";
import { failedPass, readResults } from "../../quality/results.ts";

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
  expect(out).not.toContain("Windows");
  expect(out.split("\n")[0]).toBe("Aucun cassé");
});

it("a missing Linux says why and is not verified", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const out = mergeRecap([{ name: "Linux", dir: side(root, "linux", "ssh: connexion refusée\n") }]);
  expect(out).toContain("| Linux | pas reçu (ssh: connexion refusée) |");
  expect(out.split("\n")[0]).toContain("Linux non vérifié");
});

it("Windows is a side like the others", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const out = mergeRecap([{ name: "Windows", dir: side(root, "windows", [r("a/1", "ok"), r("a/2", "unverified")]) }]);
  expect(out).toContain("| Windows | 1 | 0 | 1 | 0 |");
  expect(out).not.toContain("pas encore outillé");
  const skipped = mergeRecap([{ name: "Windows", dir: side(root, "skipped", "ignoré : --skip windows\n") }]);
  expect(skipped).toContain("| Windows | pas reçu (ignoré : --skip windows) |");
});

it("any broken result blocks the release", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const out = mergeRecap([
    { name: "Mac (packagé)", dir: side(root, "mac-packaged", [r("a/1", "broken")]) },
    { name: "Mise à jour", dir: side(root, "update", [r("u/1", "broken")]) },
  ]);
  expect(out.split("\n")[0]).toBe("Release bloquée : 2 cassé(s)");
});

it("many results with one reason are one line; broken stay one each", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const shots = Array.from({ length: 5 }, (_, i) => ({ ...r(`continuity/${i}`, "unverified"), reason: "build de dev seulement" }));
  const out = mergeRecap([{ name: "Mac (packagé)", dir: side(root, "mac-packaged", [...shots, r("a/1", "broken"), r("a/2", "broken")]) }]);
  expect(out).toContain("- 5 écrans : build de dev seulement");
  expect(out).not.toContain("- continuity/0");
  expect(out).toContain("- a/1");
  expect(out).toContain("- a/2");
});

it("a reason in a cell is one line with the pipe escaped", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const out = mergeRecap([{ name: "Linux", dir: side(root, "linux", "a | b\nsecond line\n") }]);
  expect(out).toContain("| Linux | pas reçu (a \\| b second line) |");
});

it("an empty results file is not a pass", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const out = mergeRecap([{ name: "Mise à jour", dir: side(root, "update", []) }]);
  expect(out).toContain("| Mise à jour | reçu, 0 résultat |");
  expect(out.split("\n")[0]).toContain("Mise à jour non vérifié");
});

it("a missing side folder says dossier absent", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  expect(mergeRecap([{ name: "Linux", dir: path.join(root, "linux") }])).toContain("pas reçu (dossier absent)");
});

it("a side received with only unverified results is not verified in the headline", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const out = mergeRecap([{ name: "Mise à jour", dir: side(root, "update", [r("u/1", "unverified")]) }]);
  expect(out.split("\n")[0]).toBe("Aucun cassé ; Mise à jour non vérifié");
});

it("a skipped side reads one pair of parentheses", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const out = mergeRecap([{ name: "Linux", dir: side(root, "linux", "ignoré : --skip linux\n") }]);
  expect(out).toContain("| Linux | pas reçu (ignoré : --skip linux) |");
});

it("a group of journeys, not screens, reads « parcours »", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const ok = Array.from({ length: 4 }, (_, i) => r(`agent/${i}`, "ok"));
  expect(mergeRecap([{ name: "Linux", dir: side(root, "linux", ok) }])).toContain("- 4 parcours");
});

it("a pass that failed with no broken journey still blocks the release", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const dir = side(root, "windows", [r("a/1", "ok")]);
  failedPass(dir, "la passe a quitté avec le code 1");
  expect(mergeRecap([{ name: "Windows", dir }]).split("\n")[0]).toBe("Release bloquée : 1 cassé(s)");
  // Already explained by a broken journey: nothing is added.
  failedPass(dir, "autre");
  expect(readResults(dir)).toHaveLength(2);
});
