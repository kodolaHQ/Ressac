import { randomBytes } from "node:crypto";

/** Crockford base32: no I, L, O or U, so a code read aloud or retyped is not misread. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A fresh join code, `XXXX-XXXX-XXXX`: 60 random bits, 5 per character. */
export function newJoinCode(): string {
  let bits = randomBytes(8).readBigUInt64BE() & ((1n << 60n) - 1n);
  let out = "";
  for (let i = 0; i < 12; i++, bits >>= 5n) out = ALPHABET[Number(bits & 31n)] + out;
  return out.match(/.{4}/g)!.join("-");
}

/** The 12 characters of a typed code (lookalikes mapped, separators dropped), or null when it is not one. */
export function normalizeCode(input: string): string | null {
  const s = input.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
  return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(s) ? s : null;
}

/** The wrap salt for a code: its normalized characters, so both sides get the same bytes however it was typed. */
export function codeSalt(code: string): Buffer {
  const n = normalizeCode(code);
  if (!n) throw new Error("Code invalide");
  return Buffer.from(n);
}
