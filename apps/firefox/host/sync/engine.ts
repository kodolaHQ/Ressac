import { hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile, rm, rmdir, stat, utimes } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { queued, writeAtomic } from "../../../../packages/kernel/src/index.ts";
import { SEALED_KINDS, type SyncDevice, type SyncRecord, type SyncStatus, type Version } from "../../shared/sync.ts";
import { SYNC_KEY_MAX } from "../keychain.ts";
import { fromWords, toWords } from "./bip39.ts";
import { newJoinCode, normalizeCode, pairInfo, pairSalt, vouchKey, vouchOk, vouchProof } from "./code.ts";
import { newVaultKey } from "./crypto.ts";
import { CHUNK, chunkName, DEVICE, type Gen, readCapped, readChunk, SMALL_MAX, readNewChunks, writeChunk, writeDurable } from "./log.ts";
import { openEntries, sealEntries } from "./seal.ts";
import { newer, tick } from "./version.ts";
import { fingerprint, identityFromSeed, newIdentity, newSigner, openSigned, signerPub, signFile, unwrap, wrap, type Identity } from "./wrap.ts";

export type { SyncStatus };

type Change = { kind: string; id: string; del?: true; data?: unknown };
type Known = { v: Version; del?: true; data?: unknown };
/** A member's keys as first accepted, never replaced: `sig` checks what it writes, `pub` receives wrapped keys. */
type Pin = { sig: string; pub: string };
type Pins = Record<string, Pin>;
/** A change not yet written (vault refused it or the write failed); `ifAbsent` is kept so a start-time resend still never overwrites. `v`: a record carried into a new generation as it is, version included. */
type Pending = Change & { ifAbsent?: true; v?: Version };
/** A device this one approved: the public key it asked with, the key its proof of the code is checked with (never the code), and when (UI clock). */
type Approval = { pub: string; proof: string; at: number };
type State = {
  folder: string; vaultId: string; deviceId: string; counter: number; known: Record<string, Known>; pending?: Pending[];
  /** The generation this device reads and writes, `<n>-<its creator's id>`; `seq` (own chunks) and `cursors` (the others') count inside it, `pins` are its members. */
  gen: string; seq: number; cursors: Record<string, number>; pins: Pins;
  /** The generation it came from and its members then: what generations opened beside the current one are checked against. */
  parent?: { gen: string; pins: Pins };
  /** The generations before the parent, oldest first, and the generations seen to lose to one of this device's: what tells a fork it never weighed from one it did. */
  older?: { gen: string; pins: Pins }[];
  seen?: string[];
  /** Devices this one approved, until it vouches for them. */
  approvals?: Record<string, Approval>;
  /** A generation this device is opening, without `exclude`; `out` once its files are all written; `redraw` while a key written for fewer exclusions may still be in its files. Finished by the next pass. */
  creating?: { gen: string; exclude: string[]; redraw?: true; auto?: true };
  /** Not vouched for yet. */
  waiting?: true;
  /** Vouches by a recovered device nobody had confirmed yet, by voucher, in generation `gen`: taken once a member confirms it, dropped if it is removed. */
  parked?: { gen: string; by: Record<string, SyncRecord[]> };
  /** Set when two generations left out each other's creator: nothing is read or written until the device is paired again. */
  conflict?: true;
  /** The public key (base64) of the recovery member whose words this device handed to its user: opened again if the generation that carried it loses to one beside it. */
  words?: string;
  /** This device's id once it has read the vault in full: its `known` is then the vault as it last saw it, even when the folder is away later. A joiner's (a fresh state) has none. */
  readBy?: string;
};
type Header = { format: number; vaultId: string; minWriter: string };
type JoinRequest = { pub: string; name: string; platform: string };
/** A join in progress, in memory only: the device has no keyring and no state until an approver's wrap opens. `made` is when the code was shown. */
type Joining = { folder: string; vaultId: string; id: string; identity: Identity; signer: Identity; code: string; made: number; refused?: true; salts: Map<string, Buffer>; puts: Pending[] };
/** A generation this device may enter: its key, its members, and its creator's snapshot (`last` is the snapshot's last chunk). */
type Candidate = { id: string; creator: string; key: Buffer; members: Pins; records: SyncRecord[]; last: number; recovery?: Recovery };
/** The recovery member, who the 24 words are: `pub` receives every generation's key, wrapped with `salt`, a secret only the words and the members hold. So the cloud, even knowing the public key, can wrap nothing that opens for a recovering device. */
type Recovery = { pub: Buffer; salt: Buffer };

/** A code is replaced after this long, so one seen over a shoulder soon stops working. */
const CODE_TTL = 10 * 60_000;
/** A join.json untouched for this long belongs to a device that went away mid-join (its waiting lives in memory): no longer listed. A waiting device touches it at each code renewal. */
const REQUEST_TTL = 60 * 60_000;
/** An approval whose device has not written its first chunk by then is dropped: it must pair again. */
const APPROVAL_TTL = 60 * 60_000;
const CONFLICT = "Conflit entre appareils retirés : rejumelez cet appareil";
/** Records per snapshot chunk. */
const SNAPSHOT_CHUNK = 1000;
/** How long the other devices must have been silent before an unconfirmed recovered device may remove one. */
const RECOVERY_WAIT = 7 * 24 * 60 * 60_000;
/** A device that wrote nothing for this long in the current generation writes an `alive` record: `RECOVERY_WAIT` reads the files' dates, and a running device must not look gone. */
const ALIVE_EVERY = 24 * 60 * 60_000;
const GEN = /^([1-9]\d{0,8})-([A-Za-z0-9_-]{1,64})$/;
const levelOf = (gen: string) => Number(GEN.exec(gen)![1]);
const creatorOf = (gen: string) => GEN.exec(gen)![2]!;

export type Sync = {
  status(): SyncStatus;
  enable(folder: string): Promise<SyncStatus>;
  disable(): Promise<void>;
  put(changes: Change[], opts?: { ifAbsent?: boolean }): Promise<void>;
  scan(): Promise<void>;
  /** What this device knows of the kinds (tombstones as `del`), its own pending changes laid over, from its saved state even when the folder is away. null only when sync is off; "unready" before the state is loaded, or before this device has ever read this vault (a joiner's empty `known` is not an empty vault). */
  records(kinds: string[]): Promise<{ vaultId: string; self: string; records: SyncRecord[] } | null | "unready">;
  devices(): Promise<SyncDevice[]>;
  join(folder: string): Promise<SyncStatus>;
  requests(): Promise<{ id: string; name: string; platform: string }[]>;
  approve(deviceId: string, code: string): Promise<"ok" | "bad-code" | "unknown">;
  remove(deviceId: string): Promise<"ok" | "refused">;
  /** New recovery words (never stored): returned only once the vault is on a generation they open. Throws otherwise. */
  createRecovery(): Promise<string[]>;
  /** The same, in place of the words there were: those open nothing written from now on. */
  regenerateRecovery(): Promise<string[]>;
  /** Open the vault in `folder` on this device with the recovery words alone. */
  recover(folder: string, words: string[]): Promise<SyncStatus | "bad-words">;
  /** Mark a device that came in with the recovery words as one the user knows. */
  confirm(deviceId: string): Promise<"ok" | "refused">;
  start(): Promise<void>;
  stop(): void;
};

/** What the OS key store holds: the keys of the current generation and the one before, this device's X25519 private key and its Ed25519 one (both PKCS8). */
export type Keyring = {
  vaultId: string; gens: Record<string, Buffer>; identity: Buffer; sign: Buffer;
  /** The current generation's recovery member, to wrap the next generation's key to it. */
  recovery?: Recovery;
  /** The recovery member the generation this device is opening will have instead. */
  next?: Recovery;
};

/** The key store value for a keyring: base64 of JSON (the key stores only take plain characters). Throws when it would not fit, so a truncated keyring is never stored. */
export function encodeKeyring(k: Keyring): string {
  const b64 = (b: Buffer) => b.toString("base64");
  const v = Buffer.from(JSON.stringify({ vaultId: k.vaultId, gens: Object.fromEntries(Object.entries(k.gens).map(([g, key]) => [g, b64(key)])), identity: b64(k.identity), sign: b64(k.sign),
    ...(k.recovery ? { recovery: recoveryJson(k.recovery) } : {}), ...(k.next ? { next: recoveryJson(k.next) } : {}) })).toString("base64");
  if (v.length > SYNC_KEY_MAX) throw new Error("Trousseau de synchronisation trop long pour le trousseau du système");
  return v;
}

/** The vault lives in its own subfolder of the folder the user picks, so it never mixes with their files. */
const vaultOf = (folder: string) => join(folder, "Ressac Sync");
/** The vault's own folder picked instead of the one holding it (an easy slip in a file picker): the one holding it, or a second vault would be made inside the first. */
const rootOf = (folder: string) => (basename(folder) === "Ressac Sync" && existsSync(join(folder, "vault.json")) ? dirname(folder) : folder);

/** The oldest app that can write vault format 1. 0.1.39 is the version the sync code was built on (no release at or below it carries
 * sync code, so none touches the folder); 0.1.40 would lock out every dev build until the release bump. Bump only when the vault format changes. */
const MIN_WRITER = "0.1.39";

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
  // No "/" in a kind: an item is known as `<kind>/<id>`, and must come back out of that name whole.
  return plain(x) && typeof x.kind === "string" && !x.kind.includes("/") && typeof x.id === "string" && plain(x.v) && typeof x.v.c === "number" && typeof x.v.d === "string";
};

/** True for the canonical base64 of exactly `n` bytes. */
const b64of = (x: unknown, n: number): x is string => typeof x === "string" && Buffer.from(x, "base64").length === n && Buffer.from(x, "base64").toString("base64") === x;

/** The keys a device record pins, or null unless it is live and well formed (joined, name, pub, sig): a garbled record makes no member, since recovery rules trust `joined`. */
const pinOf = (x: { del?: true; data?: unknown } | undefined): Pin | null => {
  const d = x?.data;
  if (!x || x.del || !plain(d) || (d.joined !== "creator" && d.joined !== "pairing" && d.joined !== "recovery") || typeof d.name !== "string" || !b64of(d.pub, 32) || !b64of(d.sig, 32)) return null;
  return { sig: d.sig, pub: d.pub };
};

/** A device id that may be a member: never under the recovery member's prefix, whose key file (`keys/recovery-<fp>.key`) it would take. */
const memberId = (id: string) => DEVICE.test(id) && !id.startsWith("recovery-");
/** A table of members' keys (a pair file's, a gen record's, the saved state's), or null unless every entry is a device id with both keys. */
const parsePins = (j: unknown): Pins | null => {
  if (!plain(j)) return null;
  const pins: Pins = {};
  for (const [id, p] of Object.entries(j)) {
    if (!memberId(id) || !plain(p) || !b64of(p.sig, 32) || !b64of(p.pub, 32)) return null;
    pins[id] = { sig: p.sig, pub: p.pub };
  }
  return pins;
};
const sigOf = (p: Pin) => Buffer.from(p.sig, "base64");

const hk = (secret: Buffer, info: string) => Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), info, 32));
/** What 24 words (their 32 bytes) give: the recovery member's X25519 identity and the wrap salt. */
const recoveryOf = (entropy: Buffer) => {
  const identity = identityFromSeed(hk(entropy, "ressac-recovery-x25519"));
  return { identity, pub: identity.pub, salt: hk(entropy, "ressac-recovery-salt") };
};
/** The recovery member's id: the name of its key file in a generation. No device has such an id (`readRequest`). */
const recoveryId = (pub: Buffer) => `recovery-${fingerprint(pub)}`;
/** The key a recovered device proves it holds the words with, in place of an approver's vouch. */
const recoveryProofKey = (salt: Buffer) => hk(salt, "ressac-recovery-vouch");
const recoveryJson = (r: Recovery) => ({ pub: r.pub.toString("base64"), salt: r.salt.toString("base64") });
const parseRecovery = (j: unknown): Recovery | undefined =>
  plain(j) && b64of(j.pub, 32) && b64of(j.salt, 32) ? { pub: Buffer.from(j.pub, "base64"), salt: Buffer.from(j.salt, "base64") } : undefined;
const sameRecovery = (a?: Recovery, b?: Recovery) => !!a && !!b && a.pub.equals(b.pub);
/** True for a device that came in with the recovery words and that no other device has confirmed. Also for one whose record is not there: what cannot be told is not trusted. */
const unconfirmed = (x: { data?: unknown } | undefined) => !plain(x?.data) || (x.data.joined === "recovery" && !x.data.confirmedBy);
/** The same from a saved state: the device's record, or the one still waiting to go out (this device's own before its first chunk, a vouch not sent yet). */
const recordIn = (s: State, id: string) => s.known[`device/${id}`] ?? s.pending?.find((c) => c.kind === "device" && c.id === id);
const unconfirmedIn = (s: State, id: string) => unconfirmed(recordIn(s, id));
const samePin = (a: Pin, b: Pin) => a.sig === b.sig && a.pub === b.pub;

/** What binds a generation's key file to one vault, generation and member. */
const keyInfo = (vaultId: string, gen: string, member: string) => `ressac-gen/${vaultId}/${gen}/${member}`;
/** What a key file's signature covers besides the file: its binding, and the generation the new one comes from, so the file tells any device on that generation, key or no key, that its creator opened the next one. */
const signedInfo = (info: string, from: string) => `${info}/from/${from}`;
/** How many chunks past another device's cursor `lastActive` looks at: what it wrote since this device's last read. */
const AHEAD = 16;
const genDir = (folder: string, gen: string) => join(vaultOf(folder), "gens", gen);
const genOf = (s: { folder: string; vaultId: string }, id: string, key: Buffer): Gen => ({ dir: genDir(s.folder, id), vaultId: s.vaultId, id, key });

/** A known item as the record it came from, and back. Kinds never hold a "/" (`valid`, and the put schema): the id is the rest of the key. */
const recordOf = (key: string, x: Known): SyncRecord => ({ kind: key.slice(0, key.indexOf("/")), id: key.slice(key.indexOf("/") + 1), v: x.v, ...(x.del ? { del: true as const } : { data: x.data }) });
const knownOf = (r: SyncRecord): Known => ({ v: r.v, ...(r.del ? { del: true as const } : { data: r.data }) });

/** A pair file's payload: the generation the approver is on, its key and its members. Null unless all three are well formed. */
const parsePair = (b: Buffer): { gen: string; key: Buffer; pins: Pins; recovery?: Recovery } | null => {
  let j: unknown;
  try { j = JSON.parse(b.toString()); } catch { return null; }
  const pins = plain(j) ? parsePins(j.pins) : null;
  return plain(j) && pins && typeof j.gen === "string" && GEN.test(j.gen) && b64of(j.key, 32) ? { gen: j.gen, key: Buffer.from(j.key, "base64"), pins, recovery: parseRecovery(j.recovery) } : null;
};

/** Which of several generations opened from the same one every device takes. None when two leave out each other's creator: no telling which removal is the honest one. Never one whose creator another leaves out (a removed device's). Then the lowest creator id. */
export const pick = <T extends { creator: string; members: Pins }>(all: T[]): T | "conflict" => {
  const out = (x: T, y: T) => !x.members[y.creator];
  const kept = all.filter((y) => !all.some((x) => out(x, y)));
  if (!kept.length || all.some((x) => all.some((y) => out(x, y) && out(y, x)))) return "conflict";
  return kept.reduce((a, b) => (b.creator < a.creator ? b : a));
};

/** What a list or a notice shows of a name or a platform another device wrote. */
const NAME_MAX = 64;
/** A device's join.json, or null unless it is `{ pub, name, platform }` strings with pub 32 bytes of base64. It is written by an unknown device through the cloud: nothing in it is trusted beyond that shape, and its name and platform are cut to `NAME_MAX`. */
const readRequest = async (vault: string, id: string): Promise<JoinRequest | null> => {
  // Never under a recovery member's name: its key file would be taken for the member's.
  if (!memberId(id)) return null;
  const j = await readCapped(join(vault, "devices", id, "join.json"), SMALL_MAX).then((b) => JSON.parse(b.toString("utf8")) as unknown).catch(() => null);
  if (!plain(j) || typeof j.pub !== "string" || typeof j.name !== "string" || typeof j.platform !== "string") return null;
  const pub = Buffer.from(j.pub, "base64");
  return pub.length === 32 && pub.toString("base64") === j.pub ? { pub: j.pub, name: j.name.slice(0, NAME_MAX), platform: j.platform.slice(0, NAME_MAX) } : null;
};

/** The parsed file, or null when it is missing or not JSON. */
const readJson = async (path: string): Promise<unknown> => {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
};

/** The vault header; null when there is none yet. A header that is there but unreadable throws: it must never be replaced by a new vault. */
async function readHeader(folder: string): Promise<Header | null> {
  const path = join(vaultOf(folder), "vault.json");
  const text = await readCapped(path, SMALL_MAX).then((b) => b.toString("utf8"), (e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });
  if (text === null) return null;
  let h: Partial<Header> | null = null;
  try { h = JSON.parse(text); } catch { /* checked below */ }
  if (!plain(h) || h.format !== 1 || typeof h.vaultId !== "string" || typeof h.minWriter !== "string") throw new Error("vault.json illisible");
  return h as Header;
}

/** What `folder` holds, for the pane to say « Rejoindre » or « Créer » before anything is written. */
export const inspectFolder = (folder: string): Promise<"empty" | "vault" | "unreadable"> => readHeader(rootOf(folder)).then((h) => (h ? "vault" : "empty"), () => "unreadable");

const sealedKind = (kind: string) => (SEALED_KINDS as readonly string[]).includes(kind);

/** The saved state, its sealed entries opened with `sealKey`; `dropped` when some did not open (a lost seal key): they are read again from the vault. */
const readState = async (path: string, sealKey: Buffer | null): Promise<{ s: State; dropped: boolean } | null> => {
  const s = (await readJson(path)) as State | null;
  const dropped = plain(s) && plain(s.known) ? openEntries(s, sealKey) : false;
  const pins = plain(s) ? parsePins(s.pins) : null;
  if (!(plain(s) && pins && typeof s.folder === "string" && typeof s.vaultId === "string" && typeof s.deviceId === "string" && typeof s.gen === "string" && GEN.test(s.gen) &&
    typeof s.counter === "number" && typeof s.seq === "number" && plain(s.cursors) && plain(s.known))) return null;
  // A damaged pending entry would fail every flush: dropped, the rest kept.
  s.pending = Array.isArray(s.pending) ? s.pending.filter((c) => plain(c) && typeof c.kind === "string" && typeof c.id === "string") : [];
  s.approvals = plain(s.approvals) ? Object.fromEntries(Object.entries(s.approvals).filter(([, a]) => plain(a) && typeof a.pub === "string" && typeof a.proof === "string" && typeof a.at === "number")) : {};
  const parent = plain(s.parent) && typeof s.parent.gen === "string" && GEN.test(s.parent.gen) ? parsePins(s.parent.pins) : null;
  const c = s.creating;
  const older = (Array.isArray(s.older) ? s.older : []).flatMap((a) => { const p = plain(a) && typeof a.gen === "string" && GEN.test(a.gen) ? parsePins(a.pins) : null; return p ? [{ gen: a.gen, pins: p }] : []; });
  return { dropped, s: { ...s, pins, words: typeof s.words === "string" ? s.words : undefined, parent: parent ? { gen: s.parent!.gen, pins: parent } : undefined, older, seen: Array.isArray(s.seen) ? s.seen.filter((x) => typeof x === "string") : [],
    creating: plain(c) && typeof c.gen === "string" && GEN.test(c.gen) && Array.isArray(c.exclude) ? { gen: c.gen, exclude: c.exclude.filter((x) => typeof x === "string"), ...(c.redraw ? { redraw: true as const } : {}), ...(c.auto ? { auto: true as const } : {}) } : undefined } };
};

/** Fold back this device's chunks written after its last saved state (a crash between chunk and state): the next chunk must reuse neither their name nor their versions. Only chunks it signed count: anything else there was planted, and the next write replaces it. */
async function recover(s: State, k: Keyring): Promise<boolean> {
  const g = genOf(s, s.gen, k.gens[s.gen]!), mine = [signerPub(k.sign)];
  let seq = s.seq;
  for (;;) {
    const records = await readChunk(g, s.deviceId, seq + 1, () => mine);
    if (!records) break;
    seq++;
    for (const r of records) {
      if (!valid(r)) continue;
      if (r.v.d === s.deviceId) s.counter = Math.max(s.counter, r.v.c);
      const k = `${r.kind}/${r.id}`;
      if (!s.known[k] || newer(r.v, s.known[k].v)) s.known[k] = knownOf(r);
    }
  }
  if (seq === s.seq) return false;
  s.seq = seq;
  return true;
}

/** Cross-device sync: this device's changes go out as versioned records in its own log, the others' come in and win by version only. Removing a device opens a new generation of the vault: a fresh log under a key the removed device never gets. */
export function createSync(o: {
  dataDir: string;
  appVersion: string;
  key: { read(): Promise<string | null>; write(v: string): Promise<void>; remove(): Promise<void> };
  apply(records: SyncRecord[]): void;
  pollMs?: number;
  device: { name: string; platform: string };
  /** Called when the status, the devices or the join requests may look different (a poll, an RPC). */
  onChange?: () => void;
  /** Where the local key sealing `SEALED_KINDS` in state.json lives (the OS key store): base64 of 32 bytes. */
  seal?: { read(): Promise<string | null>; write(v: string): Promise<void> };
}): Sync {
  const stateFile = join(o.dataDir, "sync", "state.json");
  // One queue for every state read or write, so a poll never interleaves with a put.
  const lane = `sync:${stateFile}`;
  let status: SyncStatus = { kind: "off" };
  let state: State | null = null;
  let key: Keyring | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let joining: Joining | null = null;
  /** Why this device writes nothing for now, where a removed device may still read: a member opened the next generation and left it out ("pairing-needed"), or what settles it is not all there yet ("waiting"). Set when the state is loaded, until a pass has looked; never saved. */
  let held: false | "waiting" | "pairing-needed" = false;

  /** The seal key, read by `resume`; made by the first save that has something to seal. */
  let sealKey: Buffer | null = null;
  /** Sealed entries were dropped on load (seal key lost): read again from the vault by the next live pass; until then `records` of those kinds is unready. Never saved. */
  let reread = false;
  /** The key store refused the new seal key: not asked again this session (each try can take seconds or prompt), saves write `sealed: ""`. */
  let sealRefused = false;
  const holdsSealed = (s: State) => Object.entries(s.known).some(([item, x]) => !x.del && sealedKind(item.slice(0, item.indexOf("/")))) || !!s.pending?.some((c) => c.data !== undefined && sealedKind(c.kind));
  // The sealed kinds' data goes to disk sealed; without a seal key (none given, key store locked) as `sealed: ""`, dropped and read again at the next load.
  const save = async (s: State) => {
    if (!sealKey && !sealRefused && o.seal && holdsSealed(s)) {
      const k = randomBytes(32);
      await o.seal.write(k.toString("base64")).then(() => { sealKey = k; }, () => { sealRefused = true; });
    }
    await writeAtomic(stateFile, JSON.stringify(sealEntries(s, sealKey)));
    return (state = s);
  };
  const forget = () => { state = null; key = null; joining = null; held = false; reread = false; };
  /** The state file as it was before a keyring the keychain refused, byte for byte: parsed and saved again, entries sealed with a key not in hand would be lost. Best effort: the refusal is the error to show. */
  const restoreState = (raw: string | null) => (raw === null ? rm(stateFile, { force: true }) : writeAtomic(stateFile, raw)).catch(() => {});

  /** The keyring, kept as base64 of JSON (the key stores only take plain characters); null when absent, damaged or of another vault, so a key is never used on another vault. */
  const loadKey = async (vaultId: string): Promise<Keyring | null> => {
    const v = await o.key.read();
    if (!v) return null;
    try {
      const j = JSON.parse(Buffer.from(v, "base64").toString());
      // Without its identity a device could open no later key, without its signing key write nothing the others accept.
      if (!plain(j) || j.vaultId !== vaultId || !plain(j.gens) || typeof j.identity !== "string" || typeof j.sign !== "string") return null;
      if (!Object.entries(j.gens).every(([g, b]) => GEN.test(g) && b64of(b, 32))) return null;
      return { vaultId, gens: Object.fromEntries(Object.entries(j.gens).map(([g, b]) => [g, Buffer.from(b as string, "base64")])), identity: Buffer.from(j.identity, "base64"), sign: Buffer.from(j.sign, "base64"),
        recovery: parseRecovery(j.recovery), next: parseRecovery(j.next) };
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

  /** What this device shows: the header's verdict, then its own standing in the vault. */
  const statusOf = async (s: State, hold = held): Promise<SyncStatus> => {
    const h = await headerStatus(s.folder, s.vaultId);
    if (h.kind !== "on") return h;
    return s.conflict ? { kind: "error", message: CONFLICT, folder: s.folder, conflict: true } : hold ? { kind: hold, folder: s.folder } : s.waiting ? { kind: "waiting", folder: s.folder } : h;
  };
  /** Neither below minWriter, on another vault nor in conflict. A device not vouched for yet still writes: its first chunk is what its approver vouches on. */
  const live = () => status.kind === "on" || status.kind === "waiting";
  /** The saved state is loaded (or sync was turned off): an `off` status before that only means not started yet. */
  let settled = false;
  /** Take up the saved state with the key store's keyring. A keyring whose state is gone (or is another vault's) is no member any more: its pins and cursors cannot be rebuilt from a folder anyone may write to, so it pairs again. */
  const resume = async (want?: { folder: string; vaultId: string }): Promise<void> => {
    // shortcut: Keychain.read gives null both for an absent key and a locked or slow key store, so a locked one at load counts as a reset (entries dropped and re-read, and the next save writes a new seal key); tell them apart in keychain.ts if that shows up in use.
    const v = await o.seal?.read().catch(() => null);
    sealKey = b64of(v, 32) ? Buffer.from(v, "base64") : null;
    const r = await readState(stateFile, sealKey), s = r?.s;
    if (!s || (want && (s.folder !== want.folder || s.vaultId !== want.vaultId))) {
      if (want) status = { kind: "pairing-needed", folder: want.folder };
      return;
    }
    const k = await loadKey(s.vaultId);
    if (!k?.gens[s.gen]) { status = { kind: "pairing-needed", folder: s.folder }; return; }
    if (await recover(s, k)) await save(s);
    // Words that were never handed out (the app stopped before the vault had them) are not put in place later: the ones the user holds go on working.
    if (k.next && k.next.pub.toString("base64") !== s.words) delete k.next;
    state = s;
    key = k;
    reread = r!.dropped;
    held = "waiting";
    status = await statusOf(s);
  };

  const enable = (picked: string) => queued(lane, async (): Promise<SyncStatus> => {
    const folder = rootOf(picked);
    // Whatever comes out, the previous vault (or join) is no longer live.
    forget();
    try {
      let header = await readHeader(folder);
      if (!header) {
        // This call creates the vault: its first device is the one member nobody vouches for. vault.json goes last: a crash before it leaves no vault, never one whose only member lost its state.
        header = { format: 1, vaultId: randomUUID(), minWriter: MIN_WRITER };
        const id = newIdentity(), signer = newSigner(), deviceId = randomUUID(), gen = `1-${deviceId}`;
        const pin: Pin = { pub: id.pub.toString("base64"), sig: signer.pub.toString("base64") };
        // The device record is pending before anything is saved: a crash or a vault not "on" yet leaves it for the next pass to send.
        await writeAtomic(stateFile, JSON.stringify({ folder, vaultId: header.vaultId, deviceId, counter: 0, known: {}, gen, seq: 0, cursors: {}, pins: { [deviceId]: pin },
          pending: [{ kind: "device", id: deviceId, data: { name: o.device.name, platform: o.device.platform, ...pin, joined: "creator" } }] } satisfies State));
        // A refused keyring leaves no state behind: no vault was made, and a restart must find sync off.
        await o.key.write(encodeKeyring({ vaultId: header.vaultId, gens: { [gen]: newVaultKey() }, identity: id.priv, sign: signer.priv })).catch(async (e) => { await restoreState(null); throw e; });
        await writeDurable(join(vaultOf(folder), "vault.json"), JSON.stringify(header));
      }
      await resume({ folder, vaultId: header.vaultId });
      // A whole pass, never a bare send: the vault may have moved on without this device.
      await pass();
      return status;
    } catch (e) {
      return (status = { kind: "error", message: String(e) });
    }
  });

  /**
   * The newest date of a device's chunks in this generation and the one before (a device that has not moved yet is not
   * shown as never seen), or null. In this generation it starts from the chunk this device wrote or verified last (`seq`,
   * `cursors`), plus the next few in a row for another device (written, not read yet): a file planted far past it is never
   * looked at, and a new one planted right after it, however old its date, cannot hide that verified chunk's (re-dating
   * that chunk itself still can: file dates are the folder's, see sync.md's Known limits).
   */
  const lastActive = async (s: State, id: string, gens = [s.gen, ...(s.parent ? [s.parent.gen] : [])]): Promise<number | null> => {
    const times: number[] = [];
    const at = (dir: string, n: number) => stat(join(dir, chunkName(n))).then((t) => t.mtimeMs, () => null);
    for (const g of gens) {
      const dir = join(genDir(s.folder, g), "devices", id);
      if (g === s.gen) {
        const from = id === s.deviceId ? s.seq : (s.cursors[id] ?? 0);
        if (from) times.push((await at(dir, from)) ?? 0);
        if (id !== s.deviceId) for (let n = from + 1, t; n <= from + AHEAD && (t = await at(dir, n)) !== null; n++) times.push(t);
        continue;
      }
      // shortcut: the parent generation keeps no cursor, so its highest name is taken; a file planted there can only age a device that has not written in this generation yet. Upgrade: keep the parent's cursors when moving.
      let last = "";
      for (const f of await readdir(dir).catch(() => [] as string[])) if (CHUNK.test(f) && f > last) last = f;
      if (last) times.push(await stat(join(dir, last)).then((t) => t.mtimeMs, () => 0));
    }
    return times.length ? Math.max(...times) : null;
  };

  const devices = () => queued(lane, async (): Promise<SyncDevice[]> => {
    const s = state;
    if (!s) return [];
    const out: SyncDevice[] = [];
    for (const id of Object.keys(s.pins)) {
      const x = s.known[`device/${id}`];
      if (!pinOf(x)) continue;
      const d = x!.data as { name: string; platform?: unknown; joined: SyncDevice["joined"]; by?: unknown; confirmedBy?: unknown };
      out.push({
        id, name: d.name.slice(0, NAME_MAX), platform: String(d.platform ?? "").slice(0, NAME_MAX), self: id === s.deviceId, joined: d.joined,
        confirmed: d.joined !== "recovery" || !!d.confirmedBy, ...(d.joined === "pairing" && typeof d.by === "string" ? { by: d.by } : {}),
        lastActive: await lastActive(s, id),
      });
    }
    return out;
  });

  const records = (kinds: string[]) => queued(lane, async () => {
    const s = state;
    if (!s) return settled && status.kind === "off" ? null : "unready";
    if (s.readBy !== s.deviceId || (reread && kinds.some(sealedKind))) return "unready";
    const all = new Map(Object.entries(s.known).map(([k, x]) => [k, recordOf(k, x)]));
    // As flush will write it; pending holds one change per key (put merges by item), so order does not matter. A carried change (`v` set) goes as it is.
    // The version of a new change is a display guess (carried, else previous, else next counter): never use it for ordering.
    for (const ch of s.pending ?? []) {
      const key = `${ch.kind}/${ch.id}`, prev = s.known[key];
      if (ch.v) { all.set(key, recordOf(key, { ...ch, v: ch.v })); continue; }
      if (ch.ifAbsent && prev) continue;
      const data = !ch.del && plain(prev?.data) && plain(ch.data) ? { ...prev.data, ...ch.data } : ch.data;
      all.set(key, recordOf(key, { v: prev?.v ?? { c: s.counter + 1, d: s.deviceId }, ...(ch.del ? { del: true as const } : { data }) }));
    }
    return { vaultId: s.vaultId, self: s.deviceId, records: [...all.values()].filter((r) => kinds.includes(r.kind)) };
  });

  const joinStatus = (j: Joining): SyncStatus => ({ kind: "joining", folder: j.folder, code: j.code, ...(j.refused ? { refused: true as const } : {}) });

  /** Ask to join the vault in `folder`: publish this device's public key, show a code, and wait (in the poll) for an approver's wrap. A device still in the vault simply goes on; one left out or in conflict pairs again, as a new device. */
  const joinVault = (picked: string) => queued(lane, async (): Promise<SyncStatus> => {
    const folder = rootOf(picked);
    forget();
    try {
      const h = await readHeader(folder);
      if (!h) return (status = { kind: "error", message: "vault.json introuvable" });
      await resume({ folder, vaultId: h.vaultId });
      await pass();
      // Too old for this vault: a join would change nothing. Held, it pairs again like a device left out.
      if (state && (status.kind === "update-needed" || (live() && !held))) return status;
      forget();
      // Date.now() here is a UI-level clock (when to show a new code), never used for ordering.
      const j: Joining = { folder, vaultId: h.vaultId, id: randomUUID(), identity: newIdentity(), signer: newSigner(), code: newJoinCode(), made: Date.now(), salts: new Map(), puts: [] };
      // Public data only, in this device's own folder.
      const req: JoinRequest = { pub: j.identity.pub.toString("base64"), name: o.device.name, platform: o.device.platform };
      await writeDurable(join(vaultOf(folder), "devices", j.id, "join.json"), JSON.stringify(req));
      joining = j;
      return (status = joinStatus(j));
    } catch (e) {
      return (status = { kind: "error", message: String(e) });
    }
  });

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
      // Still here: the request stays listed on the other devices (REQUEST_TTL).
      const at = new Date();
      await utimes(join(vaultOf(j.folder), "devices", j.id, "join.json"), at, at).catch(() => {});
    }
    const vault = vaultOf(j.folder);
    for (const dev of await readdir(join(vault, "devices")).catch(() => [] as string[])) {
      if (!DEVICE.test(dev)) continue;
      const file = await readCapped(join(vault, "devices", dev, "keys", "pair", `${j.id}.key`), SMALL_MAX).catch(() => null);
      if (!file || file.length < 64) continue;
      // The approver is the folder the file sits in: a file moved to another folder does not open. The slow salt is computed once per folder and code.
      let salt = j.salts.get(dev);
      if (!salt) j.salts.set(dev, (salt = await pairSalt(j.code, j.vaultId, dev, j.id)));
      const info = pairInfo(j.vaultId, dev, j.id);
      const opened = unwrap(j.identity.priv, file.subarray(0, -64), info, salt);
      const got = opened && parsePair(opened);
      // The file must also be signed by the approver's key as its own table gives it.
      if (!got || !got.pins[dev] || !openSigned(file, info, [sigOf(got.pins[dev])])) { j.refused = true; continue; }
      const k: Keyring = { vaultId: j.vaultId, gens: { [got.gen]: got.key }, identity: j.identity.priv, sign: j.signer.priv, recovery: got.recovery };
      const self: Pin = { pub: j.identity.pub.toString("base64"), sig: j.signer.pub.toString("base64") };
      // Its own record goes out only now, once it has opened the key, in its first chunk: the approver vouches for it on reading that chunk, and until then this device is `waiting`. A wrong code or a swapped pub never makes a member. Pending, so this poll's scan sends it.
      // A device pairing again (left out, in conflict) keeps the changes that never went out; what it carried from older generations is another device's to say now.
      const raw = await readFile(stateFile, "utf8").catch(() => null);
      const old = (await readState(stateFile, sealKey))?.s;
      const kept = old?.folder === j.folder && old.vaultId === j.vaultId ? old.pending!.filter((c) => !c.v && c.kind !== "device") : [];
      const s: State = { folder: j.folder, vaultId: j.vaultId, deviceId: j.id, counter: 0, known: {}, gen: got.gen, seq: 0, cursors: {}, pins: { ...got.pins, [j.id]: self }, waiting: true,
        pending: [{ kind: "device", id: j.id, data: { name: o.device.name, platform: o.device.platform, ...self, joined: "pairing", by: dev, proof: vouchProof(vouchKey(salt), j.id, self.pub, self.sig).toString("base64") } }, ...kept, ...j.puts] };
      // State before keyring: a crash between them leaves a state with no key (pairing-needed, join again), never a keyring with no state.
      await save(s);
      const ring = encodeKeyring(k);
      try {
        await o.key.write(ring);
      } catch (e) {
        // Written all the same (the error came after): the join stands.
        if ((await o.key.read().catch(() => null)) === ring) throw e;
        // A refusal, not a crash: the join is undone (state as before, request taken back) so the device can join again once its keychain answers, and the members stop listing a device that will never come.
        await restoreState(raw);
        await rm(join(vault, "devices", j.id, "join.json"), { force: true }).catch(() => {});
        await rmdir(join(vault, "devices", j.id)).catch(() => {});
        forget();
        status = { kind: "error", message: (e as Error).message, folder: j.folder };
        return;
      }
      await rm(join(vault, "devices", j.id, "join.json"), { force: true });
      joining = null;
      key = k;
      status = await statusOf(s);
      return;
    }
    status = joinStatus(j);
  });

  /** Devices asking to join: a valid join.json from a device that is no member and never was. A request stays listed until its device has joined, so a wrong code can be corrected. */
  const requests = async () => {
    const s = state;
    if (!s) return [];
    const vault = vaultOf(s.folder);
    const out: { id: string; name: string; platform: string; touched: number }[] = [];
    for (const id of await readdir(join(vault, "devices")).catch(() => [] as string[])) {
      if (s.pins[id] || s.known[`device/${id}`]) continue;
      const r = await readRequest(vault, id);
      // UI-level clock: whether to still show the request and which first, never ordering of records.
      const touched = await stat(join(vault, "devices", id, "join.json")).then((st) => st.mtimeMs, () => 0);
      if (r && Date.now() - touched < REQUEST_TTL) out.push({ id, name: r.name, platform: r.platform, touched });
    }
    // The freshest first: the dialog shows the first, and the device the user is joining now is the one that just asked.
    return out.sort((a, b) => b.touched - a.touched).map(({ touched: _, ...r }) => r);
  };

  /** Hand the current generation's key to a requesting device, wrapped to its public key and salted with the code it shows: the cloud, which sees the request but not the code, can open nothing, and a swapped public key gets nothing either. It does not make the device a member. */
  const approve = async (deviceId: string, code: string): Promise<"ok" | "bad-code" | "unknown"> => {
    const n = normalizeCode(code);
    if (!n) return "bad-code";
    const s = state, k = key;
    if (!s || !k || status.kind !== "on") return "unknown";
    // Stolen words bring in no second device either: it would confirm the first.
    if (await barred(s)) return "unknown";
    const vault = vaultOf(s.folder);
    const req = await readRequest(vault, deviceId);
    // A member, or a device removed once, is never re-keyed by a join.json: one could be planted for it.
    if (!req || s.pins[deviceId] || s.known[`device/${deviceId}`]) return "unknown";
    // The generation, its key and its members: the joiner pins them before it reads any chunk.
    const payload = Buffer.from(JSON.stringify({ gen: s.gen, key: k.gens[s.gen]!.toString("base64"), pins: s.pins, ...(k.recovery ? { recovery: recoveryJson(k.recovery) } : {}) }));
    const info = pairInfo(s.vaultId, s.deviceId, deviceId);
    const salt = await pairSalt(n, s.vaultId, s.deviceId, deviceId);
    const blob = wrap(Buffer.from(req.pub, "base64"), payload, info, salt);
    // UI-level clock: when the approval expires, never ordering.
    const approval: Approval = { pub: req.pub, proof: vouchKey(salt).toString("base64"), at: Date.now() };
    // Kept in the state first, so a restart still vouches for it once its first chunk arrives. Dropped if the vault moved on meanwhile: the key in hand is no longer the current one.
    const ok = await queued(lane, async () => {
      const cur = state;
      if (!cur || cur.vaultId !== s.vaultId || cur.deviceId !== s.deviceId || cur.gen !== s.gen) return false;
      await save({ ...cur, approvals: { ...cur.approvals, [deviceId]: approval } });
      return true;
    });
    if (!ok) return "unknown";
    // Only the pair file: the joiner records itself once it has opened it. A second approve overwrites it.
    await writeDurable(join(vault, "devices", s.deviceId, "keys", "pair", `${deviceId}.key`), signFile(k.sign, info, blob));
    return "ok";
  };

  const disable = () => queued(lane, async () => {
    const j = joining;
    forget();
    status = { kind: "off" };
    settled = true;
    await rm(stateFile, { force: true });
    await o.key.remove();
    // A join given up takes its request back: the members would list it for ever.
    if (j) await rm(join(vaultOf(j.folder), "devices", j.id, "join.json"), { force: true }).catch(() => {});
  });

  /** Write the changes as one chunk of the current generation; on a failed write they stay pending. */
  const flush = async (s: State, k: Keyring, changes: Pending[]): Promise<State> => {
    let counter = s.counter;
    const seen = Object.values(s.known).reduce((m, x) => Math.max(m, x.v.c), 0);
    const known = { ...s.known };
    const records: SyncRecord[] = [];
    for (const ch of changes) {
      const key = `${ch.kind}/${ch.id}`;
      // Carried from the generation before: as it was, version included.
      if (ch.v) { records.push(recordOf(key, { ...ch, v: ch.v })); continue; }
      const prev = known[key];
      if (ch.ifAbsent && prev) continue;
      // A device leaves only through a new generation, and a removed one never comes back.
      if (ch.kind === "device" && (ch.del || prev?.del)) continue;
      // Fields this app version does not know are kept from the record it last had.
      const data = !ch.del && plain(prev?.data) && plain(ch.data) ? { ...prev.data, ...ch.data } : ch.del ? undefined : ch.data;
      if (prev && !!prev.del === !!ch.del && canon(prev.data) === canon(data)) continue;
      counter = tick(counter, seen);
      known[key] = { v: { c: counter, d: s.deviceId }, ...(ch.del ? { del: true as const } : { data }) };
      records.push(recordOf(key, known[key]));
    }
    if (!records.length) return s.pending?.length ? save({ ...s, pending: [] }) : s;
    // Chunk first, then state: a crash in between is folded back by recover() on the next start.
    try {
      await writeChunk(genOf(s, s.gen, k.gens[s.gen]!), s.deviceId, s.seq + 1, k.sign, records);
    } catch (e) {
      await save({ ...s, pending: changes });
      throw e;
    }
    return save({ ...s, seq: s.seq + 1, counter, known, pending: [] });
  };
  const send = async (s: State, k: Keyring) => { if (s.pending?.length) await flush(s, k, s.pending); };
  /** The heartbeat: one small record when this device has no chunk of the last day in the current generation (a recovered device reads only that one). Date.now() is a display-level clock here, as in `barred`, never ordering. */
  const alive = async (s: State, k: Keyring) => {
    if (((await lastActive(s, s.deviceId, [s.gen])) ?? 0) > Date.now() - ALIVE_EVERY) return;
    await flush(s, k, [...(s.pending ?? []), { kind: "alive", id: s.deviceId, data: Date.now() }]);
  };

  const put = (changes: Change[], opts?: { ifAbsent?: boolean }) => queued(lane, async () => {
    const s = state;
    // Asked while joining: kept for the state the join ends in.
    if (!s || !key) { joining?.puts.push(...changes.map((c) => (opts?.ifAbsent ? { ...c, ifAbsent: true as const } : c))); return; }
    // Merged by item, last change wins; a start-time resend never replaces a change already waiting.
    const all = new Map((s.pending ?? []).map((c) => [`${c.kind}/${c.id}`, c]));
    for (const c of changes) {
      const k = `${c.kind}/${c.id}`;
      if (opts?.ifAbsent && all.has(k)) continue;
      all.set(k, opts?.ifAbsent ? { ...c, ifAbsent: true } : c);
    }
    // In conflict or held, a write would go where a removed device may read: it waits.
    status = await statusOf(s);
    if (live() && !held) await flush(s, key, [...all.values()]);
    else if (changes.length) await save({ ...s, pending: [...all.values()] });
  });

  /** The key of generation `id` from this device's key file there: signed by the creator (`by`) for a generation that comes from `from`, and opened with the key of `from` as salt. */
  const keyFor = async (s: State, k: Keyring, id: string, from: string, by: Pin): Promise<Buffer | null> => {
    const info = keyInfo(s.vaultId, id, s.deviceId), salt = k.gens[from];
    const file = await readCapped(join(genDir(s.folder, id), "keys", `${s.deviceId}.key`), SMALL_MAX).catch(() => null);
    const blob = file && salt && openSigned(file, signedInfo(info, from), [sigOf(by)]);
    const key = blob && unwrap(k.identity, blob, info, salt);
    return key?.length === 32 ? key : null;
  };

  /** Generation `id` if this device may enter it: opened by a member in `pins`, with a key file for this device (signed by that member, salted with the key of the generation it comes `from`, so neither the cloud nor a device removed before can make one) and the creator's complete snapshot, ending in a gen record that comes from `from` and leaves every member it keeps, this device among them, with the keys it had. Null otherwise: not all there yet, or not for us. */
  // shortcut: a generation that lost to another opened beside it is read again at every pass; cache the verdict if such folders pile up before plan 3's compaction.
  const candidate = async (s: State, k: Keyring, id: string, from: string, pins: Pins): Promise<Candidate | null> => {
    const creator = creatorOf(id), by = pins[creator], genKey = by && await keyFor(s, k, id, from, by);
    if (!by || !genKey) return null;
    const records: SyncRecord[] = [];
    for (let seq = 1; ; seq++) {
      const chunk = await readChunk(genOf(s, id, genKey), creator, seq, () => [sigOf(by)]);
      if (!chunk) return null;
      records.push(...chunk.filter(valid));
      const last = chunk.at(-1);
      if (!valid(last) || last.kind !== "gen" || last.id !== id) continue;
      const members = plain(last.data) && last.data.from === from ? parsePins(last.data.members) : null;
      if (!members?.[creator] || !members[s.deviceId] || Object.entries(members).some(([m, p]) => pins[m] && !samePin(pins[m], p))) return null;
      return { id, creator, key: genKey, members, records: records.slice(0, -1), last: seq, recovery: parseRecovery((last.data as { recovery?: unknown }).recovery) };
    }
  };

  /** The generations at `level` that come from `from` and that this device may enter, the current one aside. */
  const candidates = async (s: State, k: Keyring, level: number, from: string, pins: Pins): Promise<Candidate[]> => {
    const out: Candidate[] = [];
    for (const id of await gensAt(s, level)) {
      const c = id !== s.gen ? await candidate(s, k, id, from, pins) : null;
      if (c) out.push(c);
    }
    return out;
  };

  /** True when `by` has opened generation `id` from `from`: a key file there, for any device, carries its signature. No key is needed to see it. */
  const signedBy = async (s: State, id: string, from: string, by: Pin): Promise<boolean> => {
    const dir = join(genDir(s.folder, id), "keys");
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      const file = f.endsWith(".key") ? await readCapped(join(dir, f), SMALL_MAX).catch(() => null) : null;
      if (file && openSigned(file, signedInfo(keyInfo(s.vaultId, id, f.slice(0, -4)), from), [sigOf(by)])) return true;
    }
    return false;
  };
  const gensAt = async (s: State, level: number) => (await readdir(join(vaultOf(s.folder), "gens")).catch(() => [] as string[])).filter((id) => GEN.test(id) && levelOf(id) === level);

  /** Whether a member has opened a generation from the current one, which this device could not enter: "waiting" when its key file there opens and the snapshot is still coming (none of it there, or a first chunk that key opens), "pairing-needed" otherwise: left out. */
  const opened = async (s: State, k: Keyring): Promise<typeof held> => {
    let out: typeof held = false;
    for (const id of await gensAt(s, levelOf(s.gen) + 1)) {
      const creator = creatorOf(id), by = s.pins[creator], mine = by && await keyFor(s, k, id, s.gen, by);
      const coming = mine && ((await readChunk(genOf(s, id, mine), creator, 1, () => [sigOf(by)])) || !(await readdir(join(genDir(s.folder, id), "devices", creator)).catch(() => [])).length);
      if (coming) return "waiting";
      if (by && (await signedBy(s, id, s.gen, by))) out = "pairing-needed";
    }
    return out;
  };

  /** Generations opened from one this device went through, before its parent, that it did not take and never weighed: the vault forked behind it (a removed device led it away, or it built on a generation that lost), and it holds no key to cross over. Returns "conflict", or the forks that change nothing: their creator is still a member here, would have lost on its id, and kept the creator of the generation taken (its key file there, which only the fork's creator can sign). "waiting" while that key file is not there: it may be late, or the fork left that device out. */
  const forks = async (s: State): Promise<string[] | "conflict" | "waiting"> => {
    const line = [...(s.older ?? []), ...(s.parent ? [s.parent] : []), { gen: s.gen, pins: s.pins }], harmless: string[] = [];
    const all = line.length > 2 ? await readdir(join(vaultOf(s.folder), "gens")).catch(() => [] as string[]) : [];
    let unproven = false;
    for (let i = 0; i < line.length - 2; i++) {
      const from = line[i]!, taken = line[i + 1]!.gen, winner = creatorOf(taken);
      for (const id of all) {
        const creator = creatorOf(id), by = from.pins[creator];
        if (!GEN.test(id) || levelOf(id) !== levelOf(taken) || id === taken || s.seen?.includes(id) || !by || !(await signedBy(s, id, from.gen, by))) continue;
        if (!s.pins[creator] || creator < winner) return "conflict";
        const kept = await readCapped(join(genDir(s.folder, id), "keys", `${winner}.key`), SMALL_MAX).catch(() => null);
        if (kept && openSigned(kept, signedInfo(keyInfo(s.vaultId, id, winner), from.gen), [sigOf(by)])) harmless.push(id);
        else unproven = true;
      }
    }
    return unproven ? "waiting" : harmless;
  };

  /** Write out the generation `s.creating` names: a fresh key wrapped to every member not excluded, then this device's snapshot of all it knows (the excluded devices tombstoned), ending in the gen record. This device then enters it the way every other does. Once all there it is never written again: another device may be in it, and a removal asked since takes one more generation. An attempt cut short goes on with the key in this device's own key file; unless a removal joined it since (`redraw`): its key may have reached the device now excluded, and a new one is drawn. */
  const publish = async (start: State, k: Keyring): Promise<void> => {
    let s = start;
    const { gen, redraw } = s.creating!, self = s.deviceId;
    if (await candidate(s, k, gen, s.gen, s.pins)) return;
    // A recovered device no other has confirmed (its record says so: a member with no record yet is one whose vouch has not gone out) is left out like a removed one, unless it opens the generation itself: a removed device that kept the words' secret can plant one where a late device still reads, and it must not be handed the next key. A real one recovers again.
    const exclude = [...new Set([...s.creating!.exclude, ...Object.keys(s.pins).filter((id) => id !== self && recordIn(s, id) && unconfirmedIn(s, id))])];
    const g = genOf(s, gen, (!redraw && (await keyFor(s, k, gen, s.gen, s.pins[self]!))) || newVaultKey());
    // This device's key file first: it is what a later attempt takes the key from.
    const members = Object.entries(s.pins).filter(([id]) => !exclude.includes(id)).sort(([a], [b]) => Number(b === self) - Number(a === self));
    for (const id of exclude) await rm(join(g.dir, "keys", `${id}.key`), { force: true });
    // The recovery member comes along, or is replaced: a key file an attempt cut short wrote for another one goes (`redraw` then draws a new key).
    const rec = k.next ?? k.recovery, rid = rec && recoveryId(rec.pub);
    for (const f of await readdir(join(g.dir, "keys")).catch(() => [] as string[])) if (f.startsWith("recovery-") && f !== `${rid}.key`) await rm(join(g.dir, "keys", f), { force: true });
    for (const [id, p] of members) {
      const info = keyInfo(s.vaultId, gen, id);
      await writeDurable(join(g.dir, "keys", `${id}.key`), signFile(k.sign, signedInfo(info, s.gen), wrap(Buffer.from(p.pub, "base64"), g.key, info, k.gens[s.gen])));
    }
    if (rec) {
      // Salted with the words' secret, not the key of the generation before: a recovering device holds nothing else.
      const info = keyInfo(s.vaultId, gen, rid!);
      await writeDurable(join(g.dir, "keys", `${rid}.key`), signFile(k.sign, signedInfo(info, s.gen), wrap(rec.pub, g.key, info, rec.salt)));
    }
    if (redraw) s = await save({ ...s, creating: { gen, exclude: s.creating!.exclude } });
    const v: Version = { c: Object.values(s.known).reduce((m, x) => Math.max(m, x.v.c), s.counter) + 1, d: self };
    const known: Record<string, Known> = { ...s.known, ...Object.fromEntries(exclude.map((id) => [`device/${id}`, { v, del: true as const }])) };
    const table = Object.fromEntries(members.map(([id, p]) => {
      const d = known[`device/${id}`]?.data;
      return [id, { ...(plain(d) ? { name: d.name, platform: d.platform, joined: d.joined, by: d.by } : {}), ...p }];
    }));
    const records = [...Object.entries(known).map(([key, x]) => recordOf(key, x)), { kind: "gen", id: gen, v, data: { from: s.gen, members: table, ...(rec ? { recovery: recoveryJson(rec) } : {}) } }];
    for (let i = 0; i < records.length; i += SNAPSHOT_CHUNK) await writeChunk(g, self, i / SNAPSHOT_CHUNK + 1, k.sign, records.slice(i, i + SNAPSHOT_CHUNK));
  };

  /** Enter a generation: adopt its key and its members, take its snapshot by version (nothing local is lost), and queue what this device holds that the snapshot lacks, so it goes out again there. */
  const enter = async (s: State, k: Keyring, c: Candidate, parent: NonNullable<State["parent"]>): Promise<void> => {
    const self = s.deviceId;
    // Keyring first: a crash before the state is saved finds the same generation again. The key of a generation left for one beside it stays until the next move.
    // The recovery member is the generation's to say, like its members. One this device is putting in place stays to be until a generation has it; so do words it handed out, when the generation that carried them is left for one beside it.
    const mine = parent.gen !== s.gen && k.recovery?.pub.toString("base64") === s.words ? k.recovery : undefined;
    const next = [k.next, mine].find((r) => r && !sameRecovery(r, c.recovery));
    const ring: Keyring = { ...k, gens: { [parent.gen]: k.gens[parent.gen]!, [s.gen]: k.gens[s.gen]!, [c.id]: c.key }, recovery: c.recovery, next };
    await o.key.write(encodeKeyring(ring));
    key = ring;
    const known = { ...s.known }, theirs = new Map<string, Version>(), fresh: SyncRecord[] = [];
    for (const r of c.records) {
      const item = `${r.kind}/${r.id}`, old = known[item];
      if (r.kind === "gen") continue;
      theirs.set(item, r.v);
      // Who is a member is the generation's to say: the other devices' records are taken as the snapshot has them, live or removed.
      const membership = r.kind === "device" && r.id !== self && !!old?.del !== !!r.del;
      if (old && !membership && !newer(r.v, old.v)) continue;
      known[item] = knownOf(r);
      fresh.push(r);
    }
    // Device records stay behind, this device's own aside: carried, they would vouch again for devices this generation left out.
    const carried = Object.entries(s.known)
      .filter(([item, x]) => (!item.startsWith("device/") || item === `device/${self}`) && (!theirs.has(item) || newer(x.v, theirs.get(item)!)))
      .map(([item, x]): Pending => recordOf(item, x));
    // No removal is lost: what this device was excluding, and what the generation it leaves for one beside it had excluded, is excluded again from here. Every device that leaves it does so, before it writes: its creator may be away. (Not when that creator is left out here: its removals are not taken up.)
    const lost = parent.gen !== s.gen && c.members[creatorOf(s.gen)] ? Object.keys(c.members).filter((id) => s.known[`device/${id}`]?.del) : [];
    const out = new Set([...(s.creating?.exclude ?? []), ...lost]);
    // With them go the devices they brought in where this device no longer read: a member here that the generation left never had, vouched for (or, for a recovered one, confirmed) by a device excluded. A removed device, still trusted by a late one, makes such puppets.
    if (parent.gen !== s.gen && c.members[creatorOf(s.gen)]) {
      const voucher = new Map(c.records.filter((r) => r.kind === "device" && plain(r.data)).map((r) => { const d = r.data as { joined?: unknown; by?: unknown; confirmedBy?: unknown }; return [r.id, d.joined === "recovery" ? d.confirmedBy : d.by]; }));
      for (let n = -1; n !== out.size;) {
        n = out.size;
        for (const id of Object.keys(c.members)) if (!s.pins[id] && out.has(voucher.get(id) as string)) out.add(id);
      }
    }
    const exclude = [...out].filter((id) => c.members[id] && id !== self);
    // Applied before the state is saved: a failure re-applies next pass rather than losing records.
    if (fresh.length) o.apply(fresh);
    // A vouch not sent yet stays behind too: its device holds no key for this generation.
    await save({ ...s, gen: c.id, parent, older: parent === s.parent ? s.older : [...(s.older ?? []), ...(s.parent ? [s.parent] : [])], known, pins: c.members, seq: c.creator === self ? c.last : 0, cursors: c.creator === self ? {} : { [c.creator]: c.last },
      // (In a generation this device opened itself they are members: their vouch still goes out.)
      pending: [...carried, ...(s.pending ?? []).filter((p) => p.kind !== "device" || p.id === self || c.creator === self)], approvals: {}, waiting: undefined,
      creating: exclude.length || next ? { gen: `${levelOf(c.id) + 1}-${self}`, exclude, ...(!s.creating || s.creating.auto ? { auto: true as const } : {}) } : undefined });
  };

  /** Move with the vault, one generation at a time: finish the one this device is opening, then go where every device goes, first among the generations opened beside the current one (same parent), then among those opened from it. */
  const follow = async (): Promise<void> => {
    // Bounded: a longer chain goes on at the next pass.
    for (let hops = 0; hops < 64; hops++) {
      let s = state!;
      const k = key!;
      // A removal redone on leaving a generation that lost waits when another member's next generation is there to enter: opened beside it, it would fork the line. It is weighed again from that one. Never for a generation of a device it excludes: that device would put its own removal off for ever.
      const wait = s.creating?.auto && (await candidates(s, k, levelOf(s.gen) + 1, s.gen, s.pins)).some((c) => c.creator !== s.deviceId && !s.creating!.exclude.includes(c.creator));
      if (s.creating && !wait) { await publish(s, k); s = state!; }
      const behind = await forks(s);
      if (behind === "conflict") { await save({ ...s, conflict: true }); return; }
      if (behind === "waiting") { held = behind; return; }
      const here = { creator: creatorOf(s.gen), members: s.pins };
      const beside = s.parent ? await candidates(s, k, levelOf(s.gen), s.parent.gen, s.parent.pins) : [];
      let to: typeof here | Candidate | "conflict" = pick([here, ...beside]);
      let next: Candidate[] = [];
      if (to === here) {
        next = await candidates(s, k, levelOf(s.gen) + 1, s.gen, s.pins);
        if (next.length) to = pick(next);
      }
      if (to === "conflict") { await save({ ...s, conflict: true }); return; }
      // What was weighed here and not taken (the current generation too, when it is left for one beside it) is no surprise later.
      const weighed = [...behind, ...(beside.includes(to as Candidate) ? [s.gen] : []), ...[...beside, ...next].filter((c) => c !== to).map((c) => c.id)].filter((id) => !s.seen?.includes(id));
      if (weighed.length) s = await save({ ...s, seen: [...(s.seen ?? []), ...weighed] });
      if (to === here) { held = await opened(s, k); return; }
      await enter(s, k, to as Candidate, beside.includes(to as Candidate) ? s.parent! : { gen: s.gen, pins: s.pins });
    }
  };

  /** Chunks the read below refused, skipped until their file or what decides their signer changes (log.ts, Refused). */
  const refused = new Map<string, string>();
  let refusedGen = "";
  /** Read the others' new chunks in the current generation. A folder is read only when its signer is pinned: a member of the generation, or a device one of them vouched for in it. Nothing read here removes a member or changes its keys: that takes a new generation. */
  const read = async (): Promise<void> => {
    const st = state!, g = genOf(st, st.gen, key!.gens[st.gen]!);
    const known = { ...st.known }, pins = { ...st.pins };
    // UI-level clock: an approval older than an hour is dropped, never used for ordering.
    const approvals = Object.fromEntries(Object.entries(st.approvals ?? {}).filter(([, a]) => Date.now() - a.at < APPROVAL_TTL));
    const fresh: SyncRecord[] = [], vouches: Pending[] = [];
    let waiting = st.waiting;
    const parked: Record<string, SyncRecord[]> = st.parked?.gen === st.gen ? { ...st.parked.by } : {};
    /** A device this one approved, by its first chunk: its own record has the public key it asked with, names this device, and proves it holds the code. */
    const approved = (dev: string, records: SyncRecord[]): { pin: Pin; data: Record<string, unknown> } | null => {
      const a = approvals[dev], data = records.find((r) => valid(r) && r.kind === "device" && r.id === dev && r.v.d === dev)?.data, pin = pinOf({ data });
      return a && pin && plain(data) && pin.pub === a.pub && data.by === st.deviceId && vouchOk(Buffer.from(a.proof, "base64"), dev, pin.pub, pin.sig, data.proof) ? { pin, data } : null;
    };
    const proofKey = key!.recovery && recoveryProofKey(key!.recovery.salt);
    /** A device that came in with the recovery words, by its first chunk: its own record says so and proves it holds the words' secret, which stands for an approver's vouch. Never one removed before. */
    const recovered = (dev: string, records: SyncRecord[]): { pin: Pin; r: SyncRecord } | null => {
      const r = records.find((r) => valid(r) && r.kind === "device" && r.id === dev && r.v.d === dev), data = r?.data, pin = pinOf({ data });
      // Never one that says it is confirmed already: that is another device's to say, later.
      return proofKey && memberId(dev) && r && pin && plain(data) && data.joined === "recovery" && data.confirmedBy === undefined && !known[`device/${dev}`]?.del && vouchOk(proofKey, dev, pin.pub, pin.sig, data.proof) ? { pin, r } : null;
    };
    /** Who may have signed a chunk of `dev`: its pin, checked before opening; for a device this one approved or one that proves the recovery words, the key its first chunk carries; nobody else. */
    const signers = (dev: string, records?: SyncRecord[]): Buffer[] | null => {
      if (pins[dev]) return [sigOf(pins[dev])];
      if (!approvals[dev] && !proofKey) return [];
      if (!records) return null;
      const pin = approved(dev, records)?.pin ?? recovered(dev, records)?.pin;
      return pin ? [sigOf(pin)] : [];
    };
    const take = (dev: string, records: SyncRecord[]) => {
      const joiner = pins[dev] ? null : approved(dev, records);
      // Every member checks the proof for itself.
      const back = pins[dev] || joiner ? null : recovered(dev, records);
      if (back) {
        pins[dev] = back.pin;
        // What the list keeps is the record that carried the proof, whatever else was said of this id before or in this chunk; unless a member's record of this very recovered device (a confirmation read first) is already there.
        const was = known[`device/${dev}`], p = pinOf(was);
        if (!(p && samePin(p, back.pin) && (was!.data as { joined?: unknown }).joined === "recovery")) { known[`device/${dev}`] = knownOf(back.r); fresh.push(back.r); }
      }
      if (joiner) {
        // Its first chunk opened with its own key and proved the code: vouch for it, so the others read it too. Its own record is left out: the vouch stands for it.
        pins[dev] = joiner.pin;
        const { proof: _, ...data } = joiner.data;
        vouches.push({ kind: "device", id: dev, data: { ...data, by: st.deviceId, joined: "pairing" } });
        delete approvals[dev];
      }
      for (const r of records) {
        if (!valid(r) || r.kind === "gen" || ((joiner || back) && r.kind === "device" && r.id === dev)) continue;
        const key = `${r.kind}/${r.id}`, old = known[key];
        if (r.kind === "device") {
          const pin = pinOf(r), has = pins[r.id];
          // A member is never removed or given other keys here, and a removed device never comes back.
          if (has ? !pin || !samePin(pin, has) : old?.del) continue;
          // What the list shows about a recovered device is not its own to say: how a member came in never changes, and only another member, not itself an unconfirmed recovery, confirms it.
          const d = r.data as { joined?: unknown; confirmedBy?: unknown } | undefined, was = plain(old?.data) ? old.data : undefined;
          if (d && was && d.joined !== was.joined) continue;
          if (d?.joined === "recovery" && d.confirmedBy !== was?.confirmedBy && !(d.confirmedBy === dev && dev !== r.id && pins[dev] && !unconfirmed(known[`device/${dev}`]))) continue;
          // A vouch: a member's record of a device it approved.
          const vouch = pin && r.id !== dev && (r.data as { by?: unknown }).by === dev;
          // A recovered device nobody confirmed vouches for nobody (a patched one approves at any time): the device it brought in pairs again once it is confirmed. That device itself aside: its user typed the code there.
          const by = known[`device/${dev}`]?.data;
          // Kept, not dropped: its confirmation may simply be read later than the vouch (another folder, cloud lag).
          if (vouch && !has && r.id !== st.deviceId && plain(by) && by.joined === "recovery" && !by.confirmedBy) {
            // shortcut: the newest 64 per voucher, an honest one approves one or two devices before it is confirmed; a words-holder writing thousands would otherwise slow every scan.
            parked[dev] = [...(parked[dev] ?? []).filter((x) => x.id !== r.id), r].slice(-64);
            continue;
          }
          if (vouch && !has) pins[r.id] = pin;
          if (vouch && r.id === st.deviceId) waiting = undefined;
        }
        // The tombstone of a device removed in an earlier generation (a snapshot's) counts whatever its version.
        if (old && !newer(r.v, old.v) && !(r.kind === "device" && r.del)) continue;
        known[key] = knownOf(r);
        fresh.push(r);
      }
    };
    // Again while a vouch pinned a device: its folder may come before its voucher's.
    /** Parked vouches whose voucher a member has confirmed since are taken now. A removed voucher's never are: removal opens a new generation, and parked belongs to one. */
    const release = () => {
      for (const [v, rs] of Object.entries(parked)) if (pins[v] && !unconfirmed(known[`device/${v}`])) { delete parked[v]; take(v, rs); }
    };
    let cursors = st.cursors;
    // The recovery member's public half stands for the proof key in the refused memo: it changes with the words, and is no secret.
    const recoveryPub = key!.recovery?.pub.toString("base64") ?? "";
    // Another generation's paths never come back: its refusals go.
    if (refusedGen !== st.gen) { refused.clear(); refusedGen = st.gen; }
    for (let n = -1; n !== Object.keys(pins).length;) {
      n = Object.keys(pins).length;
      const got = await readNewChunks(g, cursors, st.deviceId, signers, { refused, context: (dev) => [pins[dev]?.sig, approvals[dev]?.pub, approvals[dev]?.proof, recoveryPub].join("|") });
      for (const c of got.chunks) take(c.dev, c.records);
      cursors = got.cursors;
      release();
    }
    const park = Object.keys(parked).length ? { gen: st.gen, by: parked } : undefined;
    if (canon([cursors, pins, approvals, !!waiting, park ?? null]) !== canon([st.cursors, st.pins, st.approvals ?? {}, !!st.waiting, st.parked?.gen === st.gen ? st.parked : null])) {
      // Applied before the state is saved: a failure re-applies next pass rather than losing records.
      if (fresh.length) o.apply(fresh);
      // Vouches go pending in the same save, so a crash or a failed write still sends them later.
      await save({ ...st, cursors, known, pins, approvals, waiting, parked: park, pending: [...(st.pending ?? []), ...vouches] });
    }
    // A pair file is dropped once its device has written a chunk we read: it has joined.
    const pairDir = join(vaultOf(st.folder), "devices", st.deviceId, "keys", "pair");
    for (const f of await readdir(pairDir).catch(() => [] as string[])) {
      if (f.endsWith(".key") && (cursors[f.slice(0, -4)] ?? 0) > 0) await rm(join(pairDir, f), { force: true }).catch(() => {});
    }
  };

  /** After a lost seal key: the sealed kinds' records again from the chunks this device has already read in the current generation (its creator's snapshot holds what came before), newest version kept. Not applied again: the stores had them. A chunk that does not read leaves `reread` set for the next pass. */
  const rereadSealed = async (): Promise<void> => {
    const s = state!, g = genOf(s, s.gen, key!.gens[s.gen]!), known = { ...s.known };
    // Up to the cursors only: what lies beyond is read()'s to take and apply.
    for (const [dev, n] of Object.entries({ ...s.cursors, [s.deviceId]: s.seq })) {
      const pin = s.pins[dev];
      for (let seq = 1; seq <= n; seq++) {
        const records = await readChunk(g, dev, seq, () => (pin ? [sigOf(pin)] : []));
        // A chunk gone for good (outside damage to the vault) keeps the sealed kinds "unready" until the device pairs again.
        if (!records) throw new Error("Coffre incomplet : relecture reportée");
        for (const r of records) {
          const item = valid(r) && sealedKind(r.kind) ? `${r.kind}/${r.id}` : null;
          if (item && (!known[item] || newer(r.v, known[item].v))) known[item] = knownOf(r);
        }
      }
    }
    await save({ ...s, known });
    reread = false;
  };

  /** One pass: move with the vault, read the others, send what waits (changes, carried records, vouches). A step that fails does not stop the next ones: the first error is raised at the end. `held` is `follow`'s to say: when it fails, the last verdict stands. */
  const pass = async (): Promise<void> => {
    if (!state || !key) return;
    // Below minWriter, on another vault or in conflict, nothing is read or written; this also clears the error a failed poll left.
    status = await statusOf(state, false);
    if (!live()) return;
    let failed: unknown = null;
    const step = (f: () => Promise<void>) => f().catch((e) => { failed ??= e; });
    // Before follow: a generation entered carries what `known` holds.
    if (reread) await step(rereadSealed);
    await step(follow);
    if (!state.conflict) {
      await step(async () => {
        await read();
        if (state!.readBy !== state!.deviceId) await save({ ...state!, readBy: state!.deviceId });
      });
      if (!held) await step(() => send(state!, key!));
    }
    status = await statusOf(state);
    // Only a full member says it is alive: not one waiting, held or below minWriter.
    if (status.kind === "on") await step(() => alive(state!, key!));
    if (failed) throw failed;
  };
  const scan = () => queued(lane, pass);

  /** Drop a device: open a new generation without it, so it reads nothing written from now on. Saved before anything is written, so a failure (shown as the status, then thrown) is finished by the next pass; a removal asked while one is being opened joins it. */
  const remove = (deviceId: string) => queued(lane, async (): Promise<"ok" | "refused"> => {
    const s = state;
    if (!s || !key) return "refused";
    status = await statusOf(s);
    if (status.kind !== "on" || deviceId === s.deviceId || !s.pins[deviceId]) return "refused";
    if (await barred(s)) return "refused";
    const c = s.creating, joins = !!c && !c.exclude.includes(deviceId);
    await save({ ...s, creating: { ...c, auto: undefined, gen: `${levelOf(s.gen) + 1}-${s.deviceId}`, exclude: [...new Set([...(c?.exclude ?? []), deviceId])], ...(joins ? { redraw: true as const } : {}) } });
    try {
      await pass();
    } catch (e) {
      status = { kind: "error", message: String(e) };
      throw e;
    }
    return "ok";
  });

  /** Stolen words must not push the real devices out, nor replace the words: a recovered device no other has confirmed removes nobody and makes no new words while another still writes. Date.now() is a display-level clock here (how long the others have been silent, by their files' dates), never ordering. */
  const barred = async (s: State): Promise<boolean> => {
    if (!unconfirmedIn(s, s.deviceId)) return false;
    for (const id of Object.keys(s.pins)) if (id !== s.deviceId && ((await lastActive(s, id)) ?? 0) > Date.now() - RECOVERY_WAIT) return true;
    return false;
  };

  /** Mark a recovered device as known to the user. Not by a recovered device nobody confirmed. */
  const confirm = (deviceId: string) => queued(lane, async (): Promise<"ok" | "refused"> => {
    const s = state, k = key;
    if (!s || !k) return "refused";
    status = await statusOf(s);
    const d = s.known[`device/${deviceId}`];
    if (status.kind !== "on" || held || deviceId === s.deviceId || !s.pins[deviceId] || !pinOf(d) || (d!.data as { joined: string }).joined !== "recovery" || unconfirmedIn(s, s.deviceId)) return "refused";
    await flush(s, k, [...(s.pending ?? []), { kind: "device", id: deviceId, data: { confirmedBy: s.deviceId } }]);
    return "ok";
  });

  /** New recovery words: open a generation whose key is also wrapped to the member the words stand for, in place of the one before if any (its words then open nothing written from now on). The words are returned only once this device is on a generation they open, and are stored nowhere. */
  const newRecovery = () => queued(lane, async (): Promise<string[]> => {
    const s = state, k = key;
    if (s && k) status = await statusOf(s);
    if (!s || !k || status.kind !== "on" || held) throw new Error("Synchronisation indisponible");
    if (await barred(s)) throw new Error("Appareil non confirmé : confirmez-le depuis un autre appareil");
    const entropy = randomBytes(32), { pub, salt } = recoveryOf(entropy), c = s.creating;
    const drop = async () => { if (key?.next) await o.key.write(encodeKeyring((key = { ...key, next: undefined }))).catch(() => {}); };
    let failed: unknown = null;
    try {
      await o.key.write(encodeKeyring((key = { ...k, next: { pub, salt } })));
      // A generation being opened takes the new member; its key may have reached the old one: redrawn.
      await save({ ...s, creating: { ...c, auto: undefined, gen: `${levelOf(s.gen) + 1}-${s.deviceId}`, exclude: c?.exclude ?? [], ...(c ? { redraw: true as const } : {}) } });
      await pass();
    } catch (e) {
      failed = e;
      status = { kind: "error", message: String(e) };
    }
    if (!key?.recovery?.pub.equals(pub)) {
      // Not entered. A generation with the new member all written is entered by the next pass whatever happens: its words are good. Otherwise nothing is put in place later, behind the user's back: the words there were go on working.
      const st = state!, written = (await candidates(st, key!, levelOf(st.gen) + 1, st.gen, st.pins).catch(() => [])).some((x) => x.recovery?.pub.equals(pub));
      if (!written) {
        await drop();
        throw failed ?? new Error("Clé de secours non créée : réessayez");
      }
    }
    await save({ ...state!, words: pub.toString("base64") });
    return toWords(entropy);
  });

  /** Generation `id` as the recovery words open it: its key from the recovery member's key file (only the words' secret salts a wrap that opens), then its creator's complete snapshot. The creator's signing key is in the gen record that ends the snapshot: that chunk is found first, then the key file and every chunk before it are checked against it. */
  const recoverable = async (v: { folder: string; vaultId: string }, id: string, r: ReturnType<typeof recoveryOf>): Promise<Candidate | null> => {
    const creator = creatorOf(id), info = keyInfo(v.vaultId, id, recoveryId(r.pub));
    const file = await readCapped(join(genDir(v.folder, id), "keys", `${recoveryId(r.pub)}.key`), SMALL_MAX).catch(() => null);
    const genKey = file && file.length > 64 ? unwrap(r.identity.priv, file.subarray(0, -64), info, r.salt) : null;
    if (genKey?.length !== 32) return null;
    const g = genOf(v, id, genKey);
    const ending = (records: SyncRecord[]) => {
      const last = records.at(-1), data = valid(last) && last.kind === "gen" && last.id === id && plain(last.data) ? last.data : null;
      const members = data && typeof data.from === "string" ? parsePins(data.members) : null;
      return members?.[creator] ? { from: data!.from as string, members, sig: sigOf(members[creator]) } : null;
    };
    const count = (await readdir(join(g.dir, "devices", creator)).catch(() => [] as string[])).filter((f) => CHUNK.test(f)).length;
    for (let seq = 1; seq <= count; seq++) {
      const tail = await readChunk(g, creator, seq, (x) => (x ? [ending(x)?.sig ?? Buffer.alloc(0)] : null));
      const end = tail && ending(tail);
      if (!end) continue;
      if (!openSigned(file!, signedInfo(info, end.from), [end.sig])) return null;
      const records: SyncRecord[] = [];
      for (let i = 1; i <= seq; i++) {
        const chunk = await readChunk(g, creator, i, () => [end.sig]);
        if (!chunk) return null;
        records.push(...chunk.filter((x) => valid(x) && x.kind !== "gen"));
      }
      return { id, creator, key: genKey, members: end.members, records, last: seq };
    }
    return null;
  };

  /** Open the vault with the recovery words alone, as a new device: take the newest generation the words open, pin its members, and introduce this device with a proof of the words in place of an approver's vouch. Wrong words, or words that open nothing here, write nothing. */
  // shortcut: among generations of one level it takes the one every device takes, but one still syncing then is not seen later (a recovered device has no key of the generation before); recover again if the vault was being changed by other devices at that very time.
  const recoverVault = (picked: string, words: string[]) => queued(lane, async (): Promise<SyncStatus | "bad-words"> => {
    const folder = rootOf(picked);
    const entropy = fromWords(words);
    if (!entropy) return "bad-words";
    try {
      const h = await readHeader(folder);
      if (!h) return (status = { kind: "error", message: "vault.json introuvable" });
      const r = recoveryOf(entropy), found: Candidate[] = [];
      const gens = (await readdir(join(vaultOf(folder), "gens")).catch(() => [] as string[])).filter((id) => GEN.test(id)).sort((a, b) => levelOf(b) - levelOf(a));
      for (const id of gens) {
        if (found.length && levelOf(id) < levelOf(found[0]!.id)) break;
        const c = await recoverable({ folder, vaultId: h.vaultId }, id, r);
        if (c) found.push(c);
      }
      if (!found.length) return "bad-words";
      const c = pick(found);
      if (c === "conflict") return (status = { kind: "error", message: CONFLICT, folder, conflict: true });
      forget();
      const identity = newIdentity(), signer = newSigner(), deviceId = randomUUID();
      const self: Pin = { pub: identity.pub.toString("base64"), sig: signer.pub.toString("base64") };
      const s: State = { folder, vaultId: h.vaultId, deviceId, counter: 0, known: Object.fromEntries(c.records.map((x) => [`${x.kind}/${x.id}`, knownOf(x)])), gen: c.id, seq: 0, cursors: { [c.creator]: c.last }, pins: { ...c.members, [deviceId]: self },
        pending: [{ kind: "device", id: deviceId, data: { name: o.device.name, platform: o.device.platform, ...self, joined: "recovery", proof: vouchProof(recoveryProofKey(r.salt), deviceId, self.pub, self.sig).toString("base64") } }] };
      // Applied before the state is saved, and state before keyring, as for a join.
      if (c.records.length) o.apply(c.records);
      const raw = await readFile(stateFile, "utf8").catch(() => null);
      await save(s);
      const k: Keyring = { vaultId: h.vaultId, gens: { [c.id]: c.key }, identity: identity.priv, sign: signer.priv, recovery: { pub: r.pub, salt: r.salt } };
      try {
        await o.key.write(encodeKeyring(k));
      } catch (e) {
        // As a refused join: the state as before, nothing held in memory, so no poll writes with a key that was never kept.
        await restoreState(raw);
        forget();
        throw e;
      }
      key = k;
      status = await statusOf(s);
      await pass();
      return status;
    } catch (e) {
      return (status = { kind: "error", message: String(e) });
    }
  });

  // Set when loading the saved state threw (a keyring still locked at login): the poll tries again.
  let loadFailed = false;
  const load = () => queued(lane, async () => {
    loadFailed = false;
    await resume();
    settled = true;
  }).catch((e) => { loadFailed = true; status = { kind: "error", message: String(e) }; });

  /** A poll slower than the interval (a slow cloud folder, a join's scrypt) is not stacked behind by the next ticks. */
  let polling: Promise<void> | null = null;
  const poll = () => (polling ??= pollOnce().finally(() => { polling = null; }));
  const pollOnce = async () => {
    if (joining) await joinCheck().catch((e) => { status = { kind: "error", message: String(e) }; });
    if (loadFailed && !state) await load();
    await scan().catch((e) => { status = { kind: "error", message: String(e) }; });
    await changed().catch(() => {});
  };

  // What onChange compares: lastActive left out, it moves with every chunk. Holds the pairing code: never logged.
  let seen = "";
  let stopped = false;
  const changed = async () => {
    if (!o.onChange || stopped) return;
    const now = JSON.stringify([status, (await devices()).map(({ lastActive: _, ...d }) => d), await requests()]);
    if (now !== seen && !stopped) { seen = now; o.onChange(); }
  };
  /** A public call, then onChange if it changed what the chrome shows. */
  const watched = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    try { return await f(...a); } finally { await changed().catch(() => {}); }
  };

  const start = async () => {
    await load();
    // Armed even when the load failed: the folder or the key may come back.
    stop();
    stopped = false;
    timer = setInterval(() => void poll(), o.pollMs ?? 5000);
    await poll();
  };

  const stop = () => {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
  };

  return {
    // Read at each call: the keyring gains or keeps the recovery member as generations are entered.
    status: (): SyncStatus => (status.kind === "on" && key?.recovery ? { ...status, recovery: true } : status), enable: watched(enable), disable: watched(disable), put, scan: watched(scan), records, devices, join: watched(joinVault), requests, approve: watched(approve), remove: watched(remove),
    createRecovery: watched(newRecovery), regenerateRecovery: watched(newRecovery), recover: watched(recoverVault), confirm: watched(confirm), start, stop,
  };
}
