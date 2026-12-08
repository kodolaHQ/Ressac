import { constants } from "node:fs";
import { mkdir, open as openFile, readdir, rename, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { SyncRecord } from "../../shared/sync.ts";
import { open, seal } from "./crypto.ts";
import { signBytes, verifyBytes } from "./wrap.ts";

export const DEVICE = /^[A-Za-z0-9_-]{1,64}$/;
export const CHUNK = /^(\d{8})\.chunk$/;
export const chunkName = (seq: number) => `${String(seq).padStart(8, "0")}.chunk`;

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

/** The largest chunk read or written: far above any real one (a put is at most 1,000 records), low enough that a planted file cannot exhaust memory. */
export const CHUNK_MAX = 256 * 1024 * 1024;
/** The largest key file, pair file, join.json or vault.json read: they hold a few keys and names. */
export const SMALL_MAX = 1024 * 1024;

/** A file from the folder, read only if it is a regular file of at most `max` bytes: anyone who can write the folder can plant a huge file or a pipe that never ends. Throws as readFile does (ENOENT when missing), and also when it is too big or not a file. */
export async function readCapped(path: string, max: number): Promise<Buffer> {
  // Non-blocking open, so a named pipe does not hang here; ignored for regular files.
  const h = await openFile(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const st = await h.stat();
    if (!st.isFile() || st.size > max) throw new Error(`refused: ${st.isFile() ? `${st.size} bytes` : "not a file"}`);
    // Read at most what stat gave, plus one byte: a file still growing is refused, never read past its cap.
    const buf = Buffer.alloc(st.size + 1);
    let n = 0;
    for (let r; (r = (await h.read(buf, n, buf.length - n, n)).bytesRead); ) if ((n += r) === buf.length) throw new Error("refused: grew while read");
    return buf.subarray(0, n);
  } finally {
    await h.close();
  }
}

/** One generation of a vault: where its chunks live and the key that seals them. */
export type Gen = { dir: string; vaultId: string; id: string; key: Buffer };

/** The public keys that may have signed a chunk. Called first without its records: a list means "check before opening"; null means the key is inside (a joining device's first chunk carries its own), and it is called again with the records. */
export type Signers = (records?: SyncRecord[]) => Buffer[] | null;

const SIG = 64;

const aad = (g: Gen, dev: string, seq: number) => `${g.vaultId}/${g.id}/${dev}/${seq}`;
const path = (g: Gen, dev: string, seq: number) => join(g.dir, "devices", dev, chunkName(seq));

/** Append one chunk to this device's folder in a generation: the records sealed with the generation key (their place bound in the aad), then the device's signature over aad ‖ sealed. */
export function writeChunk(g: Gen, deviceId: string, seq: number, sign: Buffer, records: SyncRecord[]): Promise<void> {
  const a = aad(g, deviceId, seq);
  const body = seal(g.key, Buffer.from(JSON.stringify({ records })), a);
  // Never write a chunk no device would read: it would stop everyone at it. The change stays pending.
  if (body.length + SIG > CHUNK_MAX) throw new Error("Changements trop volumineux pour la synchronisation");
  return writeDurable(path(g, deviceId, seq), Buffer.concat([body, signBytes(sign, Buffer.concat([Buffer.from(a), body]))]));
}

/**
 * One chunk's records, or null when it is missing, does not open, is not a record list, or none of `signers` signed it;
 * undefined when it could not be read this time (an I/O error, a cloud file not downloaded yet): only null is a verdict on
 * the file. A known signer is checked before anything is opened.
 */
export async function readChunk(g: Gen, dev: string, seq: number, signers: Signers): Promise<SyncRecord[] | null | undefined> {
  // Nobody may sign here: never read, a planted 256 MiB file would be loaded at every poll (readNewChunks also skips a
  // chunk refused before, see Refused).
  const pre = signers();
  if (pre && !pre.length) return null;
  const got = await readCapped(path(g, dev, seq), CHUNK_MAX).catch((e: NodeJS.ErrnoException) => (String(e.message).startsWith("refused:") || e.code === "ENOENT" ? null : undefined));
  if (got === undefined) return undefined;
  if (!got || got.length < SIG) return null;
  const a = aad(g, dev, seq), body = got.subarray(0, -SIG);
  const ok = (pubs: Buffer[] | null) => !!pubs?.some((p) => verifyBytes(p, Buffer.concat([Buffer.from(a), body]), got.subarray(-SIG)));
  if (pre && !ok(pre)) return null;
  const plain = open(g.key, body, a);
  let records: SyncRecord[];
  try { const j = plain && JSON.parse(plain.toString()); if (!Array.isArray(j?.records)) return null; records = j.records; } catch { return null; }
  return pre || ok(signers(records)) ? records : null;
}

/** The new chunks of every other device in a generation, in order. A device is read up to its first chunk that is missing or does not open (still syncing, or not signed by it): its cursor stays before it so the next pass retries. */
/**
 * Chunks refused before, by path: the file (inode, size, date) and `context(dev)` (what its signer depends on: a pin, an
 * approval, the recovery key) when it was. Such a chunk is not read again until one of them changes, so a planted one
 * costs a stat per pass, not a read of up to 256 MiB.
 */
export type Refused = { refused: Map<string, string>; context: (dev: string) => string };

export async function readNewChunks(g: Gen, cursors: Record<string, number>, self: string, signers: (dev: string, records?: SyncRecord[]) => Buffer[] | null, memo?: Refused): Promise<{ chunks: { dev: string; records: SyncRecord[] }[]; cursors: Record<string, number> }> {
  const chunks: { dev: string; records: SyncRecord[] }[] = [];
  const next = { ...cursors };
  for (const dev of await readdir(join(g.dir, "devices")).catch(() => [] as string[])) {
    if (dev === self || !DEVICE.test(dev)) continue;
    const seqs = (await readdir(join(g.dir, "devices", dev)).catch(() => [] as string[]))
      .map((f) => CHUNK.exec(f)?.[1]).filter((s): s is string => !!s).map(Number)
      .filter((s) => s > (cursors[dev] ?? 0)).sort((a, b) => a - b);
    for (const seq of seqs) {
      // A gap (chunk not yet synced) stops the device like an unreadable chunk does.
      if (seq !== (next[dev] ?? 0) + 1) break;
      const file = path(g, dev, seq);
      // ctime too: no program can set it, and any write to the file moves it (a cloud client filling it in place).
      const seen = memo && (await stat(file).then((t) => `${t.ino}:${t.size}:${t.mtimeMs}:${t.ctimeMs}:${memo.context(dev)}`, () => null));
      if (seen && memo.refused.get(file) === seen) break;
      const records = await readChunk(g, dev, seq, (r) => signers(dev, r));
      if (!records) {
        // Only a read file refused is remembered: an I/O error is tried again next pass.
        if (seen && records === null) memo.refused.set(file, seen);
        break;
      }
      if (memo) memo.refused.delete(file);
      chunks.push({ dev, records });
      next[dev] = seq;
    }
  }
  return { chunks, cursors: next };
}
