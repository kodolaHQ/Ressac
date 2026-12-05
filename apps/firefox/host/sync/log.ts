import { mkdir, open as openFile, readdir, readFile, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { SyncRecord } from "../../shared/sync.ts";
import { open, seal } from "./crypto.ts";

const DEVICE = /^[A-Za-z0-9_-]{1,64}$/;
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

/** Append one encrypted chunk to this device's folder. */
export function writeChunk(folder: string, vaultId: string, deviceId: string, seq: number, key: Buffer, records: SyncRecord[]): Promise<void> {
  return writeDurable(join(folder, "devices", deviceId, name(seq)), seal(key, Buffer.from(JSON.stringify({ records })), `${vaultId}/${deviceId}/${seq}`));
}

/** One chunk's records, or null when it is missing, does not open or is not a record list. */
export async function readChunk(folder: string, vaultId: string, key: Buffer, dev: string, seq: number): Promise<SyncRecord[] | null> {
  const got = await readFile(join(folder, "devices", dev, name(seq))).catch(() => null);
  const plain = got && open(key, got, `${vaultId}/${dev}/${seq}`);
  try { const j = plain && JSON.parse(plain.toString()); return Array.isArray(j?.records) ? j.records : null; } catch { return null; }
}

/** New records from every other device, in chunk order. A device is read up to its first chunk that does not open (still syncing, or a placeholder): its cursor stays before it so the next pass retries. */
export async function readNewChunks(folder: string, vaultId: string, key: Buffer, cursors: Record<string, number>, self: string): Promise<{ records: SyncRecord[]; cursors: Record<string, number> }> {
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
      const recs = await readChunk(folder, vaultId, key, dev, seq);
      if (!recs) break;
      records.push(...recs);
      last = seq;
    }
    if (last > (cursors[dev] ?? 0)) next[dev] = last;
  }
  return { records, cursors: next };
}
