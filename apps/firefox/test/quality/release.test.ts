import { expect, test } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sideStatus } from "../../quality/merge.ts";
import { checkDmgVersion, pullLinux } from "../../quality/release.ts";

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

test("the PC's pass is pulled into linux/, or its reason is one line", () => {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-release-"));
  const side = path.join(run, "linux");
  fs.mkdirSync(side);
  expect(() => pullLinux(side, "0.1.41", undefined)).toThrow(/^RESSAC_QUALITY_PC non défini$/);
  const failing = () => ({ status: 255, stderr: "\nssh: connect to host pc port 22: Connection refused\r\nscp: Connection closed\n" });
  expect(() => pullLinux(side, "0.1.41", "pc", failing)).toThrow(/^ssh: connect to host pc port 22: Connection refused$/);
  // No ssh line (the folder is missing on the PC): scp's last line.
  expect(() => pullLinux(side, "0.1.41", "pc", () => ({ status: 1, stderr: "scp: quality-out/0.1.41: No such file or directory\n" }))).toThrow(/^scp: quality-out\/0.1.41: No such file or directory$/);
  let args: string[] = [];
  // scp copies the PC's quality root (runs/<stamp>-<branch>/) into the temporary folder it is given.
  const copying = (a: string[]) => {
    args = a;
    fs.mkdirSync(path.join(a.at(-1)!, "runs/2026-12-09-quality-phase-2"), { recursive: true });
    fs.writeFileSync(path.join(a.at(-1)!, "runs/2026-12-09-quality-phase-2/results.jsonl"), "{}\n");
    return { status: 0, stderr: "" };
  };
  pullLinux(side, "0.1.41", "pc", copying);
  expect(args).toEqual(expect.arrayContaining(["BatchMode=yes", "ConnectTimeout=15", "ressacqa@pc:quality-out/0.1.41"]));
  expect(sideStatus(side)).toEqual({ side: "linux", state: "reçu" });
  expect(fs.readdirSync(run)).toEqual(["linux"]);
  fs.rmSync(run, { recursive: true, force: true });
});
