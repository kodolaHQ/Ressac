import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = new URL("../scripts/sign-app.sh", import.meta.url).pathname;
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const listed = ["Contents/MacOS/ressac", "Contents/MacOS/helper", "Contents/MacOS/libfoo.dylib"];

// An app made of /bin/ls copies at the paths of a 3-line machos.txt, and a 1-group map giving one entitlement.
const fixture = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "sign-app-"));
  dirs.push(d);
  const app = `${d}/Test.app`;
  const signing = `${d}/signing`;
  mkdirSync(`${app}/Contents/MacOS`, { recursive: true });
  writeFileSync(`${app}/Contents/Info.plist`, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>ressac</string><key>CFBundleIdentifier</key><string>test.sign-app</string></dict></plist>
`);
  for (const p of listed) copyFileSync("/bin/ls", `${app}/${p}`);
  mkdirSync(`${signing}/entitlements`, { recursive: true });
  writeFileSync(`${signing}/machos.txt`, listed.join("\n") + "\n");
  writeFileSync(`${signing}/entitlements/test.plist`, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>
`);
  writeFileSync(`${signing}/map.json`, JSON.stringify({ groups: [{ deep: false, runtime: true, entitlements: "test.plist", globs: ["/Contents/MacOS/helper", "/"] }] }));
  return { app, signing };
};

const signApp = (app: string, signing: string) =>
  spawnSync("zsh", ["-c", `source ${script}; sign_app "$1" -`, "zsh", app], {
    encoding: "utf8",
    env: { ...process.env, RESSAC_SIGNING_DIR: signing },
  });

describe("sign_app", () => {
  it("signs every listed Mach-O and gives the group its entitlements", () => {
    const { app, signing } = fixture();
    const r = signApp(app, signing);
    expect(r.status, r.stderr).toBe(0);
    for (const p of listed) execFileSync("codesign", ["-v", `${app}/${p}`]);
    const ents = execFileSync("codesign", ["-d", "--entitlements", "-", "--xml", `${app}/Contents/MacOS/helper`], { encoding: "utf8" });
    expect(ents).toContain("com.apple.security.cs.allow-jit");
  });

  it("refuses a Mach-O the map does not list", () => {
    const { app, signing } = fixture();
    copyFileSync("/bin/ls", `${app}/Contents/MacOS/intruder`);
    const r = signApp(app, signing);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("intruder");
    expect(r.stderr).toContain("not in the signing map");
  });

  it("refuses when a listed Mach-O is missing (stale map)", () => {
    const { app, signing } = fixture();
    rmSync(`${app}/Contents/MacOS/libfoo.dylib`);
    const r = signApp(app, signing);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Contents/MacOS/libfoo.dylib");
    expect(r.stderr).toContain("signing-map.sh");
  });
});
