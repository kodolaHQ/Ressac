import { createHash } from "node:crypto";
import { win32 } from "node:path";
import type { Runner } from "../../../packages/kernel/src/index.ts";

/**
 * Whether this Windows can run the machine (ressac-hcs, Hyper-V through HCS) for this user:
 * - "home": Windows Home (no Hyper-V); "old-build": before Windows 11. Neither can be fixed from Ressac.
 * - "setup-needed": Hyper-V's services (vmcompute, hns) or the Hyper-V Administrators group (S-1-5-32-578) are missing;
 *   "restart-pending": the features are enabled, Windows waits for a restart; "group-pending": the user was added to
 *   the group, the session's token predates it (sign out and in).
 * - "in-use": another account's machine holds the HCN subnet (one machine per PC).
 */
export type HyperVState = "ok" | "home" | "old-build" | "setup-needed" | "restart-pending" | "group-pending" | "in-use";

/** Windows 11's first build. */
const WINDOWS_11 = 22000;

/**
 * One Windows PowerShell call, without elevation: key=value lines (the user's SID, the edition, the build, how many of
 * vmcompute and hns exist, a pending restart, the group in the token and among its members, Ressac's HCN networks).
 */
export const HYPERV_PROBE = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
  "$cv = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'",
  '"sid=$sid"',
  '"edition=$($cv.EditionID)"',
  '"build=$($cv.CurrentBuildNumber)"',
  '"services=" + @(Get-Service vmcompute, hns).Count',
  "\"reboot=\" + [int](Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending')",
  '"token=" + [int][bool]([Security.Principal.WindowsIdentity]::GetCurrent().Groups | ? { $_.Value -eq \'S-1-5-32-578\' })',
  '"member=" + [int][bool](Get-LocalGroupMember -SID S-1-5-32-578 | ? { $_.SID.Value -eq $sid })',
  "\"networks=\" + ((hnsdiag list networks | Select-String 'Name\\s*:\\s*(ressac-\\S+-net)' | % { $_.Matches[0].Groups[1].Value }) -join ',')",
].join("\n");

/** The HCN network ressac-hcs creates for this SID's machine (vm-driver/hcs/names_windows.go, instance "ressac"). */
export function hcsNetwork(sid: string, instance = "ressac"): string {
  const rid = sid.slice(sid.lastIndexOf("-") + 1);
  const hash = createHash("sha256").update(sid).digest("hex").slice(0, 8);
  return `ressac-${rid}-${hash}-${instance}-net`;
}

/** The state from HYPERV_PROBE's output. */
export function hyperVStateFrom(out: string): HyperVState {
  const v = Object.fromEntries(out.split(/\r?\n/).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  if (/^Core/.test(v.edition ?? "")) return "home";
  if (Number(v.build) < WINDOWS_11) return "old-build";
  if (v.services !== "2") return v.reboot === "1" ? "restart-pending" : "setup-needed";
  if (v.token !== "1") return v.member === "1" ? "group-pending" : "setup-needed";
  const own = v.sid ? hcsNetwork(v.sid) : "";
  if ((v.networks ?? "").split(",").some((n) => n && n !== own)) return "in-use";
  return "ok";
}

/** Windows PowerShell 5.1, by its path: the one every Windows 10 and 11 has. */
export const powershell = (env: NodeJS.ProcessEnv = process.env) => win32.join(env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

export async function hyperVState(run: Runner): Promise<HyperVState> {
  const r = await run(powershell(), ["-NoProfile", "-NonInteractive", "-Command", HYPERV_PROBE], { delayMs: 30_000 });
  return hyperVStateFrom(r.stdout);
}
