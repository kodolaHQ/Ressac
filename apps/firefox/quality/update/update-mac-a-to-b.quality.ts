import { type ChildProcess, execFile, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Marionette } from "../../e2e/marionette.ts";
import { journey } from "../results.ts";
import { CLONE_PREFIX, serveFeed, stale } from "../tart.ts";

// Card journeys/update/update-mac-a-to-b.md, in a throwaway clone of the `ressac-test` VM: install A (previous release DMG),
// point AppUpdateURL at a plain-http feed on the Mac serving B (dist's update.xml + MAR), force the check under Marionette,
// wait for the staged update, restart, then B's version and build, a valid signature, no read-only file.
// Not checked: the update card's texts and buttons, the profile's tabs/spaces/permissions kept, « Nouveautés ».
const run = promisify(execFile);
const VM = "ressac-test";
const APP = "/Applications/Ressac.app";
const STATUS = "~/Library/Caches/Mozilla/updates/Applications/Ressac/updates/0/update.status";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe().catch(() => undefined);
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`${what} : pas en ${ms / 1000} s`);
    await wait(3000);
  }
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

journey("update/update-mac-a-to-b", "update", { timeout: 20 * 60_000, tier: "release" }, async () => {
  const a = process.env.RESSAC_QUALITY_UPDATE_A;
  const b = process.env.RESSAC_QUALITY_UPDATE_B;
  if (!a || !b) return "RESSAC_QUALITY_UPDATE_A / _B non définis (passe par quality:release)";
  const xml = fs.readFileSync(path.join(b, "update.xml"), "utf8");
  const version = /displayVersion="([^"]+)"/.exec(xml)?.[1];
  const buildID = /buildID="([^"]+)"/.exec(xml)?.[1];
  const marUrl = /<patch [^>]*URL="([^"]+)"/.exec(xml)?.[1];
  if (!version || !buildID || !marUrl) throw new Error(`update.xml illisible dans ${b}`);
  const mar = path.join(b, path.basename(marUrl));
  if (!fs.existsSync(mar)) throw new Error(`MAR absent : ${mar}`);

  // Only our own leftovers go (stale() never names ressac-test or an image).
  for (const name of stale((await run("tart", ["list"])).stdout)) {
    await run("tart", ["stop", name]).catch(() => {});
    await run("tart", ["delete", name]);
  }
  const clone = `${CLONE_PREFIX}${Date.now()}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-update-"));
  const askpass = path.join(tmp, "askpass");
  // The VM's stock admin password (Tart images), not a secret.
  fs.writeFileSync(askpass, "#!/bin/sh\necho admin\n", { mode: 0o700 });
  const env = { ...process.env, SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: "force" };
  const opts = ["-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=10"];
  let vm: ChildProcess | undefined;
  let tunnel: ChildProcess | undefined;
  let feed: Awaited<ReturnType<typeof serveFeed>> | undefined;
  let m: Marionette | undefined;
  try {
    await run("tart", ["clone", VM, clone]);
    vm = spawn("tart", ["run", "--no-graphics", clone], { stdio: "ignore" });
    const ip = (await run("tart", ["ip", clone, "--wait", "180"])).stdout.trim();
    const host = `admin@${ip}`;
    const ssh = async (script: string) => (await run("ssh", [...opts, host, script], { env, maxBuffer: 1 << 24 })).stdout.trim();
    await until("ssh dans le clone", 180_000, () => ssh("echo ok"));

    // The bridge exists now: the feed points its MAR at itself.
    feed = await serveFeed(tmp, 0);
    fs.symlinkSync(mar, path.join(tmp, path.basename(mar)));
    fs.writeFileSync(path.join(tmp, "update.xml"), xml.replace(marUrl, `${feed.url}/${path.basename(mar)}`));
    await run("scp", [...opts, "-q", a, `${host}:a.dmg`], { env });
    await ssh(
      [
        "set -e",
        "pkill -x ressac || true",
        "m=$(mktemp -d); hdiutil attach -nobrowse -readonly -mountpoint $m ~/a.dmg >/dev/null",
        `rm -rf ${APP}; ditto $m/*.app ${APP}; hdiutil detach $m -quiet; rm ~/a.dmg`,
        "rm -rf ~/Library/Caches/Mozilla/updates/Applications/Ressac",
        `echo admin | sudo -S defaults write /Library/Preferences/fr.ressac.browser AppUpdateURL ${feed.url}/update.xml 2>/dev/null`,
        "echo admin | sudo -S defaults write /Library/Preferences/fr.ressac.browser EnterprisePoliciesEnabled -bool true 2>/dev/null",
        `for p in ~/Library/Application\\ Support/Ressac/Profiles/*/(N); do echo 'user_pref("ressac.telemetry.enabled", false);' >> "$p/user.js"; done`,
      ].join("\n"),
    );
    // Launched from ssh into the auto-logged-in GUI session; --allow-downgrade: the clone's profile last ran a newer build.
    const launch = () =>
      ssh(`(MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1 MOZ_CRASHREPORTER_DISABLE=1 nohup ${APP}/Contents/MacOS/ressac --marionette --allow-downgrade > /tmp/ressac.log 2>&1 &)`);
    const port = await freePort();
    tunnel = spawn("ssh", [...opts, "-N", "-L", `${port}:127.0.0.1:2828`, host], { env, stdio: "ignore" });
    const connect = () =>
      until("Marionette dans le clone", 120_000, async () => {
        const c = await Marionette.connect(port);
        try {
          await c.command("WebDriver:NewSession", {});
          await c.setContext("chrome");
          return c;
        } catch (e) {
          c.close();
          throw e;
        }
      });

    await launch();
    m = await connect();
    const before = await ssh(`plutil -extract CFBundleShortVersionString raw ${APP}/Contents/Info.plist`);
    if (before === version) throw new Error(`A est déjà en ${version}`);
    // Marionette disables updates (app.update.disabledForTesting): turned back on, then a forced check and download.
    await m.command("WebDriver:SetTimeouts", { script: 300_000 });
    const got = await m.execute<string>(`return (async () => {
      Services.prefs.setBoolPref("app.update.disabledForTesting", false);
      const checker = Cc["@mozilla.org/updates/update-checker;1"].getService(Ci.nsIUpdateChecker);
      const aus = Cc["@mozilla.org/updates/update-service;1"].getService(Ci.nsIApplicationUpdateService);
      const r = await checker.checkForUpdates(Ci.nsIUpdateChecker.FOREGROUND_CHECK).result;
      if (!r.succeeded) return "contrôle échoué (" + (r.request?.status ?? "?") + ")";
      const u = await aus.selectUpdate(r.updates);
      if (!u) return "aucune mise à jour proposée";
      await aus.downloadUpdate(u);
      return "ok " + u.displayVersion;
    })();`);
    if (got !== `ok ${version}`) throw new Error(`mise à jour : ${got}`);
    await until("update.status « applied »", 300_000, async () => ((await ssh(`cat ${STATUS}`)) === "applied" ? true : undefined));

    // As the spike that saw it work: SIGTERM, not a Marionette quit.
    m.close();
    m = undefined;
    await ssh("pkill -x ressac || true");
    await until("Ressac A quitté", 60_000, async () => ((await ssh("pgrep -x ressac || echo gone")) === "gone" ? true : undefined));
    await launch();
    m = await connect();
    const [after, build] = [await ssh(`plutil -extract CFBundleShortVersionString raw ${APP}/Contents/Info.plist`), await m.execute<string>("return Services.appinfo.appBuildID")];
    if (after !== version || build !== buildID) throw new Error(`après relance : ${after} (${build}), attendu ${version} (${buildID}) ; update.status ${await ssh(`cat ${STATUS} 2>&1; tail -5 /tmp/ressac.log`)}`);
    const checks = await ssh(`codesign --verify --deep --strict ${APP} 2>&1 && echo signed; echo "ro=$(find ${APP} ! -perm -u+w | wc -l | tr -d ' ')"`);
    if (!checks.includes("signed")) throw new Error(`codesign : ${checks}`);
    if (!checks.endsWith("ro=0")) throw new Error(`fichiers en lecture seule dans l'app : ${checks}`);
  } finally {
    await m?.command("Marionette:Quit", { flags: ["eForceQuit"] }).catch(() => {});
    m?.close();
    tunnel?.kill();
    await feed?.close();
    await run("tart", ["stop", clone]).catch(() => {});
    vm?.kill();
    await run("tart", ["delete", clone]).catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
