import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { queued, writeAtomic } from "../../../../packages/kernel/src/index.ts";
import type { SyncRecord, Version } from "../../shared/sync.ts";
import { newVaultKey } from "./crypto.ts";
import { CHUNK, readNewChunks, writeChunk } from "./log.ts";
import { newer, tick } from "./version.ts";

export type SyncStatus =
  | { kind: "off" }
  | { kind: "on"; folder: string }
  | { kind: "pairing-needed"; folder: string }
  | { kind: "update-needed"; folder: string; min: string }
  | { kind: "error"; message: string };

type Change = { kind: string; id: string; del?: true; data?: unknown };
type Known = { v: Version; del?: true; data?: unknown };
type State = { folder: string; vaultId: string; deviceId: string; counter: number; seq: number; cursors: Record<string, number>; known: Record<string, Known> };
type Header = { format: number; vaultId: string; minWriter: string };

export type Sync = {
  status(): SyncStatus;
  enable(folder: string): Promise<SyncStatus>;
  disable(): Promise<void>;
  put(changes: Change[]): Promise<void>;
  scan(): Promise<void>;
  start(): Promise<void>;
  stop(): void;
};

/** The vault lives in its own subfolder of the folder the user picks, so it never mixes with their files. */
const vaultOf = (folder: string) => join(folder, "Ressac Sync");

/** True when version `a` is above `b`. Anything not plain dotted numbers counts as newer: refusing to write is the safe side. */
export function newerVersion(a: string, b: string): boolean {
  const pa = a.split("."), pb = b.split(".");
  if (![...pa, ...pb].every((p) => /^\d+$/.test(p))) return true;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = Number(pa[i] ?? 0) - Number(pb[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

/** JSON with object keys sorted, so two equal values compare equal whatever their key order. */
const canon = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const valid = (r: unknown): r is SyncRecord => {
  const x = r as SyncRecord | null;
  return plain(x) && typeof x.kind === "string" && typeof x.id === "string" && plain(x.v) && typeof x.v.c === "number" && typeof x.v.d === "string";
};

const readHeader = async (folder: string): Promise<Header | null> =>
  readFile(join(vaultOf(folder), "vault.json"), "utf8").then((t) => JSON.parse(t) as Header, () => null);

/** Highest chunk number already in this device's folder: a crash between a chunk and the state must never make the next chunk reuse its name. */
const lastOwnSeq = async (s: State) =>
  (await readdir(join(vaultOf(s.folder), "devices", s.deviceId)).catch(() => [] as string[]))
    .reduce((m, f) => Math.max(m, Number(CHUNK.exec(f)?.[1] ?? 0)), 0);

/** Cross-device sync: this device's changes go out as versioned records in its own log, the others' come in and win by version only. */
export function createSync(o: {
  dataDir: string;
  appVersion: string;
  key: { read(): Promise<string | null>; write(v: string): Promise<void>; remove(): Promise<void> };
  apply(records: SyncRecord[]): void;
  pollMs?: number;
}): Sync {
  const stateFile = join(o.dataDir, "sync", "state.json");
  // One queue for every state read or write, so a poll never interleaves with a put.
  const lane = `sync:${stateFile}`;
  let status: SyncStatus = { kind: "off" };
  let state: State | null = null;
  let key: Buffer | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const save = (s: State) => writeAtomic(stateFile, JSON.stringify(s));

  /** Status for a folder whose key is known, from its header. */
  const headerStatus = async (folder: string): Promise<SyncStatus> => {
    const h = await readHeader(folder);
    if (!h) return { kind: "error", message: "vault.json introuvable" };
    return newerVersion(h.minWriter, o.appVersion) ? { kind: "update-needed", folder, min: h.minWriter } : { kind: "on", folder };
  };

  const enable = (folder: string) => queued(lane, async (): Promise<SyncStatus> => {
    try {
      let header = await readHeader(folder);
      if (!header) {
        const k = newVaultKey();
        await o.key.write(k.toString("base64"));
        header = { format: 1, vaultId: randomUUID(), minWriter: o.appVersion };
        await mkdir(vaultOf(folder), { recursive: true });
        await writeFile(join(vaultOf(folder), "vault.json"), JSON.stringify(header));
      }
      const b64 = await o.key.read();
      if (!b64) return (status = { kind: "pairing-needed", folder });
      key = Buffer.from(b64, "base64");
      const old = await readFile(stateFile, "utf8").then((t) => JSON.parse(t) as State, () => null);
      const s: State = old && old.folder === folder && old.vaultId === header.vaultId
        ? old
        : { folder, vaultId: header.vaultId, deviceId: randomUUID(), counter: 0, seq: 0, cursors: {}, known: {} };
      s.seq = Math.max(s.seq, await lastOwnSeq(s));
      await save(s);
      state = s;
      return (status = await headerStatus(folder));
    } catch (e) {
      return (status = { kind: "error", message: String(e) });
    }
  });

  const disable = () => queued(lane, async () => {
    state = null;
    key = null;
    status = { kind: "off" };
    await o.key.remove();
    await rm(stateFile, { force: true });
  });

  const put = (changes: Change[]) => queued(lane, async () => {
    const s = state;
    if (!s || !key) return;
    status = await headerStatus(s.folder);
    if (status.kind !== "on") return;
    let counter = s.counter;
    const seen = Object.values(s.known).reduce((m, k) => Math.max(m, k.v.c), 0);
    const known = { ...s.known };
    const records: SyncRecord[] = [];
    for (const ch of changes) {
      const k = `${ch.kind}/${ch.id}`;
      const prev = known[k];
      // Fields this app version does not know are kept from the record it last had.
      const data = !ch.del && plain(prev?.data) && plain(ch.data) ? { ...prev.data, ...ch.data } : ch.del ? undefined : ch.data;
      if (prev && !!prev.del === !!ch.del && canon(prev.data) === canon(data)) continue;
      counter = tick(counter, seen);
      const r: SyncRecord = { kind: ch.kind, id: ch.id, v: { c: counter, d: s.deviceId }, ...(ch.del ? { del: true as const } : { data }) };
      records.push(r);
      known[k] = { v: r.v, ...(ch.del ? { del: true as const } : { data }) };
    }
    if (!records.length) return;
    const seq = s.seq + 1;
    // Chunk first, then state: a crash in between is caught by lastOwnSeq on the next start.
    await writeChunk(vaultOf(s.folder), s.vaultId, s.deviceId, seq, key, records);
    const next = { ...s, seq, counter, known };
    await save(next);
    state = next;
  });

  const scan = () => queued(lane, async () => {
    const s = state;
    if (!s || !key) return;
    const got = await readNewChunks(vaultOf(s.folder), s.vaultId, key, s.cursors, s.deviceId);
    const known = { ...s.known };
    const collected: SyncRecord[] = [];
    for (const r of got.records) {
      if (!valid(r)) continue;
      const k = `${r.kind}/${r.id}`;
      if (known[k] && !newer(r.v, known[k].v)) continue;
      known[k] = { v: r.v, ...(r.del ? { del: true as const } : { data: r.data }) };
      collected.push(r);
    }
    if (canon(got.cursors) === canon(s.cursors)) return;
    // Applied before the state is saved: a failure re-applies next pass rather than losing records.
    if (collected.length) o.apply(collected);
    const next = { ...s, cursors: got.cursors, known };
    await save(next);
    state = next;
  });

  const start = async () => {
    await queued(lane, async () => {
      const s = await readFile(stateFile, "utf8").then((t) => JSON.parse(t) as State, () => null);
      if (!s) return;
      const b64 = await o.key.read();
      if (!b64) { status = { kind: "pairing-needed", folder: s.folder }; return; }
      key = Buffer.from(b64, "base64");
      s.seq = Math.max(s.seq, await lastOwnSeq(s));
      state = s;
      status = await headerStatus(s.folder);
    });
    stop();
    timer = setInterval(() => void scan().catch(() => {}), o.pollMs ?? 5000);
    await scan();
  };

  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  return { status: () => status, enable, disable, put, scan, start, stop };
}
