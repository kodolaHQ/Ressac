// The quality run's one machine, shared by the journeys of a run (no vitest import: run.ts runs under Node's type stripping).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP } from "./paths.ts";

// The quality run's own machine, container and ports: never the owner's ~/.ressac-vm nor the e2e ranges.
export const VM_HOME = path.join(os.homedir(), ".ressac-vm-quality");
export const CONTAINER = "ressac-workshop-quality";
const LIMA_VERSION = /^lima_version=(\S+)/m.exec(fs.readFileSync(path.join(APP, "scripts/vm-tools.sh"), "utf8"))![1];
const TOOLS = path.join(APP, "dist/cache/vm-tools");

export const LIMACTL = path.join(TOOLS, `lima-${LIMA_VERSION}/bin/limactl`);
export const DRIVER = path.join(TOOLS, "ressac-vz/lima-driver-ressac-vz");
export const LIMA_ENV = { LIMA_HOME: VM_HOME, LIMA_DRIVERS_PATH: DRIVER };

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
export const WIPE_ENV = { Q_VM: VM_HOME, Q_LIMACTL: LIMACTL, Q_DRIVER: DRIVER, Q_CONTAINER: CONTAINER };
export function wipeMachine(): void {
  spawnSync("/bin/sh", ["-c", WIPE], { env: { ...process.env, ...WIPE_ENV }, stdio: "ignore" });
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
  const stopping = () => !!token && spawnSync("pgrep", ["-f", "--", token]).status === 0;
  for (const end = Date.now() + 60_000; stopping(); sleepSync(500))
    if (Date.now() > end) return wipeMachine(), "neuve : l'arrêt de la machine précédente dure encore après 1 min";
  const r = spawnSync(LIMACTL, ["list", "--format", "{{.Status}}", "ressac"], { env: { ...process.env, ...LIMA_ENV }, encoding: "utf8", timeout: 30_000 });
  const verdict = machineVerdict(r.status === 0 ? r.stdout.trim() : "");
  if (verdict.reuse) return "réutilisée";
  wipeMachine();
  return `neuve : ${verdict.why}`;
}
