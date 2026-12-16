import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { appendFile, chmod, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { cpus, homedir, release, totalmem } from "node:os";
import { basename, dirname, join, posix, win32 } from "node:path";
import { hyperVSetup, hyperVState, powershell, type HyperVFix, type HyperVState } from "./windows-hyperv.ts";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createZstdDecompress } from "node:zlib";
import { HashMismatchError, VOLUME_HOME, createRunner, downloadVerified, sha256File, type ContainerEngine, type RunResult, type Runner, type WakeReason } from "../../../packages/kernel/src/index.ts";
import { hostLocale, hostSay } from "./locale.ts";
import { folderBytes } from "./data-folder.ts";
import { isSmallMac, type MachineStatus } from "../shared/settings.ts";
import { VM_IMAGE_BYTES, guestArch, type GuestArch } from "../shared/downloads.ts";

export interface VmImage {
  version: string;
  url: string;
  sha256: string;
  bytes: number;
}
/**
 * The machine image of each architecture (the machine runs the host's own), built by scripts/vm/build-image.sh and
 * published by scripts/vm/publish-image.sh. An architecture with none: the machine is unsupported there.
 */
export const VM_IMAGES: Record<GuestArch, VmImage> = {
  arm64: {
    version: "3.24.4-5.8.11-1f3b6798d4f7",
    url: "https://updates.getressac.app/vm/ressac-vm-3.24.4-5.8.11-1f3b6798d4f7-aarch64.raw.zst",
    sha256: "1fb18d21381d4469cd92824d4b70d23744b4ad9d377df1bc5b04fd4587784e5c",
    bytes: VM_IMAGE_BYTES.arm64, // in shared/downloads.ts: the welcome shows it
  },
  x64: {
    version: "3.24.4-5.8.11-1f3b6798d4f7",
    url: "https://updates.getressac.app/vm/ressac-vm-3.24.4-5.8.11-1f3b6798d4f7-x86_64.raw.zst",
    sha256: "0781a0a158e0b633adbb65e45c6a5891682486d8b2b068e308d0632923312c63",
    bytes: VM_IMAGE_BYTES.x64,
  },
};

/**
 * The image of `arch` (process.arch) in VM_IMAGES, or another image (a local build, a trial) named by
 * RESSAC_VM_IMAGE_URL (file:// allowed) and RESSAC_VM_IMAGE_SHA256. Its version comes from RESSAC_VM_IMAGE_VERSION, else
 * its `ressac-vm-<version>.raw.zst` name; RESSAC_VM_IMAGE_BYTES caps the download (4 GiB by default). Dev only: the
 * packaged host (RESSAC_KERNEL_RESOURCES set) always takes VM_IMAGES.
 */
export function vmImage(env: NodeJS.ProcessEnv = process.env, arch: string = process.arch): VmImage {
  const url = env.RESSAC_VM_IMAGE_URL;
  const sha256 = env.RESSAC_VM_IMAGE_SHA256;
  if (!url || !sha256 || env.RESSAC_KERNEL_RESOURCES) return VM_IMAGES[guestArch(arch)];
  const version = env.RESSAC_VM_IMAGE_VERSION || /ressac-vm-([^/]+)\.raw\.zst$/.exec(url)?.[1] || sha256.slice(0, 16);
  return { version, url, sha256, bytes: Number(env.RESSAC_VM_IMAGE_BYTES) || 4 * 2 ** 30 };
}

export type { MachineStatus };

const NAME = "ressac";
/**
 * RESSAC_VM_HOME gives a second copy of Ressac (a test copy) its own machine: one machine is owned by its latest launch, and
 * that launch stops it on quit, under every other copy using it.
 */
// shortcut: both machines forward guest ports 5300-5319 to the same Mac ports, so apps in the copy started second are unreachable while both run; give each its own range if that matters.
export const MACHINE_HOME = process.env.RESSAC_VM_HOME || join(homedir(), ".ressac-vm");

/** A Mac of 8 GiB or less (shared/settings.ts isSmallMac): the VM boots smaller and the local models unload sooner. */
export const smallMac = (total = totalmem()) => isSmallMac(total, process.env.RESSAC_TEST_SMALL_MAC);
/**
 * The memory pressure level, on macOS's scale: 1 normal, 2 warn, 4 critical. macOS: kern.memorystatus_vm_pressure_level.
 * Linux: `linuxMemoryLevel` from /proc. Windows: calm (shortcut: not read yet). RESSAC_TEST_PRESSURE_FILE (tests): a file
 * holding the level instead. Unreadable: calm.
 */
export async function memoryLevel(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<number> {
  const file = env.RESSAC_TEST_PRESSURE_FILE;
  if (file) return Number((await readFile(file, "utf8").catch(() => "1")).trim()) || 1;
  if (platform === "darwin") {
    const level = await promisify(execFile)("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]).then((r) => r.stdout, () => "1");
    return Number(level.trim()) || 1;
  }
  if (platform === "linux") {
    const [meminfo, psi] = await Promise.all([readFile("/proc/meminfo", "utf8").catch(() => ""), readFile("/proc/pressure/memory", "utf8").catch(() => "")]);
    return linuxMemoryLevel(meminfo, psi);
  }
  return 1;
}

/**
 * Linux's level from /proc/meminfo and /proc/pressure/memory (PSI, absent on older kernels). Critical: under 5 % of memory
 * available (Firefox's own low-memory threshold on Linux, browser.low_commit_space_threshold_percent) or every task
 * stalled on memory 10 % of the last 10 s; warn: under 10 % available or some task stalled 20 %. Unreadable: calm.
 */
export function linuxMemoryLevel(meminfo: string, psi: string): number {
  const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(meminfo)?.[1] ?? NaN);
  const avg10 = (kind: "some" | "full") => Number(new RegExp(`^${kind} avg10=([\\d.]+)`, "m").exec(psi)?.[1] ?? 0);
  const total = kb("MemTotal"), available = kb("MemAvailable");
  const share = total > 0 && Number.isFinite(available) ? available / total : 1;
  if (share < 0.05 || avg10("full") >= 10) return 4;
  if (share < 0.1 || avg10("some") >= 20) return 2;
  return 1;
}
export const memoryCalm = async (env: NodeJS.ProcessEnv = process.env) => (await memoryLevel(env)) <= 1;
/** Scheduled harvests and page indexing may start: always, unless saving memory under macOS pressure. */
export const memoryAllows = (saving: boolean, env: NodeJS.ProcessEnv = process.env) => (saving ? memoryCalm(env) : Promise.resolve(true));
/**
 * Some time after the Mac wakes: a wake is a jump of the wall clock between two `tick`s (a timer stops while the Mac
 * sleeps). `ok` ticks too, so a job whose timer fires first at wake already sees it.
 */
export function createWakeGrace(graceMs: number, now = () => Date.now()): { tick(): void; ok(): boolean } {
  let last = now();
  let wokeAt = -Infinity;
  const tick = () => {
    const t = now();
    if (t - last > 30_000) wokeAt = t;
    last = t;
  };
  return { tick, ok: () => (tick(), now() - wokeAt >= graceMs) };
}
/** macOS's sun_path is 104 bytes with its final NUL (Linux's 108, Windows' AF_UNIX 108). */
const SOCKET_MAX = 103;
const SOCKET_MAX_WINDOWS = 107;
/** Lima's vz network: the Mac seen from the guest. */
const HOST_ADDRESS = "192.168.5.2";
/**
 * ressac-hcs's HCN network (vm-driver/hcs, 192.168.10.0/24): its gateway is the guest's resolver. The host itself is
 * HOST_ADDRESS there too: ressac-guest hostfwd takes it to the host's loopback (vm-driver/README.md).
 */
const HCN_GATEWAY = "192.168.10.1";
/** Where the two shares are mounted in a Windows host's guest (a Windows path is no guest path). */
const GUEST_DATA = "/ressac/data";
const GUEST_ENGINE = "/ressac/engine";
const BLOCK = 4096;
/**
 * $1 limactl, $2 instance, $3 grace (s), $4 1 when a start may be in flight: waits up to 5 min for it to run, $5 the
 * launch's token: once a newer launch wrote its own to $LIMA_HOME/launch, the machine is its, never stopped from here.
 * $6 (the crash watcher): the host's pid, waited for first.
 */
export const QUIT_STOP = [
  `L=$1 N=$2 T=$5`,
  `[ -z "$6" ] || while kill -0 "$6" 2>/dev/null; do sleep 10; done`,
  `sleep "$3"`,
  `mine() { [ "$(cat "$LIMA_HOME/launch" 2>/dev/null)" = "$T" ] || exit 0; }`,
  `st() { "$L" list --format '{{.Status}}' "$N" 2>/dev/null; }`,
  `if [ "$4" = 1 ]; then i=0; while mine && [ $i -lt 300 ] && [ "$(st)" != Running ]; do sleep 1; i=$((i + 1)); done; fi`,
  `mine`,
  `[ "$(st)" = Running ] || exit 0`,
  // An apk upgrade in the guest is never cut (a broken Podman would follow): waited for, up to 5 min.
  `i=0; while [ $i -lt 150 ] && "$L" shell --workdir / "$N" pgrep -x apk >/dev/null 2>&1; do sleep 2; i=$((i + 1)); done`,
  `mine`,
  `"$L" stop "$N" || "$L" stop --force "$N"`,
].join("\n");
/** Windows: the guest's two Plan 9 shares and its network rules (the host forward, RESSAC-LAN) are in place. */
export const GUEST_GUARDED = [
  "grep -q ' /ressac/data 9p ' /proc/mounts",
  "grep -q ' /ressac/engine 9p ' /proc/mounts",
  "sudo iptables -t mangle -S RESSAC-LAN | grep -q DROP",
  "sudo iptables -t nat -S OUTPUT | grep -q 192.168.5.2:5281",
  "pgrep -f 'ressac-guest hostfwd' >/dev/null",
].join(" && ");
/**
 * QUIT_STOP for Windows (no /bin/sh): the same steps in Windows PowerShell, the same arguments ($args[0] is the tag). The
 * driver (LIMA_DRIVERS_PATH) stops the machine: limactl's stop reaches its host agent only from the console that started
 * it (see limaStop).
 */
export const QUIT_STOP_PS = [
  "$L, $N, $G, $F, $T, $P = $args[1..6]",
  "if ($P) { $h = Get-Process -Id $P -ErrorAction SilentlyContinue; if ($h) { $h.WaitForExit() } }",
  "Start-Sleep -Seconds $G",
  "function mine { if ((Get-Content -Raw (Join-Path $env:LIMA_HOME 'launch') -ErrorAction SilentlyContinue) -ne $T) { exit 0 } }",
  "function st { (& $L list --format '{{.Status}}' $N 2>$null | Out-String).Trim() }",
  "if ($F -eq '1') { $i = 0; while ($i -lt 300 -and (st) -ne 'Running') { mine; Start-Sleep 1; $i++ } }",
  "mine",
  "if ((st) -ne 'Running') { exit 0 }",
  "$i = 0; while ($i -lt 150) { & $L shell --workdir / $N pgrep -x apk *> $null; if ($LASTEXITCODE -ne 0) { break }; Start-Sleep 2; $i++ }",
  "mine",
  // HCS ends the VM at once (no guest shutdown): its writes are flushed first.
  "& $L shell --workdir / $N sudo sync *> $null",
  "& $env:LIMA_DRIVERS_PATH --stop-machine (Join-Path $env:LIMA_HOME $N)",
].join("\n");
const detached = (args: string[], env: Record<string, string>) =>
  spawn("/bin/sh", ["-c", ...args], { detached: true, stdio: "ignore", env: { ...process.env, ...env } }).unref();
/**
 * Windows: the script goes to a file in LIMA_HOME and runs with -File, so its arguments (the tag, the host's pid) stay
 * in its command line, where otherLaunchAlive reads them.
 */
const detachedWindows = (args: string[], env: Record<string, string>) => {
  const file = join(env.LIMA_HOME!, "quit-stop.ps1");
  writeFileSync(file, args[0]!);
  spawn(powershell(), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", file, ...args.slice(1)], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, ...env },
  }).unref();
};
const ZERO = Buffer.alloc(BLOCK);
/** Rewrites the guest's mark from what it really runs (apk may deliver less than the image), keeping its setup hash. */
const MARK = `h=$(sed 's/.*-//' /etc/ressac-vm-version); echo "$(cat /etc/alpine-release)-$(podman version -f '{{.Client.Version}}')-$h" >/etc/ressac-vm-version\n`;
/**
 * Run as root in the guest (stdin): `apk upgrade` detached, so the boot goes on and apk is never cut by a timeout; the
 * mark is rewritten by the job itself once apk succeeds. Skipped while an apk runs (an earlier boot's job).
 */
export const UPGRADE = `pgrep -x apk >/dev/null && exit 0
JOB=$(cat <<'EOF'
apk upgrade --no-cache || exit 1
${MARK}EOF
)
nohup sh -c "$JOB" >/dev/null 2>&1 </dev/null &
`;
/** `<alpine>-<podman>-<setup hash>`, as guest-setup.sh writes it. */
const parts = (v: string) => {
  const [alpine = "", podman = "", setup = ""] = v.split("-");
  return { alpine, podman, setup, branch: alpine.split(".").slice(0, 2).join(".") };
};
const older = (a: string, b: string): boolean => {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * Windows: Lima's host agent outlives a stop for a while with its logs open, and `limactl start` fails to unlink them
 * ("used by another process"). Removes them once that agent lets go, as start would; false if it still holds them after `ms`.
 */
export async function agentLogsFree(dir: string, ms = 60_000, remove = (f: string) => rm(f, { force: true })): Promise<boolean> {
  for (const end = Date.now() + ms; ; await sleep(500)) {
    try {
      for (const f of ["ha.stdout.log", "ha.stderr.log"]) await remove(join(dir, f));
      return true;
    } catch (e) {
      if (!["EBUSY", "EPERM"].includes((e as NodeJS.ErrnoException).code ?? "") || Date.now() > end) return false;
    }
  }
}
const BROKEN_WAIT_MS = 10_000;
const BROKEN_STEP_MS = 500;
/** A pausable machine is paused (saved by lima-driver-ressac-vz) after this long with nothing using it. */
export const PAUSE_IDLE_MS = 30_000;
export const PAUSE_POLL_MS = 10_000;
/** Files of lima-driver-ressac-vz in the instance folder: a stop saves while the request exists; a start restores a valid state. */
const SAVE_REQUEST = "ressac-vz.save";
const SAVED_STATE = "ressac-vz.state.json";

/**
 * The packaged engine folder copied to `<dataDir>/engine-<content hash>`, at a path that stays when the app moves
 * (translocation), and never rewritten while a machine that survived a relaunch still mounts it: a new content goes to a
 * new folder (its lima.yaml then differs: restarted when idle), the older ones are deleted at the next boot. A failed
 * copy falls back to the shipped folder.
 */
export function engineCopy(shipped: string, dataDir: string): string {
  return (
    stableCopy(shipped, dataDir, "engine", () => {
      const hash = createHash("sha256");
      for (const f of (readdirSync(shipped, { recursive: true }) as string[]).sort()) {
        const p = join(shipped, f);
        if (statSync(p).isFile()) hash.update(`${f}\0`).update(readFileSync(p));
      }
      return hash.digest("hex");
    }) ?? shipped
  );
}

/** Our Lima driver per system: Virtualization.framework, Cloud Hypervisor, Hyper-V (HCS). */
export const VM_DRIVERS: Partial<Record<NodeJS.Platform, string>> = { darwin: "ressac-vz", linux: "ressac-ch", win32: "ressac-hcs" };

/** The machine's tools in a shipped ressac-host/vm (Lima's bin/ and libexec/, podman, lima.yaml), `.exe` on Windows. */
export function shippedVmTools(vm: string, platform: NodeJS.Platform = process.platform) {
  const p = platform === "win32" ? win32 : posix;
  const exe = platform === "win32" ? ".exe" : "";
  const driver = VM_DRIVERS[platform];
  return {
    limactl: p.join(vm, "bin", `limactl${exe}`),
    podman: p.join(vm, `podman${exe}`),
    template: p.join(vm, "lima.yaml"),
    storageConf: p.join(vm, "podman-storage.conf"),
    driver: driver && p.join(vm, "libexec", "lima", `lima-driver-${driver}${exe}`),
    ...(platform === "win32" && { hyperVScript: p.join(vm, "hyperv-setup.ps1") }),
  };
}

/** A Windows path under one of `roots` as the guest sees it ([host root, guest root]); throws outside them. */
export function windowsGuestPath(host: string, roots: [string, string][]): string {
  const path = win32.normalize(host);
  for (const [root, guest] of roots) {
    const r = win32.normalize(root).replace(/\\+$/, "");
    if (path.toLowerCase() === r.toLowerCase()) return guest;
    if (path.toLowerCase().startsWith(r.toLowerCase() + "\\")) return guest + "/" + path.slice(r.length + 1).split("\\").join("/");
  }
  throw new Error(`not in the machine's shared folders: ${host}`);
}

/** Where vmToolsCopy puts the machine's tools: next to the machine's own folder, out of the user's data (exports, resets). */
export const MACHINE_TOOLS = `${MACHINE_HOME}-tools`;

/**
 * Whether Ressac's Podman client needs scripts/vm/podman-storage.conf: only when the storage.conf Podman would read (the
 * user's, then the system's) exists and names no driver, which makes every call warn. An unreadable one counts as one
 * with a driver: Podman's own problem, not this warning.
 */
export function needsStorageConf(env: NodeJS.ProcessEnv = process.env, home = homedir()): boolean {
  const own = [join(env.XDG_CONFIG_HOME || join(home, ".config"), "containers"), "/etc/containers", "/usr/share/containers"].map((d) => join(d, "storage.conf")).find((f) => existsSync(f));
  try {
    return own !== undefined && !/^\s*driver\s*=\s*"[^"]+"/m.test(readFileSync(own, "utf8"));
  } catch {
    return false;
  }
}

/**
 * `podman` behind a script in `dir` that gives it `conf` (CONTAINERS_STORAGE_CONF) and nothing else: set process-wide,
 * the variable would reach every child, a `docker` that is a Podman shim (Docker mode) among them, and override the
 * user's own storage. One script per Podman path, written atomically: two launches (a dev build, the app) never share
 * one. `podman` itself when the script cannot be written (the warning comes back, nothing breaks).
 */
export function podmanWithStorageConf(podman: string, conf: string, dir: string): string {
  const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  const script = join(dir, `podman-${createHash("sha256").update(podman).digest("hex").slice(0, 12)}`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const part = `${script}.part-${process.pid}`;
    writeFileSync(part, `#!/bin/sh\nCONTAINERS_STORAGE_CONF=${q(conf)} exec ${q(podman)} "$@"\n`, { mode: 0o755 });
    renameSync(part, script);
    return script;
  } catch (e) {
    console.error(`[ressac] ${script} could not be written:`, e);
    return podman;
  }
}

/**
 * The machine's tools (ressac-host/vm) copied to `<toolsDir>/vm-<hash>` when the app runs from an AppImage: its files are
 * in a mount that changes at each launch and goes when the app quits, while the quit's stop script (limactl) and the
 * machine's processes (Cloud Hypervisor, virtiofsd, passt) outlive it. Keyed by `content.sha256`, the list of every file's
 * SHA-256 written at packaging, so a launch reads one small file instead of hashing the tools. Each launch marks the copy
 * it uses (`.pid-<pid>`): a host whose machine is stopped runs nothing from it but still needs it. The copies of other
 * builds go once no live launch marks them and no process runs from them (`<proc>/<pid>/exe`, compared as real paths),
 * and so do the temporary folders of copies cut short. Null when the copy fails: the machine must not run from the mount.
 */
export function vmToolsCopy(shipped: string, toolsDir: string, proc = "/proc"): string | null {
  try {
    mkdirSync(toolsDir, { recursive: true, mode: 0o700 });
  } catch (e) {
    console.error(`[ressac] ${toolsDir} could not be made:`, e);
    return null;
  }
  const target = stableCopy(shipped, toolsDir, "vm", () => createHash("sha256").update(readFileSync(join(shipped, "content.sha256"))).digest("hex"));
  if (!target) return null;
  try {
    writeFileSync(join(target, `.pid-${process.pid}`), "");
  } catch (e) {
    console.error(`[ressac] ${target} could not be marked as in use:`, e);
  }
  try {
    const running = new Set<string>();
    const live = new Set<string>();
    for (const pid of readdirSync(proc)) {
      if (!/^\d+$/.test(pid)) continue;
      live.add(pid);
      try {
        running.add(readlinkSync(join(proc, pid, "exe")).replace(/ \(deleted\)$/, ""));
      } catch {
        // gone, or another user's
      }
    }
    const real = realpathSync(toolsDir);
    for (const old of readdirSync(toolsDir)) {
      const dir = join(toolsDir, old);
      const part = /^\.vm-part-(\d+)$/.exec(old);
      if (part) {
        if (!live.has(part[1]!)) rmSync(dir, { recursive: true, force: true });
        continue;
      }
      if (!/^vm-[0-9a-f]{12}$/.test(old)) continue;
      const marks = readdirSync(dir).flatMap((f) => /^\.pid-(\d+)$/.exec(f)?.[1] ?? []);
      // This launch's copy keeps its own mark; a dead launch's mark goes.
      for (const pid of marks) if (!live.has(pid)) rmSync(join(dir, `.pid-${pid}`), { force: true });
      if (dir === target || marks.some((pid) => live.has(pid))) continue;
      if (![...running].some((exe) => exe.startsWith(join(real, old) + "/"))) rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    console.error("[ressac] older machine tools could not be removed:", e);
  }
  return target;
}

/** `shipped` copied once to `<dir>/<prefix>-<first 12 of key()>`, through a temporary folder; null if it fails. */
function stableCopy(shipped: string, dir: string, prefix: string, key: () => string): string | null {
  try {
    const target = join(dir, `${prefix}-${key().slice(0, 12)}`);
    if (existsSync(target)) return target;
    const part = join(dir, `.${prefix}-part-${process.pid}`);
    rmSync(part, { recursive: true, force: true });
    cpSync(shipped, part, { recursive: true });
    try {
      renameSync(part, target);
    } catch (e) {
      rmSync(part, { recursive: true, force: true });
      if (!existsSync(target)) throw e; // else another launch made the same copy first
    }
    return target;
  } catch (e) {
    console.error(`[ressac] ${shipped} could not be copied:`, e);
    return null;
  }
}

/**
 * Why a Linux host cannot run the machine, "ok" when it can: its driver (lima-driver-ressac-ch) missing, no `/dev/kvm`
 * (virtualization off in the firmware, or KVM not loaded), or `/dev/kvm` closed to this user.
 */
export type LinuxSupport = "ok" | "driver-absent" | "kvm-absent" | "kvm-denied";
export async function linuxSupport(driver: string | undefined, kvm = "/dev/kvm"): Promise<LinuxSupport> {
  if (!driver || !existsSync(driver)) return "driver-absent";
  try {
    await (await open(kvm, "r+")).close();
    return "ok";
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "EACCES" || code === "EPERM" ? "kvm-denied" : "kvm-absent";
  }
}

/**
 * The memory of the machine on Linux, in MB: the processes whose command line names the instance folder (Cloud
 * Hypervisor, virtiofsd, passt, Lima's host agent and driver), summed by PSS, which counts once the guest memory they
 * share (the RSS would count it in each). Not Podman's clients: they name only `<dir>/sock/` (podman.sock, forwarded
 * by Lima). `proc` is /proc (tests give a fake one).
 */
export async function linuxMachineMemoryMB(dir: string, proc = "/proc"): Promise<number> {
  let kB = 0;
  for (const pid of await readdir(proc).catch(() => [] as string[])) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const args = (await readFile(join(proc, pid, "cmdline"), "utf8")).split("\0");
      if (!args.some((a) => a === dir || (a.includes(`${dir}/`) && !a.includes(`${dir}/sock/`)))) continue;
      kB += Number(/^Pss:\s+(\d+) kB/m.exec(await readFile(join(proc, pid, "smaps_rollup"), "utf8"))?.[1] ?? 0);
    } catch {
      // Ended meanwhile, or not ours to read.
    }
  }
  return Math.round(kB / 1024);
}

/**
 * The Lima + Podman machine that runs the workshop. Every limactl call runs with Ressac's own LIMA_HOME, so the user's
 * `~/.lima` (and its `_config/override.yaml`) never applies. Started on demand by `wake`, stopped by a poll: right away
 * when woken only for a harvest, after `idleMs` with nothing busy otherwise. Pausable (arm64, macOS 14+, the driver
 * present): paused instead (saved, restored at the next start), right away after a harvest, after 30 s otherwise.
 */
export function createMachine(o: {
  home?: string;
  /** Lima's own layout: `<prefix>/bin/limactl` finds its guest agent in `<prefix>/share/lima`. */
  limactl: string;
  podman: string;
  /** scripts/vm/lima.yaml. */
  template: string;
  /** The workflow engine folder (the kernel's docker/engine), mounted read-only for the harvests. */
  engine: string;
  ressacRoot: string;
  run?: Runner;
  busy: () => Promise<boolean>;
  /**
   * Something really runs in the machine (not this launch's own start nor a chat it is opening): a machine booted with
   * other mounts is then left running. `busy` by default.
   */
  inUse?: () => Promise<boolean>;
  /** Read at each poll: a change applies to a machine already running. */
  idleMs?: number | (() => number);
  pollMs?: number;
  /** How long a "Broken" listing is waited out before it counts as damaged (tests shorten it). */
  brokenWaitMs?: number;
  /** How long another live launch that owns the machine is waited out (the previous version's host after an update's relaunch). */
  ownerWaitMs?: number;
  supported?: () => Promise<boolean>;
  /** Why the host already knows the machine cannot run (its tools could not be put in place): shown as is. */
  unusable?: { id: string; args?: Record<string, string> };
  /** Runs the quit stop script (`sh -c <script> <args>`) so that it outlives the host; tests replace it. */
  detach?: (args: string[], env: Record<string, string>) => void;
  /** Seconds the quit stop leaves the sessions and apps in the machine to stop cleanly. */
  quitGraceS?: number;
  /** VM_IMAGES' for `arch` by default. */
  image?: VmImage;
  /** The Mac's memory in bytes (os.totalmem() by default): it sizes the VM. */
  totalMemory?: number;
  /**
   * macOS: path of lima-driver-ressac-vz; with it, on arm64 and macOS 14+, the machine pauses instead of stopping. Linux:
   * path of lima-driver-ressac-ch (Cloud Hypervisor), the only way the machine runs there.
   */
  driver?: string;
  /** process.platform by default. */
  platform?: NodeJS.Platform;
  /** Windows: whether Hyper-V can run the machine for this user (windows-hyperv.ts hyperVState by default). */
  hyperV?: () => Promise<HyperVState>;
  /** Windows: scripts/windows/hyperv-setup.ps1, run elevated by `hyperV()`. */
  hyperVScript?: string;
  /** Linux: where the machine's processes are read for `usage` (/proc by default). */
  proc?: string;
  darwinMajor?: number;
  arch?: string;
  /**
   * Runs before each pause (idle chat engines close); false (still in use) or a wake meanwhile cancels the pause. It runs
   * inside the serial chain: it must never await a machine operation (wake, stop, install, cancel, ensureStarted), or the
   * chain deadlocks.
   */
  beforePause?: () => Promise<boolean>;
}) {
  const home = o.home ?? MACHINE_HOME;
  const run = o.run ?? createRunner(hostLocale);
  const image = o.image ?? VM_IMAGES[guestArch(o.arch ?? process.arch)];
  const dir = join(home, NAME);
  const platform = o.platform ?? process.platform;
  // Linux: Cloud Hypervisor through lima-driver-ressac-ch (KVM), never paused. Windows: Hyper-V through ressac-hcs.
  const ch = platform === "linux";
  const win = platform === "win32";
  // The driver's socket (Lima 2.3.0 server.driverSocketPath: `<instance>/<driver>.drv.sock`) is 2 bytes longer than
  // Podman's: a home too long for it only runs plain vz.
  const pausable =
    platform === "darwin" &&
    !!o.driver &&
    (o.arch ?? process.arch) === "arm64" &&
    (o.darwinMajor ?? Number(release().split(".")[0])) >= 23 &&
    existsSync(o.driver) &&
    Buffer.byteLength(join(dir, "ressac-vz.drv.sock")) <= SOCKET_MAX;
  const idleOption = pausable ? PAUSE_IDLE_MS : (o.idleMs ?? 5 * 60_000); // short: the VM never gives back memory it touched until it stops
  const idleMs = typeof idleOption === "function" ? idleOption : () => idleOption;
  const pollMs = o.pollMs ?? (pausable ? PAUSE_POLL_MS : 60_000);
  const brokenWaitMs = o.brokenWaitMs ?? BROKEN_WAIT_MS;
  const memoryGiB = smallMac(o.totalMemory) ? 1.5 : 3;
  const socket = join(dir, "sock", "podman.sock");
  const { limactl, podman } = o;
  const tar = join(home, `${VOLUME_HOME}.tar`);
  const raw = join(home, `ressac-vm-${image.version}.raw`);
  const longSocket = Buffer.byteLength(socket) > (win ? SOCKET_MAX_WINDOWS : SOCKET_MAX) ? socket : undefined;
  const tooLong = longSocket !== undefined;
  /** Written by a removal, deleted by the user's « Installer »: until then nothing installs the machine on its own. */
  const removedMark = join(home, "removed");
  const absent = (): MachineStatus => (existsSync(removedMark) ? { kind: "absent", removed: true } : { kind: "absent" });
  const removedError = () => new Error(hostSay("host-machine-removed"));

  // Without LIMA_DRIVERS_PATH Lima knows no ressac-vz or ressac-ch instance (Broken): every limactl call carries it,
  // detached ones too.
  const env: Record<string, string> = { LIMA_HOME: home, ...((pausable || ch || win) && o.driver && { LIMA_DRIVERS_PATH: o.driver }) };
  const lima = (args: string[], x: { delayMs?: number; input?: string } = {}) => run(limactl, args, { delayMs: 120_000, ...x, env });
  const shell = (args: string[], x: { delayMs?: number; input?: string } = {}) => lima(["shell", "--workdir", "/", NAME, ...args], x);
  /**
   * Stops the machine, forced or not. Windows: limactl signals its host agent on its own console only, so a stop from
   * another limactl (each runs in its own here) reaches nothing: the driver attaches to the agent's console and stops it,
   * or terminates it (`--stop-machine`, vm-driver/main_windows.go).
   */
  const limaStop = async (force: boolean) => {
    if (!(win && o.driver)) return lima(force ? ["stop", "--force", NAME] : ["stop", NAME], force ? {} : { delayMs: 60_000 });
    // HCS ends the VM at once (no guest shutdown): its writes are flushed first. A failure (not running) is ignored.
    await shell(["sudo", "sync"], { delayMs: 30_000 }).catch(() => {});
    return run(o.driver, ["--stop-machine", dir, ...(force ? ["--force"] : [])], { delayMs: 240_000, env });
  };
  /** A forced delete: on Windows the machine is stopped first (limactl's own forced stop cannot reach it, see limaStop). */
  const limaDelete = async () => {
    if (win) await limaStop(false);
    return lima(["delete", "--force", NAME]);
  };
  // Windows: Podman dials the URL's path as is, and Go's dialer takes neither `C:\…` nor `/C:/…`; a device path keeps the drive.
  const url = win ? `unix:////./${socket.replaceAll("\\", "/")}` : `unix://${socket}`;
  const pod = (args: string[], delayMs = 60_000) => run(podman, ["--url", url, ...args], { delayMs });
  const detail = (r: RunResult) => (r.stderr || r.stdout).trim().split("\n").at(-1) ?? "";
  const startFailed = (d: string) => new Error(hostSay("host-machine-start-failed", { detail: d }));
  /** Errors after which only a forced removal is left: the status offers it. */
  const forceable = (message: string) => Object.assign(new Error(message), { forceRemovable: true as const });
  const damaged = () => forceable(hostSay("host-machine-damaged"));

  let status: MachineStatus = tooLong ? { kind: "error", message: hostSay("host-machine-socket-too-long", { path: longSocket }) } : absent();
  const listeners = new Set<(s: MachineStatus) => void>();
  const set = (s: MachineStatus) => {
    status = s;
    for (const l of listeners) l(s);
  };

  // Every change of the machine runs one at a time: two wakes start once, a stop never cuts a start.
  let chain: Promise<unknown> = Promise.resolve();
  let pending = 0;
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    pending++;
    const p = chain.then(f).finally(() => pending--);
    chain = p.catch(() => {});
    return p;
  };

  /**
   * Why the machine cannot run here (a host text and its arguments), undefined when it can. Asked once, unless the user
   * can change it (`hyperV`: Windows' setup, restart, new session, another account's machine): an error the status
   * shows, not "unsupported", asked again at the next try.
   */
  type WhyNot = { id: string; args?: Record<string, string>; hyperV?: HyperVFix } | undefined;
  const windowsWhy = (s: HyperVState): WhyNot =>
    s === "ok" ? undefined : s === "home" || s === "old-build" ? { id: "host-machine-unsupported" } : { id: `host-machine-windows-${s === "setup-needed" ? "setup" : s}`, hyperV: s };
  const whyStatus = (why: NonNullable<WhyNot>): MachineStatus =>
    why.hyperV ? hyperVError(why.hyperV) : { kind: "unsupported" };
  let hv: Promise<WhyNot> | undefined;
  const whyNot = (): Promise<WhyNot> =>
    (hv ??= (o.unusable
      ? Promise.resolve(o.unusable)
      : o.supported
      ? o.supported().then((ok) => (ok ? undefined : { id: "host-machine-unsupported" }))
      : ch
        ? linuxSupport(o.driver).then((r) => (r === "ok" ? undefined : { id: `host-machine-${r}`, args: { path: o.driver ?? "" } }))
        : win
          ? (o.hyperV ?? (() => hyperVState(run)))().then(windowsWhy)
          : run("sysctl", ["-n", "kern.hv_support"]).then((r) => (r.stdout.trim() === "1" ? undefined : { id: "host-machine-unsupported" }))
    ).then((w: WhyNot) => {
      if (w?.hyperV) hv = undefined;
      return w;
    }));
  const supported = async () => (await whyNot()) === undefined;
  let closed = false;
  const token = randomUUID();
  /** This launch now owns the machine: an older launch's quit stop leaves it alone. */
  /** The folder holds the exported logins (OAuth credentials): the user's alone, an older 0755 one included. */
  const ownHome = async () => {
    await mkdir(home, { recursive: true, mode: 0o700 });
    await chmod(home, 0o700);
  };
  const claim = async (t: string = token) => {
    await ownHome();
    await writeFile(join(home, "launch"), t);
  };
  /** Ressac launch (pid) that drives the machine, in `$LIMA_HOME/owner`. `launch` keeps the bare token the quit-stop scripts compare. */
  const ownerFile = join(home, "owner");
  /**
   * Another live Ressac host owns the machine: two copies of the app for one user would otherwise take it from each
   * other (one pauses or stops what the other runs). The owner must be alive and a Ressac host: its command line runs
   * host.mjs (packaged) or host/host.ts (dev); a reused pid, even Ressac's own Firefox, is not one.
   */
  async function otherOwner(): Promise<boolean> {
    const pid = Number((await readFile(ownerFile, "utf8").catch(() => "")).trim());
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false; // -1 would probe every process
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "EPERM";
      }
    };
    if (!alive()) return false;
    const ps = win
      ? await run(powershell(), ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`])
      : await run("ps", ["-p", String(pid), "-ww", "-o", "args="]);
    // A failed lookup counts as another Ressac, unless the pid died in between (ps -p exits 1 then).
    return (ps.code !== 0 && alive()) || /host\.mjs|host[\\/]host\.ts/.test(ps.stdout);
  }
  const ownerWaitMs = o.ownerWaitMs ?? 15_000;
  async function takeOwnership(): Promise<void> {
    for (const t0 = Date.now(); await otherOwner(); await sleep(500))
      if (Date.now() - t0 >= ownerWaitMs) throw new Error(hostSay("host-machine-other-ressac"));
    await ownHome();
    await writeFile(ownerFile, String(process.pid));
    // Two launches at the same instant both wrote: the last write wins, the other is refused (narrows, not closes, the window).
    if ((await readFile(ownerFile, "utf8").catch(() => "")).trim() !== String(process.pid)) throw new Error(hostSay("host-machine-other-ressac"));
  }
  const detach = o.detach ?? (win ? detachedWindows : detached);
  const quitStop = win ? QUIT_STOP_PS : QUIT_STOP;
  let claimed: Promise<void> | undefined;
  async function usable(): Promise<void> {
    if (closed) throw new Error(hostSay("host-machine-cancelled"));
    if (tooLong) throw new Error((status as { message: string }).message);
    if (await supported()) {
      await takeOwnership();
      if (claimed) return claimed.then(() => claim()); // again at each use: another Ressac's quit may have taken it
      return (claimed = claim().then(
        // Should the host die without its quit (crash, kill -9), this stops the machine; a quit or a newer launch takes the token from it.
        () => detach([quitStop, "ressac-vm-watch", limactl, NAME, "0", "0", token, String(process.pid)], env),
        (e) => {
          claimed = undefined; // tried again at the next change
          throw e;
        },
      ));
    }
    const why = (await whyNot())!;
    set(whyStatus(why));
    throw Object.assign(new Error(hostSay(why.id, why.args)), why.hyperV && { hyperV: why.hyperV });
  }

  // Lima 2.3 renames the image to `disk` at the first start; the older names count too, should that change again.
  const hasDisk = () => ["disk", "diffdisk", "basedisk"].some((f) => existsSync(join(dir, f)));

  /**
   * The instance as Lima lists it. "empty": listed with no disk at all (a create or first start that did not finish), safe
   * to delete. "damaged": a disk but neither Running nor Stopped; it may hold the logins, so it is never deleted unasked.
   */
  async function instance(): Promise<"absent" | "empty" | "damaged" | "Stopped" | "Running"> {
    // Lima lists "Broken" for a moment between the host agent's PID file and the driver's: wait it out before calling it damaged.
    const t0 = Date.now();
    let found: { name: string; status: string } | undefined;
    for (let switched = false, rewritten = false; ;) {
      const r = await lima(["list", "--json"]);
      if (r.code !== 0) throw startFailed(detail(r));
      found = r.stdout
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as { name: string; status: string })
        .find((i) => i.name === NAME);
      // Lima lists a lima.yaml it cannot read with no status (0.1.36 wrote one on Macs): write it again, once.
      if (found?.status === "" && hasDisk() && !rewritten) {
        rewritten = true;
        // Unwritable (left by a sudo run): stays damaged, so the forced removal is still offered.
        await render().then((y) => writeFile(join(dir, "lima.yaml"), y)).catch(() => {});
        continue;
      }
      if (found?.status !== "Broken" || !hasDisk()) break;
      if (Date.now() - t0 >= brokenWaitMs) {
        if (switched || pausable || !(await backToVz())) break;
        switched = true; // listed once more as a vz instance
        continue;
      }
      await sleep(BROKEN_STEP_MS);
    }
    if (!found) return "absent";
    if (!hasDisk()) return "empty";
    return found.status === "Running" || found.status === "Stopped" ? found.status : "damaged";
  }

  /** A ressac-vz instance seen by a launch without a usable driver (Lima lists it Broken): it becomes a vz one again. */
  async function backToVz(): Promise<boolean> {
    const file = join(dir, "lima.yaml");
    const yaml = await readFile(file, "utf8").catch(() => "");
    if (!/^vmType: ressac-vz$/m.test(yaml)) return false;
    await writeFile(file, yaml.replace(/^vmType: ressac-vz$/m, "vmType: vz"));
    return true;
  }

  /**
   * Paths go inside double-quoted YAML (and Lima templates some fields): refuse any that could escape them. Windows'
   * separators are escaped (\\), any other backslash refused.
   */
  function safe(path: string): string {
    if (/["\\\p{Cc}]|\{\{/u.test(win ? path.replaceAll("\\", "/") : path)) throw new Error(hostSay("host-machine-path-invalid", { path }));
    return win ? path.replaceAll("\\", "\\\\") : path;
  }
  async function render(): Promise<string> {
    const values: Record<string, string> = {
      IMAGE: safe(raw),
      RESSAC_ROOT: safe(o.ressacRoot),
      ENGINE: safe(o.engine),
      CPUS: String(Math.max(1, Math.floor(cpus().length / 2))),
      MEMORY: `${memoryGiB}GiB`,
      VMTYPE: win ? "ressac-hcs" : ch ? "ressac-ch" : pausable ? "ressac-vz" : "vz",
      // ressac-ch: Lima's host resolver, which follows the host's network (scripts/vm/lima.yaml).
      DNS: ch ? "hostResolver: {enabled: true}" : `hostResolver: {enabled: false}\ndns: [${win ? HCN_GATEWAY : HOST_ADDRESS}]`,
      MOUNT_TYPE: win ? "9p" : "virtiofs",
      DATA_POINT: win ? `\n  mountPoint: ${GUEST_DATA}` : "",
      ENGINE_POINT: win ? `\n  mountPoint: ${GUEST_ENGINE}` : "",
      // The machine runs the host's own architecture (the image is built per architecture).
      ARCH: (o.arch ?? process.arch) === "arm64" ? "aarch64" : "x86_64",
    };
    // Comments go first: they name the placeholders, and a value filled there could break out of its line.
    return (await readFile(o.template, "utf8")).replace(/^#.*\n/gm, "").replace(/\{\{(IMAGE|RESSAC_ROOT|ENGINE|CPUS|MEMORY|VMTYPE|DNS|ARCH|MOUNT_TYPE|DATA_POINT|ENGINE_POINT)\}\}/g, (_, k: string) => values[k]!);
  }

  let downloads: AbortController | undefined;
  /** The decompressed image at `raw`: downloaded (or read from a file:// URL) and checked against its SHA-256. */
  async function fetchImage(): Promise<void> {
    if (existsSync(raw)) return;
    await ownHome();
    // An older version's download or image (cut short, or left by a failed create) is never read again.
    for (const f of await readdir(home)) if (f.startsWith("ressac-vm-") && !f.startsWith(`ressac-vm-${image.version}.raw`)) await rm(join(home, f), { force: true });
    const local = image.url.startsWith("file:");
    const zst = local ? fileURLToPath(image.url) : `${raw}.zst`;
    try {
      if (local) {
        if ((await sha256File(zst)) !== image.sha256) throw new HashMismatchError();
      } else if (!existsSync(zst)) {
        downloads = new AbortController();
        set({ kind: "downloading", percent: null });
        await downloadVerified({
          ...image,
          file: zst,
          signal: downloads.signal,
          onPercent: (percent) => set({ kind: "downloading", percent }),
          cancelled: () => new Error(hostSay("host-machine-cancelled")),
        });
      }
      await decompress(zst, raw);
    } catch (e) {
      throw new Error(hostSay("host-machine-download-failed", { detail: (e as Error).message }));
    } finally {
      downloads = undefined;
    }
    if (!local) await rm(zst, { force: true });
  }

  /** zstd → raw, leaving holes for zero blocks: the 3 GiB image takes its real 1.7 GB on disk. */
  async function decompress(from: string, to: string): Promise<void> {
    const part = `${to}.part`;
    const out = await open(part, "w");
    let pos = 0;
    try {
      await pipeline(createReadStream(from), createZstdDecompress(), async (source: AsyncIterable<Buffer>) => {
        for await (const chunk of source) {
          // Contiguous non-zero blocks go out in one write.
          let from = -1;
          for (let i = 0; i < chunk.length; i += BLOCK) {
            const b = chunk.subarray(i, i + BLOCK);
            const zero = b.equals(ZERO.subarray(0, b.length));
            if (!zero && from < 0) from = i;
            if (zero && from >= 0) {
              await out.write(chunk, from, i - from, pos + from);
              from = -1;
            }
          }
          if (from >= 0) await out.write(chunk, from, chunk.length - from, pos + from);
          pos += chunk.length;
        }
      });
      await out.truncate(pos);
    } finally {
      await out.close();
    }
    await rename(part, to);
  }

  /** Boots (unless already running), waits for Podman, upgrades a guest older than the image, imports saved logins. */
  async function start(running: boolean): Promise<void> {
    if (!running) {
      await writeFile(join(dir, "lima.yaml"), await render());
      set({ kind: "starting" });
      const saved = existsSync(join(dir, SAVED_STATE));
      // A start right after a stop (a session that ends and the next one) would race the last host agent's exit.
      if (win) await agentLogsFree(dir);
      const limaStart = () => lima(["start", "--tty=false", NAME], { delayMs: 5 * 60_000 });
      let r = await limaStart();
      if (r.code !== 0 && saved) r = await limaStart(); // the state is gone by now: a cold boot
      if (r.code !== 0) throw startFailed(detail(r));
      // Windows: the guest mounts its shares and sets its network rules itself at boot (05-ressac-guest.sh); Lima only
      // warns when that fails and reports the machine up. Without them it would reach the LAN and write to its own disk.
      if (win && (await shell(["sh", "-c", GUEST_GUARDED], { delayMs: 30_000 })).code !== 0) {
        await limaStop(true);
        throw startFailed("the machine's shares or network rules are missing");
      }
      await pruneEngines();
    }
    // A restored guest's clock is late by the pause; Lima's own time sync comes only later. A failure is ignored.
    const clock = running ? undefined : shell(["sudo", "hwclock", "-s", "-u"], { delayMs: 10_000 }).catch(() => {});
    const guestVersion = async () => parts((await shell(["cat", "/etc/ressac-vm-version"])).stdout.trim());
    const want = parts(image.version);
    const owed = (g: ReturnType<typeof parts>) => g.branch === want.branch && g.setup === want.setup && (older(g.alpine, want.alpine) || older(g.podman, want.podman));
    for (let i = 0, healed = false; ; i++) {
      const r = await pod(["info"], 10_000);
      if (r.code === 0) break;
      if (i >= 30) {
        if (healed || !owed(await guestVersion())) throw startFailed(detail(r));
        // An upgrade cut short (a crash, a stop past its wait) can leave Podman broken: apk completes it, once, then Podman is asked again.
        healed = true;
        i = 0;
        await shell(["sudo", "sh"], { input: "apk fix --no-cache; apk upgrade --no-cache\n", delayMs: 10 * 60_000 });
        continue;
      }
      await sleep(500);
    }
    await clock;
    if (running) return;
    const guest = await guestVersion();
    // apk stays on the guest's Alpine branch and never runs guest-setup.sh: only a new machine brings those.
    if (guest.branch !== want.branch || guest.setup !== want.setup) {
      console.warn(`[ressac] the machine (${guest.alpine}, setup ${guest.setup}) differs from its image ${image.version}: removing it in Réglages brings the new one`);
    } else if (owed(guest)) {
      // A stop waits for it (stopInner, QUIT_STOP); one cut anyway (crash, past 5 min) is healed at the next boot.
      await shell(["sudo", "sh"], { input: UPGRADE });
    }
    await rm(raw, { force: true }); // the instance has its own disk now
    if (existsSync(tar)) {
      await pod(["volume", "create", "--ignore", VOLUME_HOME]);
      // A failed import keeps the export: the next start tries again.
      if ((await pod(["volume", "import", VOLUME_HOME, tar], 10 * 60_000)).code === 0) await rm(tar, { force: true });
    }
  }

  /** The packaged engine copies (`engine-<hash>`, engineCopy): once booted with this one, the others are mounted no more. */
  async function pruneEngines(): Promise<void> {
    const name = basename(o.engine);
    if (!name.startsWith("engine-")) return;
    const parent = dirname(o.engine);
    for (const f of await readdir(parent).catch(() => [])) if (f.startsWith("engine-") && f !== name) await rm(join(parent, f), { recursive: true, force: true }).catch(() => {});
  }

  /** An apk (the detached upgrade) runs in the guest. */
  const upgrading = async () => (await shell(["pgrep", "-x", "apk"], { delayMs: 10_000 })).code === 0;

  let timer: ReturnType<typeof setInterval> | undefined;
  let mode: WakeReason = "user";
  // Wall clock: a Mac's sleep counts as idle (a count of poll ticks would not, and the machine kept its memory past a wake).
  let idleSince = Date.now();
  let wakes = 0;
  /** `wakes` at the previous poll. */
  let polled = 0;
  let polling = false;
  function watch(reason: WakeReason): void {
    if (!timer || reason === "user") mode = reason; // a harvest on a machine running for the user keeps the idle rule
    idleSince = Date.now();
    wakes++;
    timer ??= setInterval(() => void poll(), pollMs);
    timer.unref?.();
  }
  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      const seen = wakes;
      // A harvest that woke the machine since the previous poll may not have started its container yet: one poll of grace.
      const quiet = seen === polled;
      polled = seen;
      if ((await o.busy()) || (await upgrading())) idleSince = Date.now();
      else if (mode === "harvest" ? quiet : Date.now() - idleSince >= idleMs())
        await serial(async () => {
          if (wakes === seen && timer) await idleStop(); // a wake since the busy check wins
        });
    } catch {
      // The next poll tries again.
    } finally {
      polling = false;
    }
  }
  const unwatch = () => {
    clearInterval(timer);
    timer = undefined;
  };

  /** Saves the machine (lima-driver-ressac-vz) instead of shutting it down. On failure the poll tries again. */
  async function pauseInner(): Promise<void> {
    if (await otherOwner()) return unwatch(); // another Ressac's machine: its own idle rule pauses it
    const seen = wakes;
    const go = (await o.beforePause?.()) ?? true;
    if (!go || wakes !== seen) return; // in use again, or a wake during beforePause: the poll tries later
    if ((await instance()) === "Running") {
      // Real stops hardly happen any more here: freed blocks go back to the Mac's disk at each pause (a failure is ignored).
      await shell(["sudo", "fstrim", "-a"], { delayMs: 60_000 });
      if (wakes !== seen) return; // a wake during the trim: in use again, the poll tries later
      const request = join(dir, SAVE_REQUEST);
      await writeFile(request, "");
      try {
        if ((await limaStop(false)).code !== 0) {
          const f = await limaStop(true);
          if (f.code !== 0) throw startFailed(detail(f));
        }
      } finally {
        await rm(request, { force: true }); // a later real stop must never save
      }
    }
    unwatch();
    set({ kind: "stopped" });
  }
  /** What the idle poll and memory pressure do. */
  const idleStop = () => (pausable ? pauseInner() : stopInner());

  /** On failure the poll stays armed and tries again. */
  async function stopInner(): Promise<void> {
    if (await otherOwner()) return unwatch(); // another Ressac's machine: stopped by its own idle rule or quit
    if ((await instance()) === "Running") {
      for (let i = 0; i < 150 && (await upgrading()); i++) await sleep(2000); // apk is never cut: at most 5 min
      await shell(["sudo", "fstrim", "-a"], { delayMs: 60_000 }); // gives freed blocks back to the Mac's disk
      if ((await limaStop(false)).code !== 0) {
        const f = await limaStop(true);
        if (f.code !== 0) throw startFailed(detail(f));
      }
    }
    unwatch();
    set({ kind: "stopped" });
  }

  /**
   * Up and answering. A Running machine this launch saw running (or in error) whose Podman is gone (stale after the Mac
   * slept) is force-stopped and booted again; asked twice, so one hiccup never cuts the sessions in it.
   */
  async function ensureUp(was: "Running" | "Stopped" | "damaged"): Promise<void> {
    if (was === "Running" && (status.kind === "running" || status.kind === "error")) {
      const answers = async () => (await pod(["info"], 10_000)).code === 0;
      if ((await answers()) || (await sleep(1000).then(answers))) return;
      await limaStop(true);
      was = "Stopped";
    }
    await start(was === "Running");
  }

  /**
   * Another Ressac host lives that used a machine: its crash watcher (`ressac-vm-watch`, every version since the machine
   * shipped) waits on its pid, the last argument. A failing ps is a doubt: true.
   */
  async function otherLaunchAlive(): Promise<boolean> {
    const ps = win
      ? await run(powershell(), ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | ForEach-Object CommandLine"])
      : await run("ps", ["-axww", "-o", "args="]);
    if (ps.code !== 0) return true;
    return ps.stdout.split("\n").some((l) => {
      const pid = Number(/ ressac-vm-watch .* (\d+)\s*$/.exec(l)?.[1]);
      if (!pid || pid === process.pid) return false;
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "EPERM"; // alive, another user's
      }
    });
  }

  async function boot(reason: WakeReason, was: "Running" | "Stopped"): Promise<void> {
    const booted = was === "Running" ? await readFile(join(dir, "lima.yaml"), "utf8").catch(() => null) : null;
    if (booted !== null && booted !== (await render())) {
      // Booted with other mounts: by the previous version before an update's relaunch, or by another Ressac (a dev build
      // next to the app). Restarted unless another live launch runs something in it: this launch's own start must not
      // count, nor what a launch now gone left in it (its sessions are swept only once a start succeeds).
      if ((await otherLaunchAlive()) && (await (o.inUse ?? o.busy)())) throw new Error(hostSay("host-machine-in-use"));
      await stopInner();
      was = "Stopped";
    }
    await ensureUp(was);
    watch(reason);
    set({ kind: "running" });
  }

  async function installInner(reason: WakeReason): Promise<void> {
    await usable();
    const was = await instance();
    // « Réessayer » after a failed boot boots it again; an installed machine is otherwise left as it is.
    if (was === "Running" || was === "Stopped") return status.kind === "error" ? boot(reason, was) : undefined;
    if (was === "damaged") throw damaged();
    if (was === "empty") await limaDelete();
    await fetchImage();
    const yaml = join(home, `${NAME}.yaml`);
    await writeFile(yaml, await render());
    const c = await lima(["create", "--tty=false", "--name", NAME, yaml]);
    await rm(yaml, { force: true });
    if (c.code !== 0) throw startFailed(detail(c));
    await start(false);
    watch(reason);
    set({ kind: "running" });
  }

  /** Runs a change; a failure shows as the `error` status (unless the Mac cannot run the machine at all). */
  const guard = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      const x = e as Error & { forceRemovable?: true; hyperV?: HyperVFix };
      if (status.kind !== "unsupported") set({ kind: "error", message: x.message, ...(x.forceRemovable && { forceRemovable: true as const }), ...(x.hyperV && { hyperV: x.hyperV }) });
      throw e;
    }
  };
  const guarded = <T>(f: () => Promise<T>): Promise<T> => serial(() => guard(f));
  /** A harvest never re-creates a removed machine nor retries a failing one: background work waits for the user. */
  const harvestable = () => status.kind !== "absent" && status.kind !== "error";
  /** A user's install (« Installer », « Réessayer ») clears the removal; an automatic one (AI on) refuses while it holds. */
  const install = (r: { auto?: boolean } = {}) =>
    serial(async () => {
      if (r.auto && existsSync(removedMark)) throw removedError();
      if (!r.auto) await rm(removedMark, { force: true });
      // AI on installs ahead of any use: the new machine stops once idle, as after a harvest (its first boot is owed anyway).
      return guard(() => installInner(r.auto ? "harvest" : "user"));
    });

  // The status at launch; a machine left running (crash) gets the idle rule.
  const look = async () => {
    const why = await whyNot();
    if (why) return set(whyStatus(why));
    const was = await instance();
    if (was === "Running" && !(await otherOwner())) watch("user");
    set(was === "damaged" ? { kind: "error", message: damaged().message, forceRemovable: true } : was === "Running" ? { kind: "running" } : was === "Stopped" ? { kind: "stopped" } : absent());
  };
  const known = tooLong
    ? Promise.resolve()
    : serial(look).catch(() => {
      // Lima did not answer: an installed machine must not vanish from the harvests (the wake tells the real state).
      if (status.kind === "absent" && !existsSync(removedMark) && existsSync(dir)) set({ kind: "stopped" });
    });

  return {
    kind: "machine" as const,
    binary: () => podman,
    args: () => ["--url", url],
    hostAddress: () => HOST_ADDRESS,
    /**
     * The guest's path of a host path in the shared folders: the same path on macOS and Linux; on Windows the data root
     * and the engine become /ressac/data and /ressac/engine (case-insensitive, as NTFS). Anything else throws.
     */
    guestPath: (host: string) => (win ? windowsGuestPath(host, [[o.ressacRoot, GUEST_DATA], [o.engine, GUEST_ENGINE]]) : host),
    removeBroken: async (name: string) => (await shell(["sudo", "podman", "rm", "-f", name], { delayMs: 60_000 })).code === 0,
    async up() {
      // Another live Ressac's machine is not this launch's to use: nothing runs commands in it from here (Workshop.down).
      if (tooLong || !(await supported()) || (await otherOwner())) return false;
      return (await instance().catch(() => "absent")) === "Running" && (await pod(["info"], 10_000)).code === 0;
    },
    wake: (reason: WakeReason) => {
      wakes++; // seen at once by a pause in progress (beforePause), ahead of this wake's turn
      return serial(async () => {
        // Checked in turn (after the launch's status and any removal before it), outside `guard`: the status stays.
        if (existsSync(removedMark)) throw removedError();
        if (reason === "harvest" && !harvestable()) throw new Error(hostSay("kernel-err-machine-stopped"));
        return guard(async () => {
          await usable();
          const was = await instance();
          if (was === "absent" || was === "empty" || was === "damaged") return installInner(reason);
          await boot(reason, was);
        });
      });
    },
    /** False when a harvest's wake would be refused (the machine removed, or failing): the background work then waits. */
    harvestable: async () => (await known, harvestable()),
    /**
     * Windows: hyperv-setup.ps1 elevated (UAC) for this user, then the status asked again. "Enable": Hyper-V on, the
     * user in Hyper-V Administrators; "Disable": out of it, if Ressac put them there (the machine removed first by the caller).
     */
    async hyperV(action: "Enable" | "Disable"): Promise<"ok" | "refused" | "failed"> {
      const r = o.hyperVScript ? await hyperVSetup(run, o.hyperVScript, action) : "failed";
      hv = undefined; // an ok seen before the action is stale after it (Disable)
      if (!tooLong) await serial(look).catch(() => {});
      return r;
    },
    status: () => status,
    /** Paused instead of stopped when idle (Réglages hides the idle delay then). */
    pausable: () => pausable,
    onStatus(l: (s: MachineStatus) => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    install,
    stop: () => serial(stopInner),
    /** The workshop container's memory cap in bytes: the VM's size less 0.5 GiB for the guest (Alpine, Podman, a harvest). */
    memory: () => (memoryGiB - 0.5) * 2 ** 30,
    /**
     * macOS runs short of memory: the machine stops now, as the idle poll would, unless something uses it or a wake came
     * since the last poll (its session or harvest may not have started yet).
     */
    relieve: () =>
      serial(async () => {
        if (!timer || wakes !== polled || (await o.busy()) || (await upgrading())) return;
        await idleStop();
      }),
    /** AI off: the image download in flight stops (its part is kept for the next try); a machine booting or running stops once up. */
    cancel(): Promise<void> {
      downloads?.abort();
      return serial(async () => {
        if ((await instance()) === "Running") await stopInner();
      });
    },
    /**
     * Keeps the logins: exports them first (unless an export is still waiting to be imported), then deletes the instance.
     * A damaged instance is started for that; when it cannot be, or the export fails, the instance is kept. `force`
     * deletes without any export: the logins are lost (offered in Réglages › Atelier after a damaged instance or a failed export).
     */
    remove: (r: { force?: boolean } = {}) =>
      guarded(async () => {
        if (tooLong) return;
        if (await otherOwner()) throw new Error(hostSay("host-machine-other-ressac"));
        unwatch();
        try {
          const was = await instance();
          if (!r.force && was !== "absent" && was !== "empty" && !existsSync(tar)) {
            // An instance that cannot start leaves only the forced removal.
            await ensureUp(was).catch((e) => {
              throw was === "damaged" ? damaged() : forceable((e as Error).message);
            });
            const exists = await pod(["volume", "exists", VOLUME_HOME]);
            // 1 is "no such volume"; any other failure (125, timeout) must not pass for it.
            if (exists.code !== 0 && exists.code !== 1) throw forceable(hostSay("host-machine-export-failed", { detail: detail(exists) }));
            if (exists.code === 0) {
              await ownHome();
              const e = await pod(["volume", "export", VOLUME_HOME, "--output", `${tar}.part`], 10 * 60_000);
              if (e.code !== 0) throw forceable(hostSay("host-machine-export-failed", { detail: detail(e) }));
              await chmod(`${tar}.part`, 0o600); // Podman writes it 0644: it holds the logins
              await rename(`${tar}.part`, tar);
            }
          }
          // Before the delete: one cut short (quit) must not have the next AI on install it again.
          await ownHome();
          await writeFile(removedMark, "");
          if (was !== "absent") {
            const d = await limaDelete();
            if (d.code !== 0) throw new Error(hostSay("host-machine-remove-failed", { detail: detail(d) }));
          }
        } catch (e) {
          const left = await instance().catch(() => null);
          if (left && left !== "absent") await rm(removedMark, { force: true }); // known to be still there: not removed
          // Kept, maybe running: the idle rule stops it again.
          if (left === "Running") watch("user");
          throw e;
        }
        set(absent());
      }),
    /**
     * At quit: nothing more starts, and a detached script stops the machine after a short grace, so the stop completes
     * even once Firefox has killed the host. A change in flight (a start) is waited for, then stopped.
     */
    async close() {
      closed = true;
      unwatch();
      downloads?.abort();
      const inFlight = pending > 0 || status.kind === "starting"; // as of the quit, before the awaits below
      if (tooLong || !(await supported()) || (await otherOwner())) return; // another Ressac's machine: never stopped by this quit
      // The stop duty is this quit's: a script of an older launch, and this launch's crash watcher, stand down.
      const quit = `${token}-quit`;
      await claim(quit).catch(() => {});
      // A clean quit leaves no owner behind: only a crash does, and its pid is checked (alive, a Ressac host).
      if ((await readFile(ownerFile, "utf8").catch(() => "")).trim() === String(process.pid)) await rm(ownerFile, { force: true });
      detach([quitStop, "ressac-vm-stop", limactl, NAME, String(o.quitGraceS ?? 3), inFlight ? "1" : "0", quit], env);
    },
    async usage(): Promise<{ memoryMB: number; diskMB: number } | null> {
      if (tooLong || (await instance().catch(() => "absent")) === "absent") return null;
      // Windows has no du nor lsof: the instance folder's file sizes (the VHDX grows with use), and the VM's own size
      // (HCS gives it its whole memory; vmmem's working set needs an elevated query).
      if (win) {
        return { memoryMB: memoryGiB * 1024, diskMB: Math.round((await folderBytes(dir)) / 2 ** 20) };
      }
      const diskKB = Number((await run("du", ["-sk", dir])).stdout.split(/\s/)[0]) || 0;
      if (ch) return { memoryMB: await linuxMachineMemoryMB(dir, o.proc), diskMB: Math.round(diskKB / 1024) };
      // The vz process that holds the instance's disk open is the machine (plus Lima's own small host agent).
      const pids = (await run("lsof", ["-t", join(dir, "disk")])).stdout.split("\n").filter((p) => /^\d+$/.test(p));
      // footprint, as Activity Monitor shows it: the RSS counts the VM's guest memory about twice.
      const out = pids.length ? (await run("footprint", pids)).stdout : "";
      const UNIT: Record<string, number> = { B: 1 / 1024 ** 2, KB: 1 / 1024, MB: 1, GB: 1024 };
      const memoryMB = [...out.matchAll(/\[\d+\]:.*Footprint: ([\d.]+) (B|KB|MB|GB)/g)].reduce((n, m) => n + Number(m[1]) * UNIT[m[2]!]!, 0);
      return { memoryMB: Math.round(memoryMB), diskMB: Math.round(diskKB / 1024) };
    },
  } satisfies ContainerEngine & Record<string, unknown>;
}

const HYPERV_FIXES: readonly HyperVFix[] = ["setup-needed", "restart-pending", "group-pending", "in-use"];
const hyperVError = (s: HyperVFix): MachineStatus => ({ kind: "error", message: hostSay(`host-machine-windows-${s === "setup-needed" ? "setup" : s}`), hyperV: s });

/**
 * e2e (RESSAC_TEST_MACHINE): a fixed status, `<kind>[:<percent>|damaged|<HyperVFix>|<detail>]`; its actions only note themselves in
 * `log`, and answer after `delayMs` (RESSAC_TEST_MACHINE_DELAY_MS). `absent:auto` installs at AI start (running after
 * `delayMs`); a retry on an error fails with its message, as the real one does. A removal leaves `<log>.removed`, as the real one
 * leaves its mark: absent and removed from then on (later launches included) until « Installer », which shows a download.
 * `o.idleMs`: a 200 ms poll pauses (logs `pause`) after that long with `busy()` false, as a pausable machine does; a
 * cancelled one logs `pause cancelled`. `o.holdPause`: the first pause logs `pausing` and waits for `<log>.go` (the
 * window between the busy check and beforePause that the real poll spends in workshop.busy and the serial chain).
 */
export function fakeMachine(
  spec: string,
  log: string,
  delayMs = 0,
  o: { busy?: () => Promise<boolean>; beforePause?: () => Promise<boolean>; idleMs?: number; holdPause?: boolean } = {},
): ReturnType<typeof createMachine> {
  const [kind, extra] = spec.split(":") as [MachineStatus["kind"], string | undefined];
  const removedMark = `${log}.removed`;
  let status = (
    existsSync(removedMark) ? { kind: "absent", removed: true }
    : kind === "downloading" ? { kind, percent: extra ? Number(extra) : null }
    : kind === "error" ? (extra === "damaged" ? { kind, message: hostSay("host-machine-damaged"), forceRemovable: true } : extra && HYPERV_FIXES.includes(extra as HyperVFix) ? hyperVError(extra as HyperVFix) : { kind, message: hostSay("host-machine-start-failed", { detail: extra ?? "test" }) })
    : { kind }
  ) as MachineStatus;
  const note = async (line: string) => {
    await appendFile(log, `${line}\n`);
    await sleep(delayMs);
  };
  let since = Date.now();
  let pausing = false;
  // Paused until a use or a wake: the real machine, stopped, has nothing to pause (here the chats run on the fake Docker, which never wakes it).
  let paused = false;
  let wakes = 0;
  if (o.idleMs)
    setInterval(async () => {
      if (pausing) return;
      pausing = true;
      try {
        if (await o.busy?.()) {
          since = Date.now();
          paused = false;
        } else if (!paused && Date.now() - since >= o.idleMs!) {
          const seen = wakes;
          if (o.holdPause && !existsSync(`${log}.go`)) {
            await appendFile(log, "pausing\n");
            while (!existsSync(`${log}.go`)) await sleep(50);
          }
          const go = (await o.beforePause?.()) ?? true;
          if (!go || wakes !== seen) return void (await appendFile(log, "pause cancelled\n")); // as in the real pause
          paused = true;
          await note("pause");
        }
      } catch (e) {
        console.error("[ressac] fake pause:", e);
      } finally {
        pausing = false;
      }
    }, 200).unref();
  return {
    kind: "machine",
    // A path that cannot exist: no e2e ever reaches a real podman.
    binary: () => "/nonexistent/ressac-fake-podman",
    args: () => [],
    hostAddress: () => HOST_ADDRESS,
    guestPath: (host: string) => host,
    removeBroken: async () => true,
    up: async () => false,
    wake: async (reason: WakeReason) => {
      wakes++;
      since = Date.now();
      paused = false;
      if (o.idleMs) await appendFile(log, `wake ${reason}\n`);
    },
    harvestable: async () => status.kind !== "absent",
    status: () => status,
    // As the real one after the elevated script: Windows waits for a restart, or the user is out of the group.
    // RESSAC_TEST_HYPERV=refused: the UAC prompt declined.
    hyperV: async (action: "Enable" | "Disable") => {
      await note(`hyperv ${action}`);
      if (process.env.RESSAC_TEST_HYPERV === "refused") return "refused" as const;
      status = hyperVError(action === "Enable" ? "restart-pending" : "setup-needed");
      return "ok" as const;
    },
    pausable: () => process.env.RESSAC_TEST_MACHINE_PAUSABLE === "1",
    onStatus: () => () => {},
    install: async (r = {}) => {
      if (existsSync(removedMark)) {
        if (r.auto) throw new Error(hostSay("host-machine-removed"));
        await rm(removedMark, { force: true });
        status = { kind: "downloading", percent: null };
      } else if (r.auto && extra !== "auto") return; // the fake never downloads on its own, unless asked
      await note("install");
      if (status.kind === "error") throw new Error(status.message);
      if (r.auto) status = { kind: "running" };
    },
    stop: async () => {},
    memory: () => 2.5 * 2 ** 30,
    relieve: () => note("relieve"),
    cancel: async () => {},
    remove: async (r = {}) => {
      await note(r.force ? "remove --force" : "remove");
      await writeFile(removedMark, "");
      status = { kind: "absent", removed: true };
    },
    close: async () => {},
    usage: async () => (status.kind === "running" || status.kind === "stopped" ? { memoryMB: status.kind === "running" ? 614 : 0, diskMB: 1843 } : null),
  };
}
