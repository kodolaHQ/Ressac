import { createHmac, hkdfSync, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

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

/** What binds a pair wrap to one vault, one approver and one joining device; also the slow hash's salt. */
export const pairInfo = (vaultId: string, approverId: string, joinerId: string) => `ressac-pair/${vaultId}/${approverId}/${joinerId}`;

/** The wrap salt for a code: a memory-hard hash of it, so someone holding a pair file (a swapped pub) pays ~a second and 128 MiB per guess of the 60-bit code. Async, so the host stays responsive. */
export function pairSalt(code: string, vaultId: string, approverId: string, joinerId: string): Promise<Buffer> {
  const pass = codeSalt(code);
  return new Promise((ok, ko) => scrypt(pass, pairInfo(vaultId, approverId, joinerId), 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, (e, k) => (e ? ko(e) : ok(k))));
}

/** The key a joiner proves it holds the code with (from the pair salt, never the code): the approver keeps it to check the joiner's first record. */
export const vouchKey = (salt: Buffer): Buffer => Buffer.from(hkdfSync("sha256", salt, Buffer.alloc(0), "ressac-vouch", 32));

/** The proof a joiner's own record carries: binds its id and both its public keys to the code. */
export const vouchProof = (key: Buffer, id: string, pub: string, sig: string): Buffer => createHmac("sha256", key).update(`${id}\n${pub}\n${sig}`).digest();

/** True when `proof` (base64) is the proof for these keys. */
export function vouchOk(key: Buffer, id: string, pub: string, sig: string, proof: unknown): boolean {
  if (typeof proof !== "string") return false;
  const want = vouchProof(key, id, pub, sig), got = Buffer.from(proof, "base64");
  return got.length === want.length && timingSafeEqual(got, want);
}
