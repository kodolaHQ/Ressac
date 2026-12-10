// The Windows side of the release pass: the installer in the Windows VM's dedicated account, reached through the PC.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RELEASE_USER } from "./packaged.ts";
import { REPO } from "./paths.ts";
import { failedPass } from "./results.ts";
import { flatten, noResults, scpError, sleep, SSH_OPTS, tail } from "./release.ts";

const PASS_TIMEOUT = 90 * 60_000;
const STEP_TIMEOUT = 15 * 60_000;
const TASK = "RessacQuality";

export type Target = { jump: string; host: string; port: string };

/** `vm` is the VM as the PC sees it, `<host>:<port>` (QEMU's forward on the PC's own loopback). */
export function windowsTarget(pc: string | undefined, vm: string | undefined): Target {
  if (!pc) throw new Error("RESSAC_QUALITY_PC non défini");
  if (!vm) throw new Error("RESSAC_QUALITY_WINDOWS non défini");
  const [, host, port] = /^([\w.-]+):(\d+)$/.exec(vm) ?? [];
  if (!host || !port) throw new Error(`RESSAC_QUALITY_WINDOWS : <hôte>:<port> attendu, pas ${vm}`);
  return { jump: `${RELEASE_USER}@${pc}`, host: `${RELEASE_USER}@${host}`, port };
}

export const windowsUnreachable = (stderr: string): string => `VM Windows injoignable (${scpError(stderr)})`;

export const checkInstallerName = (version: string, file: string): string | undefined =>
  file === `Ressac-${version}-win64-setup.exe` ? undefined : `installateur ${file}, attendu Ressac-${version}-win64-setup.exe`;

/** PowerShell's -EncodedCommand: no quoting through ssh nor the account's shell. */
export const encodePs = (script: string): string => Buffer.from(script, "utf16le").toString("base64");

// The job has no sh quoting to escape: both values are checked instead.
function checked(version: string, id: string): void {
  if (!/^\d+(\.\d+)+$/.test(version)) throw new Error(`version refusée : ${version}`);
  if (!/^[\w.-]+$/.test(id)) throw new Error(`identifiant de passe refusé : ${id}`);
}

const IN = '$in = "$HOME\\quality-in"';
const out = (id: string) => `$out = "$HOME\\quality-out\\${id}"`;

// What a killed pass left running once its task is ended: its runner, and the Ressac installed for it (only the pass uses that
// one). By path, not by tree: taskkill is refused over ssh.
const KILL = '$left = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$env:LOCALAPPDATA\\RessacQuality\\*" -or $_.Path -like "*\\nodejs\\node.exe" }; $left | Stop-Process -Force -ErrorAction SilentlyContinue; $left | Wait-Process -Timeout 10 -ErrorAction SilentlyContinue';

/** Before anything is sent: one word per missing condition, then `ok`. What a killed pass left goes first. */
export const PRECHECK = [
  `schtasks /Query /FO CSV /NH 2>$null | ForEach-Object { ($_ -split '","')[0].Trim('"\\') } | Where-Object { $_ -like '${TASK}*' } | Sort-Object -Unique | ForEach-Object { schtasks /End /TN $_ 2>$null | Out-Null; schtasks /Delete /TN $_ /F 2>$null | Out-Null }`,
  KILL,
  'Remove-Item -Recurse -Force "$HOME\\quality-in", "$HOME\\quality-out" -ErrorAction SilentlyContinue',
  'New-Item -ItemType Directory -Force "$HOME\\quality-in", "$HOME\\quality-out" | Out-Null',
  // The session's name, not its state: that one is in Windows' language.
  `if (-not (query user 2>$null | Select-String '^[> ]?${RELEASE_USER}\\s+console\\s')) { 'nogui' }`,
  // Another account's process gives no Path here.
  "if (Get-Process ressac -ErrorAction SilentlyContinue | Where-Object Path) { 'running' }",
  "if (-not ((Get-Command git -ErrorAction SilentlyContinue) -and (Get-Command corepack -ErrorAction SilentlyContinue))) { 'nonode' }",
  "if (-not (whoami /groups | Select-String -SimpleMatch 'S-1-5-32-578')) { 'nohyperv' }",
  "'ok'",
].join("\n");

/**
 * The whole pass, run by a scheduled task in the logged-on desktop: ssh's session 0 has no desktop, and its children cannot
 * follow pnpm's junctions (error 448). Native commands go through cmd, which keeps their UTF-8 output as it is.
 */
export function jobScript(version: string, id: string): string {
  checked(version, id);
  return [
    "$ProgressPreference = 'SilentlyContinue'",
    IN,
    out(id),
    'function Say($t) { Add-Content "$out.log" $t -Encoding utf8 }',
    'function Finish($code) { $code | Out-File "$out.done" -Encoding ascii; exit $code }',
    'function Run($what, $cmd) { cmd /c "$cmd >> `"$out.log`" 2>&1"; if ($LASTEXITCODE) { Say "$what : code $LASTEXITCODE"; Finish $LASTEXITCODE } }',
    // A pass killed mid-run leaves the machine up (release.ts VM_LEFTOVERS).
    '$dir = "$env:LOCALAPPDATA\\RessacQuality"',
    '$env:LIMA_HOME = "$HOME\\.ressac-vm"; $env:LIMA_DRIVERS_PATH = "$dir\\ressac-host\\vm\\libexec\\lima\\lima-driver-ressac-hcs.exe"',
    '$lima = "$dir\\ressac-host\\vm\\bin\\limactl.exe"',
    "if (Test-Path $lima) { $st = & $lima list --format '{{.Status}}' ressac 2>$null; if ($st -and $st -ne 'Stopped') { & $lima stop -f ressac 2>$null | Out-Null; Say \"machine $st arretee\" } }",
    '$o = Get-Content "$env:LIMA_HOME\\owner" -ErrorAction SilentlyContinue',
    'if ($o -and -not (Get-Process -Id $o -ErrorAction SilentlyContinue)) { Remove-Item "$env:LIMA_HOME\\owner" }',
    "$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'",
    'if (-not (Test-Path "$HOME\\ressac-src\\.git")) { Run "git init" "git init -q `"$HOME\\ressac-src`"" }',
    'Set-Location "$HOME\\ressac-src"',
    'Run "git fetch" "git fetch -q --update-head-ok `"$in\\ressac.bundle`" HEAD +refs/heads/main:refs/heads/main"',
    'Run "git checkout" "git checkout -qf --detach FETCH_HEAD"',
    'Run "pnpm install" "corepack pnpm install --frozen-lockfile"',
    // The previous one's folder and entries go by hand: Ressac's uninstaller takes accounts out of Hyper-V Administrators,
    // and installing over it would hide a file the new installer forgot.
    'Remove-Item -Recurse -Force $dir -ErrorAction SilentlyContinue; if (Test-Path $dir) { Say "ancienne installation pas retiree : $dir"; Finish 1 }',
    "$mine = { Get-ItemProperty 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { \"$($_.InstallLocation)\".TrimEnd('\\') -eq $dir } }",
    "& $mine | ForEach-Object { Remove-Item $_.PSPath -Recurse }",
    // Two builds of one version look the same otherwise.
    'Say "installateur sha256 $((Get-FileHash "$in\\ressac-setup.exe").Hash)"',
    '$p = Start-Process "$in\\ressac-setup.exe" -ArgumentList "/S", "/InstallDirectoryPath=$dir", "/DesktopShortcut=false", "/StartMenuShortcut=false" -PassThru -Wait',
    'if ($p.ExitCode) { Say "installation : code $($p.ExitCode)"; Finish 1 }',
    "$got = (& $mine).DisplayVersion",
    `if ($got -ne '${version}') { Say "version installee : $got, attendu ${version}"; Finish 1 }`,
    'Set-Location "$HOME\\ressac-src\\apps\\firefox"',
    "$env:RESSAC_QUALITY_DIR = $out",
    'cmd /c "node --disable-warning=ExperimentalWarning quality/run.ts --scope release --build packaged --app `"$dir\\ressac.exe`" >> `"$out.log`" 2>&1"',
    "Finish $LASTEXITCODE",
  ].join("\r\n");
}

/** Always sent at the end: this run's task, its processes if it still runs (timeout), its files. The install stays. */
export function cleanupScript(id: string): string {
  return [
    out(id),
    `schtasks /End /TN ${TASK}-${id} 2>$null | Out-Null`,
    `schtasks /Delete /TN ${TASK}-${id} /F 2>$null | Out-Null`,
    KILL,
    'Remove-Item -Recurse -Force "$HOME\\quality-in", $out, "$out.*" -ErrorAction SilentlyContinue',
  ].join("\n");
}

// -J takes no options of its own: without BatchMode and a timeout on the jump, a PC that is off would hang the pass.
const jumpOpts = (t: Target) => [...SSH_OPTS, "-o", "LogLevel=ERROR", "-o", `ProxyCommand=ssh ${SSH_OPTS.join(" ")} -W %h:%p ${t.jump}`];

function ps(t: Target, script: string, timeout = STEP_TIMEOUT): { code: number; out: string; err: string } {
  const prelude = "$ProgressPreference = 'SilentlyContinue'\n[Console]::OutputEncoding = [Text.Encoding]::UTF8\n";
  const r = spawnSync("ssh", [...jumpOpts(t), "-p", t.port, t.host, `powershell -NoProfile -NonInteractive -EncodedCommand ${encodePs(prelude + script)}`], { encoding: "utf8", timeout });
  return { code: r.status ?? 1, out: (r.stdout ?? "").trim(), err: r.stderr || (r.error?.message ?? "") };
}

function copy(t: Target, ...args: string[]): void {
  const r = spawnSync("scp", [...jumpOpts(t), "-P", t.port, "-r", ...args], { encoding: "utf8", timeout: STEP_TIMEOUT });
  if (r.status !== 0) throw new Error(`scp ${args.join(" ")} : ${scpError(r.stderr ?? "")}`);
}

/** The PC's copy of the installer, sent to the VM from there (170 MB that need not go through the Mac). */
function sendInstaller(t: Target, version: string): void {
  const name = `Ressac-${version}-win64-setup.exe`;
  const pc = (script: string) => spawnSync("ssh", [...SSH_OPTS, t.jump, script], { encoding: "utf8", timeout: STEP_TIMEOUT });
  const ls = pc("ls ~/Applications");
  if (ls.status !== 0) throw new Error(`PC : ${scpError(ls.stderr ?? "")}`);
  const found = ls.stdout.split("\n").filter((f) => f.endsWith("-win64-setup.exe"));
  if (!found.some((f) => !checkInstallerName(version, f))) throw new Error(found[0] ? checkInstallerName(version, found.at(-1)!) : `${name} absent de ~/Applications sur le PC`);
  const r = pc(`scp ${SSH_OPTS.join(" ")} -P ${t.port} ~/Applications/${name} ${t.host}:quality-in/ressac-setup.exe`);
  if (r.status !== 0) throw new Error(`copie de ${name} dans la VM : ${scpError(r.stderr ?? "")}`);
}

export function windowsPackaged(side: string, version: string, id: string): void {
  const t = windowsTarget(process.env.RESSAC_QUALITY_PC, process.env.RESSAC_QUALITY_WINDOWS);
  const job = jobScript(version, id);
  const pre = ps(t, PRECHECK, 120_000);
  if (pre.code !== 0 || !pre.out.endsWith("ok")) throw new Error(windowsUnreachable(pre.err || pre.out));
  const missing = new Set(pre.out.split(/\r?\n/));
  if (missing.has("nogui")) throw new Error(`bureau Windows de ${RELEASE_USER} fermé`);
  if (missing.has("running")) throw new Error(`Ressac déjà ouvert dans ${RELEASE_USER} (VM Windows)`);
  if (missing.has("nonode")) throw new Error("git ou corepack absents de la VM Windows");
  if (missing.has("nohyperv")) throw new Error(`${RELEASE_USER} n'est pas dans « Administrateurs Hyper-V » (VM Windows)`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-windows-"));
  try {
    sendInstaller(t, version);
    const bundle = path.join(tmp, "ressac.bundle");
    // main too: run.ts reads `git log main..HEAD`.
    execFileSync("git", ["bundle", "create", bundle, "HEAD", "main"], { cwd: REPO, stdio: "ignore" });
    // With a BOM: Windows PowerShell reads a script without one in the system's code page.
    fs.writeFileSync(path.join(tmp, "job.ps1"), "﻿" + job);
    copy(t, bundle, path.join(tmp, "job.ps1"), `${t.host}:quality-in/`);
    const start = ps(
      t,
      [
        // /TR is limited to 261 characters: a script file. /IT: in the logged-on desktop. 00:00 is past: started
        // below, and never again alone when this command is killed.
        `cmd /c "schtasks /Create /TN ${TASK}-${id} /TR \`"powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File $HOME\\quality-in\\job.ps1\`" /SC ONCE /ST 00:00 /IT /F 2>&1"`,
        "if ($LASTEXITCODE) { exit 1 }",
        `cmd /c "schtasks /Run /TN ${TASK}-${id} 2>&1"`,
        "exit $LASTEXITCODE",
      ].join("\n"),
    );
    if (start.code !== 0) throw new Error(`tâche planifiée Windows : ${tail(start.out || start.err, 3)}`);

    let done = "";
    let missed = 0;
    // Done only on a read that worked.
    for (const end = Date.now() + PASS_TIMEOUT; Date.now() < end; sleep(30_000)) {
      const r = ps(t, `${out(id)}\nif (Test-Path "$out.done") { Get-Content "$out.done" }`, 60_000);
      if (r.code === 0 && r.out) {
        done = r.out;
        break;
      }
      missed = r.code === 0 ? 0 : missed + 1;
      if (missed === 10) throw new Error(`${windowsUnreachable(r.err)}, en pleine passe`);
    }
    const log = path.join(side, "run.log");
    try {
      copy(t, `${t.host}:quality-out/${id}.log`, log);
    } catch {
      // No log yet: the reason below says so.
    }
    if (!done) noResults(log, `pas finie en ${PASS_TIMEOUT / 60_000} min`);
    // No run folder when the job stopped before run.ts made one: the log says why.
    if (ps(t, `${out(id)}\nif (Test-Path $out) { 'yes' }`).out === "yes") {
      const pulled = path.join(path.dirname(side), ".windows");
      copy(t, `${t.host}:quality-out/${id}`, pulled);
      flatten(pulled, side);
    }
    if (!fs.existsSync(path.join(side, "results.jsonl"))) noResults(log, `code ${done}`);
    if (done !== "0") failedPass(side, `la passe a quitté avec le code ${done}`);
  } finally {
    ps(t, cleanupScript(id), 120_000);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
