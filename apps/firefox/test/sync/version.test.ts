import { expect, it } from "vitest";
import { newer, tick } from "../../host/sync/version.ts";

it("orders by counter first, then by device id", () => {
  expect(newer({ c: 2, d: "a" }, { c: 1, d: "z" })).toBe(true);
  expect(newer({ c: 1, d: "b" }, { c: 1, d: "a" })).toBe(true);
  expect(newer({ c: 1, d: "a" }, { c: 1, d: "b" })).toBe(false);
});
it("a version is not newer than itself", () => {
  const v = { c: 4, d: "devA" };
  expect(newer(v, v)).toBe(false);
});
it("ticks past both the local counter and the one seen", () => {
  expect(tick(3, 7)).toBe(8);
  expect(tick(9, 2)).toBe(10);
});
