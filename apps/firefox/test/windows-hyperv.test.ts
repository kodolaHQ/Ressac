import { describe, expect, it } from "vitest";
import { HYPERV_PROBE, hcsNetwork, hyperVSetupArgs, hyperVState, hyperVStateFrom } from "../host/windows-hyperv";

const SID = "S-1-5-21-1-2-3-1001";
/** A Windows 11 Pro set up for this user, as the probe prints it; `over` replaces lines. */
const probe = (over: Record<string, string> = {}) =>
  Object.entries({ sid: SID, edition: "Professional", build: "26100", services: "2", reboot: "0", token: "1", member: "1", networks: "", ...over })
    .map(([k, v]) => `${k}=${v}`)
    .join("\r\n");

describe("hyperVStateFrom", () => {
  it("is ok on a set-up Pro, its own left network included", () => {
    expect(hyperVStateFrom(probe())).toBe("ok");
    expect(hyperVStateFrom(probe({ networks: hcsNetwork(SID) }))).toBe("ok");
    expect(hyperVStateFrom(probe({ networks: hcsNetwork(SID, "t3") }))).toBe("ok");
  });

  it("names the network as ressac-hcs does (vm-driver/hcs/names_windows.go)", () => {
    expect(hcsNetwork(SID)).toBe("ressac-1001-c169ebe5-ressac-net");
  });

  it("is home on every Home edition, before anything else", () => {
    for (const edition of ["Core", "CoreSingleLanguage", "CoreN", "CoreCountrySpecific"]) {
      expect(hyperVStateFrom(probe({ edition, services: "0", token: "0", member: "0" }))).toBe("home");
    }
  });

  it("is old-build before Windows 11", () => {
    expect(hyperVStateFrom(probe({ build: "19045" }))).toBe("old-build");
    expect(hyperVStateFrom(probe({ build: "22000" }))).toBe("ok");
  });

  it("asks for the setup when Hyper-V's services or the group are missing", () => {
    expect(hyperVStateFrom(probe({ services: "0" }))).toBe("setup-needed");
    expect(hyperVStateFrom(probe({ services: "1" }))).toBe("setup-needed");
    expect(hyperVStateFrom(probe({ token: "0", member: "0" }))).toBe("setup-needed");
    // Taken out by « Désactiver l'Atelier »: the session's token still has the group.
    expect(hyperVStateFrom(probe({ token: "1", member: "0" }))).toBe("setup-needed");
  });

  it("waits for a restart once the features are enabled, and for a new session once the user is in the group", () => {
    expect(hyperVStateFrom(probe({ services: "0", reboot: "1" }))).toBe("restart-pending");
    expect(hyperVStateFrom(probe({ token: "0", member: "1" }))).toBe("group-pending");
  });

  it("is in-use when another account's network holds the subnet", () => {
    const other = hcsNetwork("S-1-5-21-9-8-7-1002");
    expect(hyperVStateFrom(probe({ networks: `${hcsNetwork(SID)},${other}` }))).toBe("in-use");
  });

  it("asks for the setup when the probe printed nothing usable", () => {
    expect(hyperVStateFrom("")).toBe("setup-needed");
  });
});

describe("hyperVState", () => {
  it("runs the probe once, through Windows PowerShell", async () => {
    const calls: string[][] = [];
    const state = await hyperVState(async (command, args) => {
      calls.push([command, ...args]);
      return { code: 0, stdout: probe({ token: "0", member: "1" }), stderr: "" };
    });
    expect(state).toBe("group-pending");
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toMatch(/powershell\.exe$/i);
    expect(calls[0]).toContain(HYPERV_PROBE);
  });

  it("doubles ‘ ’ ‚ ‛ in the script path too: PowerShell ends a single-quoted string on them", () => {
    expect(hyperVSetupArgs("C:\\Users\\O’Neil\\h.ps1", "Enable").join(" ")).toContain(`'"C:\\Users\\O’’Neil\\h.ps1"'`);
  });
});
