import { expect, it } from "vitest";
import { fingerprint, identityFromSeed, newIdentity, unwrap, wrap } from "../../host/sync/wrap.ts";

const payload = Buffer.from("vault key bytes");

it("unwraps what was wrapped to its public key", () => {
  const id = newIdentity();
  expect(id.pub.length).toBe(32);
  expect(unwrap(id.priv, wrap(id.pub, payload, "k/1"), "k/1")?.equals(payload)).toBe(true);
  const salt = Buffer.from("salt");
  expect(unwrap(id.priv, wrap(id.pub, payload, "k/1", salt), "k/1", salt)?.equals(payload)).toBe(true);
});
it("gives null for a wrong key, info, salt, a flipped byte, a short blob or a bad private key", () => {
  const id = newIdentity();
  const salt = Buffer.from("salt");
  const blob = wrap(id.pub, payload, "k/1", salt);
  expect(unwrap(newIdentity().priv, blob, "k/1", salt)).toBeNull();
  expect(unwrap(id.priv, blob, "k/2", salt)).toBeNull();
  expect(unwrap(id.priv, blob, "k/1", Buffer.from("other"))).toBeNull();
  expect(unwrap(id.priv, blob, "k/1")).toBeNull();
  for (const i of [0, 31, 32, blob.length - 1]) {
    const bad = Buffer.from(blob);
    bad[i] = bad[i]! ^ 1;
    expect(unwrap(id.priv, bad, "k/1", salt)).toBeNull();
  }
  expect(unwrap(id.priv, blob.subarray(0, 20), "k/1", salt)).toBeNull();
  expect(unwrap(Buffer.from("junk"), blob, "k/1", salt)).toBeNull();
});
it("two wraps of the same payload differ", () => {
  const id = newIdentity();
  expect(wrap(id.pub, payload, "i").equals(wrap(id.pub, payload, "i"))).toBe(false);
});
it("derives the same identity from the same seed, and it unwraps", () => {
  const seed = Buffer.alloc(32, 7);
  const a = identityFromSeed(seed);
  expect(a.pub.equals(identityFromSeed(seed).pub)).toBe(true);
  expect(a.pub.equals(identityFromSeed(Buffer.alloc(32, 8)).pub)).toBe(false);
  expect(unwrap(a.priv, wrap(a.pub, payload, "i"), "i")?.equals(payload)).toBe(true);
});
it("fingerprints as 16 hex chars", () => {
  expect(fingerprint(Buffer.alloc(32))).toMatch(/^[0-9a-f]{16}$/);
});
