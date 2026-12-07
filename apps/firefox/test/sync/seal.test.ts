import { expect, it } from "vitest";
import { newVaultKey } from "../../host/sync/crypto.ts";
import { openEntries, sealEntries, type SealedFile } from "../../host/sync/seal.ts";

const v = { c: 1, d: "dev" };
const file = (): SealedFile => ({
  known: {
    "login/g1": { v, data: { origin: "https://a.test", password: "pw-seal-test-1" } },
    "login/g2": { v, del: true },
    "space/x": { v, data: { name: "Perso" } },
  },
  pending: [{ kind: "passport", id: "p1", data: { value: "passport-seal-test-1" } }, { kind: "space", id: "y", data: { name: "Pro" } }],
});

it("seals login and passport data, leaves other kinds and tombstones as they are", () => {
  const s = sealEntries(file(), newVaultKey());
  const text = JSON.stringify(s);
  expect(text).not.toContain("pw-seal-test-1");
  expect(text).not.toContain("passport-seal-test-1");
  expect(s.known["login/g1"]!.data).toBeUndefined();
  expect(s.known["login/g1"]!.sealed).toMatch(/^[A-Za-z0-9+/=]{40,}$/);
  expect(s.known["login/g2"]).toEqual({ v, del: true });
  expect(s.known["space/x"]).toEqual(file().known["space/x"]);
  expect(s.pending![1]).toEqual(file().pending![1]);
});

it("opens what it sealed with the same key", () => {
  const k = newVaultKey(), s = sealEntries(file(), k);
  expect(openEntries(s, k)).toBe(false);
  expect(s).toEqual(file());
});

it("a key that does not open them drops the sealed entries, and only them", () => {
  for (const [sealWith, openWith] of [[newVaultKey(), newVaultKey()], [newVaultKey(), null], [null, newVaultKey()]] as const) {
    const s = sealEntries(file(), sealWith);
    expect(openEntries(s, openWith)).toBe(true);
    expect(Object.keys(s.known)).toEqual(["login/g2", "space/x"]);
    expect(s.pending).toEqual([file().pending![1]]);
  }
});

it("a sealed entry moved to another item does not open", () => {
  const k = newVaultKey(), s = sealEntries(file(), k);
  s.known["login/g3"] = s.known["login/g1"]!;
  delete s.known["login/g1"];
  expect(openEntries(s, k)).toBe(true);
  expect(s.known["login/g3"]).toBeUndefined();
});
