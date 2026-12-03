import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const app = join(__dirname, "..");
const read = (p: string) => readFileSync(join(app, p), "utf8");
const certs = join(app, "src/toolkit/mozapps/update/updater");

describe("updater configuration", () => {
  it("the engine is built with the updater", () => {
    expect(read("configs/common/mozconfig")).not.toMatch(/--disable-updater/);
  });

  it("the update host is ours", () => {
    expect(read("src/build/moz-build.patch")).toContain('+    appini_defines["MOZ_APPUPDATE_HOST"] = "updates.getressac.app"');
  });

  it("both MAR certificates are ours: the main key and its offline backup (scripts/mar-key-backup.sh), two different keys", () => {
    const d1 = join(certs, "dep1.der");
    const d2 = join(certs, "dep2.der");
    expect(existsSync(d1) && existsSync(d2)).toBe(true);
    expect(readFileSync(d1).equals(readFileSync(d2))).toBe(false);
    const subject = (f: string) => execFileSync("openssl", ["x509", "-inform", "DER", "-noout", "-subject", "-in", f], { encoding: "utf8" });
    expect(subject(d1)).toMatch(/CN ?= ?Ressac MAR$/m);
    expect(subject(d2)).toMatch(/CN ?= ?Ressac MAR backup$/m);
  });

  it("update prefs", () => {
    const prefs = read("src/browser/app/profile/ressac.js");
    expect(prefs).toContain('pref("app.update.url.manual", "");');
    expect(prefs).toContain('pref("app.update.url.details", "");');
    expect(prefs).toContain('pref("app.update.noWindowAutoRestart.enabled", false);');
    expect(prefs).toContain('pref("app.update.interval", 43200);');
  });

  it("the generated branding prefs (Zen's links, loaded after ressac.js) are replaced", () => {
    const branding = read("src/browser/branding/ressac/pref/firefox-branding.js");
    expect(branding).not.toMatch(/app\.update|zen-browser|startup\.homepage/);
  });

  it("dev builds never update", () => {
    const scripts = JSON.parse(read("package.json")).scripts;
    for (const s of ["build", "build:ui"]) expect(scripts[s]).toMatch(/zsh scripts\/dev-policy\.sh( &&|$)/);
    const script = read("scripts/dev-policy.sh");
    expect(script).toContain(". scripts/platform.sh");
    expect(script).toContain("$RESSAC_RES/distribution/policies.json");
    // The dev app's resources, per platform: the macOS bundle, Linux's dist/bin.
    const platform = read("scripts/platform.sh");
    expect(platform).toContain("RESSAC_APP=$RESSAC_OBJ/dist/Ressac.app");
    expect(platform).toContain("RESSAC_RES=$RESSAC_APP/Contents/Resources");
    expect(platform).toContain("RESSAC_APP=$RESSAC_OBJ/dist/bin");
    expect(script).toContain('{"policies":{"DisableAppUpdate":true}}');
    // A missing dev app must fail the build, not leave an app that updates itself.
    expect(script).not.toMatch(/\|\| exit 0/);
  });
});
