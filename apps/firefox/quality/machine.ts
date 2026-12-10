// The quality run's one machine, shared by the journeys of a run (no vitest import: run.ts runs under Node's type stripping).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP, qualityRoot } from "./paths.ts";
import { packaged, RELEASE_USER } from "./packaged.ts";

// The quality run's own machine, container and ports: never the owner's ~/.ressac-vm nor the e2e ranges.
// Packaged mode: the dedicated user's own machine and container (a separate RESSAC_VM_HOME signs Claude out), so never another user's.
function vmHome(): string {
  if (!packaged()) return path.join(os.homedir(), ".ressac-vm-quality");
  if (os.userInfo().username !== RELEASE_USER) throw new Error(`build packagé : la machine n'est utilisée que dans l'utilisateur ${RELEASE_USER}`);
  return path.join(os.homedir(), ".ressac-vm");
}
export const VM_HOME = vmHome();
export const CONTAINER = packaged() ? "ressac-workshop-firefox" : "ressac-workshop-quality";
const TOOLS = path.join(APP, "dist/cache/vm-tools");

// Our Lima driver per system, as host/machine.ts VM_DRIVERS: Virtualization.framework, Cloud Hypervisor on Linux, Hyper-V on Windows.
const DRIVERS: Partial<Record<NodeJS.Platform, string>> = { darwin: "ressac-vz", linux: "ressac-ch", win32: "ressac-hcs" };
/** The Lima an installed app ships (host.ts vmTools): inside the .app on macOS, next to ressac.exe on Windows. */
export const installedVm = (app: string, platform: NodeJS.Platform = process.platform): string =>
  platform === "win32" ? path.win32.join(path.win32.dirname(app), "ressac-host", "vm") : path.posix.join(app, "Contents/Resources/ressac-host/vm");
export const limaTools = (vm: string, platform: NodeJS.Platform = process.platform): { limactl: string; driver: string } => {
  const p = platform === "win32" ? path.win32 : path.posix;
  const exe = platform === "win32" ? ".exe" : "";
  return { limactl: p.join(vm, "bin", `limactl${exe}`), driver: p.join(vm, "libexec", "lima", `lima-driver-${DRIVERS[platform]}${exe}`) };
};
/** A packaged run drives the app's own Lima, as host.ts vmTools: the installed app's on macOS and Windows; on Linux the copy the AppImage
 * makes in ~/.ressac-vm-tools at launch (vm-<hash>; the newest is the running app's, each launch marks it). */
function packagedVm(): string {
  if (process.platform !== "linux") return installedVm(process.env.RESSAC_QUALITY_APP ?? "");
  const dir = path.join(os.homedir(), ".ressac-vm-tools");
  const copies = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((n) => n.startsWith("vm-")).map((n) => path.join(dir, n));
  const newest = copies.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  if (!newest) throw new Error(`build packagé : aucune copie des outils de la machine dans ${dir} (Ressac jamais lancé ?)`);
  return newest;
}
/** A Windows dev build runs the host staged next to it (README « Windows dev pass »: its ressac-host from the Windows package), and so its Lima. */
const windowsDevVm = (): string => installedVm(path.join(APP, "engine", "obj-x86_64-pc-windows-msvc", "dist", "bin", "ressac.exe"), "win32");
const ownVm = (): string | undefined => (packaged() ? packagedVm() : process.platform === "win32" ? windowsDevVm() : undefined);
// Read at first use: importing this module (run.ts, the fixed-data journeys) needs no vm-tools.sh.
export const limactl = (): string => {
  const vm = ownVm();
  return vm ? limaTools(vm).limactl : path.join(TOOLS, `lima-${/^lima_version=(\S+)/m.exec(fs.readFileSync(path.join(APP, "scripts/vm-tools.sh"), "utf8"))![1]}/bin/limactl`);
};
const DRIVER_NAME = DRIVERS[process.platform] ?? "ressac-vz";
const driver = (): string => {
  const vm = ownVm();
  return vm ? limaTools(vm).driver : path.join(TOOLS, DRIVER_NAME, `lima-driver-${DRIVER_NAME}`);
};
export const limaEnv = () => ({ LIMA_HOME: VM_HOME, LIMA_DRIVERS_PATH: driver() });

/**
 * Deletes the quality workshop container in Docker (where the agent runs until the machine takes over), the quality
 * machine and its home (a leftover of an interrupted run, or this run's), and every process still at work on them.
 * Paths go by env, never argv: `pkill -f <VM home>` must not match this script.
 * Ressac's detached stop scripts (host/machine.ts QUIT_STOP) carry its launch token; they go with their children, or a
 * limactl they started outlives them and brings the home back after its removal (measured: _config/networks.yaml).
 */
export const WIPE = [
  `tree() { for c in $(pgrep -P "$1"); do tree "$c"; done; echo "$1"; }`,
  `docker rm -f "$Q_CONTAINER" >/dev/null 2>&1`,
  `T=$(cat "$Q_VM/launch" 2>/dev/null); T=\${T%-quit}`,
  `[ -n "$T" ] && for p in $(pgrep -f -- "$T"); do kill -9 $(tree "$p") 2>/dev/null; done`,
  `[ -d "$Q_VM" ] && LIMA_HOME="$Q_VM" LIMA_DRIVERS_PATH="$Q_DRIVER" "$Q_LIMACTL" delete --force ressac >/dev/null 2>&1`,
  // Only processes naming the quality home: this run's (the run lock keeps a second quality run out).
  `pkill -9 -f "$Q_VM"`,
  `rm -rf "$Q_VM"`,
].join("\n");
export const wipeEnv = () => ({ Q_VM: VM_HOME, Q_LIMACTL: limactl(), Q_DRIVER: driver(), Q_CONTAINER: CONTAINER });
/** WIPE on Windows (no sh): Ressac's own processes are found by their command line, the same patterns as above. */
const WIPE_WINDOWS = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$procs = { param($p) Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains($p) } }",
  "$t = (Get-Content \"$env:Q_VM\\launch\" -Raw); if ($t) { $t = $t.Trim() -replace '-quit$', ''; & $procs $t | ForEach-Object { taskkill /T /F /PID $_.ProcessId 2>$null | Out-Null } }",
  "if (Test-Path $env:Q_VM) { $env:LIMA_HOME = $env:Q_VM; $env:LIMA_DRIVERS_PATH = $env:Q_DRIVER; & $env:Q_LIMACTL delete --force ressac 2>$null | Out-Null }",
  "& $procs $env:Q_VM | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }",
  "Remove-Item -Recurse -Force $env:Q_VM",
].join("\n");
/** Kills -9 every process whose command line holds `pattern` (this one excluded); false when none was found. */
export function killAll(pattern: string): boolean {
  if (process.platform !== "win32") return spawnSync("pkill", ["-9", "-f", "--", pattern]).status === 0;
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", "$p = @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains($env:Q_PATTERN) }); $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; $p.Count"], { env: { ...process.env, Q_PATTERN: pattern }, encoding: "utf8", windowsHide: true });
  return Number(r.stdout.trim()) > 0;
}
/**
 * The machine's power cut. Windows: killing Ressac's tree already took its host agent and driver, and the VM itself runs
 * in Hyper-V's own process: HCS terminates it (the driver's forced stop, no flush). Elsewhere its processes are killed.
 */
export function cutMachine(): boolean {
  if (process.platform !== "win32") return killAll(VM_HOME);
  return spawnSync(driver(), ["--stop-machine", path.join(VM_HOME, "ressac"), "--force"], { env: { ...process.env, ...limaEnv() }, windowsHide: true, timeout: 120_000 }).status === 0;
}
/** Is a process whose command line holds `pattern` running (this one excluded)? */
export function running(pattern: string): boolean {
  if (process.platform !== "win32") return spawnSync("pgrep", ["-f", "--", pattern]).status === 0;
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", "@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains($env:Q_PATTERN) }).Count"], { env: { ...process.env, Q_PATTERN: pattern }, encoding: "utf8", windowsHide: true });
  return Number(r.stdout.trim()) > 0;
}
export function wipeMachine(): void {
  if (packaged()) throw new Error("build packagé : la machine de l'utilisateur n'est jamais effacée");
  keepClaudeLogin(); // in case the session's close did not run (reaper, Ctrl-C) while the machine still runs
  if (process.platform === "win32") spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", WIPE_WINDOWS], { env: { ...process.env, ...wipeEnv() }, stdio: "ignore", windowsHide: true });
  else spawnSync("/bin/sh", ["-c", WIPE], { env: { ...process.env, ...wipeEnv() }, stdio: "ignore" });
}

const CREDENTIALS = "/home/node/.claude/.credentials.json";

/** Runs `podman <args>` in the quality machine: on Windows through its socket, as the host does (Lima's ssh is not dependable there). */
export function podman(args: string[], o: Parameters<typeof spawnSync>[2]) {
  if (process.platform !== "win32") return spawnSync(limactl(), ["shell", "--workdir", "/", "ressac", "sudo", "podman", ...args], { env: { ...process.env, ...limaEnv() }, ...o });
  const socket = path.join(VM_HOME, "ressac", "sock", "podman.sock").replaceAll("\\", "/");
  return spawnSync(path.join(path.dirname(path.dirname(limactl())), "podman.exe"), ["--url", `unix:////./${socket}`, ...args], { windowsHide: true, ...o });
}

/** Claude Code's own sign-in state in the quality workshop; "" when it cannot be asked yet. */
export function claudeStatus(): string {
  try {
    return String(podman(["exec", CONTAINER, "claude", "auth", "status", "--json"], { encoding: "utf8", timeout: 30_000 }).stdout ?? "");
  } catch {
    return ""; // a fresh AppImage still copying its machine tools (packagedVm throws): asked again later
  }
}
const signedIn = (status: string): boolean => {
  try {
    return (JSON.parse(status) as { loggedIn?: unknown }).loggedIn === true;
  } catch {
    return false;
  }
};

/**
 * Without Docker (Linux, Windows) no workshop volume holds a login: the quality machine's own home volume is kept
 * between runs instead, here, and a new machine imports it at its first start (host/machine.ts imports
 * `<machine home>/webaios-home.tar`). Signed in once by hand: `quality:login`. Mode 600: it holds the login.
 */
export const agentHomeTar = (): string => path.join(qualityRoot(), "agent-home.tar");
/** Docker holds the login: elsewhere than on macOS (where its app may only be asleep), a docker with no such volume does not. */
const hasDocker = (): boolean => {
  const r = spawnSync("docker", ["volume", "inspect", "webaios-home"], { stdio: "ignore", timeout: 30_000 });
  return process.platform === "darwin" ? !r.error : r.status === 0;
};
function seedAgentHome(): void {
  if (packaged() || !fs.existsSync(agentHomeTar()) || hasDocker()) return;
  fs.mkdirSync(VM_HOME, { recursive: true });
  const tar = path.join(VM_HOME, "webaios-home.tar");
  fs.copyFileSync(agentHomeTar(), tar);
  fs.chmodSync(tar, 0o600);
}
/** The machine's home volume back to agentHomeTar, once signed in (a refreshed login revokes the copy it came from). */
function keepAgentHome(): void {
  if (!signedIn(claudeStatus())) return;
  const out = `${agentHomeTar()}.part`;
  try {
    const fd = fs.openSync(out, "w", 0o600);
    let ok = false;
    try {
      const r = podman(["volume", "export", "webaios-home"], { stdio: ["ignore", fd, "ignore"], timeout: 5 * 60_000 });
      ok = r.status === 0 && fs.fstatSync(fd).size > 0;
    } finally {
      fs.closeSync(fd); // before the rename: Windows may refuse to move an open file
    }
    if (ok) fs.renameSync(out, agentHomeTar());
  } finally {
    fs.rmSync(out, { force: true });
  }
}
const expiry = (json: string): number => {
  try {
    return Number(JSON.parse(json)?.claudeAiOauth?.expiresAt) || 0;
  } catch {
    return 0;
  }
};
/** The machine's Claude login is a refresh of the volume's (it expires later): the volume's copy is revoked by now. */
export const newerLogin = (machine: string, volume: string): boolean => expiry(machine) > expiry(volume);

/**
 * Claude Code refreshes its login in the throwaway machine, which revokes the copy it started from (Docker's
 * `webaios-home`, where a new machine takes it): the refreshed one goes back there before the wipe, so the next machine
 * starts signed in. Called while the machine still runs (session close, before Ressac quits and stops it). Held in memory only, never printed; any failure leaves the volume as it was.
 */
export function keepClaudeLogin(): void {
  try {
    if (!fs.existsSync(VM_HOME)) return;
    if (!hasDocker()) return keepAgentHome();
    const machine = spawnSync(limactl(), ["shell", "--workdir", "/", "ressac", "sudo", "podman", "exec", CONTAINER, "cat", CREDENTIALS], { env: { ...process.env, ...limaEnv() }, encoding: "utf8", timeout: 30_000 });
    if (machine.status !== 0) return;
    const docker = (script: string, input?: string) =>
      spawnSync("docker", ["run", "--rm", "-i", "-v", "webaios-home:/h", "alpine", "sh", "-c", script], { input, encoding: "utf8", timeout: 60_000 });
    const volume = docker(`cat /h/.claude/.credentials.json`);
    if (volume.status !== 0 || !newerLogin(machine.stdout, volume.stdout)) return;
    docker(`umask 077 && cat > /h/.claude/.credentials.json.q && chown 1000:1000 /h/.claude/.credentials.json.q && mv -f /h/.claude/.credentials.json.q /h/.claude/.credentials.json`, machine.stdout);
  } catch {
    // The next machine may start signed out: its journeys then say « agent non connecté ».
  }
}

/**
 * The run's own reaper: Ctrl-C or a kill -9 of the run never reaches run.ts's finally, and between two journeys no session
 * reaper is left. Once the run's pid is gone it waits (up to a minute) for the session reapers to end every quality Ressac,
 * which could otherwise start the machine again, then wipes. The pattern goes by env: pgrep must not match this script.
 * The run lock needs nothing: a lock whose pid is dead is taken over (lock.ts).
 * Returns the stop for a run that ends normally.
 */
export function reapRun(pid: number, lockPath: string): () => void {
  // shortcut: no reaper on Windows (no sh); a run killed there leaves its machine to the next run's wipe.
  if (process.platform === "win32") return () => {};
  const script = [
    `while kill -0 "$Q_RUN" 2>/dev/null; do sleep 1; done`,
    `i=0; while [ $i -lt 60 ] && pgrep -f -- "$Q_PROFILES" >/dev/null; do sleep 1; i=$((i + 1)); done`,
    // A new run started within the wait owns the machine now: its lock holds a live pid other than ours.
    `l=$(cat "$Q_LOCK" 2>/dev/null); if [ -n "$l" ] && [ "$l" != "$Q_RUN" ] && kill -0 "$l" 2>/dev/null; then exit 0; fi`,
    WIPE,
  ].join("\n");
  const p = spawn("/bin/sh", ["-c", script], { detached: true, stdio: "ignore", env: { ...process.env, ...wipeEnv(), Q_RUN: String(pid), Q_PROFILES: "ressac-quality-profile-", Q_LOCK: lockPath } });
  p.unref();
  return () => p.kill();
}

/** What a shared session does with the machine it finds: only a Stopped one is reused, anything else starts over. */
export function machineVerdict(status: string): { reuse: true } | { reuse: false; why: string } {
  return status === "Stopped" ? { reuse: true } : { reuse: false, why: `machine laissée dans l'état « ${status || "illisible"} »` };
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Before a session: `fresh` wipes; otherwise the machine a previous session left is reused once its stop has ended and
 * Lima lists it Stopped. A stop still running after a minute (QUIT_STOP waits up to 5 min for a start that may never come)
 * or any other state (Running after a crash, Broken, unreadable) wipes it: a journey never inherits a half-dead machine.
 * Returns what was done, for the run's machine.log.
 */
export function prepareMachine(fresh: boolean): string {
  const done = machineFor(fresh);
  if (done !== "réutilisée") seedAgentHome();
  return done;
}
function machineFor(fresh: boolean): string {
  if (fresh) return wipeMachine(), "neuve (demandée)";
  if (!fs.existsSync(VM_HOME)) return "neuve (aucune machine)";
  // The last launch's token: its quit stop carries `<T>-quit` (host/machine.ts QUIT_STOP), after a crash its watcher `<T>`
  // stops the machine once the host is gone. Either is waited for, or it would stop the machine under the next launch.
  let token = "";
  try {
    token = fs.readFileSync(path.join(VM_HOME, "launch"), "utf8").trim();
  } catch {
    // never launched (a creation cut short): Lima's listing decides
  }
  // Windows: Lima's host agent outlives the stop for a while and keeps ha.stdout.log open; a start then fails to unlink it.
  const agent = path.join(VM_HOME, "ressac", "ha.pid");
  const stopping = () => (!!token && running(token)) || (process.platform === "win32" && running(agent));
  for (const end = Date.now() + 60_000; stopping(); sleepSync(500))
    if (Date.now() > end) return wipeMachine(), "neuve : l'arrêt de la machine précédente dure encore après 1 min";
  const r = spawnSync(limactl(), ["list", "--format", "{{.Status}}", "ressac"], { env: { ...process.env, ...limaEnv() }, encoding: "utf8", timeout: 30_000 });
  const verdict = machineVerdict(r.status === 0 ? r.stdout.trim() : "");
  if (verdict.reuse) return "réutilisée";
  wipeMachine();
  return `neuve : ${verdict.why}`;
}
