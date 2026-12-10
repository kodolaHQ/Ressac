import { expect, test } from "vitest";
import { SKIPS } from "../../quality/release.ts";
import { checkInstallerName, cleanupScript, encodePs, jobScript, PRECHECK, windowsTarget, windowsUnreachable } from "../../quality/windows.ts";

test("a PowerShell script travels as UTF-16LE base64", () => {
  expect(Buffer.from(encodePs("é"), "base64")).toEqual(Buffer.from("é", "utf16le"));
});

test("the side needs both the PC and the VM", () => {
  expect(() => windowsTarget(undefined, "localhost:2222")).toThrow("RESSAC_QUALITY_PC non défini");
  expect(() => windowsTarget("192.168.1.93", undefined)).toThrow("RESSAC_QUALITY_WINDOWS non défini");
  expect(() => windowsTarget("192.168.1.93", "localhost")).toThrow("RESSAC_QUALITY_WINDOWS");
  expect(windowsTarget("192.168.1.93", "localhost:2222")).toEqual({ jump: "ressacqa@192.168.1.93", host: "ressacqa@localhost", port: "2222" });
});

test("an unreachable VM is said with ssh's own reason", () => {
  expect(windowsUnreachable("ssh: connect to host localhost port 2222: Connection refused\n")).toBe("VM Windows injoignable (ssh: connect to host localhost port 2222: Connection refused)");
});

test("only the release's own installer is taken", () => {
  expect(checkInstallerName("0.1.42", "Ressac-0.1.41-win64-setup.exe")).toMatch(/0\.1\.42/);
  expect(checkInstallerName("0.1.42", "Ressac-0.1.42-win64-setup.exe")).toBeUndefined();
});

test("a version or run id that could reach a shell as code is refused", () => {
  expect(() => jobScript("0.1.42'; calc", "id")).toThrow("version");
  expect(() => jobScript("0.1.42", "a b")).toThrow("identifiant");
});

test("a killed pass leaves nothing: its task, then its runner and the Ressac it installed, never another one", () => {
  for (const script of [PRECHECK, cleanupScript("run-1")]) {
    expect(script).toContain("\\RessacQuality\\*");
    expect(script).toContain("\\nodejs\\node.exe");
    // Ended last, the task's shell would start the pass's next step.
    expect(script.indexOf("schtasks /End")).toBeLessThan(script.indexOf("Stop-Process"));
    // Refused over ssh (measured: access denied).
    expect(script).not.toContain("taskkill");
  }
  expect(cleanupScript("run-1")).toContain("schtasks /Delete /TN RessacQuality-run-1 /F");
});

test("the build is installed in an emptied folder: a file the new installer forgot is missing, as for a new user", () => {
  const job = jobScript("0.1.42", "id");
  expect(job).toContain("Remove-Item -Recurse -Force $dir");
  expect(job.indexOf("Remove-Item -Recurse -Force $dir")).toBeLessThan(job.indexOf("Start-Process"));
});

test("--skip windows exists", () => {
  expect(SKIPS).toContain("windows");
});
