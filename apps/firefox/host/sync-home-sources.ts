// The home's Météo place and Flux feeds through the sync vault: one shared record per source, the engine's version
// decides the latest. Only the choices go, never a forecast or an article; nothing before the gate opens.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SyncRecord } from "../shared/sync.ts";
import { SOURCE_IDS, syncedSource, type SourceId, type SyncedSource } from "./home-sources.ts";
import type { Sync } from "./sync/engine.ts";

export const HOME_SOURCE_KIND = "home-source";

const same = (a: SyncedSource, b: SyncedSource) => JSON.stringify(a) === JSON.stringify(b);
/** A source never chosen here: put at a link, it would erase another device's choice. */
const empty = (s: SyncedSource) => ("place" in s ? s.place === null : s.feeds.length === 0);

type Saved = { vault: string | null; removed: SourceId[]; pending: [SourceId, string][] };

export function createHomeSourcesSync(o: {
  sync: Pick<Sync, "records" | "put">;
  /** This device's current choice for a source. */
  local: (id: SourceId) => Promise<SyncedSource>;
  /** Another device's choice, written here (the source then refetches and the home redraws). */
  apply: (id: SourceId, s: SyncedSource) => Promise<void>;
  /** Where the last linked vault, the sources removed here and the choices not put yet are kept across restarts. */
  dir: string;
}) {
  let gate: string | null = null;
  const file = join(o.dir, "state.json");
  let saved: Partial<Saved> = {};
  try {
    saved = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // none yet
  }
  const known = (id: unknown): id is SourceId => SOURCE_IDS.includes(id as SourceId);
  /** The vault of the last refresh: a different one is a first link, where the vault's choice wins. */
  let linkedVault = typeof saved.vault === "string" ? saved.vault : null;
  /** Removed from this home (Flux's « Retirer »): a per-device choice, neither put nor applied until a feed is added again. */
  const removed = new Set(Array.isArray(saved.removed) ? saved.removed.filter(known) : []);
  /** Choices made here not put yet (the engine was loading), with the vault this device was linked to then. */
  const pending = new Map(Array.isArray(saved.pending) ? saved.pending.filter((p) => Array.isArray(p) && known(p[0]) && typeof p[1] === "string") : []);
  // Written at once: a quit right after a choice still sends it at the next launch.
  const save = () => {
    try {
      mkdirSync(o.dir, { recursive: true });
      writeFileSync(file, JSON.stringify({ vault: linkedVault, removed: [...removed], pending: [...pending] } satisfies Saved));
    } catch (e) {
      console.error("[sync] home sources state not saved:", (e as Error).name);
    }
  };
  // One step at a time: a refresh, a change and an arrival never interleave their reads and writes.
  let chain: Promise<void> = Promise.resolve();
  const run = (f: () => Promise<void>): Promise<void> => (chain = chain.then(f).catch((e) => console.error("[sync] home sources:", (e as Error).name)));

  type Records = Exclude<Awaited<ReturnType<Sync["records"]>>, null | "unready">;
  /** The vault's records as the engine will write them (this device's pending changes laid over). */
  const recordOf = (r: Records, id: SourceId) => r.records.find((x) => x.kind === HOME_SOURCE_KIND && x.id === id && !x.del);
  const put = (id: SourceId, s: SyncedSource) => o.sync.put([{ kind: HOME_SOURCE_KIND, id, data: s }]);

  /** Puts the choices made here once the engine knows its vault: only to the vault this device was linked to then. True: something was put. */
  const flush = async (r: Awaited<ReturnType<Sync["records"]>>) => {
    let sent = false;
    if (!pending.size || r === "unready") return sent;
    for (const [id, vault] of pending) {
      // Sync off or another vault: that link's own rule settles it.
      if (r && r.vaultId === vault) {
        if (gate !== r.vaultId) continue; // linked, the gate not open yet
        const mine = await o.local(id);
        const x = recordOf(r, id);
        const v = x ? syncedSource(id, x.data) : null;
        if (!v || !same(v, mine)) {
          await put(id, mine);
          sent = true;
        }
      }
      pending.delete(id);
    }
    save();
    return sent;
  };

  /** The vault's records when this device is linked to it, else null; the choices waiting go first. */
  const linked = async () => {
    let r = await o.sync.records([HOME_SOURCE_KIND]);
    // Read again after a put: the view read before still holds the older record the choice replaces.
    if (await flush(r)) r = await o.sync.records([HOME_SOURCE_KIND]);
    return r && r !== "unready" && gate && r.vaultId === gate ? r : null;
  };

  const refresh = async () => {
    const r = await linked();
    if (!r) return;
    const first = linkedVault !== r.vaultId;
    for (const id of SOURCE_IDS) {
      if (removed.has(id)) continue;
      const x = recordOf(r, id);
      const v = x ? syncedSource(id, x.data) : null;
      // A record this version cannot read is left as it is, never overwritten.
      if (x && !v) continue;
      const mine = await o.local(id);
      if (v && same(v, mine)) continue;
      // At a link the vault's choice wins; later, another device's newer one does. Only a link puts this device's own.
      if (v && (first || x!.v.d !== r.self)) await o.apply(id, v);
      else if (!v && first && !empty(mine)) await put(id, mine);
    }
    if (first) {
      linkedVault = r.vaultId;
      save();
    }
  };

  const arrive = async (records: SyncRecord[]) => {
    const r = await linked();
    if (!r || linkedVault !== r.vaultId) return;
    for (const id of new Set(records.filter((x) => x.kind === HOME_SOURCE_KIND).map((x) => x.id))) {
      if (!known(id) || removed.has(id)) continue;
      // The merged view, not the record: a choice of this device still pending wins over an older one arriving (it goes out above it).
      const x = recordOf(r, id);
      const v = x && x.v.d !== r.self ? syncedSource(id, x.data) : null;
      if (v && !same(v, await o.local(id))) await o.apply(id, v);
    }
  };

  return {
    /** From the chrome: the vault this device is linked to (null: not linked). */
    gate(vaultId: string | null) {
      gate = vaultId;
      return run(refresh);
    },
    /** A choice made here, once written: changed, a feed added (Flux back on this home), or the source removed from it. */
    changed(id: SourceId, how: "changed" | "added" | "removed" = "changed") {
      if (how === "removed") {
        removed.add(id);
        pending.delete(id);
      } else if (how === "added") removed.delete(id);
      // Never linked: the first link puts it. Removed here: stays here.
      if (how !== "removed" && !removed.has(id) && linkedVault) pending.set(id, linkedVault);
      save();
      return run(async () => void (await linked()));
    },
    /** The engine's state changed (loaded): the choices waiting go out, and a link the gate opened meanwhile runs. */
    retry: () => run(refresh),
    /** Records another device wrote, as they come in. */
    arrived: (records: SyncRecord[]) => run(() => arrive(records)),
  };
}
