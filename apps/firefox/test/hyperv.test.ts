import { describe, expect, it } from "vitest";
import { hyperVSetup, hyperVSetupArgs } from "../host/windows-hyperv";

describe("hyperVSetupArgs", () => {
  it("elevates the script with the caller's SID, its path quoted for Start-Process", () => {
    const args = hyperVSetupArgs(String.raw`C:\Program Files\Ressac\vm\hyperv-setup.ps1`, "Enable");
    expect(args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);
    const cmd = args[3]!;
    // The SID is read by the unelevated shell: the elevated one may run as another account (a standard user's UAC).
    expect(cmd).toMatch(/^\$s = \[Security\.Principal\.WindowsIdentity\]::GetCurrent\(\)\.User\.Value;/);
    expect(cmd).toContain("-Verb RunAs -Wait -PassThru");
    expect(cmd).toContain(String.raw`'"C:\Program Files\Ressac\vm\hyperv-setup.ps1"'`);
    expect(cmd).toContain("'-Enable', '-Sid', $s");
  });

  it("doubles a quote in the path, and names the action asked", () => {
    const cmd = hyperVSetupArgs(String.raw`C:\Users\O'Brien\Ressac\vm\hyperv-setup.ps1`, "Disable")[3]!;
    expect(cmd).toContain(String.raw`'"C:\Users\O''Brien\Ressac\vm\hyperv-setup.ps1"'`);
    expect(cmd).toContain("'-Disable'");
  });
});

describe("hyperVSetup", () => {
  it("ok on exit 0, refused when UAC was declined (1223), failed otherwise", async () => {
    for (const [code, result] of [[0, "ok"], [1223, "refused"], [1, "failed"]] as const) {
      expect(await hyperVSetup(async () => ({ code, stdout: "", stderr: "" }), "x.ps1", "Enable")).toBe(result);
    }
  });
});

describe("hyperv-setup.ps1", () => {
  it("takes a local account's SID and an Entra ID account's, nothing else", async () => {
    const { readFileSync } = await import("node:fs");
    const script = readFileSync(new URL("../scripts/windows/hyperv-setup.ps1", import.meta.url), "utf8");
    // The check as the script writes it (-notmatch, case-insensitive like PowerShell).
    const pattern = new RegExp(/\$Sid -notmatch '([^']+)'/.exec(script)![1]!, "i");
    expect(pattern.test("S-1-5-21-4115757451-931054684-3862372427-1000")).toBe(true);
    expect(pattern.test("S-1-12-1-1234567890-1234567890-1234567890-1234567890")).toBe(true);
    for (const bad of ["S-1-5-32-578", "S-1-5-18", "S-1-5-21-1-2-3-1000; whoami", "S-1-12-1-1-2-3"]) expect(pattern.test(bad)).toBe(false);
  });
});
