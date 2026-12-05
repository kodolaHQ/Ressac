import { mkdir, open as openFile, readdir, readFile, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { SyncRecord } from "../../shared/sync.ts";
import { open, seal } from "./crypto.ts";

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

/** The vault's keys by epoch (a new epoch replaces the key when a device is removed); `identity` is this device's private key, set by pairing. */
export type Keyring = { vaultId: string; keys: Record<number, Buffer>; identity?: Buffer };

/** The epoch new chunks are written in: the highest one. */
export const current = (k: Keyring): number => Math.max(...Object.keys(k.keys).map(Number));

const aad = (vaultId: string, epoch: number, dev: string, seq: number) => `${vaultId}/${epoch}/${dev}/${seq}`;

/** Append one encrypted chunk to this device's folder: the epoch (4 bytes, big-endian) then the sealed records, the epoch also bound in the aad. */
export function writeChunk(folder: string, vaultId: string, deviceId: string, seq: number, keyring: Keyring, records: SyncRecord[]): Promise<void> {
  const epoch = current(keyring);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(epoch);
  return writeDurable(join(folder, "devices", deviceId, name(seq)), Buffer.concat([head, seal(keyring.keys[epoch]!, Buffer.from(JSON.stringify({ records })), aad(vaultId, epoch, deviceId, seq))]));
}

/** One chunk's epoch and records, or null when it is missing, its epoch is unknown, it does not open or is not a record list. */
export async function readChunk(folder: string, vaultId: string, keyring: Keyring, dev: string, seq: number): Promise<{ epoch: number; records: SyncRecord[] } | null> {
  const got = await readFile(join(folder, "devices", dev, name(seq))).catch(() => null);
  if (!got || got.length < 4) return null;
  const epoch = got.readUInt32BE(0);
  const key = keyring.keys[epoch];
  const plain = key && open(key, got.subarray(4), aad(vaultId, epoch, dev, seq));
  try { const j = plain && JSON.parse(plain.toString()); return Array.isArray(j?.records) ? { epoch, records: j.records } : null; } catch { return null; }
}

/** New records from every other device, in chunk order. A device is read up to its first chunk that does not open or is not accepted (still syncing, or a placeholder): its cursor stays before it so the next pass retries. A chunk accepted as "skip" moves the cursor past it without its records (one its writer sent again). */
export async function readNewChunks(folder: string, vaultId: string, keyring: Keyring, cursors: Record<string, number>, self: string, accept: (dev: string, seq: number, epoch: number, records: SyncRecord[]) => boolean | "skip" | Promise<boolean | "skip"> = () => true): Promise<{ records: SyncRecord[]; cursors: Record<string, number> }> {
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
      const got = await readChunk(folder, vaultId, keyring, dev, seq);
      const ok = got && await accept(dev, seq, got.epoch, got.records);
      if (!ok) break;
      if (ok !== "skip") records.push(...got!.records);
      last = seq;
    }
    if (last > (cursors[dev] ?? 0)) next[dev] = last;
  }
  return { records, cursors: next };
}
