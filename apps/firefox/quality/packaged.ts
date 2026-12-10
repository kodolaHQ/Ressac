// The packaged mode: a release pass on a built Ressac.app or Linux AppImage, only inside the dedicated macOS user (no vitest import: run.ts runs under Node's type stripping).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const RELEASE_USER = "ressacqa";
export const HOOK_SKIP = "build packagé : pas de crochet de test";

/** Set by run.ts for the vitest it starts (`--build packaged`). */
export const packaged = (): boolean => process.env.RESSAC_QUALITY_BUILD === "packaged";

/**
 * Why a packaged pass may not run here, in French, or undefined. It drives the user's real profile and machine, so only the
 * dedicated user, on an app inside its own home: /Applications is shared, the owner's installed app.
 */
export function packagedGuard(user: string, app: string, home: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (user !== RELEASE_USER) return `ce passage tourne seulement dans l'utilisateur ${RELEASE_USER}`;
  // Windows paths ignore case and take either slash; C:\Program Files is shared like /Applications.
  const p = platform === "win32" ? path.win32 : path.posix;
  const norm = (s: string) => (platform === "win32" ? p.resolve(s).toLowerCase() : p.resolve(s));
  const rel = p.relative(norm(home), norm(app));
  if (rel === "" || rel.startsWith("..") || p.isAbsolute(rel))
    return `l'app doit être dans ${home} (${app} est partagée${app.startsWith("/Applications/") ? " : /Applications est l'app installée du propriétaire" : ""})`;
  return undefined;
}

/** The user's own settings a packaged session changes, kept in its profile. */
export const SETTINGS_BACKUP = "ressac-settings.quality-backup.json";
export type UserSettings = { agentView: "chat" | "terminal"; language: string; agentProfile: string; agentMode: "browser" | "workshop" };
/** What the journeys were written for, as a new dev data folder has it (launch.ts, initial-state.ts): Claude Code's terminal, in French, Navigateur mode. */
export const PASS_SETTINGS: UserSettings = { agentView: "terminal", language: "fr", agentProfile: "claude", agentMode: "browser" };
const pick = (s: UserSettings): UserSettings => ({ agentView: s.agentView, language: s.language, agentProfile: s.agentProfile, agentMode: s.agentMode });
export const sameSettings = (a: UserSettings, b: UserSettings): boolean => JSON.stringify(pick(a)) === JSON.stringify(pick(b));

/**
 * The user's values: a backup left by a pass that never put them back (killed, timed out, Marionette gone) is the
 * original, never the session values it holds now. Otherwise `current` is written down before anything changes.
 * The caller deletes the file only once it has restored them.
 */
export function userSettings(file: string, current: UserSettings): UserSettings {
  // A field the backup lacks (written by a pass that did not change it) is still the user's in the store.
  const mine = fs.existsSync(file) ? pick({ ...current, ...(JSON.parse(fs.readFileSync(file, "utf8")) as Partial<UserSettings>) }) : pick(current);
  fs.writeFileSync(file, JSON.stringify(mine));
  return mine;
}

/** The current user's installed programs (HKCU: a per-user install writes there), as install folder and version. */
function uninstallEntries(): { location: string; version: string }[] {
  const out = execFileSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", "Get-ItemProperty 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object InstallLocation | ForEach-Object { $_.InstallLocation + '|' + $_.DisplayVersion }"],
    { encoding: "utf8" },
  );
  return out.split(/\r?\n/).filter(Boolean).map((l) => ({ location: l.split("|")[0]!, version: (l.split("|")[1] ?? "").trim() }));
}

/**
 * The Ressac version of a built app (never Services.appinfo.version: that one is the frozen engine displayVersion). On Linux,
 * the AppImage's desktop entry (scripts/package-appimage.sh writes X-AppImage-Version from package.json), extracted alone.
 */
export function appVersion(app: string, o: { uninstallEntries?: () => { location: string; version: string }[] } = {}): string {
  // Windows: ressac.exe's own version is the engine's (162.0 / 0.1.18); the installer's uninstall entry names Ressac's.
  if (app.toLowerCase().endsWith(".exe")) {
    const dir = path.win32.dirname(app).toLowerCase().replace(/\\+$/, "");
    const entry = (o.uninstallEntries ?? uninstallEntries)().find((e) => e.location.toLowerCase().replace(/\\+$/, "") === dir);
    if (!entry) throw new Error(`pas d'entrée de désinstallation pour ${path.win32.dirname(app)}`);
    return entry.version;
  }
  if (app.endsWith(".app")) return execFileSync("plutil", ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", path.join(app, "Contents/Info.plist")], { encoding: "utf8" }).trim();
  // application.ini's Version= is the frozen engine displayVersion (0.1.18 in a 0.1.41 build), never Ressac's.
  if (!app.endsWith(".AppImage")) throw new Error("version Linux lisible seulement dans une AppImage (application.ini porte la version du moteur)");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-appimage-"));
  try {
    execFileSync(app, ["--appimage-extract", "ressac.desktop"], { cwd: tmp, stdio: "ignore", timeout: 60_000 });
    const desktop = path.join(tmp, "squashfs-root/ressac.desktop");
    const version = fs.existsSync(desktop) ? /^X-AppImage-Version=(.+)$/m.exec(fs.readFileSync(desktop, "utf8"))?.[1]?.trim() : undefined;
    if (version) return version;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  throw new Error(`pas de X-AppImage-Version dans ${app}`);
}
