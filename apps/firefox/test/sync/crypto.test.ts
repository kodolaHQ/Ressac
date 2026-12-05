import { expect, it } from "vitest";
import { newVaultKey, open, seal } from "../../host/sync/crypto.ts";

it("opens what it sealed, with the same key and aad", () => {
  const k = newVaultKey();
  expect(open(k, seal(k, Buffer.from("réglages"), "v1/devA/1"), "v1/devA/1")?.toString()).toBe("réglages");
});
it("refuses a wrong key, a wrong aad, a flipped byte and a truncated input", () => {
  const k = newVaultKey(), s = seal(k, Buffer.from("x"), "a");
  expect(open(newVaultKey(), s, "a")).toBeNull();
  expect(open(k, s, "b")).toBeNull();
  const t = Buffer.from(s); t[20]! ^= 1; expect(open(k, t, "a")).toBeNull();
  expect(open(k, s.subarray(0, s.length - 1), "a")).toBeNull();
  expect(open(k, Buffer.alloc(0), "a")).toBeNull();
});
it("never reuses a nonce", () => {
  const k = newVaultKey();
  expect(seal(k, Buffer.from("x"), "a").subarray(0, 12)).not.toEqual(seal(k, Buffer.from("x"), "a").subarray(0, 12));
});
