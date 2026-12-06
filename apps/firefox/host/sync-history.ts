// Browsing visits through the sync vault: this device's visits go out in batches, the other devices' come in, and a
// history clear made on one device erases the same period everywhere. Only public spaces, nothing before the gate opens.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { RETENTION_DAYS, type History } from "../core/history.ts";
import { HISTORY_KINDS, sameVisit, validClear, validVisit, visitData, visitRecordId, type ClearData, type VisitData } from "../core/sync/history.ts";
import type { Change } from "../core/sync/spaces.ts";
import type { SyncRecord } from "../shared/sync.ts";
import type { Sync } from "./sync/engine.ts";

/** Every put is a chunk in the vault: visits go at most once per window; a clear goes at once. */
export const VISITS_EVERY_MS = 60_000;

type Clear = ClearData & { id: string };

export function createHistorySync(o: {
  sync: Pick<Sync, "records" | "put">;
  history: () => History | null;
  /** Clears made here and not put yet (the gate was shut): kept across restarts. */
  clearsFile: string;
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
  let pendingClears: Clear[] = [];
  let timer = false;
  const saveClears = () =>
    mkdir(dirname(o.clearsFile), { recursive: true })
      .then(() => writeFile(o.clearsFile, JSON.stringify(pendingClears)))
      .catch((e) => console.error("[sync] history clears not saved:", e));
  const loaded = readFile(o.clearsFile, "utf8")
    .then((t) => {
      const list: unknown = JSON.parse(t);
      if (!Array.isArray(list)) return;
      for (const x of list) {
        const c = validClear(x);
        if (c && typeof x.id === "string") pendingClears.push({ id: x.id, ...c });
      }
    })
    .catch(() => {}); // none yet
  // One step at a time: a refresh, a flush and an arrival never interleave their reads and writes.
  let chain: Promise<void> = loaded;
  const run = (f: () => Promise<void>): Promise<void> => (chain = chain.then(f).catch((e) => console.error("[sync] history:", e)));

  /** The vault when this device is linked to it, else null. */
  const linked = async () => {
    const r = await o.sync.records([...HISTORY_KINDS]);
    const h = o.history();
    // Closed at quit, ownRows() is empty: a refresh then would tombstone every visit of this device.
    if (!h || h.closed || !r || r === "unready" || !gate.vaultId || r.vaultId !== gate.vaultId) return null;
    const visits = new Map<string, SyncRecord>();
    const clears: Clear[] = [...pendingClears];
    for (const x of r.records) {
      if (x.kind === "visit") visits.set(x.id, x);
      else if (x.kind === "history-clear" && !x.del) {
        const c = validClear(x.data);
        if (c) clears.push({ id: x.id, ...c });
      }
    }
    return { h, self: r.self, records: r.records, visits, clears };
  };
  type Linked = NonNullable<Awaited<ReturnType<typeof linked>>>;
  const mine = (l: Linked, id: string) => id.startsWith(`${l.self}:`);

  /** Another device's visit to install here: valid, of a public space, not older than the retention, not erased by a known clear. */
  const receivable = (l: Linked, data: unknown): VisitData | null => {
    const d = validVisit(data);
    if (!d || !gate.spaces.has(d.spaceId)) return null;
    const t = Date.parse(d.lastVisit);
    if (t < now() - RETENTION_DAYS * 86_400_000) return null;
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

  const putAll = async (changes: Change[], clears: Clear[]) => {
    if (changes.length) await o.sync.put(changes);
    if (clears.length) {
      // Put (the engine queues it durably): the file keeps only clears made meanwhile.
      pendingClears = pendingClears.filter((c) => !clears.includes(c));
      await saveClears();
    }
  };

  const refresh = async () => {
    const l = await linked();
    if (!l) return;
    const at = new Date(now());
    for (const c of l.clears) l.h.applyClear(c, at);
    marks.clear();
    const changes: Change[] = [];
    const clears = [...pendingClears];
    for (const c of clears) changes.push({ kind: "history-clear", id: c.id, data: { from: c.from, at: c.at } });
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
    await putAll(changes, clears);
  };

  const flush = async () => {
    if (!marks.size) return;
    const l = await linked();
    if (!l) return; // kept: the gate's opening refreshes everything
    const changes: Change[] = [];
    for (const key of marks) {
      const [spaceId, url] = [key.slice(0, key.indexOf("\n")), key.slice(key.indexOf("\n") + 1)];
      const row = l.h.ownRow(url, spaceId);
      const c = ownChange(l, visitRecordId(l.self, spaceId, url), row && visitData(row, gate.spaces));
      if (c) changes.push(c);
    }
    marks.clear();
    await putAll(changes, []);
  };

  const arrive = async (records: SyncRecord[]) => {
    const l = await linked();
    if (!l) return; // the gate's refresh installs what came meanwhile
    const changes: Change[] = [];
    const at = new Date(now());
    for (const r of records) {
      if (r.kind !== "history-clear" || r.del) continue;
      const c = validClear(r.data);
      const rows = c && l.h.applyClear({ id: r.id, ...c }, at);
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
    await putAll(changes, []);
  };

  return {
    /** From the chrome: the vault this device is linked to (null: not linked) and its public spaces. */
    gate(g: { vaultId: string | null; spaces: string[] }) {
      gate = { vaultId: g.vaultId, spaces: new Set(g.spaces) };
      return run(refresh);
    },
    /** A user visit or a title change here. */
    touched(url: string, spaceId: string) {
      marks.add(`${spaceId}\n${url}`);
      if (timer) return;
      timer = true;
      setTimer(() => {
        timer = false;
        void run(flush);
      }, o.everyMs ?? VISITS_EVERY_MS);
    },
    /** After a local erase since `from` (null: everything): the other devices erase the same period. */
    cleared(from: Date | null) {
      const c: Clear = { id: randomUUID(), from: from && from.toISOString(), at: new Date(now()).toISOString() };
      // Held before any step runs: a refresh meanwhile must not install again the synced rows this erased.
      pendingClears.push(c);
      // Already erased here: this only marks it applied, so the vault's copy never runs it again.
      o.history()?.applyClear(c, new Date(now()));
      return run(async () => {
        await saveClears();
        await refresh();
      });
    },
    /** Visits and clears another device wrote, as they come in. */
    arrived: (records: SyncRecord[]) => run(() => arrive(records)),
    /** After a purge or a space made private: out of the vault what left this device's history. */
    refresh: () => run(refresh),
  };
}
