import { expect, test } from "vitest";
import { machineVerdict, newerLogin } from "../../quality/machine.ts";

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
