import { type ChildProcess, execFile, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { dispatch, state } from "../../e2e/firefox.ts";
import { Marionette } from "../../e2e/marionette.ts";
import { click, inUi } from "../../e2e/ui.ts";
import { takeLock } from "../lock.ts";
import { qualityRoot } from "../paths.ts";
import { journey } from "../results.ts";
import { CLONE_PREFIX, serveFeed, stale } from "../tart.ts";

// Card journeys/update/update-mac-a-to-b.md, in a throwaway clone of the `ressac-test` VM: install A (previous release DMG),
// point AppUpdateURL at a plain-http feed on the Mac serving B (dist's update.xml + MAR), then the user's path: Réglages ›
// À propos › « Rechercher une mise à jour », « Redémarrer maintenant » (Ressac reopens itself, without Marionette), then
// B's version and build, a valid signature, no read-only file.
// Not checked: the sidebar card's texts and « Plus tard », the background timer's download, the profile's
// tabs/spaces/permissions kept, « Nouveautés ».
const exec = promisify(execFile);
// Every command is bounded: the waits below stay under the journey's timeout, so the clone is always deleted.
const run = (cmd: string, args: string[], o: { env?: NodeJS.ProcessEnv; timeout?: number } = {}) => exec(cmd, args, { maxBuffer: 1 << 24, timeout: 120_000, ...o });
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

journey("update/update-mac-a-to-b", "update", { timeout: 45 * 60_000, tier: "release" }, async () => {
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

  // One clone run at a time on this Mac: stale() would otherwise delete a live clone of a concurrent run.
  fs.mkdirSync(qualityRoot(), { recursive: true });
  const unlock = takeLock(path.join(qualityRoot(), "update-vm.lock"));
  if (typeof unlock !== "function") return `un autre parcours de mise à jour tourne (pid ${unlock})`;
  // Only our own leftovers go (stale() never names ressac-test or an image).
  try {
    for (const name of stale((await run("tart", ["list"])).stdout)) {
      await run("tart", ["stop", name]).catch(() => {});
      await run("tart", ["delete", name]);
    }
  } catch (e) {
    unlock();
    throw e;
  }
  const clone = `${CLONE_PREFIX}${Date.now()}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-update-"));
  const askpass = path.join(tmp, "askpass");
  // The VM's stock admin password (Tart images), not a secret.
  fs.writeFileSync(askpass, "#!/bin/sh\necho admin\n", { mode: 0o700 });
  const env = { ...process.env, SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: "force" };
  const served = path.join(tmp, "feed");
  fs.mkdirSync(served);
  const opts = ["-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=10"];
  let vm: ChildProcess | undefined;
  let tunnel: ChildProcess | undefined;
  let feed: Awaited<ReturnType<typeof serveFeed>> | undefined;
  let m: Marionette | undefined;
  try {
    await run("tart", ["clone", VM, clone], { timeout: 300_000 });
    vm = spawn("tart", ["run", "--no-graphics", clone], { stdio: "ignore" });
    const ip = (await run("tart", ["ip", clone, "--wait", "180"], { timeout: 200_000 })).stdout.trim();
    const host = `admin@${ip}`;
    const ssh = async (script: string) => (await run("ssh", [...opts, host, script], { env })).stdout.trim();
    await until("ssh dans le clone", 180_000, () => ssh("echo ok"));

    // The bridge exists now: the feed points its MAR at itself.
    feed = await serveFeed(served, 0);
    fs.symlinkSync(mar, path.join(served, path.basename(mar)));
    fs.writeFileSync(path.join(served, "update.xml"), xml.replace(marUrl, `${feed.url}/${path.basename(mar)}`));
    await run("scp", [...opts, "-q", a, `${host}:a.dmg`], { env, timeout: 300_000 });
    await ssh(
      [
        "set -e",
        "pkill -x ressac || true",
        "m=$(mktemp -d); hdiutil attach -nobrowse -readonly -mountpoint $m ~/a.dmg >/dev/null",
        `rm -rf ${APP}; ditto $m/*.app ${APP}; hdiutil detach $m -quiet; rm ~/a.dmg`,
        "rm -rf ~/Library/Caches/Mozilla/updates/Applications/Ressac",
        `echo admin | sudo -S defaults write /Library/Preferences/fr.ressac.browser AppUpdateURL ${feed.url}/update.xml 2>/dev/null`,
        "echo admin | sudo -S defaults write /Library/Preferences/fr.ressac.browser EnterprisePoliciesEnabled -bool true 2>/dev/null",
        // Ressac's own relaunch after the update goes through `open`, without our variables: the GUI session gives it this one.
        "echo admin | sudo -S launchctl asuser $(id -u) launchctl setenv MOZ_CRASHREPORTER_DISABLE 1 2>/dev/null",
      ].join("\n"),
    );
    // ressac-test was shut down with Ressac open: at login the clone reopens it, and that instance relaunches itself through a
    // waiting /bin/sh (measured: pid at 12 s, a new one at ~20 s). One alive when ours starts holds the profile, ours hands
    // over and exits, no Marionette. So every Ressac process (relaunchers included) goes until none came back for 5 s.
    // ([R]: the pattern must not match the remote shell's own command line.)
    await until("aucun Ressac lancé par la session du clone", 90_000, async () =>
      (await ssh("pkill -f '[R]essac[.]app'; sleep 5; pgrep -f '[R]essac[.]app' >/dev/null && echo encore || echo calme")) === "calme" ? true : undefined,
    );
    // Telemetry off before any Ressac of ours starts (the self-started copy is gone now).
    await ssh(
      `for p in ~/Library/Application\\ Support/Ressac/Profiles/*/(N); do printf '%s\\n' 'user_pref("ressac.telemetry.enabled", false);' 'user_pref("app.update.disabledForTesting", false);' >> "$p/user.js"; done`,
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
      }).catch(async (e: Error) => {
        // Which link is missing: the GUI session, Ressac, its Marionette port, or our tunnel.
        const seen = await ssh(
          `echo "console=$(stat -f %Su /dev/console)"; pgrep -x ressac >/dev/null && echo ressac=oui || echo ressac=non; lsof -nP -iTCP:2828 -sTCP:LISTEN >/dev/null && echo port=oui || echo port=non; tail -3 /tmp/ressac.log`,
        ).catch((x: Error) => `ssh : ${x.message}`);
        throw new Error(`${e.message} (${seen.replace(/\n/g, " ; ")} ; tunnel=${tunnel?.exitCode === null ? "oui" : `non (${tunnel?.exitCode})`})`);
      });

    await launch();
    m = await connect();
    const before = await ssh(`plutil -extract CFBundleShortVersionString raw ${APP}/Contents/Info.plist`);
    if (before === version) throw new Error(`A est déjà en ${version}`);
    // Marionette disables updates through a default pref (app.update.disabledForTesting): user.js masks it from the start,
    // so Ressac's updater is up and À propos offers the user's check.
    await dispatch(m, { type: "openSettings", windowId: (await state(m)).windows[0]!.id });
    await click(m, '[data-testid="settings-nav-about"]');
    const about = (): Promise<string> => inUi<string>(m!, "return doc.querySelector('[data-testid=\"settings-about\"]')?.innerText.replace(/\\s+/g, ' ') ?? 'absent'");
    // Ressac's own check at launch may already be past « Rechercher une mise à jour » (checking, downloading): pressed when offered.
    if (await inUi<boolean>(m, "return !!doc.querySelector('[data-testid=\"update-check\"]')")) await click(m, '[data-testid="update-check"]');
    // Ready = « Redémarrer maintenant » shown (Ressac judged the staged app); an updater failure ends the wait at once.
    const ready = await until("« Redémarrer maintenant »", 300_000, async () => {
      const status = await ssh(`cat ${STATUS} 2>/dev/null || true`);
      if (status.startsWith("failed")) return `update.status ${status}`;
      return (await inUi<boolean>(m!, "return !!doc.querySelector('[data-testid=\"settings-about\"] [data-testid=\"update-restart\"]')")) ? "ready" : undefined;
    }).catch(async (e: Error) => `${e.message} ; À propos : ${await about().catch(() => "illisible")}`);
    if (ready !== "ready") throw new Error(`mise à jour pas prête : ${ready}`);

    // The real restart: Ressac quits and reopens itself through `open` (no Marionette, none of our variables).
    await click(m, '[data-testid="settings-about"] [data-testid="update-restart"]');
    m.close();
    m = undefined;
    const plist = `plutil -extract CFBundleShortVersionString raw ${APP}/Contents/Info.plist`;
    await until("relance sur B", 180_000, async () => ((await ssh(`pgrep -x ressac >/dev/null && ${plist}`)) === version ? true : undefined)).catch(async () => {
      const seen = await ssh(`${plist}; cat ${STATUS} 2>&1; pgrep -x ressac >/dev/null && echo en marche || echo arrêté`).catch((e: Error) => e.message);
      throw new Error(`quitter normalement n'applique pas la mise à jour : après « Redémarrer maintenant », ${seen.replace(/\n/g, " ; ")} (attendu ${version})`);
    });
    const build = await ssh(`sed -n 's/^BuildID=//p' ${APP}/Contents/Resources/application.ini`);
    if (build !== buildID) throw new Error(`BuildID après relance : ${build}, attendu ${buildID}`);
    const checks = await ssh(`codesign --verify --deep --strict ${APP} 2>&1 && echo signed; echo "ro=$(find ${APP} ! -perm -u+w | wc -l | tr -d ' ')"`);
    if (!checks.includes("signed")) throw new Error(`codesign : ${checks}`);
    if (!checks.endsWith("ro=0")) throw new Error(`fichiers en lecture seule dans l'app : ${checks}`);
  } finally {
    await m?.command("Marionette:Quit", { flags: ["eForceQuit"] }).catch(() => {});
    m?.close();
    tunnel?.kill();
    await feed?.close();
    await run("tart", ["stop", clone], { timeout: 300_000 }).catch(() => {});
    vm?.kill();
    await run("tart", ["delete", clone], { timeout: 300_000 }).catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
    unlock();
  }
});
