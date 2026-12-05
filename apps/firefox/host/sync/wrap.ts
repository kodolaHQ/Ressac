import { createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, type KeyObject } from "node:crypto";
import { open, seal } from "./crypto.ts";

export type Identity = { priv: Buffer; pub: Buffer };

const PUB = 32;
// PKCS8 header of an X25519 key; the 32 seed bytes follow.
const PKCS8_X25519 = Buffer.from("302e020100300506032b656e04220420", "hex");

const rawPub = (k: KeyObject): Buffer => Buffer.from(createPublicKey(k).export({ format: "jwk" }).x!, "base64url");
const pkcs8 = (k: KeyObject): Buffer => k.export({ format: "der", type: "pkcs8" });

/** A fresh X25519 identity: private key as PKCS8 DER, public key as the raw 32 bytes. */
export function newIdentity(): Identity {
  const { privateKey } = generateKeyPairSync("x25519");
  return { priv: pkcs8(privateKey), pub: rawPub(privateKey) };
}

/** The identity a 32-byte seed always gives. Node refuses a JWK with only `d`, so `x` comes from a throwaway PKCS8 import. */
export function identityFromSeed(seed: Buffer): Identity {
  const x = rawPub(createPrivateKey({ key: Buffer.concat([PKCS8_X25519, seed]), format: "der", type: "pkcs8" }));
  const k = createPrivateKey({ key: { kty: "OKP", crv: "X25519", d: seed.toString("base64url"), x: x.toString("base64url") }, format: "jwk" });
  return { priv: pkcs8(k), pub: x };
}

const wrapKey = (secret: Buffer, salt: Buffer | undefined, info: string): Buffer =>
  Buffer.from(hkdfSync("sha256", secret, salt ?? Buffer.alloc(0), info, 32));

const spki = (raw: Buffer) => createPublicKey({ key: { kty: "OKP", crv: "X25519", x: raw.toString("base64url") }, format: "jwk" });

/** ephemeral public key (32) ‖ seal(HKDF(ECDH), payload). `info` binds the wrap to its purpose and is the AEAD aad. */
export function wrap(pub: Buffer, payload: Buffer, info: string, salt?: Buffer): Buffer {
  const eph = generateKeyPairSync("x25519").privateKey;
  const secret = diffieHellman({ privateKey: eph, publicKey: spki(pub) });
  return Buffer.concat([rawPub(eph), seal(wrapKey(secret, salt, info), payload, info)]);
}

/** The wrapped payload, or null on any failure (wrong key, info or salt, tampering, short blob, malformed key). */
export function unwrap(priv: Buffer, blob: Buffer, info: string, salt?: Buffer): Buffer | null {
  if (blob.length < PUB) return null;
  try {
    const secret = diffieHellman({
      privateKey: createPrivateKey({ key: priv, format: "der", type: "pkcs8" }),
      publicKey: spki(blob.subarray(0, PUB)),
    });
    return open(wrapKey(secret, salt, info), blob.subarray(PUB), info);
  } catch {
    return null;
  }
}

/** First 16 hex chars of SHA-256 of the public key, for a human to compare. */
export const fingerprint = (pub: Buffer): string => createHash("sha256").update(pub).digest("hex").slice(0, 16);
