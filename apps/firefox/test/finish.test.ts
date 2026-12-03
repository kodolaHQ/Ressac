import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const scripts = (f: string) => new URL(`../scripts/${f}`, import.meta.url).pathname;
const KEY = "k3yk3yk3yk3yk3yk3yk3yk3y";
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/**
 * A copy of apps/firefox's layout in a temp dir (finish.sh and what it sources, a fake mar.sh that writes the MAR and
 * update.xml), a fake app, and its artifact encrypted to a temp key. Nothing here touches the real dist/.
 */
function fixture(o: { appVersion?: string; feedKey?: string; stale?: boolean; corrupt?: boolean } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "ressac-finish-"));
  dirs.push(root);
  mkdirSync(`${root}/scripts`);
  for (const f of ["finish.sh", "package-env.sh", "release-crypt.sh", "portable.sh"]) copyFileSync(scripts(f), `${root}/scripts/${f}`);
  writeFileSync(`${root}/scripts/mar.sh`, `#!/bin/zsh\ntouch dist/Ressac-1.2.3.mar dist/update.xml\n`);
  chmodSync(`${root}/scripts/mar.sh`, 0o755);
  writeFileSync(`${root}/package.json`, JSON.stringify({ version: "1.2.3" }));
  mkdirSync(`${root}/dist`);
  if (o.stale) for (const f of ["Ressac-1.2.3.mar", "update.xml", "Ressac-1.2.3.dmg"]) writeFileSync(`${root}/dist/${f}`, "stale");
  const app = `${root}/in/Ressac.app/Contents`;
  mkdirSync(`${app}/Resources/distribution`, { recursive: true });
  writeFileSync(`${app}/Info.plist`, `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${o.appVersion ?? "1.2.3"}</string></dict></plist>\n`);
  writeFileSync(`${app}/Resources/distribution/policies.json`, `{"policies": {"AppUpdateURL": "https://x.test/updates/${o.feedKey ?? KEY}/update.xml"}}\n`);
  writeFileSync(`${root}/in/Ressac-1.2.3.dmg`, "dmg");
  execFileSync("tar", ["-C", `${root}/in`, "-cf", `${root}/in/Ressac.app.tar`, "Ressac.app"]);
  execFileSync("/usr/bin/openssl", ["req", "-x509", "-newkey", "rsa:2048", "-days", "1", "-nodes", "-subj", "/CN=test",
    "-keyout", `${root}/key`, "-out", `${root}/cert.pem`], { stdio: "ignore" });
  mkdirSync(`${root}/from`);
  const enc = spawnSync("zsh", ["-c", `source ${scripts("release-crypt.sh")}; encrypt_release "$1" "$2" "$3" "$4"`, "zsh",
    `${root}/cert.pem`, `${root}/from/ressac-signed.enc`, `${root}/in/Ressac-1.2.3.dmg`, `${root}/in/Ressac.app.tar`], { encoding: "utf8" });
  expect(enc.status, enc.stderr).toBe(0);
  if (o.corrupt) writeFileSync(`${root}/from/ressac-signed.enc`, "not an archive");
  return root;
}

const finish = (root: string, env: Record<string, string>, args: string[] = []) =>
  spawnSync("zsh", [`${root}/scripts/finish.sh`, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: root, RESSAC_UPDATE_KEY: KEY, RESSAC_RELEASE_KEY: `${root}/key`, ...env },
  });
const test = (root: string) => ({ RESSAC_FINISH_FROM: `${root}/from`, RESSAC_FINISH_SKIP_APPLE: "1" });

describe("finish.sh", () => {
  it("passes a good build: DMG, MAR and update.xml end up in dist, gh is never called", () => {
    const root = fixture();
    const r = finish(root, test(root));
    expect(r.status, r.stderr).toBe(0);
    for (const f of ["Ressac-1.2.3.dmg", "Ressac-1.2.3.mar", "update.xml"]) expect(existsSync(`${root}/dist/${f}`), f).toBe(true);
    expect(readFileSync(`${root}/dist/Ressac-1.2.3.dmg`, "utf8")).toBe("dmg");
  });

  it("refuses an app whose feed key is not RESSAC_UPDATE_KEY", () => {
    const root = fixture({ feedKey: "other0other0other0other0" });
    const r = finish(root, test(root));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("RESSAC_UPDATE_KEY");
    expect(existsSync(`${root}/dist/update.xml`)).toBe(false);
  });

  it("refuses an app whose version is not package.json's", () => {
    const root = fixture({ appVersion: "9.9.9" });
    const r = finish(root, test(root));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("9.9.9");
    expect(existsSync(`${root}/dist/update.xml`)).toBe(false);
  });

  it("removes stale dist files when the run fails at decryption", () => {
    const root = fixture({ stale: true, corrupt: true });
    const r = finish(root, test(root));
    expect(r.status).not.toBe(0);
    for (const f of ["Ressac-1.2.3.mar", "update.xml", "Ressac-1.2.3.dmg"]) expect(existsSync(`${root}/dist/${f}`), f).toBe(false);
  });

  it("ignores RESSAC_FINISH_SKIP_APPLE without RESSAC_FINISH_FROM: the Apple checks run", () => {
    const root = fixture();
    // A fake gh that "downloads" the fixture and logs every call, so nothing real is reached.
    mkdirSync(`${root}/bin`);
    writeFileSync(`${root}/bin/gh`, `#!/bin/sh
echo "$@" >> ${root}/gh.log
case "$1" in
  api) case "$*" in *DELETE*) ;; *) echo 42 ;; esac ;;
  run) while [ $# -gt 0 ]; do [ "$1" = -D ] && cp -R ${root}/from "$2"; shift; done ;;
esac
`);
    chmodSync(`${root}/bin/gh`, 0o755);
    const r = finish(root, { RESSAC_FINISH_SKIP_APPLE: "1", PATH: `${root}/bin:${process.env.PATH}` }, ["123"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("signature");
    expect(existsSync(`${root}/dist/update.xml`)).toBe(false);
    expect(readFileSync(`${root}/gh.log`, "utf8")).not.toContain("DELETE");
  });
});
