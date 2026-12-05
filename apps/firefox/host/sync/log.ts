import { mkdir, open as openFile, readdir, readFile, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { SyncRecord } from "../../shared/sync.ts";
import { open, seal } from "./crypto.ts";
import { signBytes, verifyBytes } from "./wrap.ts";

export const DEVICE = /^[A-Za-z0-9_-]{1,64}$/;
export const CHUNK = /^(\d{8})\.chunk$/;
const name = (seq: number) => `${String(seq).padStart(8, "0")}.chunk`;

/** Write a file under a dot name, sync it to disk, then rename it: readers never see a half file and a crash (or power cut) never leaves an empty one. */
export async function writeDurable(path: string, data: string | Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${basename(path)}.tmp`);
  const h = await openFile(tmp, "w");
  try {
    await h.writeFile(data);
    await h.sync();
  } finally {
    await h.close();
  }
  await rename(tmp, path);
}

/** The vault's keys by epoch (a new epoch replaces the key when a device is removed); `identity` is this device's X25519 private key, `sign` its Ed25519 one (both PKCS8). */
export type Keyring = { vaultId: string; keys: Record<number, Buffer>; identity?: Buffer; sign?: Buffer };

/** The public keys that may have signed a chunk, given what it holds once opened (a device's first chunk carries its own key). */
export type Signers = (epoch: number, records: SyncRecord[]) => Buffer[];

const SIG = 64;

/** The epoch new chunks are written in: the highest one. */
export const current = (k: Keyring): number => Math.max(...Object.keys(k.keys).map(Number));

const aad = (vaultId: string, epoch: number, dev: string, seq: number) => `${vaultId}/${epoch}/${dev}/${seq}`;

/** Append one encrypted chunk to this device's folder: the epoch (4 bytes, big-endian), the sealed records (the epoch also bound in the aad), then the device's signature over aad ‖ epoch ‖ sealed. */
export function writeChunk(folder: string, vaultId: string, deviceId: string, seq: number, keyring: Keyring, records: SyncRecord[]): Promise<void> {
  if (!keyring.sign) throw new Error("Clé de signature absente");
  const epoch = current(keyring);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(epoch);
  const a = aad(vaultId, epoch, deviceId, seq);
  const body = seal(keyring.keys[epoch]!, Buffer.from(JSON.stringify({ records })), a);
  return writeDurable(join(folder, "devices", deviceId, name(seq)), Buffer.concat([head, body, signBytes(keyring.sign, Buffer.concat([Buffer.from(a), head, body]))]));
}

/** One chunk's epoch and records, or null when it is missing, its epoch is unknown, it does not open, is not a record list, or none of `signers` signed it. */
export async function readChunk(folder: string, vaultId: string, keyring: Keyring, dev: string, seq: number, signers: Signers): Promise<{ epoch: number; records: SyncRecord[] } | null> {
  const got = await readFile(join(folder, "devices", dev, name(seq))).catch(() => null);
  if (!got || got.length < 4 + SIG) return null;
  const epoch = got.readUInt32BE(0);
  const key = keyring.keys[epoch];
  const a = aad(vaultId, epoch, dev, seq);
  const body = got.subarray(4, -SIG);
  const plain = key && open(key, body, a);
  let records: SyncRecord[];
  try { const j = plain && JSON.parse(plain.toString()); if (!Array.isArray(j?.records)) return null; records = j.records; } catch { return null; }
  const signed = Buffer.concat([Buffer.from(a), got.subarray(0, 4), body]);
  return signers(epoch, records).some((p) => verifyBytes(p, signed, got.subarray(-SIG))) ? { epoch, records } : null;
}

/** New records from every other device, in chunk order. A device is read up to its first chunk that does not open or is not accepted (still syncing, or a placeholder): its cursor stays before it so the next pass retries. A chunk accepted as "skip" moves the cursor past it without its records (one its writer sent again). */
export async function readNewChunks(folder: string, vaultId: string, keyring: Keyring, cursors: Record<string, number>, self: string, signers: (dev: string, seq: number, epoch: number, records: SyncRecord[]) => Buffer[], accept: (dev: string, seq: number, epoch: number, records: SyncRecord[]) => boolean | "skip" | Promise<boolean | "skip"> = () => true): Promise<{ records: SyncRecord[]; cursors: Record<string, number> }> {
  const records: SyncRecord[] = [];
  const next = { ...cursors };
  const devices = await readdir(join(folder, "devices")).catch(() => [] as string[]);
  for (const dev of devices) {
    if (dev === self || !DEVICE.test(dev)) continue;
    const seqs = (await readdir(join(folder, "devices", dev)).catch(() => [] as string[]))
      .map((f) => CHUNK.exec(f)?.[1]).filter((s): s is string => !!s).map(Number)
      .filter((s) => s > (cursors[dev] ?? 0)).sort((a, b) => a - b);
    let last = cursors[dev] ?? 0;
    for (const seq of seqs) {
      // A gap (chunk not yet synced) stops the device like an unreadable chunk does.
      if (seq !== last + 1) break;
      const got = await readChunk(folder, vaultId, keyring, dev, seq, (epoch, records) => signers(dev, seq, epoch, records));
      const ok = got && await accept(dev, seq, got.epoch, got.records);
      if (!ok) break;
      if (ok !== "skip") records.push(...got!.records);
      last = seq;
    }
    if (last > (cursors[dev] ?? 0)) next[dev] = last;
  }
  return { records, cursors: next };
}
