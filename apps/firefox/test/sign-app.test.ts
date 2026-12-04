import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    // 16 KB pages wherever it signs (an Intel CI Mac defaults to 4 KB).
    const info = spawnSync("codesign", ["-dvvvv", `${app}/Contents/MacOS/helper`], { encoding: "utf8" }).stderr;
    expect(info).toContain("Page size=16384");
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

  // The bundled host's Mach-Os, as package.sh copies them.
  const hostBins = [
    "node",
    "node_modules/node-pty/prebuilds/darwin-arm64/pty.node",
    "node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper",
    "llama/llama-server",
    "llama/libllama.1.dylib",
    "vm/bin/limactl",
    "vm/libexec/lima/lima-driver-ressac-vz",
    "vm/podman",
  ];
  const withHost = () => {
    const f = fixture();
    for (const b of hostBins) {
      const p = `${f.app}/Contents/Resources/ressac-host/${b}`;
      mkdirSync(path.dirname(p), { recursive: true });
      copyFileSync("/bin/ls", p);
    }
    return f;
  };

  it("signs the bundled host when every host binary is there", () => {
    const { app, signing } = withHost();
    const r = signApp(app, signing);
    expect(r.status, r.stderr).toBe(0);
    for (const b of hostBins) execFileSync("codesign", ["-v", `${app}/Contents/Resources/ressac-host/${b}`]);
  });

  it("refuses a stray Mach-O under the host", () => {
    const { app, signing } = withHost();
    copyFileSync("/bin/ls", `${app}/Contents/Resources/ressac-host/foo.node`);
    const r = signApp(app, signing);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("ressac-host/foo.node");
    expect(r.stderr).toContain("not in the signing map");
  });

  it("refuses a host missing one of its binaries", () => {
    const { app, signing } = withHost();
    rmSync(`${app}/Contents/Resources/ressac-host/vm/podman`);
    const r = signApp(app, signing);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("ressac-host/vm/podman");
  });

  it("refuses when a file cannot be read (it could hide a Mach-O)", () => {
    const { app, signing } = fixture();
    copyFileSync("/bin/ls", `${app}/Contents/MacOS/hidden`);
    chmodSync(`${app}/Contents/MacOS/hidden`, 0);
    const r = signApp(app, signing);
    chmodSync(`${app}/Contents/MacOS/hidden`, 0o644);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("hidden");
  });
});
