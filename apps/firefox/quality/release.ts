// `node quality/release.ts <version> <dmg> [--skip mac|update|linux|windows]...`: the release pass, from the owner's Mac account (Node strips the types).
// Each side lands in its folder of `<root>/runs/<stamp>-<version>/`; a side that could not run leaves a reason.txt for the merge.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { takeLock } from "./lock.ts";
import { mergeRecap, sideStatus } from "./merge.ts";
import { appVersion, RELEASE_USER } from "./packaged.ts";
import { APP, REPO, qualityRoot, runDir } from "./paths.ts";
import { failedPass } from "./results.ts";
import { windowsPackaged } from "./windows.ts";

const HOST = `${RELEASE_USER}@localhost`;
export const SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15"];
const PACKAGED_TIMEOUT = 90 * 60_000;
const SETUP_TIMEOUT = 15 * 60_000;
export const SKIPS = ["mac", "update", "linux", "windows"];

export const checkDmgVersion = (expected: string, actual: string): string | undefined => (actual === expected ? undefined : `Le DMG est en ${actual}, attendu ${expected}`);

/**
 * A pass killed mid-run leaves ressacqa's machine up (seen: hostagent alive, Lima `Broken`, a plain stop refused): with its
 * Ressac closed, forced down with the app's own Lima, and an owner file whose pid is dead goes. Each fix prints a line, then `ok`.
 */
export const VM_LEFTOVERS = [
  "vm=$HOME/Applications/Ressac.app/Contents/Resources/ressac-host/vm",
  'lima() { LIMA_HOME=$HOME/.ressac-vm LIMA_DRIVERS_PATH="$vm/libexec/lima" "$vm/bin/limactl" "$@"; }',
  `st=$([ -x "$vm/bin/limactl" ] && lima list --format '{{.Status}}' ressac 2>/dev/null)`,
  'if [ -n "$st" ] && [ "$st" != Stopped ]; then lima stop -f ressac >/dev/null 2>&1 && echo "machine $st arrêtée (limactl stop -f)" || { echo "machine $st : limactl stop -f a échoué"; exit 1; }; fi',
  "o=$(cat $HOME/.ressac-vm/owner 2>/dev/null)",
  'if [ -n "$o" ] && ! kill -0 "$o" 2>/dev/null; then rm -f $HOME/.ressac-vm/owner; echo "owner $o mort, retiré"; fi',
  "echo ok",
].join("\n");

export const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export const tail = (text: string, n = 15) => text.trim().split("\n").slice(-n).join("\n");
const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function ssh(script: string, input?: string, timeout?: number): { code: number; out: string } {
  // A timeout kills the local ssh; the remote shell goes with its connection (SIGHUP).
  const r = spawnSync("ssh", [...SSH_OPTS, HOST, script], { encoding: "utf8", input, timeout });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

// Without -q: scp's output is piped (no progress meter), and -q would hide ssh's own error (host off, refused).
// The first `ssh:` line says why the connection failed; else scp's last line.
export const scpError = (stderr: string): string => {
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => l.startsWith("ssh:")) ?? lines.at(-1) ?? "";
};

function scp(...args: string[]): void {
  const r = spawnSync("scp", [...SSH_OPTS, "-r", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`scp ${args.join(" ")} : ${scpError(r.stderr ?? "")}`);
}

function dmgVersion(dmg: string): string {
  const mnt = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-dmg-"));
  try {
    execFileSync("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mnt, dmg], { stdio: "ignore" });
  } catch (e) {
    fs.rmdirSync(mnt);
    throw e;
  }
  try {
    const app = fs.readdirSync(mnt).find((f) => f.endsWith(".app"));
    if (!app) throw new Error("aucune app dans le DMG");
    return appVersion(path.join(mnt, app));
  } finally {
    // A busy volume refuses a plain detach: forced, and a failure here never hides the version read above.
    if (spawnSync("hdiutil", ["detach", mnt, "-quiet"]).status !== 0) spawnSync("hdiutil", ["detach", mnt, "-quiet", "-force"]);
    try {
      fs.rmdirSync(mnt);
    } catch {
      // still mounted: left for the system, never emptied by hand
    }
  }
}

// run.ts writes `<root>/runs/<stamp>-<branch>/`: its files move up into the side folder, the root goes.
export function flatten(root: string, side: string): void {
  const runs = path.join(root, "runs");
  for (const r of fs.existsSync(runs) ? fs.readdirSync(runs) : []) for (const f of fs.readdirSync(path.join(runs, r))) fs.renameSync(path.join(runs, r, f), path.join(side, f));
  fs.rmSync(root, { recursive: true, force: true });
}

export function noResults(log: string, code: string | number): never {
  throw new Error(`passe sans résultat (${code}) : ${fs.existsSync(log) ? tail(fs.readFileSync(log, "utf8")) : "pas de journal"}`);
}

/**
 * The packaged pass, inside the dedicated user's GUI domain: a plain ssh session has no unlocked keychain (passport key, API
 * keys, sync vault), so ssh only loads a one-shot LaunchAgent and polls its done file.
 */
function macPackaged(side: string, dmg: string, id: string): void {
  // Leftovers of an orchestrator that died (the release lock is ours now): its agent, plist, bundle, DMG and output.
  const pre = ssh(
    [
      // The GUI domain the agents were bootstrapped in (an ssh session's own `launchctl list` may not show it).
      `left=$(launchctl print gui/$(id -u) | grep -o 'fr\\.ressac\\.quality\\.[A-Za-z0-9._-]*' | sort -u)`,
      `for l in $left; do launchctl bootout gui/$(id -u)/$l; done`,
      `[ -z "$left" ] || sleep 5`,
      "rm -rf ~/quality-in ~/quality-out",
      "launchctl print gui/$(id -u) >/dev/null 2>&1 || echo nogui",
      `pgrep -U ${RELEASE_USER} -f Ressac.app/Contents/MacOS/ressac >/dev/null && echo running`,
      "/bin/zsh -lc 'command -v corepack' >/dev/null 2>&1 || echo nonode",
      "echo ok",
    ].join("\n"),
  );
  if (pre.code !== 0 || !pre.out.endsWith("ok")) throw new Error(`ssh ${HOST} injoignable : ${tail(pre.out, 3)}`);
  if (pre.out.includes("nogui")) throw new Error(`session graphique de ${RELEASE_USER} fermée`);
  // Its own Ressac holds the real profile and machine the pass needs; it is not this run's to quit.
  if (pre.out.includes("running")) throw new Error(`Ressac déjà ouvert dans ${RELEASE_USER}`);
  const vm = ssh(VM_LEFTOVERS);
  if (vm.code !== 0 || !vm.out.endsWith("ok")) throw new Error(`machine de ${RELEASE_USER} : ${tail(vm.out, 3)}`);
  for (const l of vm.out.split("\n").slice(0, -1)) console.log(`mac-packaged : ${l}`);
  if (pre.out.includes("nonode")) throw new Error(`node et corepack absents du shell de connexion de ${RELEASE_USER}`);

  const bundle = path.join(os.tmpdir(), `ressac-${id}.bundle`);
  const label = `fr.ressac.quality.${id}`;
  const out = `$HOME/quality-out/${id}`;
  try {
    // main too: run.ts reads `git log main..HEAD`.
    execFileSync("git", ["bundle", "create", bundle, "HEAD", "main"], { cwd: REPO, stdio: "ignore" });
    const mk = ssh("mkdir -p ~/quality-in ~/quality-out");
    if (mk.code !== 0) throw new Error(`dossiers de ${RELEASE_USER} : ${tail(mk.out)}`);
    // Fixed names: nothing of the caller's paths reaches the remote shell.
    scp(bundle, `${HOST}:quality-in/ressac.bundle`);
    scp(dmg, `${HOST}:quality-in/ressac.dmg`);
    const setup = ssh(
      [
        "set -e",
        "[ -d ~/ressac-src/.git ] || git init -q ~/ressac-src",
        "cd ~/ressac-src",
        "git fetch -q --update-head-ok ~/quality-in/ressac.bundle HEAD +refs/heads/main:refs/heads/main",
        "git checkout -qf --detach FETCH_HEAD",
        "COREPACK_ENABLE_DOWNLOAD_PROMPT=0 /bin/zsh -lc 'corepack pnpm install --frozen-lockfile' >/dev/null",
        "m=$(mktemp -d)",
        'hdiutil attach -nobrowse -readonly -mountpoint "$m" ~/quality-in/ressac.dmg >/dev/null',
        `trap 'hdiutil detach "$m" -quiet || hdiutil detach "$m" -quiet -force' EXIT`,
        'set -- "$m"/*.app',
        'rm -rf ~/Applications/Ressac.app && mkdir -p ~/Applications && ditto "$1" ~/Applications/Ressac.app',
      ].join("\n"),
      undefined,
      SETUP_TIMEOUT,
    );
    if (setup.code !== 0) throw new Error(`préparation chez ${RELEASE_USER} : ${tail(setup.out) || `pas finie en ${SETUP_TIMEOUT / 60_000} min`}`);

    // launchd's PATH is minimal: a login shell finds node; the done file carries the runner's exit code.
    const cmd = `cd ~/ressac-src/apps/firefox && RESSAC_QUALITY_DIR=${out} node --disable-warning=ExperimentalWarning quality/run.ts --scope release --build packaged --app $HOME/Applications/Ressac.app > ${out}.log 2>&1; echo $? > ${out}.done`;
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>/bin/zsh</string><string>-lc</string><string>${xml(cmd)}</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
`;
    const boot = ssh(`cat > ~/quality-in/${label}.plist && launchctl bootstrap gui/$(id -u) ~/quality-in/${label}.plist`, plist);
    if (boot.code !== 0) throw new Error(`launchctl bootstrap : ${tail(boot.out)}`);
    const deadline = Date.now() + PACKAGED_TIMEOUT;
    let done = "";
    // Done only on a read that worked: a failed ssh prints its own error.
    for (; Date.now() < deadline; sleep(30_000)) {
      const r = ssh(`cat ${out}.done 2>/dev/null`);
      if (r.code === 0 && r.out) {
        done = r.out;
        break;
      }
    }

    const log = path.join(side, "run.log");
    try {
      scp(`${HOST}:quality-out/${id}.log`, log);
    } catch {
      // No log yet: the reason below says so.
    }
    if (!done) noResults(log, `pas finie en ${PACKAGED_TIMEOUT / 60_000} min`);
    // No run folder when run.ts refused before making one: its log says why (noResults below).
    if (ssh(`test -d ${out}`).code === 0) {
      const tmp = path.join(path.dirname(side), ".mac-packaged");
      scp(`${HOST}:quality-out/${id}`, tmp);
      flatten(tmp, side);
    }
    if (!fs.existsSync(path.join(side, "results.jsonl"))) noResults(log, `code ${done}`);
    if (done !== "0") failedPass(side, `la passe a quitté avec le code ${done}`);
  } finally {
    // bootout ends the job's process group if it still runs (timeout): only what this run started.
    ssh(`launchctl bootout gui/$(id -u)/${label} 2>/dev/null; rm -rf ~/quality-in ${out} ${out}.log ${out}.done`);
    fs.rmSync(bundle, { force: true });
  }
}

// The continuity captures need the dev build's fixed data (packaged mode records them « Pas vérifié »).
// It runs in the real quality root (its references, its run lock) and its run folder then moves into the side.
function macDev(side: string, root: string): void {
  const runs = path.join(root, "runs");
  const before = new Set(fs.existsSync(runs) ? fs.readdirSync(runs) : []);
  const log = path.join(side, "run.log");
  const fd = fs.openSync(log, "w");
  const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(APP, "quality/run.ts"), "--scope", "release", "--areas", "continuity"], {
    cwd: APP,
    stdio: ["ignore", fd, fd],
  });
  fs.closeSync(fd);
  // run.ts may stop before any run folder (a stale build): then only its log says why.
  for (const d of (fs.existsSync(runs) ? fs.readdirSync(runs) : []).filter((d) => !before.has(d))) {
    for (const f of fs.readdirSync(path.join(runs, d))) fs.renameSync(path.join(runs, d, f), path.join(side, f));
    fs.rmdirSync(path.join(runs, d));
  }
  if (!fs.existsSync(path.join(side, "results.jsonl"))) noResults(log, `code ${r.status ?? "signal"}`);
  if (r.status !== 0) failedPass(side, `la passe a quitté avec le code ${r.status ?? "signal"}`);
}

// The A→B journey in a Tart clone (quality/update/): A is the previous release's DMG, B the candidate's update.xml + MAR
// (by default next to its DMG). Vitest runs without the dev-build check (`packaged`): it never touches the dev build.
function update(side: string, version: string, dmg: string): void {
  const here = (p: string) => path.resolve(process.env.INIT_CWD ?? "", p);
  if (!process.env.RESSAC_QUALITY_UPDATE_A) throw new Error("RESSAC_QUALITY_UPDATE_A non défini (DMG de la version précédente)");
  const b = here(process.env.RESSAC_QUALITY_UPDATE_B ?? path.dirname(dmg));
  const feed = /displayVersion="([^"]+)"/.exec(fs.existsSync(path.join(b, "update.xml")) ? fs.readFileSync(path.join(b, "update.xml"), "utf8") : "")?.[1];
  if (feed !== version) throw new Error(`update.xml de ${b} : ${feed ?? "absent"}, attendu ${version}`);
  const log = path.join(side, "run.log");
  const fd = fs.openSync(log, "w");
  const r = spawnSync("npx", ["vitest", "run", "-c", "vitest.quality.config.ts", "quality/update/update-mac-a-to-b.quality.ts"], {
    cwd: APP,
    stdio: ["ignore", fd, fd],
    env: { ...process.env, RESSAC_QUALITY_BUILD: "packaged", RESSAC_QUALITY_AREAS: "update", RESSAC_QUALITY_TIERS: "merge,release", RESSAC_QUALITY_RUN_DIR: side, RESSAC_QUALITY_UPDATE_A: here(process.env.RESSAC_QUALITY_UPDATE_A), RESSAC_QUALITY_UPDATE_B: b },
  });
  fs.closeSync(fd);
  if (!fs.existsSync(path.join(side, "results.jsonl"))) noResults(log, `code ${r.status ?? "signal"}`);
  if (r.status !== 0) failedPass(side, `la passe a quitté avec le code ${r.status ?? "signal"}`);
}

/**
 * The PC's packaged pass, run there by hand into ~ressacqa/quality-out/<version> (its quality root), pulled over ssh into
 * `side`. A failure is scp's last line, for the merged recap's « pas reçu (…) ».
 */
export function pullLinux(side: string, version: string, pc: string | undefined, run: (args: string[]) => { status: number | null; stderr: string } = (args) => spawnSync("scp", args, { encoding: "utf8" })): void {
  if (!pc) throw new Error("RESSAC_QUALITY_PC non défini");
  const tmp = path.join(path.dirname(side), ".linux");
  fs.rmSync(tmp, { recursive: true, force: true });
  const r = run([...SSH_OPTS, "-r", `${RELEASE_USER}@${pc}:quality-out/${version}`, tmp]);
  if (r.status !== 0) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw new Error(scpError(r.stderr ?? "") || `scp : code ${r.status ?? "signal"}`);
  }
  flatten(tmp, side);
}

function step(side: string, skipped: string | undefined, fn: () => void): void {
  fs.mkdirSync(side, { recursive: true });
  try {
    if (skipped) throw new Error(`ignoré : --skip ${skipped}`);
    fn();
  } catch (e) {
    fs.writeFileSync(path.join(side, "reason.txt"), `${e instanceof Error ? e.message : String(e)}\n`);
  }
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function main(): void {
  const args = process.argv.slice(2).filter((a) => a !== "--"); // pnpm passes its separator through
  const skip: string[] = [];
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) if (args[i] === "--skip") skip.push(args[++i] ?? "");
  else positional.push(args[i]!);
  const [version, dmgArg] = positional;
  if (!version || !dmgArg || positional.length > 2 || skip.some((s) => !SKIPS.includes(s))) fail("Usage : quality:release <version> <dmg> [--skip mac|update|linux|windows]...");
  const dmg = path.resolve(process.env.INIT_CWD ?? "", dmgArg); // pnpm runs us from apps/firefox: a relative path is the caller's
  let actual: string;
  try {
    actual = dmgVersion(dmg);
  } catch (e) {
    fail(`Version du DMG illisible (${dmg}) : ${e instanceof Error ? e.message : String(e)}`);
  }
  const refusal = checkDmgVersion(version, actual);
  if (refusal) fail(refusal);

  const root = qualityRoot();
  fs.mkdirSync(root, { recursive: true });
  // One release at a time (ressacqa has one Ressac); the dev pass takes the run lock itself.
  const got = takeLock(path.join(root, "release.lock"));
  if (typeof got !== "function") fail(`Une passe de release tourne déjà (pid ${got}). Attends qu'elle finisse.`);
  try {
    const run = runDir(root, version, new Date());
    const id = path.basename(run);
    const has = (s: string) => (skip.includes(s) ? s : undefined);
    step(path.join(run, "mac-packaged"), has("mac"), () => macPackaged(path.join(run, "mac-packaged"), dmg, id));
    step(path.join(run, "mac-dev"), has("mac"), () => macDev(path.join(run, "mac-dev"), root));
    step(path.join(run, "update"), has("update"), () => update(path.join(run, "update"), version, dmg));
    step(path.join(run, "linux"), has("linux"), () => pullLinux(path.join(run, "linux"), version, process.env.RESSAC_QUALITY_PC));
    step(path.join(run, "windows"), has("windows"), () => windowsPackaged(path.join(run, "windows"), version, id));
    const statuses = ["mac-packaged", "mac-dev", "update", "linux", "windows"].map((d) => sideStatus(path.join(run, d)));
    for (const s of statuses) console.log(`${s.side} : ${s.state}${s.reason ? ` (${s.reason})` : ""}`);
    const sides = [["Mac (packagé)", "mac-packaged"], ["Mac (dev, continuité)", "mac-dev"], ["Mise à jour", "update"], ["Linux", "linux"], ["Windows", "windows"]] as const;
    const recap = mergeRecap(sides.map(([name, d]) => ({ name, dir: path.join(run, d) })));
    fs.writeFileSync(path.join(run, "recap.md"), recap + "\n");
    // A script or agent reads the code: blocked, or a side that was asked for and did not come back.
    if (recap.startsWith("Release bloquée") || statuses.some((s) => s.state === "pas reçu" && !s.reason?.startsWith("ignoré"))) process.exitCode = 1;
    console.log(`\nRécap : ${path.join(run, "recap.md")}`);
  } finally {
    got();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
