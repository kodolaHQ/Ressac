import { randomUUID } from "node:crypto";
import { open as openFile, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { queued, writeAtomic } from "../../../../packages/kernel/src/index.ts";
import type { SyncDevice, SyncRecord, Version } from "../../shared/sync.ts";
import { SYNC_KEY_MAX } from "../keychain.ts";
import { newJoinCode, normalizeCode, pairInfo, pairSalt } from "./code.ts";
import { newVaultKey } from "./crypto.ts";
import { CHUNK, current, DEVICE, readChunk, type Keyring, readNewChunks, writeChunk, writeDurable } from "./log.ts";
import { newer, tick } from "./version.ts";
import { newIdentity, newSigner, openSigned, signerPub, signFile, unwrap, wrap, type Identity } from "./wrap.ts";

export type SyncStatus =
  | { kind: "off" }
  | { kind: "on"; folder: string }
  | { kind: "pairing-needed"; folder: string }
  | { kind: "joining"; folder: string; code: string; refused?: true }
  | { kind: "update-needed"; folder: string; min: string }
  | { kind: "error"; message: string };

type Change = { kind: string; id: string; del?: true; data?: unknown };
/** `at`: for this device's own records, the [seq, epoch] of the chunk that carried them (a re-send after a rotation picks those past the cut). */
type Known = { v: Version; del?: true; data?: unknown; at?: [number, number] };
/** A member's keys as first accepted, never replaced: `sig` checks what it writes, `pub` receives wrapped keys. `removed` comes from an approver's table. */
type Pin = { sig: string; pub: string; removed?: true };
/** A change not yet written (vault refused it or the write failed); `ifAbsent` is kept so a start-time resend still never overwrites. `again` writes it even when unchanged: a record the others skipped past a rotation's cut. */
type Pending = Change & { ifAbsent?: true; again?: true };
/** `rotations`: the cut of each rotation this device knows, by the epoch it opened (first valid record wins, never replaced). */
/** `pins`: the members' keys. `approvals`: devices this one approved, by the public key they asked with, until it has vouched for them. `rotating`: a rotation started and not finished (a failed write or a crash), finished by the next scan. */
type State = {
  folder: string; vaultId: string; deviceId: string; counter: number; seq: number; cursors: Record<string, number>; known: Record<string, Known>; pending?: Pending[];
  rotations?: Record<string, Record<string, number>>; pins?: Record<string, Pin>; approvals?: Record<string, string>; rotating?: { epoch: number; exclude?: string; remove?: true };
};
type Header = { format: number; vaultId: string; minWriter: string };
type JoinRequest = { pub: string; name: string; platform: string };
/** A join in progress, in memory only: the device has no keyring and no state until an approver's wrap opens. `made` is when the code was shown. */
type Joining = { folder: string; vaultId: string; id: string; identity: Identity; signer: Identity; code: string; made: number; refused?: true; salts: Map<string, Buffer> };

/** A code is replaced after this long, so one seen over a shoulder soon stops working. */
const CODE_TTL = 10 * 60_000;

export type Sync = {
  status(): SyncStatus;
  enable(folder: string): Promise<SyncStatus>;
  disable(): Promise<void>;
  put(changes: Change[], opts?: { ifAbsent?: boolean }): Promise<void>;
  scan(): Promise<void>;
  devices(): Promise<SyncDevice[]>;
  join(folder: string): Promise<SyncStatus>;
  requests(): Promise<{ id: string; name: string; platform: string }[]>;
  approve(deviceId: string, code: string): Promise<"ok" | "bad-code" | "unknown">;
  remove(deviceId: string): Promise<"ok" | "refused">;
  rotate(exclude?: string): Promise<void>;
  start(): Promise<void>;
  stop(): void;
};

/** The key store value for a keyring: base64 of JSON (the key stores only take plain characters). Throws when it would not fit, so a truncated keyring is never stored. */
export function encodeKeyring(k: Keyring): string {
  const v = Buffer.from(JSON.stringify({
    vaultId: k.vaultId,
    keys: Object.fromEntries(Object.entries(k.keys).map(([e, b]) => [e, b.toString("base64")])),
    ...(k.identity ? { identity: k.identity.toString("base64") } : {}),
    ...(k.sign ? { sign: k.sign.toString("base64") } : {}),
  })).toString("base64");
  if (v.length > SYNC_KEY_MAX) throw new Error("Trousseau de synchronisation trop long pour le trousseau du système");
  return v;
}

/** The vault lives in its own subfolder of the folder the user picks, so it never mixes with their files. */
const vaultOf = (folder: string) => join(folder, "Ressac Sync");

/** The oldest app that can write vault format 1 (0.1.40 is the first release shipping it). Bump only when the vault format changes. */
const MIN_WRITER = "0.1.40";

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

/** Epoch keys from their JSON form `{ "<epoch>": base64 }`; null unless every epoch is a uint32 and every key 32 bytes, and there is at least one. */
const parseKeys = (j: unknown): Record<number, Buffer> | null => {
  if (!plain(j)) return null;
  const keys: Record<number, Buffer> = {};
  for (const [e, b] of Object.entries(j)) {
    if (!/^\d+$/.test(e) || Number(e) > 0xffffffff || typeof b !== "string") return null;
    const raw = Buffer.from(b, "base64");
    if (raw.length !== 32) return null;
    keys[Number(e)] = raw;
  }
  return Object.keys(keys).length ? keys : null;
};

/** True for the canonical base64 of exactly `n` bytes. */
const b64of = (x: unknown, n: number): x is string => typeof x === "string" && Buffer.from(x, "base64").length === n && Buffer.from(x, "base64").toString("base64") === x;

/** The keys a device record pins, or null unless it is live and well formed (joined, name, pub, sig): a garbled record makes no member, since recovery rules trust `joined`. */
const pinOf = (x: { del?: true; data?: unknown } | undefined): Pin | null => {
  const d = x?.data;
  if (!x || x.del || !plain(d) || (d.joined !== "creator" && d.joined !== "pairing" && d.joined !== "recovery") || typeof d.name !== "string" || !b64of(d.pub, 32) || !b64of(d.sig, 32)) return null;
  return { sig: d.sig, pub: d.pub };
};

type View = { known: Record<string, Known>; pins: Record<string, Pin> };
const dead = (v: View, id: string) => !!v.known[`device/${id}`]?.del || !!v.pins[id]?.removed;
/** A member: pinned and not removed. Only members vouch for devices, hand out keys and rotate. */
const member = (v: View, id: string) => !!v.pins[id] && !dead(v, id);
const sigOf = (p: Pin) => Buffer.from(p.sig, "base64");

/** What binds a rotation key file to one vault, epoch and member. */
const keyInfo = (vaultId: string, epoch: number, member: string) => `ressac-key/${vaultId}/${epoch}/${member}`;
const keyFile = (vault: string, writer: string, epoch: number, member: string) => join(vault, "devices", writer, "keys", String(epoch), `${member}.key`);

/** A rotation record's cut, or null unless it is `{ cut: { <device>: seq } }`. */
const readCut = (data: unknown): Record<string, number> | null =>
  plain(data) && plain(data.cut) && Object.values(data.cut).every((n) => Number.isInteger(n)) ? (data.cut as Record<string, number>) : null;

/** A chunk's epoch from its first 4 bytes, without opening it. */
const headEpoch = async (path: string): Promise<number | null> => {
  const h = await openFile(path, "r").catch(() => null);
  if (!h) return null;
  try {
    const b = Buffer.alloc(4);
    return (await h.read(b, 0, 4, 0)).bytesRead === 4 ? b.readUInt32BE(0) : null;
  } finally { await h.close(); }
};

/** A pair file's payload `{ keys, pins }`, or null unless both are well formed. */
const parsePair = (b: Buffer): { keys: Record<number, Buffer>; pins: Record<string, Pin> } | null => {
  let j: unknown;
  try { j = JSON.parse(b.toString()); } catch { return null; }
  if (!plain(j) || !plain(j.pins)) return null;
  const keys = parseKeys(j.keys);
  const pins: Record<string, Pin> = {};
  for (const [id, p] of Object.entries(j.pins)) {
    if (!DEVICE.test(id) || !plain(p) || !b64of(p.sig, 32) || !b64of(p.pub, 32)) return null;
    pins[id] = { sig: p.sig, pub: p.pub, ...(p.removed === true ? { removed: true as const } : {}) };
  }
  return keys && { keys, pins };
};

/** A device's join.json, or null unless it is `{ pub, name, platform }` strings with pub 32 bytes of base64. It is written by an unknown device through the cloud: nothing in it is trusted beyond that shape. */
const readRequest = async (vault: string, id: string): Promise<JoinRequest | null> => {
  if (!DEVICE.test(id)) return null;
  const j = await readJson(join(vault, "devices", id, "join.json"));
  if (!plain(j) || typeof j.pub !== "string" || typeof j.name !== "string" || typeof j.platform !== "string") return null;
  const pub = Buffer.from(j.pub, "base64");
  return pub.length === 32 && pub.toString("base64") === j.pub ? { pub: j.pub, name: j.name, platform: j.platform } : null;
};

/** The parsed file, or null when it is missing or not JSON. */
const readJson = async (path: string): Promise<unknown> => {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
};

/** The vault header; null when there is none yet. A header that is there but unreadable throws: it must never be replaced by a new vault. */
async function readHeader(folder: string): Promise<Header | null> {
  const path = join(vaultOf(folder), "vault.json");
  const text = await readFile(path, "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });
  if (text === null) return null;
  let h: Partial<Header> | null = null;
  try { h = JSON.parse(text); } catch { /* checked below */ }
  if (!plain(h) || h.format !== 1 || typeof h.vaultId !== "string" || typeof h.minWriter !== "string") throw new Error("vault.json illisible");
  return h as Header;
}

const readState = async (path: string): Promise<State | null> => {
  const s = (await readJson(path)) as State | null;
  if (!(plain(s) && typeof s.folder === "string" && typeof s.vaultId === "string" && typeof s.deviceId === "string" &&
    typeof s.counter === "number" && typeof s.seq === "number" && plain(s.cursors) && plain(s.known))) return null;
  // A damaged pending entry would fail every flush: dropped, the rest kept.
  s.pending = Array.isArray(s.pending) ? s.pending.filter((c) => plain(c) && typeof c.kind === "string" && typeof c.id === "string") : [];
  s.pins = plain(s.pins) ? Object.fromEntries(Object.entries(s.pins).filter(([, p]) => plain(p) && b64of(p.sig, 32) && b64of(p.pub, 32))) : {};
  if (!plain(s.approvals)) s.approvals = {};
  return s;
};

/** Fold back this device's chunks written after its last saved state (a crash between chunk and state): the next chunk must reuse neither their name nor their versions. Only chunks it signed in the current epoch count: anything else there was planted, and the next write replaces it. */
async function recover(s: State, keyring: Keyring): Promise<boolean> {
  if (!keyring.sign) return false;
  const vault = vaultOf(s.folder), mine = [signerPub(keyring.sign)], cur = current(keyring);
  let seq = s.seq;
  for (;;) {
    const c = await readChunk(vault, s.vaultId, keyring, s.deviceId, seq + 1, () => mine);
    if (!c || c.epoch !== cur) break;
    seq++;
    for (const r of c.records) {
      if (!valid(r) || r.v.d !== s.deviceId) continue;
      s.counter = Math.max(s.counter, r.v.c);
      const k = `${r.kind}/${r.id}`;
      if (!s.known[k] || newer(r.v, s.known[k].v)) s.known[k] = { v: r.v, ...(r.del ? { del: true as const } : { data: r.data }), at: [seq, c.epoch] };
    }
  }
  if (seq === s.seq) return false;
  s.seq = seq;
  return true;
}

/** Cross-device sync: this device's changes go out as versioned records in its own log, the others' come in and win by version only. */
export function createSync(o: {
  dataDir: string;
  appVersion: string;
  key: { read(): Promise<string | null>; write(v: string): Promise<void>; remove(): Promise<void> };
  apply(records: SyncRecord[]): void;
  pollMs?: number;
  device: { name: string; platform: string };
}): Sync {
  const stateFile = join(o.dataDir, "sync", "state.json");
  // One queue for every state read or write, so a poll never interleaves with a put.
  const lane = `sync:${stateFile}`;
  let status: SyncStatus = { kind: "off" };
  let state: State | null = null;
  let key: Keyring | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let joining: Joining | null = null;

  const save = (s: State) => writeAtomic(stateFile, JSON.stringify(s));

  /** The keyring, kept as base64 of JSON (the key stores only take plain characters); null when absent, damaged or of another vault, so a key is never used on another vault. */
  const loadKey = async (vaultId: string): Promise<Keyring | null> => {
    const v = await o.key.read();
    if (!v) return null;
    try {
      const j = JSON.parse(Buffer.from(v, "base64").toString());
      if (!plain(j) || j.vaultId !== vaultId) return null;
      const keys = parseKeys(j.keys);
      if (!keys) return null;
      // Without its signing key a device could write nothing the others accept.
      if (typeof j.sign !== "string") return null;
      return { vaultId, keys, sign: Buffer.from(j.sign, "base64"), ...(typeof j.identity === "string" ? { identity: Buffer.from(j.identity, "base64") } : {}) };
    } catch { return null; }
  };

  /** Status for a folder whose key is known, from its header. A header of another vault (replaced, recreated) needs pairing: our chunks would be unreadable there. */
  const headerStatus = async (folder: string, vaultId: string): Promise<SyncStatus> => {
    try {
      const h = await readHeader(folder);
      if (!h) return { kind: "error", message: "vault.json introuvable" };
      if (h.vaultId !== vaultId) return { kind: "pairing-needed", folder };
      return newerVersion(h.minWriter, o.appVersion) ? { kind: "update-needed", folder, min: h.minWriter } : { kind: "on", folder };
    } catch (e) {
      return { kind: "error", message: String(e) };
    }
  };

  const enable = (folder: string) => queued(lane, async (): Promise<SyncStatus> => {
    // Whatever comes out, the previous vault (or join) is no longer live.
    state = null;
    key = null;
    joining = null;
    try {
      let header = await readHeader(folder);
      // Set only when this call creates the vault: this device then records itself as its creator.
      let creator: Pin | null = null;
      if (!header) {
        header = { format: 1, vaultId: randomUUID(), minWriter: MIN_WRITER };
        const id = newIdentity(), signer = newSigner();
        creator = { pub: id.pub.toString("base64"), sig: signer.pub.toString("base64") };
        await o.key.write(encodeKeyring({ vaultId: header.vaultId, keys: { 1: newVaultKey() }, identity: id.priv, sign: signer.priv }));
        await writeDurable(join(vaultOf(folder), "vault.json"), JSON.stringify(header));
      }
      const k = await loadKey(header.vaultId);
      if (!k) return (status = { kind: "pairing-needed", folder });
      const old = await readState(stateFile);
      const s: State = old && old.folder === folder && old.vaultId === header.vaultId
        ? old
        : { folder, vaultId: header.vaultId, deviceId: randomUUID(), counter: 0, seq: 0, cursors: {}, known: {} };
      await recover(s, k);
      // Pending before the save: a crash or a vault not "on" yet leaves it for the next pass to send. The vault's first device is the one member that vouches for itself.
      if (creator) {
        s.pending = [...(s.pending ?? []), { kind: "device", id: s.deviceId, data: { name: o.device.name, platform: o.device.platform, ...creator, joined: "creator" } }];
        s.pins = { [s.deviceId]: creator };
      }
      await save(s);
      state = s;
      key = k;
      status = await headerStatus(folder, s.vaultId);
      if (creator && status.kind === "on") await flush(s, k, s.pending!);
      return status;
    } catch (e) {
      return (status = { kind: "error", message: String(e) });
    }
  });

  const devices = () => queued(lane, async (): Promise<SyncDevice[]> => {
    const s = state;
    if (!s) return [];
    const out: SyncDevice[] = [];
    const v: View = { known: s.known, pins: s.pins ?? {} };
    for (const id of Object.keys(v.pins)) {
      const x = s.known[`device/${id}`];
      if (!member(v, id) || !pinOf(x)) continue;
      const d = x!.data as { name: string; platform?: unknown; joined: SyncDevice["joined"]; confirmedBy?: unknown };
      const dir = join(vaultOf(s.folder), "devices", id);
      const times = await Promise.all((await readdir(dir).catch(() => [] as string[])).filter((f) => CHUNK.test(f)).map((f) => stat(join(dir, f)).then((t) => t.mtimeMs, () => 0)));
      const joined = d.joined;
      out.push({
        id, name: d.name, platform: String(d.platform ?? ""), self: id === s.deviceId, joined,
        confirmed: joined !== "recovery" || !!d.confirmedBy,
        lastActive: times.length ? Math.max(...times) : null,
      });
    }
    return out;
  });

  const joinStatus = (j: Joining): SyncStatus => ({ kind: "joining", folder: j.folder, code: j.code, ...(j.refused ? { refused: true as const } : {}) });

  /** Ask to join the vault in `folder`: publish this device's public key, show a code, and wait (in the poll) for an approver's wrap. A device that already holds the key simply enables. */
  const joinVault = async (folder: string): Promise<SyncStatus> => {
    const r = await queued(lane, async (): Promise<SyncStatus | "has-key"> => {
      state = null;
      key = null;
      joining = null;
      try {
        const h = await readHeader(folder);
        if (!h) return (status = { kind: "error", message: "vault.json introuvable" });
        if (await loadKey(h.vaultId)) return "has-key";
        // Date.now() here is a UI-level clock (when to show a new code), never used for ordering.
        const j: Joining = { folder, vaultId: h.vaultId, id: randomUUID(), identity: newIdentity(), signer: newSigner(), code: newJoinCode(), made: Date.now(), salts: new Map() };
        // Public data only, in this device's own folder.
        const req: JoinRequest = { pub: j.identity.pub.toString("base64"), name: o.device.name, platform: o.device.platform };
        await writeDurable(join(vaultOf(folder), "devices", j.id, "join.json"), JSON.stringify(req));
        joining = j;
        return (status = joinStatus(j));
      } catch (e) {
        return (status = { kind: "error", message: String(e) });
      }
    });
    return r === "has-key" ? enable(folder) : r;
  };

  /** One joining pass: renew a stale code, then look for a pair file addressed to this device. Only a wrap salted with the code opens, which is what proves it comes from a device the user approved on. */
  const joinCheck = () => queued(lane, async () => {
    const j = joining;
    if (!j) return;
    // UI-level clock use, never ordering.
    if (Date.now() - j.made >= CODE_TTL) {
      j.code = newJoinCode();
      j.made = Date.now();
      j.salts.clear();
      delete j.refused;
    }
    const vault = vaultOf(j.folder);
    for (const dev of await readdir(join(vault, "devices")).catch(() => [] as string[])) {
      if (!DEVICE.test(dev)) continue;
      const file = await readFile(join(vault, "devices", dev, "keys", "pair", `${j.id}.key`)).catch(() => null);
      if (!file || file.length < 64) continue;
      // The approver is the folder the file sits in: a file moved to another folder does not open. The slow salt is computed once per folder and code.
      let salt = j.salts.get(dev);
      if (!salt) j.salts.set(dev, (salt = await pairSalt(j.code, j.vaultId, dev, j.id)));
      const info = pairInfo(j.vaultId, dev, j.id);
      const opened = unwrap(j.identity.priv, file.subarray(0, -64), info, salt);
      const got = opened && parsePair(opened);
      // The file must also be signed by the approver's key as its own table gives it.
      if (!got || !got.pins[dev] || got.pins[dev].removed || !openSigned(file, info, [sigOf(got.pins[dev])])) { j.refused = true; continue; }
      const k: Keyring = { vaultId: j.vaultId, keys: got.keys, identity: j.identity.priv, sign: j.signer.priv };
      const self: Pin = { pub: j.identity.pub.toString("base64"), sig: j.signer.pub.toString("base64") };
      // Its own record goes out only now, once it has opened the key, in its first chunk: the approver vouches for it on reading that chunk. A wrong code or a swapped pub never makes a member. Pending, so this poll's scan sends it.
      const s: State = { folder: j.folder, vaultId: j.vaultId, deviceId: j.id, counter: 0, seq: 0, cursors: {}, known: {}, pins: { ...got.pins, [j.id]: self },
        pending: [{ kind: "device", id: j.id, data: { name: o.device.name, platform: o.device.platform, ...self, joined: "pairing", by: dev } }] };
      // State before keyring: a crash between them leaves a state with no key (pairing-needed, join again), never a keyring with no state (a fresh id, no record).
      await save(s);
      await o.key.write(encodeKeyring(k));
      await rm(join(vault, "devices", j.id, "join.json"), { force: true });
      joining = null;
      state = s;
      key = k;
      status = await headerStatus(j.folder, j.vaultId);
      return;
    }
    status = joinStatus(j);
  });

  /** Devices asking to join: a valid join.json from a device not in the list. A request stays listed until its device has joined, so a wrong code can be corrected. */
  const requests = async () => {
    const s = state;
    if (!s) return [];
    // Any pinned device, removed ones too, is no request.
    const members = new Set([...Object.keys(s.pins ?? {}), ...(await devices()).map((d) => d.id)]);
    const vault = vaultOf(s.folder);
    const out: { id: string; name: string; platform: string }[] = [];
    for (const id of await readdir(join(vault, "devices")).catch(() => [] as string[])) {
      if (members.has(id)) continue;
      const r = await readRequest(vault, id);
      if (r) out.push({ id, name: r.name, platform: r.platform });
    }
    return out;
  };

  /** Hand the vault keys to a requesting device, wrapped to its public key and salted with the code it shows: the cloud, which sees the request but not the code, can open nothing, and a swapped public key gets nothing either. It does not make the device a member. */
  const approve = async (deviceId: string, code: string): Promise<"ok" | "bad-code" | "unknown"> => {
    const n = normalizeCode(code);
    if (!n) return "bad-code";
    const s = state, k = key;
    if (!s || !k?.sign || status.kind !== "on") return "unknown";
    const vault = vaultOf(s.folder);
    const req = await readRequest(vault, deviceId);
    if (!req) return "unknown";
    // A pinned device (member or removed) is never re-keyed by a join.json: one could be planted for it.
    if (s.pins?.[deviceId] || (await devices()).some((d) => d.id === deviceId)) return "unknown";
    // The keys and the member table (removed ones too): the joiner pins it before it reads any chunk.
    const v: View = { known: s.known, pins: s.pins ?? {} };
    const pins = Object.fromEntries(Object.entries(v.pins).map(([id, p]) => [id, { sig: p.sig, pub: p.pub, ...(dead(v, id) ? { removed: true } : {}) }]));
    const payload = Buffer.from(JSON.stringify({ keys: Object.fromEntries(Object.entries(k.keys).map(([e, b]) => [e, b.toString("base64")])), pins }));
    const info = pairInfo(s.vaultId, s.deviceId, deviceId);
    const blob = wrap(Buffer.from(req.pub, "base64"), payload, info, await pairSalt(n, s.vaultId, s.deviceId, deviceId));
    // Kept in the state first, so a restart still vouches for it once its first chunk arrives.
    const ok = await queued(lane, async () => {
      const cur = state;
      if (!cur || cur.vaultId !== s.vaultId || cur.deviceId !== s.deviceId) return false;
      const next = { ...cur, approvals: { ...cur.approvals, [deviceId]: req.pub } };
      await save(next);
      state = next;
      return true;
    });
    if (!ok) return "unknown";
    // Only the pair file: the joiner records itself once it has opened it. A second approve overwrites it.
    await writeDurable(join(vault, "devices", s.deviceId, "keys", "pair", `${deviceId}.key`), signFile(k.sign, info, blob));
    return "ok";
  };

  const disable = () => queued(lane, async () => {
    state = null;
    key = null;
    joining = null;
    status = { kind: "off" };
    await rm(stateFile, { force: true });
    await o.key.remove();
  });

  /** Keep changes the vault did not take, so the next pass that finds it "on" sends them. */
  const keep = async (s: State, pending: Pending[]) => {
    const next = { ...s, pending };
    await save(next);
    state = next;
  };

  /** Write the changes (the pending ones first) as one chunk; on a failed write they stay pending. */
  const flush = async (s: State, k: Keyring, changes: Pending[]): Promise<State> => {
    let counter = s.counter;
    const seen = Object.values(s.known).reduce((m, x) => Math.max(m, x.v.c), 0);
    const known = { ...s.known };
    const records: SyncRecord[] = [];
    const seq = s.seq + 1, at: [number, number] = [seq, current(k)];
    for (const ch of changes) {
      const key = `${ch.kind}/${ch.id}`;
      const prev = known[key];
      if (ch.ifAbsent && prev) continue;
      // Fields this app version does not know are kept from the record it last had.
      const data = !ch.del && plain(prev?.data) && plain(ch.data) ? { ...prev.data, ...ch.data } : ch.del ? undefined : ch.data;
      if (!ch.again && prev && !!prev.del === !!ch.del && canon(prev.data) === canon(data)) continue;
      counter = tick(counter, seen);
      const r: SyncRecord = { kind: ch.kind, id: ch.id, v: { c: counter, d: s.deviceId }, ...(ch.del ? { del: true as const } : { data }) };
      records.push(r);
      known[key] = { v: r.v, ...(ch.del ? { del: true as const } : { data }), at };
    }
    if (!records.length) {
      if (s.pending?.length) await keep(s, []);
      return state ?? s;
    }
    // Chunk first, then state: a crash in between is folded back by recover() on the next start.
    try {
      await writeChunk(vaultOf(s.folder), s.vaultId, s.deviceId, seq, k, records);
    } catch (e) {
      await keep(s, changes);
      throw e;
    }
    const next = { ...s, seq, counter, known, pending: [] };
    await save(next);
    return (state = next);
  };

  const put = (changes: Change[], opts?: { ifAbsent?: boolean }) => queued(lane, async () => {
    const s = state;
    if (!s || !key) return;
    // Merged by item, last change wins; a start-time resend never replaces a change already waiting.
    const all = new Map((s.pending ?? []).map((c) => [`${c.kind}/${c.id}`, c]));
    for (const c of changes) {
      const k = `${c.kind}/${c.id}`;
      if (opts?.ifAbsent && all.has(k)) continue;
      all.set(k, opts?.ifAbsent ? { ...c, ifAbsent: true } : c);
    }
    status = await headerStatus(s.folder, s.vaultId);
    if (status.kind === "on") await flush(s, key, [...all.values()]);
    else if (changes.length) await keep(s, [...all.values()]);
  });

  /** Take the keys a member wrapped to this device in later epochs (current + 1, then the next…). The file must be signed by that member, and each wrap is salted with the epoch key before it: neither the cloud nor a removed device can hand this device a key of its own. */
  const pickup = async (s: State, k: Keyring, v: View): Promise<Keyring> => {
    if (!k.identity) return k;
    const vault = vaultOf(s.folder);
    const writers = (await readdir(join(vault, "devices")).catch(() => [] as string[])).filter((d) => member(v, d));
    let next = k;
    for (let e = current(k) + 1; ; e++) {
      let found: Buffer | null = null;
      const info = keyInfo(s.vaultId, e, s.deviceId);
      for (const w of writers) {
        const file = await readFile(keyFile(vault, w, e, s.deviceId)).catch(() => null);
        const blob = file && openSigned(file, info, [sigOf(v.pins[w]!)]);
        const opened = blob && unwrap(k.identity, blob, info, next.keys[e - 1]);
        if (opened?.length === 32) { found = opened; break; }
      }
      if (!found) break;
      next = { ...next, keys: { ...next.keys, [e]: found } };
    }
    if (next === k) return k;
    await o.key.write(encodeKeyring(next));
    return (key = next);
  };

  /** Finish the rotation saved in `s.rotating`: the tombstone of a removal, then a key file for every member but the excluded one (this device first), the keyring, and the rotation record as the epoch's first chunk. Its `cut` says which old-epoch chunks of each device still count. Run again until it succeeds. */
  const finishRotation = async (start: State, k: Keyring): Promise<void> => {
    let s = start;
    const r = s.rotating!, e = r.epoch;
    if (!k.sign) throw new Error("Clé de signature absente");
    // Done already (the record went out, maybe still pending): only the marker is left.
    if (s.rotations?.[e] && k.keys[e]) {
      const next = { ...s, rotating: undefined };
      await save(next);
      state = next;
      return;
    }
    if (r.remove && r.exclude && !s.known[`device/${r.exclude}`]?.del) s = await flush(s, k, [...(s.pending ?? []), { kind: "device", id: r.exclude, del: true }]);
    const vault = vaultOf(s.folder), self = s.deviceId;
    // The key: the stored one, else the one this device already wrapped to itself (its file goes first), else a new one (no member got any yet).
    const ownFile = k.identity && await readFile(keyFile(vault, self, e, self)).catch(() => null);
    const ownBlob = ownFile && openSigned(ownFile, keyInfo(s.vaultId, e, self), [signerPub(k.sign)]);
    const own = ownBlob && unwrap(k.identity!, ownBlob, keyInfo(s.vaultId, e, self), k.keys[e - 1]);
    const newKey = k.keys[e] ?? (own?.length === 32 ? own : newVaultKey());
    const next: Keyring = { ...k, keys: { ...k.keys, [e]: newKey } };
    // Throws before any key file when the key store could not hold it.
    const encoded = encodeKeyring(next);
    const v: View = { known: s.known, pins: s.pins ?? {} };
    if (!member(v, self)) throw new Error("Cet appareil n'est pas encore dans la liste des appareils");
    const ids = Object.keys(v.pins).filter((id) => id !== r.exclude && member(v, id));
    for (const id of [self, ...ids.filter((x) => x !== self)]) {
      const info = keyInfo(s.vaultId, e, id);
      await writeDurable(keyFile(vault, self, e, id), signFile(k.sign, info, wrap(Buffer.from(v.pins[id]!.pub, "base64"), newKey, info, k.keys[e - 1])));
    }
    if (k.keys[e] !== newKey) {
      await o.key.write(encoded);
      key = next;
    }
    const cut = { ...s.cursors, [self]: s.seq };
    const after = await flush({ ...s, rotations: { ...s.rotations, [e]: cut } }, next, [{ kind: "rotation", id: String(e), data: { cut } }, ...(s.pending ?? [])]);
    const done = { ...after, rotating: undefined };
    await save(done);
    state = done;
  };

  /** Start a key change on a vault that is "on": the rotation is saved in the state before anything is written, so a failure is finished by the next scan. A failure also shows as the status, then throws. */
  const rotating = <T>(plan: (s: State, k: Keyring) => State["rotating"] | T, idle: T) => queued(lane, async (): Promise<T | undefined> => {
    const s = state, k = key;
    if (!s || !k) return idle;
    status = await headerStatus(s.folder, s.vaultId);
    if (status.kind !== "on") return idle;
    const r = plan(s, k);
    if (!plain(r)) return r as T;
    try {
      // Refused before anything is written when the key store could not take one more epoch.
      encodeKeyring({ ...k, keys: { ...k.keys, [r.epoch as number]: Buffer.alloc(32) } });
      const marked = { ...s, rotating: r as State["rotating"] };
      await save(marked);
      state = marked;
      await finishRotation(marked, k);
    } catch (e) {
      status = { kind: "error", message: String(e) };
      throw e;
    }
    return undefined;
  });

  /** A new vault key that every member but `exclude` gets: what is written from now on is closed to the others. */
  const rotate = async (exclude?: string) => { await rotating((_s, k) => ({ epoch: current(k) + 1, ...(exclude ? { exclude } : {}) }), undefined); };

  /** Drop a device from the list and rotate the key, so it reads nothing written after and its later chunks are ignored. A removed one may be removed again. */
  const remove = async (deviceId: string): Promise<"ok" | "refused"> => {
    const r = await rotating<"refused">((s, k) => deviceId === s.deviceId || (!s.known[`device/${deviceId}`] && !s.pins?.[deviceId]) ? "refused" : { epoch: current(k) + 1, exclude: deviceId, remove: true }, "refused");
    return r ?? "ok";
  };

  const scan = () => queued(lane, async () => {
    let s = state;
    if (!s || !key) return;
    // Below minWriter or on another vault, read nothing and move no cursor; this also clears the error a failed poll left.
    status = await headerStatus(s.folder, s.vaultId);
    if (status.kind !== "on") return;
    // A failed write must not stop reading: the error is raised once the others' records are in.
    let failed: unknown = null;
    if (s.pending?.length) s = await flush(s, key, s.pending).catch((e) => { failed = e; return state ?? s!; });
    if (s.rotating) s = await finishRotation(s, key).then(() => state!, (e) => { failed ??= e; return state ?? s!; });
    const st = s;
    let k = key;
    const vault = vaultOf(st.folder);
    // Updated chunk by chunk, so a tombstone or a vouch read counts for the next chunk.
    const w = { known: { ...st.known }, pins: { ...st.pins }, rotations: { ...st.rotations } };
    const approvals = { ...st.approvals };
    const collected: SyncRecord[] = [];
    const vouch: Pending[] = [];
    const selfRecord = (dev: string, records: SyncRecord[]) => records.find((r) => valid(r) && r.kind === "device" && r.id === dev && r.v.d === dev)?.data;
    /** Who may have signed a chunk of `dev`. */
    const signers = (dev: string, seq: number, epoch: number, records: SyncRecord[]): Buffer[] => {
      const p = w.pins[dev];
      if (p) return [sigOf(p)];
      // A device this one approved: its first chunk, in the current epoch, carries its record with the public key it asked with.
      const d = selfRecord(dev, records);
      if (approvals[dev] && epoch === current(k) && plain(d) && d.pub === approvals[dev] && d.by === st.deviceId && b64of(d.sig, 32)) return [Buffer.from(d.sig, "base64")];
      // The vault's first device vouches for itself, in its first chunk, to a device that knows no member yet.
      if (!Object.keys(w.pins).length && seq === 1 && plain(d) && d.joined === "creator" && b64of(d.sig, 32)) return [Buffer.from(d.sig, "base64")];
      // A folder no record pins, signed by a member's key: the same key store under a new id (its state was lost). It vouches for no one.
      return Object.keys(w.pins).filter((id) => member(w, id)).map((id) => sigOf(w.pins[id]!));
    };
    /** Keep the rotation to `epoch` if this chunk, sealed in that epoch by a member, holds its record. First one wins. */
    const note = (dev: string, epoch: number, records: SyncRecord[]) => {
      if (w.rotations[epoch] || !member(w, dev)) return;
      for (const r of records) {
        const cut = valid(r) && r.kind === "rotation" && r.id === String(epoch) && r.v.d === dev ? readCut(r.data) : null;
        if (cut) { w.rotations[epoch] = cut; return; }
      }
    };
    /** Take a chunk's records: each only from the device that wrote it, device records only from a member (pins never change). */
    const take = (dev: string, seq: number, epoch: number, records: SyncRecord[]) => {
      if (!w.pins[dev]) {
        const pin = pinOf({ data: selfRecord(dev, records) });
        if (pin && approvals[dev] === pin.pub) {
          // Its first chunk opened with its own key: vouch for it, so the others accept it too.
          w.pins[dev] = pin;
          // `again`: the same data as its own record, but written by a member, which is what the others accept.
          vouch.push({ kind: "device", id: dev, again: true, data: { ...(selfRecord(dev, records) as object), by: st.deviceId, joined: "pairing" } });
          delete approvals[dev];
        } else if (pin && !Object.keys(w.pins).length && seq === 1) w.pins[dev] = pin;
      }
      note(dev, epoch, records);
      for (const r of records) {
        if (!valid(r) || r.v.d !== dev) continue;
        if (r.kind === "device") {
          if (!member(w, dev)) continue;
          const pin = pinOf(r), old = w.pins[r.id];
          if (old && pin && (old.sig !== pin.sig || old.pub !== pin.pub)) continue;
          if (!old && pin) w.pins[r.id] = pin;
        }
        const kk = `${r.kind}/${r.id}`;
        if (w.known[kk] && !newer(r.v, w.known[kk].v)) continue;
        w.known[kk] = { v: r.v, ...(r.del ? { del: true as const } : { data: r.data }) };
        collected.push(r);
      }
    };
    /** The cut of the rotation to `e`; when not read yet, looked up in the first chunks of epoch `e` of the members that left key files for it. */
    const cutOf = async (e: number) => {
      if (!w.rotations[e]) {
        for (const dev of await readdir(join(vault, "devices")).catch(() => [] as string[])) {
          if (!member(w, dev) || !(await stat(join(vault, "devices", dev, "keys", String(e))).catch(() => null))) continue;
          const seqs = (await readdir(join(vault, "devices", dev)).catch(() => [] as string[])).map((f) => CHUNK.exec(f)?.[1]).filter((x): x is string => !!x).map(Number).sort((a, b) => a - b);
          for (const seq of seqs) {
            const ep = await headEpoch(join(vault, "devices", dev, `${String(seq).padStart(8, "0")}.chunk`));
            if (ep === null || ep < e) continue;
            if (ep > e) break;
            const c = await readChunk(vault, st.vaultId, k, dev, seq, () => [sigOf(w.pins[dev]!)]);
            if (c) note(dev, c.epoch, c.records);
            if (w.rotations[e]) return w.rotations[e];
          }
        }
      }
      return w.rotations[e] ?? null;
    };
    // An old-epoch chunk counts only up to the cut of the rotation that closed its epoch (it waits until that rotation is known). Past it, a removed device's stops it; a live one's is skipped: chunks are signed, so only that device made it, and it sends those records again in the new epoch.
    const accept = async (dev: string, seq: number, epoch: number, records: SyncRecord[]) => {
      if (epoch < current(k)) {
        const cut = await cutOf(epoch + 1);
        if (!cut) return false;
        if (seq > (cut[dev] ?? 0)) return dead(w, dev) ? false : "skip";
      } else if (dead(w, dev)) return false;
      take(dev, seq, epoch, records);
      return true;
    };
    // Chunks first, so tombstones are known before key files are trusted; then keys; again while either brings something new.
    let cursors = st.cursors;
    for (let round = 0; round < 8; round++) {
      const got = await readNewChunks(vault, st.vaultId, k, cursors, st.deviceId, signers, accept);
      const moved = canon(got.cursors) !== canon(cursors);
      cursors = got.cursors;
      const k2 = await pickup(st, k, w);
      if (!moved && k2 === k) break;
      k = k2;
    }
    // A rotation learned whose cut is below this device's own old-epoch records: the others skip those, so what is still ours goes out again, from the local state.
    const again = new Map<string, Pending>();
    for (const e of Object.keys(w.rotations).filter((x) => !st.rotations?.[x]).map(Number)) {
      const cut = w.rotations[e]![st.deviceId] ?? 0;
      for (const [kk, x] of Object.entries(w.known)) {
        if (x.v.d !== st.deviceId || !x.at || x.at[0] <= cut || x.at[1] >= e) continue;
        // Kinds never hold a "/": the id is the rest.
        const i = kk.indexOf("/");
        again.set(kk, { kind: kk.slice(0, i), id: kk.slice(i + 1), again: true, ...(x.del ? { del: true as const } : { data: x.data }) });
      }
    }
    if (canon([cursors, w.rotations, w.pins, approvals]) !== canon([st.cursors, st.rotations ?? {}, st.pins ?? {}, st.approvals ?? {}])) {
      // Applied before the state is saved: a failure re-applies next pass rather than losing records.
      if (collected.length) o.apply(collected);
      // Vouches and re-sends go pending in the same save, so a crash or a failed write still sends them later.
      const next = { ...st, cursors, known: w.known, pins: w.pins, rotations: w.rotations, approvals, pending: [...(st.pending ?? []), ...vouch, ...again.values()] };
      await save(next);
      state = next;
      if (next.pending.length) await flush(next, k, next.pending).catch((e) => { failed ??= e; });
    }
    // A pair file is dropped once its device has written a chunk we read: it has joined.
    const pairDir = join(vault, "devices", st.deviceId, "keys", "pair");
    for (const f of await readdir(pairDir).catch(() => [] as string[])) {
      if (f.endsWith(".key") && (cursors[f.slice(0, -4)] ?? 0) > 0) await rm(join(pairDir, f), { force: true }).catch(() => {});
    }
    if (failed) throw failed;
  });

  // Set when loading the saved state threw (a keyring still locked at login): the poll tries again.
  let loadFailed = false;
  const load = () => queued(lane, async () => {
    loadFailed = false;
    const s = await readState(stateFile);
    if (!s) return;
    const k = await loadKey(s.vaultId);
    if (!k) { status = { kind: "pairing-needed", folder: s.folder }; return; }
    if (await recover(s, k)) await save(s);
    state = s;
    key = k;
    status = await headerStatus(s.folder, s.vaultId);
  }).catch((e) => { loadFailed = true; status = { kind: "error", message: String(e) }; });

  const poll = async () => {
    if (joining) await joinCheck().catch((e) => { status = { kind: "error", message: String(e) }; });
    if (loadFailed && !state) await load();
    await scan().catch((e) => { status = { kind: "error", message: String(e) }; });
  };

  const start = async () => {
    await load();
    // Armed even when the load failed: the folder or the key may come back.
    stop();
    timer = setInterval(() => void poll(), o.pollMs ?? 5000);
    await poll();
  };

  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  return { status: () => status, enable, disable, put, scan, devices, join: joinVault, requests, approve, remove, rotate, start, stop };
}
