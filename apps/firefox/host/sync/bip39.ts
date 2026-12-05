import { createHash } from "node:crypto";
import { WORDS } from "./bip39-english.ts";

const checksum = (entropy: Buffer) => createHash("sha256").update(entropy).digest()[0]!;

/** The 24 BIP39 words for 32 bytes: 11 bits a word, the last 8 bits a checksum, so a mistyped word is caught. */
export function toWords(entropy: Buffer): string[] {
  if (entropy.length !== 32) throw new Error("32 bytes expected");
  const bits = BigInt(`0x${entropy.toString("hex")}${checksum(entropy).toString(16).padStart(2, "0")}`);
  return Array.from({ length: 24 }, (_, i) => WORDS[Number((bits >> BigInt(11 * (23 - i))) & 2047n)]!);
}

/** The 32 bytes behind 24 words (trimmed, lowercased), or null on an unknown word, a wrong count or a bad checksum. */
export function fromWords(words: string[]): Buffer | null {
  if (words.length !== 24) return null;
  let bits = 0n;
  for (const w of words) {
    const i = WORDS.indexOf(w.trim().toLowerCase());
    if (i < 0) return null;
    bits = (bits << 11n) | BigInt(i);
  }
  const entropy = Buffer.from((bits >> 8n).toString(16).padStart(64, "0"), "hex");
  return Number(bits & 255n) === checksum(entropy) ? entropy : null;
}
