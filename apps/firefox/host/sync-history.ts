// Browsing visits through the sync vault: this device's visits go out in batches, the other devices' come in, and a
// history clear made on one device erases the same period everywhere. Only public spaces, nothing before the gate opens.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RETENTION_DAYS, type History } from "../core/history.ts";
import { HISTORY_KINDS, sameVisit, validClear, validVisit, visitData, visitRecordId, type ClearData, type VisitData } from "../core/sync/history.ts";
import type { Change } from "../core/sync/spaces.ts";
import type { SyncRecord } from "../shared/sync.ts";
import type { Sync } from "./sync/engine.ts";

/** Every put is a chunk in the vault: visits go at most once per window; a clear goes at once. */
export const VISITS_EVERY_MS = 60_000;
/** While the engine's state loads, a clear's vault is asked again this often. */
const RETRY_MS = 1_000;
/** Then the clear stays local: a state that long unready is not a load (a device to pair again, an error). */
const RETRIES = 120;
const DAY_MS = 86_400_000;

type Clear = ClearData & { id: string };
/** A clear made here, with the vault this device was linked to then (null: none; undefined: not known yet): it only ever goes to that vault. */
type OwnClear = Clear & { vaultId?: string | null };

export function createHistorySync(o: {
  sync: Pick<Sync, "records" | "put">;
  history: () => History | null;
  /** Where the clears not put yet and the last linked vault's id are kept across restarts. */
  dir: string;
  everyMs?: number;
  now?: () => number;
  setTimer?: typeof setTimeout;
}) {
  const now = o.now ?? Date.now;
  const setTimer = o.setTimer ?? setTimeout;
  let gate: { vaultId: string | null; spaces: Set<string> } = { vaultId: null, spaces: new Set() };
  /** Rows visited or retitled here since the last put, as `spaceId\nurl`. */
  const marks = new Set<string>();
  /** Clears made here, not put yet. */
  let pendingClears: OwnClear[] = [];
  /** The vault of the last refresh: a different one is a first link, whose clears already there are not applied. */
  let lastVault: string | null = null;
  let timer = false;
  const clearsFile = join(o.dir, "clears.json");
  const vaultFile = join(o.dir, "vault.id");
  const save = (file: string, text: () => string) =>
    (saving = saving.then(() =>
      mkdir(o.dir, { recursive: true })
        .then(() => writeFile(file, text()))
        .catch((e) => console.error(`[sync] ${file} not saved:`, e)),
    ));
  // Writes one after the other: a clear saved at once and a step's save never cross.
  let saving: Promise<void> = Promise.resolve();
  const saveClears = () => save(clearsFile, () => JSON.stringify(pendingClears));
  // Read at once (two small files): a clear made right after never writes the file before its older clears are held.
  const readText = (file: string) => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return null; // none yet
    }
  };
  lastVault = readText(vaultFile) || null;
  try {
    const list: unknown = JSON.parse(readText(clearsFile) ?? "[]");
    for (const x of Array.isArray(list) ? list : []) {
      const c = validClear(x);
      // No vault id: made just before a quit, resolved by the first step.
      if (c && typeof x.id === "string") pendingClears.push({ id: x.id, ...c, ...(typeof x.vaultId === "string" ? { vaultId: x.vaultId } : {}) });
    }
  } catch (e) {
    console.error("[sync] history clears not read:", e);
  }
  // One step at a time: a refresh, a flush and an arrival never interleave their reads and writes.
  let chain: Promise<void> = Promise.resolve();
  const run = (f: () => Promise<void>): Promise<void> => (chain = chain.then(f).catch((e) => console.error("[sync] history:", e)));
  if (pendingClears.some((c) => c.vaultId === undefined)) void run(async () => void (await linked()));

  let retrying = false;
  let retries = 0;
  /**
   * Gives the clears made here their vault: the one this device was already linked to, once the engine's state is known.
   * Any other (none, or a vault first joined after the clear) keeps them local, as a first link does the vault's own clears.
   */
  const resolveClears = async (r: Awaited<ReturnType<Sync["records"]>>) => {
    if (!pendingClears.some((c) => c.vaultId === undefined)) return;
    // Unready with a known vault: the state is loading, asked again. With none, the clear can only stay local.
    if (r === "unready" && lastVault && retries < RETRIES) {
      if (retrying) return;
      retrying = true;
      retries++;
      setTimer(() => {
        retrying = false;
        void run(async () => void (await linked()));
      }, RETRY_MS);
      return;
    }
    retries = 0;
    const v = r && r !== "unready" && r.vaultId === lastVault ? r.vaultId : null;
    for (const c of pendingClears) if (c.vaultId === undefined) c.vaultId = v;
    pendingClears = pendingClears.filter((c) => c.vaultId !== null);
    await saveClears();
  };
  /** A date from another device's clock more than a day ahead: ignored, or it would hide visits until then. */
  const ahead = (d: string) => Date.parse(d) > now() + DAY_MS;

  /** The vault when this device is linked to it, else null. */
  const linked = async () => {
    const r = await o.sync.records([...HISTORY_KINDS]);
    await resolveClears(r);
    const h = o.history();
    // Closed at quit, ownRows() is empty: a refresh then would tombstone every visit of this device.
    if (!h || h.closed || !r || r === "unready" || !gate.vaultId || r.vaultId !== gate.vaultId) return null;
    const visits = new Map<string, SyncRecord>();
    const clears: Clear[] = [...pendingClears];
    for (const x of r.records) {
      if (x.kind === "visit") visits.set(x.id, x);
      else if (x.kind === "history-clear" && !x.del) {
        const c = validClear(x.data);
        if (c && !ahead(c.at)) clears.push({ id: x.id, ...c });
      }
    }
    return { h, vaultId: r.vaultId, self: r.self, records: r.records, visits, clears };
  };
  type Linked = NonNullable<Awaited<ReturnType<typeof linked>>>;
  const mine = (l: Linked, id: string) => id.startsWith(`${l.self}:`);

  /** Another device's visit to install here: valid, of a public space, not older than the retention, not erased by a known clear. */
  const receivable = (l: Linked, data: unknown): VisitData | null => {
    const d = validVisit(data);
    if (!d || !gate.spaces.has(d.spaceId)) return null;
    const t = Date.parse(d.lastVisit);
    if (t < now() - RETENTION_DAYS * DAY_MS || ahead(d.lastVisit)) return null;
    // The visit's and the clear's dates come from two devices' clocks: compared as they are, as applyClear does.
    // A device that was offline still holds a cleared visit in the vault until it applies the clear.
    const cleared = l.clears.some((c) => t <= Date.parse(c.at) && (c.from === null || t >= Date.parse(c.from)));
    return cleared ? null : d;
  };

  /** The change that brings the vault's copy of this device's row in line: a put, a tombstone, or nothing. */
  const ownChange = (l: Linked, id: string, d: VisitData | null): Change | null => {
    const v = l.visits.get(id);
    if (d) return v && !v.del && sameVisit(d, v.data) ? null : { kind: "visit", id, data: d };
    return v && !v.del ? { kind: "visit", id, del: true } : null;
  };

  /** Puts `changes`; on a failure the marks `keys` taken for them come back for the next flush. */
  const putAll = async (changes: Change[], clears: OwnClear[], keys: string[]) => {
    try {
      if (changes.length) await o.sync.put(changes);
    } catch (e) {
      for (const k of keys) marks.add(k);
      if (marks.size) arm();
      throw e;
    }
    if (clears.length) {
      // Put (the engine queues it durably) or dropped: the file keeps only clears made meanwhile.
      pendingClears = pendingClears.filter((c) => !clears.includes(c));
      await saveClears();
    }
  };
  const arm = () => {
    if (timer) return;
    timer = true;
    setTimer(() => {
      timer = false;
      void run(flush);
    }, o.everyMs ?? VISITS_EVERY_MS);
  };
  const takeMarks = () => {
    const keys = [...marks];
    marks.clear();
    return keys;
  };

  const refresh = async () => {
    const l = await linked();
    if (!l) return;
    const at = new Date(now());
    // Just linked to this vault: its clears were made before, on other devices' histories; only later ones erase here.
    const first = lastVault !== l.vaultId;
    for (const c of l.clears) {
      if (first) l.h.markClear(c);
      else l.h.applyClear(c, at);
    }
    if (first) {
      lastVault = l.vaultId;
      await save(vaultFile, () => l.vaultId);
      if (l.h.closed) return; // quitting meanwhile: ownRows() would read empty
    }
    const keys = takeMarks();
    const changes: Change[] = [];
    // Clears made while linked to another vault or to none stay local (their applied mark stays); unknown yet ones wait.
    const clears = pendingClears.filter((c) => c.vaultId !== undefined);
    for (const c of clears) if (c.vaultId === l.vaultId) changes.push({ kind: "history-clear", id: c.id, data: { from: c.from, at: c.at } });
    const desired = new Set<string>();
    for (const row of l.h.ownRows()) {
      const d = visitData(row, gate.spaces);
      if (!d) continue;
      const id = visitRecordId(l.self, d.spaceId, d.url);
      desired.add(id);
      const c = ownChange(l, id, d);
      if (c) changes.push(c);
    }
    // Privatised, purged, cleared or no longer visited here: out of the vault.
    for (const [id, v] of l.visits) if (mine(l, id) && !v.del && !desired.has(id)) changes.push({ kind: "visit", id, del: true });
    const synced: { id: string; data: VisitData }[] = [];
    for (const [id, v] of l.visits) {
      const d = !mine(l, id) && !v.del ? receivable(l, v.data) : null;
      if (d) synced.push({ id, data: d });
    }
    l.h.setSynced(synced);
    await putAll(changes, clears, keys);
  };

  const flush = async () => {
    if (!marks.size) return;
    const l = await linked();
    if (!l) return; // kept: the gate's opening refreshes everything
    const changes: Change[] = [];
    const keys = takeMarks();
    for (const key of keys) {
      const [spaceId, url] = [key.slice(0, key.indexOf("\n")), key.slice(key.indexOf("\n") + 1)];
      const row = l.h.ownRow(url, spaceId);
      const c = ownChange(l, visitRecordId(l.self, spaceId, url), row && visitData(row, gate.spaces));
      if (c) changes.push(c);
    }
    await putAll(changes, [], keys);
  };

  const arrive = async (records: SyncRecord[]) => {
    const l = await linked();
    // The gate's refresh installs what came meanwhile (for a new vault, marking its clears applied first).
    if (!l || lastVault !== l.vaultId) return;
    const changes: Change[] = [];
    const at = new Date(now());
    for (const r of records) {
      if (r.kind !== "history-clear" || r.del) continue;
      const c = validClear(r.data);
      const rows = c && !ahead(c.at) ? l.h.applyClear({ id: r.id, ...c }, at) : null;
      for (const row of rows ?? []) {
        const ch = ownChange(l, visitRecordId(l.self, row.spaceId, row.url), null);
        if (ch) changes.push(ch);
      }
    }
    for (const r of records) {
      if (r.kind !== "visit" || mine(l, r.id)) continue;
      const d = r.del ? null : receivable(l, r.data);
      if (d) l.h.putSynced(r.id, d);
      else l.h.dropSynced(r.id);
    }
    await putAll(changes, [], []);
  };

  return {
    /** From the chrome: the vault this device is linked to (null: not linked) and its public spaces. */
    gate(g: { vaultId: string | null; spaces: string[] }) {
      gate = { vaultId: g.vaultId, spaces: new Set(g.spaces) };
      return run(refresh);
    },
    /** A user visit or a title change here. */
    touched(url: string, spaceId: string) {
      // Not linked: nothing to batch, the refresh at link puts every row.
      if (!gate.vaultId) return;
      marks.add(`${spaceId}\n${url}`);
      arm();
    },
    /** After a local erase since `from` (null: everything): the other devices erase the same period. */
    cleared(from: Date | null) {
      const c: OwnClear = { id: randomUUID(), from: from && from.toISOString(), at: new Date(now()).toISOString() };
      // Held before any step runs: a refresh meanwhile must not install again the synced rows this erased.
      pendingClears.push(c);
      // On disk before the answer, its vault not known yet: a quit right after still sends it at the next launch.
      // (A queued async save writes the list as it is then: this one is never overwritten by an older one.)
      // The older clears are already held (read at construction): the list written is whole.
      try {
        mkdirSync(o.dir, { recursive: true });
        writeFileSync(clearsFile, JSON.stringify(pendingClears));
      } catch (e) {
        console.error("[sync] history clear not saved:", e);
      }
      // Already erased here: this only marks it applied, so the vault's copy never runs it again.
      o.history()?.applyClear(c, new Date(now()));
      // The refresh's first read gives it the vault linked now (or none: it stays local), asked again while the engine loads.
      return run(refresh);
    },
    /** Visits and clears another device wrote, as they come in. */
    arrived: (records: SyncRecord[]) => run(() => arrive(records)),
    /** After a purge or a space made private: out of the vault what left this device's history. */
    refresh: () => run(refresh),
  };
}
