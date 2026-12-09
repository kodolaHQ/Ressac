import { expect, test } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkDmgVersion, sideStatus } from "../../quality/release.ts";

test("a DMG of another version is refused", () => {
  expect(checkDmgVersion("0.1.42", "0.1.41")).toBe("Le DMG est en 0.1.41, attendu 0.1.42");
  expect(checkDmgVersion("0.1.41", "0.1.41")).toBeUndefined();
});

test("a side is received when its pass wrote results, otherwise not, with the reason it left", () => {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-release-"));
  fs.mkdirSync(path.join(run, "mac-packaged"));
  fs.writeFileSync(path.join(run, "mac-packaged/results.jsonl"), "{}\n");
  fs.mkdirSync(path.join(run, "update"));
  fs.writeFileSync(path.join(run, "update/reason.txt"), "parcours de mise à jour pas encore outillé\n");
  expect(sideStatus(path.join(run, "mac-packaged"))).toEqual({ side: "mac-packaged", state: "reçu" });
  expect(sideStatus(path.join(run, "update"))).toEqual({ side: "update", state: "pas reçu", reason: "parcours de mise à jour pas encore outillé" });
  expect(sideStatus(path.join(run, "linux"))).toEqual({ side: "linux", state: "pas reçu", reason: "dossier absent" });
  fs.rmSync(run, { recursive: true, force: true });
});
