// Agent conversations through the sync vault: this device's saves go out in batches, the other devices' come in. Only
// conversations of public spaces, and nothing before the chrome says this device is linked to the vault.
import type { Chats } from "../core/agent/chats.ts";
import { CHAT_RETENTION_DAYS, type ChatRecord, type ChatStore } from "../core/agent/chat-store.ts";
import { CHAT_KINDS, chatChanges, chatFromRecords, chatTombstones, parseItemRecordId } from "../core/sync/chats.ts";
import type { Change, Vault } from "../core/sync/spaces.ts";
import type { SyncRecord } from "../shared/sync.ts";
import type { Sync } from "./sync/engine.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Every put is a chunk in the vault: at most one per window, but a turn's end goes at once. */
export const CHATS_EVERY_MS = 5_000;

const CHAT_ID = /^[\w-]{1,100}$/;
const chatIdOf = (r: SyncRecord): string | null => (r.kind === "chat" ? r.id : r.kind === "chat-item" ? (parseItemRecordId(r.id)?.chatId ?? null) : null);

export function createChatsSync(o: {
  sync: Pick<Sync, "records" | "put">;
  store: ChatStore;
  chats: Pick<Chats, "install" | "dropRemote">;
  deviceName(id: string): Promise<string | null>;
  /** Once per pull that installed something: the windows read their lists again once, not once per conversation. */
  installed?(ids: string[]): void;
  /** Where the hidden conversations' ids are kept (not a `.json` in the chat store's folder: the store would read it as a conversation). */
  hiddenFile: string;
  /** Where the deletes whose tombstones are not put yet are kept: the vault may be unreachable until after a restart. */
  deletesFile: string;
  now?: () => number;
  setTimer?: typeof setTimeout;
}) {
  const now = o.now ?? Date.now;
  const setTimer = o.setTimer ?? setTimeout;
  let gate: { vaultId: string | null; spaces: Set<string> } = { vaultId: null, spaces: new Set() };
  /** Saves not put yet, the latest per conversation. */
  const pending = new Map<string, ChatRecord>();
  /** Removed here, tombstones not put yet (held while the gate is shut): kept in `deletesFile` across restarts. */
  const toDelete = new Set<string>();
  /** Removed for age here: a tombstone only if the vault's copy is as old, else the vault's newer copy comes back. */
  const toSweep = new Set<string>();
  /** Conversations of a space made private: out of the vault, local copies kept (public again, they go back out). */
  const toHide = new Set<string>();
  /** Conversations this device tombstoned because their space went private, until they go back out: kept in `hiddenFile` across restarts. */
  const hidden = new Set<string>();
  const saveIds = (file: string, ids: Set<string>) =>
    mkdir(dirname(file), { recursive: true })
      .then(() => writeFile(file, JSON.stringify([...ids])))
      .catch((e) => console.error("[sync] conversation ids not saved:", e));
  const saveHidden = () => saveIds(o.hiddenFile, hidden);
  const saveDeletes = () => saveIds(o.deletesFile, toDelete);
  const loadIds = (file: string, into: Set<string>[]) =>
    readFile(file, "utf8")
      .then((t) => {
        const ids: unknown = JSON.parse(t);
        if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") for (const s of into) s.add(id);
      })
      .catch(() => {}); // none yet
  /** Deleted here or anywhere: final, never installed nor put again. */
  const deleted = new Set<string>();
  /** Per conversation, the other devices' record versions last installed: an unchanged vault installs nothing again. */
  const seen = new Map<string, string>();
  let timer = false;
  // One step at a time: a refresh, a flush and an arrival never interleave their reads and writes.
  let chain: Promise<void> = Promise.all([loadIds(o.hiddenFile, [hidden]), loadIds(o.deletesFile, [toDelete, deleted])]).then(() => {});
  const run = (f: () => Promise<void>): Promise<void> => (chain = chain.then(f).catch((e) => console.error("[sync] conversations:", e)));

  /** The vault when this device is linked to it, else null. */
  const linked = async () => {
    const r = await o.sync.records([...CHAT_KINDS]);
    if (!r || r === "unready" || !gate.vaultId || r.vaultId !== gate.vaultId) return null;
    const vault: Vault = new Map(r.records.map((x) => [`${x.kind}/${x.id}`, x.del ? { del: true as const } : { data: x.data as Record<string, unknown> }]));
    return { self: r.self, records: r.records, vault };
  };
  const oldest = () => now() - CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  /** The vault without a chat's tombstones: a hidden conversation goes back out as fresh records. */
  const unhidden = (vault: Vault, id: string): Vault =>
    new Map([...vault].filter(([key, r]) => !r.del || (key !== `chat/${id}` && !(key.startsWith("chat-item/") && parseItemRecordId(key.slice(10))?.chatId === id))));

  /** Puts `recs` (public, not deleted) and the held tombstones, in one put. */
  const push = async (l: NonNullable<Awaited<ReturnType<typeof linked>>>, recs: Iterable<ChatRecord>) => {
    const changes: Change[] = [];
    for (const id of toDelete) changes.push(...chatTombstones(id, l.vault));
    const out = [...recs].filter((rec) => !deleted.has(rec.id) && gate.spaces.has(rec.spaceId));
    const going = new Set(out.map((rec) => rec.id));
    // Hidden then public again before the put: it simply stays.
    const hiding = [...toHide].filter((id) => !deleted.has(id) && !going.has(id));
    for (const id of hiding) changes.push(...chatTombstones(id, l.vault));
    for (const id of toSweep) {
      const h = l.vault.get(`chat/${id}`);
      // Still live elsewhere (this device was off for a long time): not deleted, the pull installs the vault's copy.
      if (h?.data && Number(h.data.updatedAt ?? 0) >= oldest()) continue;
      deleted.add(id);
      changes.push(...chatTombstones(id, l.vault));
    }
    for (const rec of out) {
      if (deleted.has(rec.id)) continue; // swept just above
      changes.push(...chatChanges(rec, l.self, hidden.has(rec.id) ? unhidden(l.vault, rec.id) : l.vault));
    }
    const shown = out.filter((rec) => hidden.has(rec.id)).map((rec) => rec.id);
    const deleting = toDelete.size > 0;
    toDelete.clear();
    toHide.clear();
    toSweep.clear();
    // Hidden before the put: a pull meanwhile must already know the tombstone is ours.
    if (hiding.length) {
      for (const id of hiding) hidden.add(id);
      await saveHidden();
    }
    if (changes.length) await o.sync.put(changes);
    // Put (the engine queues it durably): the file keeps only deletes made meanwhile.
    if (deleting) await saveDeletes();
    if (shown.length) {
      for (const id of shown) hidden.delete(id);
      await saveHidden();
    }
  };

  const flush = async () => {
    if (!pending.size && !toDelete.size && !toSweep.size) return;
    const l = await linked();
    if (!l) return; // kept: the gate's opening puts them
    const recs = [...pending.values()];
    const swept = new Set(toSweep);
    pending.clear();
    await push(l, recs);
    // A swept conversation still live in the vault comes back now.
    const kept = new Set([...swept].filter((id) => !deleted.has(id)));
    if (kept.size) await pull(l, kept);
  };

  /** Installs the vault's conversations (`only`: these ids) of public spaces; a tombstone drops the local copy. Never deletes otherwise. */
  const pull = async (l: NonNullable<Awaited<ReturnType<typeof linked>>>, only?: Set<string>) => {
    const theirs = new Map<string, string[]>();
    for (const r of l.records) {
      const id = chatIdOf(r);
      if (id && r.v.d !== l.self) theirs.set(id, [...(theirs.get(id) ?? []), `${r.kind}/${r.id}@${r.v.c}.${r.v.d}`]);
    }
    const limit = oldest();
    const done: string[] = [];
    for (const r of l.records) {
      // An id the store would refuse (another device's data is not trusted that far) would stop the whole pull.
      if (r.kind !== "chat" || !CHAT_ID.test(r.id) || (only && !only.has(r.id)) || deleted.has(r.id)) continue;
      const id = r.id;
      // One conversation failing (bad data, a disk error) skips only that one; it is tried again at its next change.
      try {
        if (r.del) {
          // Hidden here: our own tombstone. (Not told by the record's writer: a put still pending shows the previous version's.)
          if (hidden.has(id)) continue;
          const local = await o.store.read(id);
          // A private space's conversations are this device's only: no vault record removes them.
          if (local && !gate.spaces.has(local.spaceId)) continue;
          deleted.add(id);
          pending.delete(id);
          if (local) await o.chats.dropRemote(id);
          continue;
        }
        const d = (r.data ?? {}) as Record<string, unknown>;
        // Held: a space this device does not have (yet) or keeps private; a later gate listing it installs it.
        if (!gate.spaces.has(String(d.spaceId)) || Number(d.updatedAt ?? 0) < limit) continue;
        const sig = (theirs.get(id) ?? []).sort().join(" ");
        if (!sig || seen.get(id) === sig) continue;
        const rec = chatFromRecords(id, l.vault, await o.store.read(id), l.self);
        if (!rec) continue;
        delete rec.syncedFrom;
        if (typeof d.device === "string" && d.device !== l.self) {
          const name = await o.deviceName(d.device);
          if (name) rec.syncedFrom = name;
        }
        await o.chats.install(rec);
        seen.set(id, sig);
        done.push(id);
      } catch (e) {
        console.error("[sync] conversation not installed:", e);
      }
    }
    if (done.length) o.installed?.(done);
  };

  const refresh = async () => {
    const l = await linked();
    if (!l) return;
    await pull(l);
    // What this device holds that the vault lacks; a pending save is newer than its file.
    const recs = new Map<string, ChatRecord>();
    for (const space of gate.spaces) for (const rec of await o.store.list(space)) recs.set(rec.id, rec);
    for (const [id, rec] of pending) recs.set(id, rec);
    pending.clear();
    await push(l, recs.values());
  };

  const forget = (id: string) => {
    deleted.add(id);
    pending.delete(id);
    toDelete.add(id);
    return run(async () => {
      await saveDeletes();
      await flush();
    });
  };

  return {
    /** From the chrome: the vault this device is linked to (null: not linked, or the merge choice not made) and its public spaces. */
    gate(g: { vaultId: string | null; spaces: string[] }) {
      const before = gate;
      gate = { vaultId: g.vaultId, spaces: new Set(g.spaces) };
      // shortcut: a space made private while the host was not running is not seen here; its conversations stay in the vault.
      const left = before.vaultId && before.vaultId === g.vaultId ? [...before.spaces].filter((s) => !gate.spaces.has(s)) : [];
      return run(async () => {
        for (const space of left) for (const rec of await o.store.list(space)) toHide.add(rec.id);
        await refresh();
      });
    },
    /** A conversation was saved here (never an installed one). */
    saved(rec: ChatRecord, turnEnded: boolean) {
      if (deleted.has(rec.id)) return;
      pending.set(rec.id, rec);
      if (turnEnded) return void run(flush);
      if (timer) return;
      timer = true;
      setTimer(() => {
        timer = false;
        void run(flush);
      }, CHATS_EVERY_MS);
    },
    /** Deleted by the user here. */
    removed: (chatId: string) => forget(chatId),
    /** Removed for age at start. */
    swept(ids: string[]) {
      for (const id of ids) toSweep.add(id);
      return run(flush);
    },
    /** Records another device wrote, as they come in. */
    arrived(records: SyncRecord[]) {
      const ids = new Set(records.map(chatIdOf).filter((x): x is string => x !== null));
      return run(async () => {
        if (!ids.size) return;
        const l = await linked();
        if (l) await pull(l, ids);
      });
    },
    /** The gate opening, the sync status changing: install what came, put what the vault lacks. */
    refresh: () => run(refresh),
  };
}
