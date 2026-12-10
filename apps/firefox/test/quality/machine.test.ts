import { expect, test } from "vitest";
import { installedVm, limaTools, machineVerdict, newerLogin } from "../../quality/machine.ts";

test("only a machine Lima lists Stopped is reused; any other state starts over with its reason", () => {
  expect(machineVerdict("Stopped")).toEqual({ reuse: true });
  expect(machineVerdict("Running")).toEqual({ reuse: false, why: "machine laissée dans l'état « Running »" });
  expect(machineVerdict("Broken")).toMatchObject({ reuse: false });
  // limactl failed or listed nothing
  expect(machineVerdict("")).toEqual({ reuse: false, why: "machine laissée dans l'état « illisible »" });
});

test("the machine's login goes back to the volume only when it is a later refresh", () => {
  const login = (expiresAt: number) => JSON.stringify({ claudeAiOauth: { expiresAt } });
  expect(newerLogin(login(2000), login(1000))).toBe(true);
  expect(newerLogin(login(1000), login(2000))).toBe(false);
  expect(newerLogin("not json", login(1000))).toBe(false);
  expect(newerLogin(login(1000), "")).toBe(true);
});

test("a packaged Windows run drives the installed app's own Lima, with the Hyper-V driver", () => {
  const vm = installedVm("C:\\Users\\ressacqa\\AppData\\Local\\RessacQuality\\ressac.exe", "win32");
  expect(vm).toBe("C:\\Users\\ressacqa\\AppData\\Local\\RessacQuality\\ressac-host\\vm");
  expect(limaTools(vm, "win32")).toEqual({
    limactl: "C:\\Users\\ressacqa\\AppData\\Local\\RessacQuality\\ressac-host\\vm\\bin\\limactl.exe",
    driver: "C:\\Users\\ressacqa\\AppData\\Local\\RessacQuality\\ressac-host\\vm\\libexec\\lima\\lima-driver-ressac-hcs.exe",
  });
  expect(installedVm("/Users/ressacqa/Applications/Ressac.app", "darwin")).toBe("/Users/ressacqa/Applications/Ressac.app/Contents/Resources/ressac-host/vm");
  expect(limaTools("/v", "darwin")).toEqual({ limactl: "/v/bin/limactl", driver: "/v/libexec/lima/lima-driver-ressac-vz" });
});
