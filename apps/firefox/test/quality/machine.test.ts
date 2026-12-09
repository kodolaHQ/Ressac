import { expect, test } from "vitest";
import { machineVerdict } from "../../quality/machine.ts";

test("only a machine Lima lists Stopped is reused; any other state starts over with its reason", () => {
  expect(machineVerdict("Stopped")).toEqual({ reuse: true });
  expect(machineVerdict("Running")).toEqual({ reuse: false, why: "machine laissée dans l'état « Running »" });
  expect(machineVerdict("Broken")).toMatchObject({ reuse: false });
  // limactl failed or listed nothing
  expect(machineVerdict("")).toEqual({ reuse: false, why: "machine laissée dans l'état « illisible »" });
});
