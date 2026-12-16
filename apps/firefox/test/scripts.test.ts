import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";

const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { scripts: Record<string, string> };

describe("package scripts", () => {
  it("builds the three bundles before surfer import, build and build:ui", () => {
    for (const s of ["engine:import", "build", "build:ui"]) expect(scripts[s]).toMatch(/^zsh scripts\/ui\.sh && /);
    expect(readFileSync(new URL("../scripts/ui.sh", import.meta.url), "utf8")).toMatch(/for mode in sidebar window store agent actor/);
  });

  it("prunes dangling links before surfer import", () => {
    expect(scripts["engine:import"]).toMatch(/ui\.sh && zsh scripts\/engine\.sh prune && zsh scripts\/env\.sh surfer set brand ressac && zsh scripts\/env\.sh surfer import$/);
  });

  it("sets the brand in every checkout before importing or building (surfer keeps it in the untracked .surfer/)", () => {
    for (const s of ["engine:import", "build", "build:ui"]) expect(scripts[s]).toMatch(/surfer set brand ressac && zsh scripts\/env\.sh surfer (import|build)/);
  });
});

describe("agent scaffolding", () => {
  it("builds the agent panel and the page actor", () => {
    const ui = readFileSync(new URL("../scripts/ui.sh", import.meta.url), "utf8");
    const jar = readFileSync(new URL("../src/browser/base/content/ressac/jar.inc.mn", import.meta.url), "utf8");
    for (const m of ["agent", "actor"]) expect(ui).toMatch(new RegExp(`\\b${m}\\b`));
    for (const f of ["agent.html", "agent.js", "agent.css", "page-actor.sys.mjs"]) expect(jar).toContain(`content/ressac/${f})`);
  });

  it("copies the page actor into the build: the content sandbox cannot follow a link into a checkout", () => {
    const jar = readFileSync(new URL("../src/browser/base/content/ressac/jar.inc.mn", import.meta.url), "utf8");
    expect(jar).toMatch(/^\*\s+content\/browser\/ressac\/page-actor\.sys\.mjs/m);
    // `*` runs Mozilla's preprocessor: it needs one directive, and any other line starting with # would be read as one.
    const built = new URL("../src/browser/base/content/ressac/page-actor.sys.mjs", import.meta.url);
    if (existsSync(built)) expect(readFileSync(built, "utf8").match(/^\s*#.*$/gm)).toEqual(["#define RESSAC_PAGE_ACTOR"]);
  });
});

describe("engine.sh prune", () => {
  it("removes only dangling links into a Ressac checkout, and only under src/'s directories", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ressac-prune-"));
    mkdirSync(path.join(root, "scripts"));
    mkdirSync(path.join(root, "src/browser"), { recursive: true });
    copyFileSync(new URL("../scripts/engine.sh", import.meta.url), path.join(root, "scripts/engine.sh"));
    const dir = path.join(root, "engine/browser/base");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(root, "real.txt"), "");
    const gone = "/nowhere/Ressac/.claude/worktrees/old/apps/firefox/src/browser/base/x.js";
    symlinkSync(gone, path.join(dir, "dangling-ours"));
    symlinkSync("/nowhere/other/file", path.join(dir, "dangling-other"));
    symlinkSync(path.join(root, "real.txt"), path.join(dir, "alive"));
    execFileSync("zsh", [path.join(root, "scripts/engine.sh"), "prune"]);
    const exists = (p: string) => existsSync(p) || (() => { try { return !!lstatSync(p); } catch { return false; } })();
    expect(exists(path.join(dir, "dangling-ours"))).toBe(false);
    expect(exists(path.join(dir, "dangling-other"))).toBe(true);
    expect(exists(path.join(dir, "alive"))).toBe(true);
  });

  it("also removes live links into another checkout, so surfer import relinks every file to this one", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ressac-prune-"));
    mkdirSync(path.join(root, "scripts"));
    mkdirSync(path.join(root, "src/browser"), { recursive: true });
    copyFileSync(new URL("../scripts/engine.sh", import.meta.url), path.join(root, "scripts/engine.sh"));
    const dir = path.join(root, "engine/browser/base");
    mkdirSync(dir, { recursive: true });
    const other = mkdtempSync(path.join(os.tmpdir(), "ressac-main-"));
    mkdirSync(path.join(other, "apps/firefox/src"), { recursive: true });
    writeFileSync(path.join(other, "apps/firefox/src/x.js"), "");
    writeFileSync(path.join(root, "src/browser/y.js"), "");
    symlinkSync(path.join(other, "apps/firefox/src/x.js"), path.join(dir, "other-checkout"));
    symlinkSync(path.join(realpathSync(root), "src/browser/y.js"), path.join(dir, "this-checkout"));
    execFileSync("zsh", [path.join(root, "scripts/engine.sh"), "prune"]);
    const exists = (p: string) => { try { return !!lstatSync(p); } catch { return false; } };
    expect(exists(path.join(dir, "other-checkout"))).toBe(false);
    expect(exists(path.join(dir, "this-checkout"))).toBe(true);
  });
});

const script = (name: string) => readFileSync(new URL(`../scripts/${name}`, import.meta.url), "utf8");
const finder = (sh: string) => (s: string) => {
  const i = sh.indexOf(s);
  expect(i, s).toBeGreaterThan(-1);
  return i;
};

describe("package.sh chains stage.sh, sign.sh and mar.sh", () => {
  const sh = script("package.sh");
  const at = finder(sh);

  it("`package` still runs package.sh, which runs the three in order and ends on the same Done line", () => {
    expect(scripts.package).toBe("zsh scripts/env.sh zsh scripts/package.sh");
    expect(at("read_update_key")).toBeLessThan(at("zsh scripts/stage.sh"));
    expect(at("zsh scripts/stage.sh")).toBeLessThan(at("zsh scripts/sign.sh"));
    expect(at("zsh scripts/sign.sh")).toBeLessThan(at("zsh scripts/mar.sh $app"));
    expect(sh.trimEnd().split("\n").at(-1)).toBe('step "Done: $app_dir/dist/Ressac-$version.dmg"');
  });

  // Every check of package.sh before the split (git show main:apps/firefox/scripts/package.sh), each still made
  // by one of the three scripts or a helper they source.
  const checks = [
    "no version in package.json",
    "RESSAC_SENTRY_DSN is not a valid Sentry DSN",
    "RESSAC_UPDATE_KEY must be 24 to 64 lowercase letters or digits",
    "dead feeds in the catalogue (shared/feed-catalogue.ts); RESSAC_SKIP_FEED_CHECK=1 skips the check",
    "the build did not run (unimported patches? run engine:import first)",
    "mach package did not stage $staged",
    "$icon in the app differs from configs/branding/ressac (copy it into engine/browser/branding/ressac, or run engine:import, then package again)",
    "test files in the staged app:\\n$dev_files",
    "old-name files in the staged app (stale build products, delete them from the object directory's dist/bin):\\n$old_files",
    "application.ini still points at Mozilla's crash server (mozconfig MOZ_CRASHREPORTER_URL)",
    "could not download $node_tar",
    "$node_tar does not match its SHA-256, delete it from $node_cache and retry",
    "could not fetch llama-server",
    "could not fetch Lima or Podman",
    "could not build the VM driver",
    "no change list in vm-driver/README.md",
    "go list could not read the VM driver's modules",
    "no Go module listed for the VM driver",
    "no licence file for the Go module $mod_path $mod_version in $mod_dir",
    "no LICENSE in Go $go_version",
    "no arm64 url in host/machine.ts VM_IMAGES",
    "kernel resources not copied",
    "empty third-party license list",
    "could not set the crash ServerURL in application.ini",
    "could not disable the crash reporter in application.ini",
    "build-machine paths ($leak_paths) found in:\\n$leaks",
    "the staged app still disables updates (Contents/Resources/distribution)",
    "could not write the update feed policy",
    // mach macos-sign is gone: sign_app signs from the committed map.
    "sign_app failed",
    "codesign --verify failed",
    "the VM driver lost its virtualization entitlement",
    "the MAR key's password was not read (keychain prompt denied?): no update archive, nothing packaged",
    "pk12util could not import $mar_p12",
    "make_full_update.sh failed",
    "signmar could not sign the update archive",
    "the update archive's signature does not verify",
    "expected one build ID in Contents/MacOS/ressac, found ${#build_ids}",
    "could not build the DMG",
    // The profile or the API key, whichever notarized.
    "notarization refused, see: xcrun notarytool log <id> ",
    "Gatekeeper rejects the DMG",
  ];
  const all = ["stage.sh", "sign.sh", "mar.sh", "package-env.sh", "vm-tools.sh"].map(script).join("\n");
  it.each(checks)("still checks: %s", (msg) => expect(all).toContain(msg));
});

describe("stage.sh", () => {
  const sh = script("stage.sh");
  const at = finder(sh);

  it("uses the portable helpers, never a Mac-only command (it runs on the Linux runner)", () => {
    const code = sh.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
    expect(code).not.toMatch(/sed -i ''|shasum|stat -f|\bditto\b|codesign|plutil/);
    expect(sh).toContain("sha256_check $node_sha256 $node_cache/$node_tar");
    expect(sh).toContain("copy_tree $staged $app");
    expect(sh).toContain("leaks=$(leak_check $app $leak_paths) || leak_rc=$?");
    expect(sh).toContain('fail "the leak check could not run on $app"');
    const env = (ci: boolean) =>
      execFileSync("zsh", ["-c", 'source scripts/package-env.sh >/dev/null 2>&1; print -rl -- $leak_paths'], {
        env: { ...process.env, GITHUB_ACTIONS: ci ? "true" : "" },
      }).toString().trim().split("\n");
    expect(env(false)).toEqual([process.env.HOME, path.resolve(__dirname, "../../..")]);
    expect(env(true)).toEqual([path.resolve(__dirname, "../../..")]);
  });

  it("leaves the app unsigned and without policies.json", () => {
    expect(sh).toContain("rm -f $res/distribution/policies.json");
    expect(sh).not.toContain("AppUpdateURL");
    expect(sh).not.toContain("sign_app");
  });

  it("builds the driver and copies it with its licences where host.ts looks for it, unless RESSAC_SKIP_DRIVER", () => {
    const skip = at('if [[ -z ${RESSAC_SKIP_DRIVER:-} ]]; then\n  step "lima-driver-ressac-vz"');
    expect(skip).toBeLessThan(at("build_vm_driver $node_cache/vm-tools"));
    expect(at("build_vm_driver $node_cache/vm-tools")).toBeLessThan(at("cp $node_cache/vm-tools/ressac-vz/lima-driver-ressac-vz $host/vm/libexec/lima/lima-driver-ressac-vz"));
    expect(sh).toMatch(/if \[\[ -z \$\{RESSAC_SKIP_DRIVER:-\} \]\]; then\n(  #.*\n)*  mkdir -p \$host\/vm\/libexec\/lima\n  cp .*\n  driver_licences \$host\/LICENSES \$node_cache\/vm-tools/);
  });
});

describe("package-appimage.sh", () => {
  const sh = script("package-appimage.sh");
  it("AppRun keeps one profile: the AppImage mounts in a new folder at each launch, which Gecko would take for a new install", () => {
    expect(sh).toMatch(/cat > \$appdir\/AppRun <<'APPRUN'\n#!\/bin\/sh\n(#.*\n)*export MOZ_LEGACY_PROFILES=1\nexec /);
  });
});

describe("package-windows.sh", () => {
  const sh = script("package-windows.sh");
  it("builds one installer, the one release:publish sends to GitHub: English wizard, the app inside speaks every language", () => {
    expect(sh).toContain("installer=$app_dir/dist/Ressac-$version-win64-setup.exe");
    expect(sh).toContain("make -C $nsis stage_installer AB_CD=en-US");
    expect(sh).not.toMatch(/for locale in/);
    expect(sh).toContain("./mach package-multi-locale --locales en-US $locales");
  });
});

describe("vm-tools.sh driver_licences", () => {
  const sh = script("vm-tools.sh");
  it("ships Lima's NOTICE and the driver's notice and third-party licences", () => {
    expect(sh).toContain("install -m 644 $cache/gomod/github.com/lima-vm/lima/v2@v$lima_version/NOTICE $out/lima-NOTICE");
    // One function for the Mac's driver (vz, the default) and Windows' (hcs, package-windows.sh).
    expect(sh).toContain("name=${3:-vz}");
    expect(sh).toContain("$out/lima-driver-ressac-$name-NOTICE.txt");
    expect(sh).toContain("$out/lima-driver-ressac-$name-THIRD-PARTY.txt");
    expect(sh).toContain("go list -deps -f");
  });
});

describe("sign.sh", () => {
  const sh = script("sign.sh");
  const at = finder(sh);

  it("signs from this checkout's map: the test hook is cleared", () => {
    expect(at("unset RESSAC_SIGNING_DIR")).toBeLessThan(at("source $app_dir/scripts/sign-app.sh"));
    expect(sh).toContain("sign_app $app ${identity:--} || fail");
  });

  it("drops the dev update policy and regenerates precomplete before signing", () => {
    const signing = at('step "Signing"');
    expect(at("rm -f $res/distribution/policies.json")).toBeLessThan(signing);
    expect(at("grep -rq DisableAppUpdate $res/distribution")).toBeLessThan(signing);
    expect(at("python3 $app_dir/scripts/createprecomplete.py")).toBeLessThan(signing);
  });

  it("points the app's update feed at the secret folder through the AppUpdateURL policy, after the dev policy is gone and before signing", () => {
    const feed = at('feed="https://updates.getressac.app/updates/$update_key/browser/Darwin_aarch64-gcc3/ressac/update.xml"');
    expect(at("rm -f $res/distribution/policies.json")).toBeLessThan(feed);
    expect(feed).toBeLessThan(at('step "Signing"'));
    expect(sh).toContain('{\\"policies\\": {\\"AppUpdateURL\\": \\"$feed\\"}}');
    expect(sh).not.toContain("[AppUpdate\\]");
    expect(script("package-env.sh")).toContain("[[ -z $update_key || $update_key =~ '^[a-z0-9]{24,64}$' ]]");
  });

  it("places the VM driver and its licences from RESSAC_VM_DRIVER_DIR when the app lacks them, before signing", () => {
    expect(at("cp $src/lima-driver-ressac-vz $driver")).toBeLessThan(at('step "Signing"'));
    expect(sh).toContain("for f in $driver_files; do cp $src/$f $host/LICENSES/$f; done");
    expect(at("leaks=$(leak_check $src $leak_paths) || leak_rc=$?")).toBeLessThan(at("cp $src/lima-driver-ressac-vz $driver"));
  });

  it("fails unless the shipped driver carries the virtualization entitlement, after verify and before the DMG", () => {
    const check = at("ents=$(codesign -d --entitlements - $driver 2>/dev/null)");
    expect(sh).toContain('[[ $ents == *com.apple.security.virtualization* ]] || fail "the VM driver lost its virtualization entitlement"');
    expect(check).toBeGreaterThan(at("codesign --verify --deep --strict $app"));
    expect(check).toBeLessThan(at('step "DMG"'));
  });

  it("notarizes with the keychain profile or the API key", () => {
    expect(sh).toContain("notary=(--keychain-profile $RESSAC_NOTARY_PROFILE)");
    expect(sh).toContain("notary=(--key $RESSAC_NOTARY_KEY --key-id $RESSAC_NOTARY_KEY_ID --issuer $RESSAC_NOTARY_ISSUER)");
    expect(at("xcrun notarytool submit $dmg $notary --wait")).toBeLessThan(at("xcrun stapler staple $dmg"));
  });

  it("removes a stale MAR and update.xml before making the DMG (publish pairs them)", () => {
    expect(at("rm -f $app_dir/dist/update.xml $app_dir/dist/Ressac-$version.mar $app_dir/dist/Ressac-$version.dmg")).toBeLessThan(at("make_dmg"));
  });
});

describe("sign-app.sh driver", () => {
  const sh = script("sign-app.sh");
  it("signs the driver with the virtualization entitlement, and the ad hoc pass keeps nested entitlements", () => {
    expect(sh).toMatch(/--entitlements \$_sign_app_scripts\/limactl-entitlements\.plist --sign \$identity \$h\/vm\/libexec\/lima\/lima-driver-ressac-vz/);
    expect(sh).toContain("codesign --force --deep --preserve-metadata=entitlements --sign - $app");
  });
});

describe("mar.sh update archive", () => {
  const sh = script("mar.sh");
  const at = finder(sh);

  it("builds, signs and verifies the full MAR, then writes update.xml", () => {
    const full = at("make_full_update.sh");
    const sign = at("-n ressac-mar -s");
    const check = at("signmar -D $certs/dep1.der -v $mar");
    const xml = at("scripts/update-xml.mjs");
    expect(full).toBeLessThan(sign);
    expect(sign).toBeLessThan(check);
    expect(check).toBeLessThan(xml);
    expect(sh).toContain("warning: no MAR key or no RESSAC_UPDATE_KEY, packaging without an update archive");
    expect(sh).toContain("update-xml.mjs $mar $res/application.ini $version $update_key ${build_ids[1]}");
    expect(sh).toContain("strings -a $app/Contents/MacOS/ressac | grep -xE '20[0-9]{12}'");
  });

  it("a MAR whose signature verifies with neither certificate is deleted and fails the build", () => {
    const line = sh.split("\n").find((l) => l.includes("signmar -D $certs/dep1.der -v $mar"));
    expect(line?.trim()).toMatch(/\|\| \{ rm -f \$mar; fail "the update archive's signature does not verify" \}$/);
  });

  it("hands the MAR key password to pk12util in a mode-600 file, never on its command line", () => {
    expect(sh).not.toMatch(/pk12util[^\n]*-W/);
    expect(at("umask 077")).toBeLessThan(at("pk12util -i $mar_p12 -d $db -w $tmp/mar-pw"));
  });

  it("never deletes the DMG sign.sh made before it", () => {
    expect(sh).toContain("rm -f $app_dir/dist/update.xml $app_dir/dist/Ressac-$version.mar\n");
    expect(sh).not.toMatch(/rm -f[^\n]*\.dmg/);
  });
});

describe("vm-tools.sh driver build", () => {
  const sh = script("vm-tools.sh");
  it("pins Go by version and SHA-256 and builds offline-safe", () => {
    expect(sh).toMatch(/^go_version=1\.26\.12$/m);
    expect(sh).toContain("8b4ad658d0e26c675a8ea1577dd19720e0abaa71d1b74745fb780e271889674d");
    expect(sh).toContain("GOTOOLCHAIN=local");
    expect(sh).toMatch(/-mod=readonly/);
  });
  it("signs the macOS driver (ressac-vz) with the virtualization entitlement and stamps its source hash", () => {
    // The binary is lima-driver-ressac-<name>, signed (before its move to that name) only when it is the vz one.
    expect(sh).toContain("local bin=$out/lima-driver-ressac-$name");
    expect(sh).toMatch(/if \[\[ \$name == vz \]\]; then\n\s+codesign --force --sign - --entitlements \S+limactl-entitlements\.plist \$bin\.part/);
    expect(sh).toContain("-X main.version=$lima_version-ressac-$sum");
    // A Go security release alone rebuilds the driver.
    expect(sh).toContain("sum=$(cd $src && { print -r -- $go_version; find .");
    expect(sh).toMatch(/^lima_version=2\.3\.0$/m);
  });
});

describe("cross-compiling config", () => {
  const mozconfig = script("../configs/macos/mozconfig");
  const [native, cross] = mozconfig.split(/^else$/m);
  it("keeps the 27.2 SDK outside RESSAC_CROSS and bootstraps the SDK only inside it", () => {
    expect(native).toContain("--with-macos-sdk=/Library/Developer/CommandLineTools/SDKs/MacOSX27.2.sdk");
    expect(native).not.toContain("enable-bootstrap");
    expect(cross).toContain("--enable-bootstrap=-sccache");
    expect(cross).not.toContain("with-macos-sdk");
  });
  it("exports MACOS_SDK_DIR only on Darwin", () => {
    const sh = script("env.sh");
    const darwin = sh.slice(sh.indexOf("if [[ $(uname -s) == Darwin ]]; then"), sh.indexOf("\nelse\n"));
    expect(darwin).toMatch(/^  export MACOS_SDK_DIR=/m);
    expect(sh.match(/MACOS_SDK_DIR=/g)).toHaveLength(1);
  });
  it("cross-tools.sh refuses Darwin and installs cctools and the Rust target", () => {
    const sh = script("cross-tools.sh");
    expect(sh).toMatch(/uname\) != Darwin .*Linux only/);
    expect(sh).toContain("linux64-cctools-port");
    expect(sh).toContain("rustup target add aarch64-apple-darwin");
  });
});

describe("runner-job-started.sh", () => {
  const hook = fileURLToPath(new URL("../scripts/runner-job-started.sh", import.meta.url));
  const main = "kodolaHQ/Ressac/.github/workflows/release.yml@refs/heads/main";
  it.each([
    [main, "workflow_dispatch", 0],
    [main, "push", 1],
    ["kodolaHQ/Ressac/.github/workflows/release.yml@refs/heads/wip", "workflow_dispatch", 1],
    ["kodolaHQ/Ressac/.github/workflows/evil.yml@refs/pull/1/merge", "pull_request", 1],
    ["", "", 1],
  ])("%s (%s) → exit %i", (ref, event, code) => {
    const r = spawnSync("bash", [hook], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", GITHUB_WORKFLOW_REF: ref, GITHUB_EVENT_NAME: event } });
    expect(r.status).toBe(code);
    if (code) expect(r.stderr).toContain("runs only");
  });
});
