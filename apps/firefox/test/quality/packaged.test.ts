import { afterAll, expect, test } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appVersion, HOOK_SKIP, packagedGuard, PASS_SETTINGS, sameSettings, userSettings } from "../../quality/packaged.ts";
import { journey, readResults } from "../../quality/results.ts";
import { defaultProfiles, openSession, profileRoots } from "../../quality/session.ts";

test("only the dedicated user, with its own copy of the app, may run a packaged pass", () => {
  expect(packagedGuard("owner", "/x/Ressac.app", "/Users/owner")).toBe("ce passage tourne seulement dans l'utilisateur ressacqa");
  expect(packagedGuard("ressacqa", "/Applications/Ressac.app", "/Users/ressacqa")).toContain("/Applications");
  expect(packagedGuard("ressacqa", "/Users/ressacqa/Applications/Ressac.app", "/Users/ressacqa")).toBeUndefined();
  // A sibling home whose name starts the same is not inside the home.
  expect(packagedGuard("ressacqa", "/Users/ressacqa2/Ressac.app", "/Users/ressacqa")).toBeDefined();
});

test("on Windows, the exe must sit in the account's own profile, whatever the case or slashes", () => {
  expect(packagedGuard("ressacqa", "c:/users/RESSACQA/AppData/Local/RessacQuality/ressac.exe", "C:\\Users\\ressacqa", "win32")).toBeUndefined();
  expect(packagedGuard("ressacqa", "C:\\Program Files\\Ressac\\ressac.exe", "C:\\Users\\ressacqa", "win32")).toMatch(/doit être dans/);
  expect(packagedGuard("ressacqa", "C:\\Users\\ressacqa2\\ressac.exe", "C:\\Users\\ressacqa", "win32")).toBeDefined();
});

test("a Windows install's version is its uninstall entry's, never the exe's engine version", () => {
  const entries = () => [
    { location: "C:\\Program Files\\Ressac", version: "0.1.41" },
    { location: "C:\\Users\\ressacqa\\AppData\\Local\\RessacQuality\\", version: "0.1.42" },
  ];
  expect(appVersion("C:\\Users\\ressacqa\\AppData\\Local\\RessacQuality\\ressac.exe", { uninstallEntries: entries })).toBe("0.1.42");
  expect(() => appVersion("C:\\Other\\ressac.exe", { uninstallEntries: entries })).toThrow("pas d'entrée de désinstallation pour C:\\Other");
});

test("the user's own settings are written down once, and a backup left by an interrupted pass wins over the session's values", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ressac-settings-")), "backup.json");
  const user = { agentView: "chat", language: "system", agentProfile: "codex", agentMode: "workshop" } as const;
  // Extra store fields are never written down.
  expect(userSettings(file, { ...user, vimMode: true } as typeof user)).toEqual(user);
  // The pass died before restoring: the next one reads the pass's values from the store, the backup still says the user's.
  expect(userSettings(file, PASS_SETTINGS)).toEqual(user);
  expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(user);
  expect(sameSettings(user, PASS_SETTINGS)).toBe(false);
  // An older backup without the engine and mode: those are still the user's in the store.
  fs.writeFileSync(file, JSON.stringify({ agentView: "chat", language: "system" }));
  expect(userSettings(file, { ...PASS_SETTINGS, agentProfile: "codex", agentMode: "browser" })).toEqual({ agentView: "chat", language: "system", agentProfile: "codex", agentMode: "browser" });
  expect(JSON.parse(fs.readFileSync(file, "utf8")).agentProfile).toBe("codex");
  expect(sameSettings({ ...user, vimMode: false } as typeof user, user)).toBe(true);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("the Ressac version comes from the bundle's Info.plist, or the AppImage's desktop entry on Linux", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-packaged-"));
  const mac = path.join(dir, "Ressac.app");
  fs.mkdirSync(path.join(mac, "Contents"), { recursive: true });
  fs.writeFileSync(
    path.join(mac, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>0.1.41</string><key>CFBundleVersion</key><string>0.1.18</string></dict></plist>\n`,
  );
  if (process.platform === "darwin") expect(appVersion(mac)).toBe("0.1.41");
  // A fake AppImage: `--appimage-extract ressac.desktop` writes squashfs-root/ressac.desktop in its working folder.
  const appImage = (file: string, desktop: string) => {
    fs.writeFileSync(file, `#!/bin/sh\n[ "$1" = --appimage-extract ] && [ "$2" = ressac.desktop ] || exit 1\n${desktop ? `mkdir squashfs-root && printf '${desktop}' > squashfs-root/ressac.desktop\n` : ""}`, { mode: 0o755 });
    return file;
  };
  expect(appVersion(appImage(path.join(dir, "Ressac-0.1.41-x86_64.AppImage"), "[Desktop Entry]\\nName=Ressac\\nX-AppImage-Version=0.1.41\\n"))).toBe("0.1.41");
  expect(() => appVersion(appImage(path.join(dir, "Old.AppImage"), ""))).toThrow(`pas de X-AppImage-Version dans ${path.join(dir, "Old.AppImage")}`);
  // application.ini carries the engine's version, never Ressac's.
  expect(() => appVersion(path.join(dir, "bin/ressac"))).toThrow("version Linux lisible seulement dans une AppImage (application.ini porte la version du moteur)");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the owner's Ressac profiles: Application Support on macOS, Gecko's legacy then XDG folders on Linux", () => {
  expect(profileRoots("/Users/a", "darwin", {})).toEqual(["/Users/a/Library/Application Support/Ressac"]);
  expect(profileRoots("/home/a", "linux", {})).toEqual(["/home/a/.mozilla/ressac", "/home/a/.config/mozilla/ressac"]);
  expect(profileRoots("/home/a", "linux", { XDG_CONFIG_HOME: "/x" })).toEqual(["/home/a/.mozilla/ressac", "/x/mozilla/ressac"]);
  expect(profileRoots("C:\\Users\\a", "win32", { APPDATA: "C:\\Users\\a\\AppData\\Roaming" })).toEqual(["C:\\Users\\a\\AppData\\Roaming\\Mozilla\\Ressac"]);
});

// A journey asking for a test hook on the packaged build is « Pas vérifié », before anything is launched.
const run = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-packaged-run-"));
const saved = { dir: process.env.RESSAC_QUALITY_RUN_DIR, build: process.env.RESSAC_QUALITY_BUILD, areas: process.env.RESSAC_QUALITY_AREAS };
afterAll(() => {
  for (const [k, v] of [["RESSAC_QUALITY_RUN_DIR", saved.dir], ["RESSAC_QUALITY_BUILD", saved.build], ["RESSAC_QUALITY_AREAS", saved.areas]] as const)
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  fs.rmSync(run, { recursive: true, force: true });
});
test("packaged mode is set for the next journeys", () => {
  process.env.RESSAC_QUALITY_RUN_DIR = run;
  process.env.RESSAC_QUALITY_BUILD = "packaged";
});
journey("stub/fixed-data", "stub", { timeout: 10_000 }, async () => void (await openSession({ fixedData: true })));
journey("stub/test-env", "stub", { timeout: 10_000 }, async () => void (await openSession({ env: { RESSAC_TEST_AI: "1" } })));
test("both journeys recorded « Pas vérifié » with the hook reason", () => {
  expect(readResults(run)).toEqual([
    { id: "stub/fixed-data", area: "stub", status: "unverified", reason: HOOK_SKIP, shots: [] },
    { id: "stub/test-env", area: "stub", status: "unverified", reason: HOOK_SKIP, shots: [] },
  ]);
});

test("profiles.ini: an install's Default= path, and a Default=1 profile's Path= (Linux)", () => {
  const mac = "[Install4F96D1932A9F858E]\nDefault=Profiles/a.default-release\nLocked=1\n\n[Profile0]\nName=default-release\nIsRelative=1\nPath=Profiles/a.default-release\n";
  expect(defaultProfiles(mac)).toEqual(["Profiles/a.default-release"]);
  const linux = "[General]\nStartWithLastProfile=1\n\n[Profile1]\nName=other\nIsRelative=1\nPath=b.other\n\n[Profile0]\nName=default\nIsRelative=0\nPath=/home/q/.mozilla/ressac/c.default\nDefault=1\n";
  expect(defaultProfiles(linux)).toEqual(["/home/q/.mozilla/ressac/c.default"]);
});
