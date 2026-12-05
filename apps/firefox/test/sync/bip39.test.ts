import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { fromWords, toWords } from "../../host/sync/bip39.ts";
import { WORDS } from "../../host/sync/bip39-english.ts";

it("the word list is the 2048 BIP39 words", () => {
  expect(WORDS.length).toBe(2048);
  expect(new Set(WORDS).size).toBe(2048);
  expect([WORDS[0], WORDS[2047]]).toEqual(["abandon", "zoo"]);
});

it("32 zero bytes give the BIP39 test vector: 23 × abandon, then art", () => {
  expect(toWords(Buffer.alloc(32))).toEqual([...Array<string>(23).fill("abandon"), "art"]);
});

it("words give their bytes back, however they were typed", () => {
  for (const e of [randomBytes(32), Buffer.alloc(32, 0xff), Buffer.alloc(32)]) {
    const w = toWords(e);
    expect(w).toHaveLength(24);
    expect(fromWords(w)).toEqual(e);
    expect(fromWords(w.map((x) => `  ${x.toUpperCase()} `))).toEqual(e);
  }
});

it("a typo, two words swapped or a missing word give null", () => {
  const w = toWords(Buffer.from(Array.from({ length: 32 }, (_, i) => i * 7 + 1)));
  expect(fromWords(w.with(3, "abandonn"))).toBeNull();
  // A real word in the wrong place: only the checksum catches it.
  expect(fromWords(w.with(3, w[3] === "zoo" ? "abandon" : "zoo"))).toBeNull();
  expect(w[0]).not.toBe(w[1]);
  expect(fromWords([w[1]!, w[0]!, ...w.slice(2)])).toBeNull();
  expect(fromWords(w.slice(0, 23))).toBeNull();
});
