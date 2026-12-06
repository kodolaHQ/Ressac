// The home's Météo place and Flux feeds through the sync vault: one shared record per source, the engine's version
// decides the latest. Only the choices go, never a forecast or an article; nothing before the gate opens.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SyncRecord } from "../shared/sync.ts";
import { SOURCE_IDS, syncedSource, type SourceId, type SyncedSource } from "./home-sources.ts";
import type { Sync } from "./sync/engine.ts";

export const HOME_SOURCE_KIND = "home-source";

const same = (a: SyncedSource, b: SyncedSource) => JSON.stringify(a) === JSON.stringify(b);
/** A source never chosen here: put at a link, it would erase another device's choice. */
const empty = (s: SyncedSource) => ("place" in s ? s.place === null : s.feeds.length === 0);

export function createHomeSourcesSync(o: {
  sync: Pick<Sync, "records" | "put">;
  /** This device's current choice for a source. */
  local: (id: SourceId) => Promise<SyncedSource>;
  /** Another device's choice, written here (the source then refetches and the home redraws). */
  apply: (id: SourceId, s: SyncedSource) => Promise<void>;
  /** Where the last linked vault's id is kept across restarts. */
  dir: string;
}) {
  let gate: string | null = null;
  const vaultFile = join(o.dir, "vault.id");
  /** The vault of the last refresh: a different one is a first link, where the vault's choice wins. */
  const lastVault: Promise<string | null> = readFile(vaultFile, "utf8").then((t) => t || null, () => null);
  let linkedVault: string | null | undefined;
  // One step at a time: a refresh, a change and an arrival never interleave their reads and writes.
  let chain: Promise<void> = Promise.resolve();
  const run = (f: () => Promise<void>): Promise<void> => (chain = chain.then(f).catch((e) => console.error("[sync] home sources:", (e as Error).name)));

  /** The vault's records when this device is linked to it, else null. */
  const linked = async () => {
    linkedVault ??= await lastVault;
    const r = await o.sync.records([HOME_SOURCE_KIND]);
    return r && r !== "unready" && gate && r.vaultId === gate ? r : null;
  };
  type Linked = NonNullable<Awaited<ReturnType<typeof linked>>>;
  const recordOf = (l: Linked, id: SourceId) => l.records.find((x) => x.kind === HOME_SOURCE_KIND && x.id === id && !x.del);
  const put = (id: SourceId, s: SyncedSource) => o.sync.put([{ kind: HOME_SOURCE_KIND, id, data: s }]);

  const refresh = async () => {
    const l = await linked();
    if (!l) return;
    const first = linkedVault !== l.vaultId;
    for (const id of SOURCE_IDS) {
      const x = recordOf(l, id);
      const v = x ? syncedSource(id, x.data) : null;
      const mine = await o.local(id);
      if (v && same(v, mine)) continue;
      // At a link the vault's choice wins; later, another device's newer one does. This device's own record is older than its file.
      if (v && (first || x!.v.d !== l.self)) await o.apply(id, v);
      else if (!empty(mine) || v) await put(id, mine);
    }
    if (first) {
      linkedVault = l.vaultId;
      await mkdir(o.dir, { recursive: true });
      await writeFile(vaultFile, l.vaultId);
    }
  };

  const changed = async (id: SourceId) => {
    const l = await linked();
    // Not linked, or the link's refresh still to come: it settles this source.
    if (!l || linkedVault !== l.vaultId) return;
    const mine = await o.local(id);
    const x = recordOf(l, id);
    const v = x ? syncedSource(id, x.data) : null;
    if (!v || !same(v, mine)) await put(id, mine);
  };

  const arrive = async (records: SyncRecord[]) => {
    const l = await linked();
    if (!l || linkedVault !== l.vaultId) return;
    for (const x of records) {
      const id = x.id as SourceId;
      if (x.kind !== HOME_SOURCE_KIND || x.del || !SOURCE_IDS.includes(id) || x.v.d === l.self) continue;
      const v = syncedSource(id, x.data);
      if (v && !same(v, await o.local(id))) await o.apply(id, v);
    }
  };

  return {
    /** From the chrome: the vault this device is linked to (null: not linked). */
    gate(vaultId: string | null) {
      gate = vaultId;
      return run(refresh);
    },
    /** After a successful local change of a source's choice. */
    changed(id: SourceId) {
      if (!gate) return Promise.resolve();
      return run(() => changed(id));
    },
    /** Records another device wrote, as they come in. */
    arrived: (records: SyncRecord[]) => run(() => arrive(records)),
  };
}
