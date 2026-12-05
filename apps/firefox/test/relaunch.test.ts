import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { encodedCommand, RELAUNCH_SCRIPT, RELAUNCH_SCRIPT_PC, relaunchArgs, relaunchTarget, windowsRelaunchScript } from "../chrome/store/relaunch";

test("the relaunch waits for the app to be gone, then opens the bundle with the variables", () => {
  expect(relaunchArgs(42, "/A b/Ressac.app", { K: "v w" })).toEqual(["-c", RELAUNCH_SCRIPT, "sh", "42", "--env", "K=v w", "/A b/Ressac.app"]);
  // The real script, `open` replaced by a print, against a process that lives 0.6 s (not our child: a child of ours
  // would stay a zombie, alive to `kill -0`, while this test blocks).
  const pid = Number(execFileSync("/bin/sh", ["-c", "sleep 0.6 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }));
  const started = Date.now();
  const args = relaunchArgs(pid, "/A b/Ressac.app", { K: "v w" });
  args[1] = RELAUNCH_SCRIPT.replace("/usr/bin/open", "printf '%s|'");
  expect(execFileSync("/bin/sh", args, { encoding: "utf8" })).toBe("-n|--env|K=v w|/A b/Ressac.app|");
  expect(Date.now() - started).toBeGreaterThan(400);
});

test("on a PC the relaunch starts the program with the variables, whatever its path holds", () => {
  expect(relaunchArgs(42, "/opt/Ressac/ressac", { K: "v w" }, "linux")).toEqual(["-c", RELAUNCH_SCRIPT_PC, "sh", "42", "/opt/Ressac/ressac", "K=v w"]);
  const pid = Number(execFileSync("/bin/sh", ["-c", "sleep 0.6 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }));
  const args = relaunchArgs(pid, "/bin/sh", { RESSAC_K: "v w" }, "linux");
  // The program run is a shell printing the variable it received: the real script, nothing replaced.
  args.push("-c", 'printf "%s" "$RESSAC_K"');
  expect(execFileSync("/bin/sh", args, { encoding: "utf8" })).toBe("v w");
  // A program in a folder named with « = » (env would read it as a variable and run nothing).
  const dir = mkdtempSync(join(tmpdir(), "a=b-"));
  try {
    const prog = join(dir, "x=y");
    writeFileSync(prog, '#!/bin/sh\nprintf "%s" "$RESSAC_K"\n', { mode: 0o755 });
    expect(execFileSync("/bin/sh", relaunchArgs(process.pid + 4_000_000, prog, { RESSAC_K: "ok" }, "linux"), { encoding: "utf8" })).toBe("ok");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the target: the bundle on macOS, the AppImage file when there is one", () => {
  expect(relaunchTarget("macosx", "/Applications/Ressac.app/Contents/MacOS/ressac", undefined)).toBe("/Applications/Ressac.app");
  expect(relaunchTarget("linux", "/tmp/.mount_RessacX/usr/lib/ressac/ressac", "/home/a/Ressac.AppImage", "/tmp/.mount_RessacX")).toBe("/home/a/Ressac.AppImage");
  expect(relaunchTarget("linux", "/opt/ressac/ressac", undefined)).toBe("/opt/ressac/ressac");
  // Started from a terminal inside another AppImage: its APPIMAGE and APPDIR are not this program's.
  expect(relaunchTarget("linux", "/opt/ressac/ressac", "/home/a/Editor.AppImage", "/tmp/.mount_EditorY")).toBe("/opt/ressac/ressac");
});

test("on Windows PowerShell waits for the app, sets the variables, starts the program; quotes survive", () => {
  const script = windowsRelaunchScript(42, "C:\\Program Files\\Res'sac\\ressac.exe", { XRE_PROFILE_PATH: "C:\\Users\\a b\\p" });
  expect(script).toBe(
    "$p = Get-Process -Id 42 -ErrorAction SilentlyContinue; if ($p -and -not $p.WaitForExit(60000)) { exit 1 }; " +
      "[Environment]::SetEnvironmentVariable('XRE_PROFILE_PATH', 'C:\\Users\\a b\\p'); Start-Process -FilePath 'C:\\Program Files\\Res''sac\\ressac.exe'",
  );
  // -EncodedCommand is UTF-16LE in base64, accents included.
  expect(Buffer.from(encodedCommand("é$p"), "base64").toString("utf16le")).toBe("é$p");
  // PowerShell ends a single-quoted string on ‘ ’ ‚ ‛ too (a Windows account named O’Neil); an emoji is two UTF-16 units.
  expect(windowsRelaunchScript(1, "C:\\Users\\O’Neil\\r.exe")).toContain("'C:\\Users\\O’’Neil\\r.exe'");
  expect(Buffer.from(encodedCommand("C:\\🌊\\r"), "base64").toString("utf16le")).toBe("C:\\🌊\\r");
});
