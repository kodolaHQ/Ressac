import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const scripts = (f: string) => new URL(`../scripts/${f}`, import.meta.url).pathname;
const KEY = "k3yk3yk3yk3yk3yk3yk3yk3y";
const dirs: string[] = [];
// The run gh describes unless FAKE_RUN says otherwise: the release run of v1.2.3 on main (path, branch, title, conclusion).
const GOOD_RUN = ".github/workflows/release.yml\\tmain\\tRelease v1.2.3\\tsuccess";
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
  chmodSync(`${root}/scripts/mar.sh`, 0o644); // as in the repo: finish.sh must call it through zsh
  writeFileSync(`${root}/package.json`, JSON.stringify({ version: "1.2.3" }));
  mkdirSync(`${root}/dist`);
  if (o.stale) for (const f of ["Ressac-1.2.3.mar", "update.xml", "Ressac-1.2.3.dmg"]) writeFileSync(`${root}/dist/${f}`, "stale");
  const app = `${root}/in/Ressac.app/Contents`;
  mkdirSync(`${app}/Resources/distribution`, { recursive: true });
  writeFileSync(`${app}/Info.plist`, `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${o.appVersion ?? "1.2.3"}</string></dict></plist>\n`);
  writeFileSync(`${app}/Resources/distribution/policies.json`, `{"policies": {"AppUpdateURL": "https://x.test/updates/${o.feedKey ?? KEY}/update.xml"}}\n`);
  // A real DMG: finish.sh mounts it to take the app out.
  mkdirSync(`${root}/dmgsrc`);
  execFileSync("mv", [`${root}/in/Ressac.app`, `${root}/dmgsrc/Ressac.app`]);
  execFileSync("hdiutil", ["create", "-quiet", "-srcfolder", `${root}/dmgsrc`, "-format", "UDZO", `${root}/in/Ressac-1.2.3.dmg`]);
  execFileSync("/usr/bin/openssl", ["req", "-x509", "-newkey", "rsa:2048", "-days", "1", "-nodes", "-subj", "/CN=test",
    "-keyout", `${root}/key`, "-out", `${root}/cert.pem`], { stdio: "ignore" });
  mkdirSync(`${root}/from`);
  const enc = spawnSync("zsh", ["-c", `source ${scripts("release-crypt.sh")}; encrypt_release "$1" "$2" "$3"`, "zsh",
    `${root}/cert.pem`, `${root}/from/ressac-signed.enc`, `${root}/in/Ressac-1.2.3.dmg`], { encoding: "utf8" });
  expect(enc.status, enc.stderr).toBe(0);
  if (o.corrupt) writeFileSync(`${root}/from/ressac-signed.enc`, "not an archive");
  return root;
}

const finish = (root: string, env: Record<string, string>, args: string[] = []) =>
  spawnSync("zsh", [`${root}/scripts/finish.sh`, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: root, RESSAC_SKIP_FEED_CHECK: "1", RESSAC_UPDATE_KEY: KEY, RESSAC_RELEASE_KEY: `${root}/key`, ...env },
  });
const test = (root: string) => ({ RESSAC_FINISH_FROM: `${root}/from`, RESSAC_FINISH_SKIP_APPLE: "1" });

// Each case runs the whole script (hdiutil, openssl, a MAR): over 15 s on the 3-core CI runner.
describe("finish.sh", { timeout: 60_000 }, () => {
  it("passes a good build: DMG, MAR and update.xml end up in dist, gh is never called", () => {
    const root = fixture();
    const r = finish(root, test(root));
    expect(r.status, r.stderr).toBe(0);
    for (const f of ["Ressac-1.2.3.dmg", "Ressac-1.2.3.mar", "update.xml"]) expect(existsSync(`${root}/dist/${f}`), f).toBe(true);
    expect(existsSync(`${root}/dist/Ressac-1.2.3.dmg`)).toBe(true);
  });

  it("checks the feed catalogue before building the MAR", () => {
    const sh = readFileSync(scripts("finish.sh"), "utf8");
    const feed = sh.indexOf("node scripts/check-feed-catalogue.ts");
    expect(feed).toBeGreaterThan(-1);
    expect(feed).toBeLessThan(sh.indexOf("scripts/mar.sh $signed"));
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

  // Fake gh (logs every call, "downloads" the fixture) and fake Apple tools (log their arguments, fail on request).
  const fakes = (root: string) => {
    mkdirSync(`${root}/bin`);
    const put = (n: string, body: string) => { writeFileSync(`${root}/bin/${n}`, `#!/bin/sh\n${body}\n`); chmodSync(`${root}/bin/${n}`, 0o755); };
    put("gh", `echo "gh $@" >> ${root}/calls.log
case "$1" in
  api) case "$*" in *DELETE*) ;; */artifacts*) echo 42 ;; *) printf '%b\\n' "\${FAKE_RUN:-${GOOD_RUN}}" ;; esac ;;
  run) while [ $# -gt 0 ]; do [ "$1" = -D ] && cp -R ${root}/from "$2"; shift; done ;;
esac`);
    for (const n of ["codesign", "xcrun", "spctl"]) put(n, `echo "${n} $@" >> ${root}/calls.log\n[ "$FAKE_FAIL" = ${n} ] && exit 1\nexit 0`);
    return `${root}/bin:${process.env.PATH}`;
  };
  const ID = "Developer ID Application: Someone (ABCDE12345)";
  const calls = (root: string) => readFileSync(`${root}/calls.log`, "utf8").trim().split("\n");

  it("Apple branch on a good build: checks the DMG, pins the Team ID, then deletes the artifacts last", () => {
    const root = fixture();
    const r = finish(root, { PATH: fakes(root), RESSAC_SIGN_IDENTITY: ID }, ["123"]);
    expect(r.status, r.stderr).toBe(0);
    const log = calls(root);
    expect(log.some((l) => l.startsWith("xcrun stapler validate"))).toBe(true);
    expect(log.some((l) => l.startsWith("spctl -a -t open"))).toBe(true);
    expect(log.some((l) => l.startsWith("spctl -a -t exec"))).toBe(true);
    expect(log.some((l) => l.startsWith("codesign --verify --deep --strict"))).toBe(true);
    expect(log.some((l) => l.includes('-R=anchor apple generic and certificate leaf[subject.OU] = "ABCDE12345"'))).toBe(true);
    expect(existsSync(`${root}/dist/update.xml`)).toBe(true);
    const del = log.filter((l) => l.includes("DELETE"));
    expect(del).toHaveLength(1);
    expect(log[log.length - 1]).toContain("DELETE");
  });

  it.each(["xcrun", "spctl", "codesign"])("never deletes the artifacts when %s refuses", (tool) => {
    const root = fixture();
    const r = finish(root, { PATH: fakes(root), RESSAC_SIGN_IDENTITY: ID, FAKE_FAIL: tool }, ["123"]);
    expect(r.status).not.toBe(0);
    expect(calls(root).join("\n")).not.toContain("DELETE");
    expect(existsSync(`${root}/dist/update.xml`)).toBe(false);
  });

  it.each([
    ["another branch", ".github/workflows/release.yml\\twip\\tRelease v1.2.3\\tsuccess", 1],
    ["a -ci run", ".github/workflows/release.yml\\tmain\\tRelease v1.2.3-ci4\\tsuccess", 1],
    ["a failed run, even with RESSAC_FINISH_ALLOW_CI", ".github/workflows/release.yml\\tmain\\tRelease v1.2.3\\tfailure", 0],
    ["another version, even with RESSAC_FINISH_ALLOW_CI", ".github/workflows/release.yml\\tmain\\tRelease v1.2.4-ci1\\tsuccess", 0],
  ])("refuses %s before downloading; RESSAC_FINISH_ALLOW_CI=1 lets the allowed ones through", (_, run, allowed) => {
    const root = fixture();
    const r = finish(root, { PATH: fakes(root), RESSAC_SIGN_IDENTITY: ID, FAKE_RUN: run }, ["123"]);
    expect(r.status).not.toBe(0);
    expect(calls(root).join("\n")).not.toContain("gh run download");
    if (allowed) expect(r.stderr).toContain("RESSAC_FINISH_ALLOW_CI=1");
    rmSync(`${root}/calls.log`);
    const ci = finish(root, { PATH: `${root}/bin:${process.env.PATH}`, RESSAC_SIGN_IDENTITY: ID, FAKE_RUN: run, RESSAC_FINISH_ALLOW_CI: "1" }, ["123"]);
    expect(ci.status === 0, ci.stderr).toBe(!!allowed);
  });

  it("refuses without a Developer ID identity to take the Team ID from", () => {
    const root = fixture();
    const r = finish(root, { PATH: fakes(root), RESSAC_SIGN_IDENTITY: "-" }, ["123"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("RESSAC_SIGN_IDENTITY");
  });

  it("ignores RESSAC_FINISH_SKIP_APPLE without RESSAC_FINISH_FROM: the Apple checks run", () => {
    const root = fixture();
    // Real Apple tools: the fixture DMG is not notarized. Only gh is faked.
    mkdirSync(`${root}/bin`);
    writeFileSync(`${root}/bin/gh`, `#!/bin/sh
echo "gh $@" >> ${root}/calls.log
case "$1" in
  api) case "$*" in *DELETE*) ;; */artifacts*) echo 42 ;; *) printf '%b\\n' "\${FAKE_RUN:-${GOOD_RUN}}" ;; esac ;;
  run) while [ $# -gt 0 ]; do [ "$1" = -D ] && cp -R ${root}/from "$2"; shift; done ;;
esac
`);
    chmodSync(`${root}/bin/gh`, 0o755);
    const r = finish(root, { RESSAC_FINISH_SKIP_APPLE: "1", RESSAC_SIGN_IDENTITY: ID, PATH: `${root}/bin:${process.env.PATH}` }, ["123"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("not notarized");
    expect(existsSync(`${root}/dist/update.xml`)).toBe(false);
    expect(readFileSync(`${root}/calls.log`, "utf8")).not.toContain("DELETE");
  });
});
