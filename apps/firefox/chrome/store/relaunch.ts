/**
 * Waits for the app (pid $1) to be gone, 60 s at most, then starts it again with the remaining arguments: on macOS
 * through `open -n` (`--env K=V … <bundle>`), elsewhere `<program> K=V …`: the variables exported, then the program run
 * (with any arguments after them). Not through `env`, which takes a program path holding « = » for a variable.
 */
const WAIT = 'i=0; while kill -0 "$1" 2>/dev/null; do i=$((i+1)); [ $i -gt 300 ] && exit 1; sleep 0.2; done; shift; ';
export const RELAUNCH_SCRIPT = WAIT + 'exec /usr/bin/open -n "$@"';
export const RELAUNCH_SCRIPT_PC =
  WAIT + 't=$1; shift; while [ $# -gt 0 ] && case $1 in *=*) true ;; *) false ;; esac; do export "$1"; shift; done; exec "$t" "$@"';

export type RelaunchPlatform = "macosx" | "linux" | "win";

/**
 * Arguments of `/bin/sh` for a relaunch of `target` once `pid` is gone, `env` given to the new process. `target`: the
 * bundle on macOS, the program elsewhere.
 */
export function relaunchArgs(pid: number, target: string, env: Record<string, string> = {}, platform: RelaunchPlatform = "macosx"): string[] {
  if (platform === "macosx") return ["-c", RELAUNCH_SCRIPT, "sh", String(pid), ...Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`]), target];
  return ["-c", RELAUNCH_SCRIPT_PC, "sh", String(pid), target, ...Object.entries(env).map(([k, v]) => `${k}=${v}`)];
}

/**
 * What to start again: macOS, the bundle (Ressac.app/Contents/MacOS/ressac → Ressac.app); Linux, the AppImage file when
 * running from one (its mount goes away with the app), else the program. From one: the program is in its mount
 * ($APPDIR), not an APPIMAGE passed on by another AppImage this Ressac was started from (a terminal in one).
 */
export function relaunchTarget(platform: RelaunchPlatform, exe: string, appImage: string | undefined, appDir?: string): string {
  if (platform === "macosx") return exe.split("/").slice(0, -3).join("/");
  return appImage && appDir && exe.startsWith(appDir + "/") ? appImage : exe;
}

/** A PowerShell literal: single quotes, a quote inside doubled (PowerShell takes ‘ ’ ‚ ‛ for one too). */
const psQuote = (v: string): string => `'${v.replace(/['\u2018-\u201B]/g, "$&$&")}'`;

/**
 * Windows has no /bin/sh: PowerShell waits for the app (pid) to be gone, 60 s at most, then starts `exe` with `env`.
 * Its process inherits the variables set before Start-Process.
 */
export function windowsRelaunchScript(pid: number, exe: string, env: Record<string, string> = {}): string {
  return [
    `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    "if ($p -and -not $p.WaitForExit(60000)) { exit 1 }",
    ...Object.entries(env).map(([k, v]) => `[Environment]::SetEnvironmentVariable(${psQuote(k)}, ${psQuote(v)})`),
    `Start-Process -FilePath ${psQuote(exe)}`,
  ].join("; ");
}

/** PowerShell's -EncodedCommand: the script in UTF-16LE, base64. No quoting of its own to survive Windows' command line. */
export const encodedCommand = (script: string): string =>
  btoa(script.split("").map((c) => String.fromCharCode(c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8)).join("")); // UTF-16 units, an emoji's two included

/** The variables a relaunched process must keep (its profile): `open` passes none of ours otherwise. */
export const RELAUNCH_ENV = ["XRE_PROFILE_PATH", "XRE_PROFILE_LOCAL_PATH"];

/** RELAUNCH_ENV's values in this process, unset ones left out. */
export const relaunchEnv = (): Record<string, string> => Object.fromEntries(RELAUNCH_ENV.map((k) => [k, Services.env.get(k)]).filter(([, v]) => v));

/**
 * Reopens the app once this process has quit; the caller quits. Kept over Firefox's own restart (eRestart, through
 * updater.app on macOS): it carries RELAUNCH_ENV and behaves the same whether the build ships the updater or not
 * (dev builds do not). A pending update is applied at that launch either way.
 */
export function relaunchAfterQuit(env: Record<string, string> = {}): boolean {
  const platform = Services.appinfo.OS === "Darwin" ? "macosx" : Services.appinfo.OS === "WINNT" ? "win" : "linux";
  const exe = Services.dirsvc.get("XREExeF", Ci.nsIFile).path;
  const process = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
  process.startHidden = true;
  if (platform === "win") {
    const ps = Services.dirsvc.get("SysD", Ci.nsIFile);
    ps.append("WindowsPowerShell");
    ps.append("v1.0");
    ps.append("powershell.exe");
    process.init(ps);
    const args = ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encodedCommand(windowsRelaunchScript(Services.appinfo.processID, exe, env))];
    process.runw(false, args, args.length);
    return true;
  }
  const sh = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  sh.initWithPath("/bin/sh");
  process.init(sh);
  const args = relaunchArgs(Services.appinfo.processID, relaunchTarget(platform, exe, Services.env.get("APPIMAGE") || undefined, Services.env.get("APPDIR") || undefined), env, platform);
  process.runw(false, args, args.length);
  return true;
}
