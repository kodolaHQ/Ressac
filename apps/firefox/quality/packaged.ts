// The packaged mode: a release pass on a built Ressac.app, only inside the dedicated macOS user (no vitest import: run.ts runs under Node's type stripping).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const RELEASE_USER = "ressacqa";
export const HOOK_SKIP = "build packagé : pas de crochet de test";

/** Set by run.ts for the vitest it starts (`--build packaged`). */
export const packaged = (): boolean => process.env.RESSAC_QUALITY_BUILD === "packaged";

/**
 * Why a packaged pass may not run here, in French, or undefined. It drives the user's real profile and machine, so only the
 * dedicated user, on an app inside its own home: /Applications is shared, the owner's installed app.
 */
export function packagedGuard(user: string, app: string, home: string): string | undefined {
  if (user !== RELEASE_USER) return `ce passage tourne seulement dans l'utilisateur ${RELEASE_USER}`;
  const rel = path.relative(home, path.resolve(app));
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel))
    return `l'app doit être dans ${home} (${app} est partagée${app.startsWith("/Applications/") ? " : /Applications est l'app installée du propriétaire" : ""})`;
  return undefined;
}

/** The Ressac version of a built app (never Services.appinfo.version: that one is the frozen engine displayVersion). */
export function appVersion(app: string): string {
  if (app.endsWith(".app")) return execFileSync("plutil", ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", path.join(app, "Contents/Info.plist")], { encoding: "utf8" }).trim();
  // shortcut: reads application.ini beside bin/ressac, an AppImage would need mounting; upgrade when Linux packaged passes run.
  const v = /^Version=(.+)$/m.exec(fs.readFileSync(path.join(path.dirname(app), "application.ini"), "utf8"))?.[1]?.trim();
  if (!v) throw new Error(`no Version= in ${path.dirname(app)}/application.ini`);
  return v;
}
