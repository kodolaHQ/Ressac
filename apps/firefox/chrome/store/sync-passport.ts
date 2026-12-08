import { canonicalOf, FIELD_LABEL, PASSPORT_LIMITS, PASSPORT_PROFILE, validateEntry, validatePassport, type PassportEntry } from "../shims/kernel";
import { DEFAULT_PROFILE, type BrowserState } from "../../shared/model";
import { putInBatches, type SyncRecord } from "../../shared/sync";
import type { PassportFiles } from "../passport/store";

/** An unready engine (re-reading after a lost seal key) is asked again after this, its poll period: it says nothing when done. */
const RETRY_MS = 5000;
/** Ten minutes of retries in a row, then only `sync.changed` and the gate's changes bring a reconcile. */
const RETRIES = 120;
const HOWS: readonly string[] = ["typed", "click", "import", "form"];
const KEYS = new Set(["id", "field", "value", "variants", "origins", "how", "from", "created", "updated"]);
const TIME = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/;
const time = (x: unknown) => typeof x === "string" && TIME.test(x) && !Number.isNaN(Date.parse(x));

export const passportRecordId = (profile: string, id: string) => `${profile}:${id}`;
export function parsePassportRecordId(id: string): { profile: string; entryId: string } | null {
  if (typeof id !== "string") return null;
  const at = id.indexOf(":");
  const profile = id.slice(0, at), entryId = id.slice(at + 1);
  return at > 0 && PASSPORT_PROFILE.test(profile) && entryId.length >= 1 && entryId.length <= 128 ? { profile, entryId } : null;
}

/** The entry with its keys in one order: compared as JSON. */
const entryOf = (e: PassportEntry): PassportEntry => ({
  id: e.id,
  field: e.field,
  value: "given" in e.value ? { given: e.value.given, family: e.value.family } : { text: e.value.text },
  variants: [...e.variants],
  origins: [...e.origins],
  how: e.how,
  ...(e.from !== undefined ? { from: e.from } : {}),
  created: e.created,
  updated: e.updated,
});
const json = (e: PassportEntry) => JSON.stringify(entryOf(e));
const same = (a: PassportEntry, b: PassportEntry) => json(a) === json(b);

/** A passport record's data within the store's own rules and `PASSPORT_LIMITS`, with no unknown key; else null. */
export function validPassportRecord(data: unknown): PassportEntry | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (!Object.keys(d).every((k) => KEYS.has(k))) return null;
  if (typeof d.id !== "string" || d.id.length < 1 || d.id.length > 128) return null;
  if (!HOWS.includes(d.how as string) || !time(d.created) || !time(d.updated)) return null;
  if (d.from !== undefined && !(typeof d.from === "string" && d.from.length <= PASSPORT_LIMITS.value)) return null;
  const e = d as unknown as PassportEntry;
  if (validateEntry(e, []).problems.length) return null;
  if (Object.keys(e.value).length !== ("given" in e.value ? 2 : 1)) return null;
  return entryOf(e);
}

/** `first`'s items then `then`'s others; past `max`, the winner's list. */
const join = (first: readonly string[], then: readonly string[], winner: readonly string[], max: number) => {
  const all = [...new Set([...first, ...then])];
  return all.length > max ? [...winner] : all;
};

/** The link's merge of one entry: the later `updated` gives the value (the vault's on a tie), sites and variants joined. */
export function mergeEntry(local: PassportEntry, vault: PassportEntry): PassportEntry {
  const w = local.updated > vault.updated ? local : vault;
  // The vault's own order when it already holds them all: no change to put back.
  const list = (a: readonly string[], b: readonly string[], win: readonly string[], max: number) => {
    const all = join(a, b, win, max);
    return all.length === new Set(b).size && all.every((x) => b.includes(x)) ? [...b] : all;
  };
  return entryOf({ ...w, variants: list(local.variants, vault.variants, w.variants, PASSPORT_LIMITS.variants), origins: list(local.origins, vault.origins, w.origins, PASSPORT_LIMITS.origins) });
}

const twinKey = (e: PassportEntry) => `${FIELD_LABEL[e.field]}\n${canonicalOf(e)}`;

/** Two ids for one value: the smaller id stays, the later `updated` gives the value (the smaller id's on a tie). The same answer on every device. */
export function foldTwins(a: PassportEntry, b: PassportEntry): { kept: PassportEntry; gone: string } {
  const [lo, hi] = a.id < b.id ? [a, b] : [b, a];
  const w = hi.updated > lo.updated ? hi : lo;
  return {
    kept: entryOf({ ...w, id: lo.id, variants: join(lo.variants, hi.variants, w.variants, PASSPORT_LIMITS.variants), origins: join(lo.origins, hi.origins, w.origins, PASSPORT_LIMITS.origins) }),
    gone: hi.id,
  };
}

/** Folds every pair of twins in the list, in place; the ids gone. */
function foldAll(list: PassportEntry[]): string[] {
  const at = new Map<string, number>();
  const gone: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const k = twinKey(list[i]!), j = at.get(k);
    if (j === undefined) {
      at.set(k, i);
      continue;
    }
    const f = foldTwins(list[j]!, list[i]!);
    list[j] = f.kept;
    gone.push(f.gone);
    list.splice(i--, 1);
  }
  return gone;
}

const unchanged = (a: readonly PassportEntry[], b: readonly PassportEntry[]) => a.length === b.length && a.every((e, i) => same(e, b[i]!));
const putOf = (profile: string, e: PassportEntry) => ({ kind: "passport", id: passportRecordId(profile, e.id), data: entryOf(e) });
const tombOf = (profile: string, id: string) => ({ kind: "passport", id: passportRecordId(profile, id), del: true as const });
type Change = ReturnType<typeof putOf> | ReturnType<typeof tombOf>;
type Vault = { live: Map<string, PassportEntry>; dead: Set<string> };
const failed = (what: string) => (e: unknown) => console.error(`[ressac] passport sync: ${what} failed:`, (e as Error)?.name);

/**
 * The passports of synced profiles ↔ the vault's `passport` records, one per entry (`<profile>:<entry id>`), each
 * device re-sealing them with its own key. One promise chain runs the reconcile, the local writes' passes and the
 * arrivals in turn. Nothing moves while the gate is shut, nor from or into a file that is not `ok`. An entry missing
 * from the vault is never a deletion: only a local delete or a fold tombstones. Values are never logged.
 */
export function createPassportSync(o: {
  request(method: string, params?: unknown): Promise<unknown>;
  files: Pick<PassportFiles, "load" | "update" | "onWritten">;
  push(profile: string): Promise<unknown>;
  state(): BrowserState;
  setTimer?: typeof setTimeout;
}) {
  const setTimer = o.setTimer ?? setTimeout;
  let chain: Promise<void> = Promise.resolve();
  const run = (f: () => Promise<void>) => (chain = chain.then(f).catch(failed("a pass")));
  /**
   * Per profile, each entry as the vault was last told or as the bridge last wrote it (JSON), at a look with the gate
   * open. An entry differing from it is a real local edit; an id gone from the file is a local delete not sent yet.
   */
  const lastLocal = new Map<string, Map<string, string>>();
  let retrying = false;
  let retries = 0;
  const later = () => {
    if (retrying || retries >= RETRIES) return;
    retrying = true;
    retries++;
    setTimer(() => {
      retrying = false;
      void run(reconcileAll);
    }, RETRY_MS);
  };
  let linked = o.state().syncLinked;
  let secrets = o.state().syncSecrets;
  /** At every entry, synchronously: a link change, or the passwords box changed, clears the last looks, so the next open gate merges both ways (an entry deleted while it was shut comes back, never a tombstone). */
  const follow = () => {
    if (o.state().syncLinked === linked && o.state().syncSecrets === secrets) return;
    linked = o.state().syncLinked;
    secrets = o.state().syncSecrets;
    lastLocal.clear();
  };
  /** The default profile and every public space's: a profile only private spaces use stays here. */
  const synced = () => new Set([DEFAULT_PROFILE, ...o.state().spaces.filter((s) => !s.private).map((s) => s.profile)]);
  const snapshot = (entries: readonly PassportEntry[]) => new Map(entries.map((e) => [e.id, json(e)]));

  async function vault(): Promise<Vault | null> {
    const r = (await o.request("sync.records", { kinds: ["passport"] }).catch(() => null)) as { vaultId: string; records: SyncRecord[] } | null | "unready";
    if (r === "unready") later();
    if (!r || r === "unready") return null;
    const st = o.state();
    // Passwords and the passport move only when this device's box says so.
    if (st.syncSpacesChoice || st.syncLinked !== r.vaultId || !st.syncSecrets) return null;
    const live = new Map<string, PassportEntry>(), dead = new Set<string>();
    for (const rec of r.records) {
      const id = rec.kind === "passport" ? parsePassportRecordId(rec.id) : null;
      if (!id) continue;
      if (rec.del) dead.add(rec.id);
      else {
        const e = validPassportRecord(rec.data);
        if (e?.id === id.entryId) live.set(rec.id, e);
      }
    }
    return { live, dead };
  }
  /**
   * Puts the changes and records `next` as the profile's last look; on failure (same link only) the ids they carried
   * get back their old look, so the next pass sees them as local edits or deletes again.
   */
  const send = async (profile: string, changes: Change[], next: Map<string, string>) => {
    const old = lastLocal.get(profile);
    lastLocal.set(profile, next);
    if (!changes.length) return;
    const at = linked;
    try {
      await putInBatches(o.request, changes);
    } catch (e) {
      if (o.state().syncLinked === at && lastLocal.get(profile) === next)
        for (const c of changes) {
          const id = parsePassportRecordId(c.id)!.entryId, was = old?.get(id);
          if (was === undefined) next.delete(id);
          else next.set(id, was);
        }
      throw e;
    }
  };

  /** Both sides of one profile merged (the link, a restart, a passport set aside, the re-put after a lost seal key). */
  async function reconcile(v: Vault, profile: string) {
    if ((await o.files.load(profile)).state !== "ok") return;
    const rid = (id: string) => passportRecordId(profile, id);
    const seen = lastLocal.get(profile);
    let after: PassportEntry[] = [], deleted: string[] = [], tombs: string[] = [];
    const u = await o.files.update(profile, (entries) => {
      const local = new Set(entries.map((e) => e.id));
      // Deleted here since the last look (the gate was shut): tombstoned, never written back.
      deleted = seen ? [...seen.keys()].filter((id) => !local.has(id)) : [];
      const list: PassportEntry[] = [];
      for (const l of entries) {
        const x = v.live.get(rid(l.id)), was = seen?.get(l.id);
        if (v.dead.has(rid(l.id))) continue;
        if (!x || same(l, x)) list.push(l);
        // Not edited here since the last look: the vault moved on, its version.
        else if (was === json(l)) list.push(x);
        // Edited here since the last look: it goes.
        else if (was !== undefined) list.push(l);
        // No look yet (the link, a restart): the dates decide.
        else list.push(mergeEntry(l, x));
      }
      for (const [id, x] of v.live) if (id.startsWith(`${profile}:`) && !local.has(x.id) && !deleted.includes(x.id)) list.push(x);
      tombs = foldAll(list);
      // An entry the passport's own rules refuse (past the cap, a duplicate) is neither written nor put.
      after = validatePassport(list).kept;
      return unchanged(after, entries) ? entries : after;
    });
    if (!u.ok) return;
    const changes: Change[] = [];
    for (const e of after) {
      const x = v.live.get(rid(e.id));
      if (!x || !same(e, x)) changes.push(putOf(profile, e));
    }
    for (const id of deleted) if (v.live.has(rid(id))) changes.push(tombOf(profile, id));
    for (const id of tombs) if (!deleted.includes(id) && !after.some((e) => e.id === id)) changes.push(tombOf(profile, id));
    await send(profile, changes, snapshot(after));
    if (u.written) await o.push(profile);
  }

  async function reconcileAll() {
    const v = await vault();
    if (!v) return;
    retries = 0;
    const profiles = synced();
    // A profile leaving the synced set just stops syncing: what it deletes meanwhile is never sent.
    for (const p of lastLocal.keys()) if (!profiles.has(p)) lastLocal.delete(p);
    for (const p of profiles) await reconcile(v, p);
  }

  /** A local write: entries edited or added since the last look go, ids gone since are tombstoned. */
  async function out(profile: string) {
    if (!synced().has(profile)) return;
    // Gate shut: the next reconcile covers it (the last look still holds the old copies).
    const v = await vault();
    if (!v) return;
    const r = await o.files.load(profile);
    if (r.state !== "ok") return;
    const seen = lastLocal.get(profile);
    const changes: Change[] = [];
    for (const e of r.entries) {
      const x = v.live.get(passportRecordId(profile, e.id));
      // Unchanged since the last look (an entry the bridge wrote, even if the vault moved on since), or equal to the vault's copy: nothing.
      if (seen?.get(e.id) !== json(e) && (!x || !same(e, x))) changes.push(putOf(profile, e));
    }
    const now = new Set(r.entries.map((e) => e.id));
    for (const id of seen?.keys() ?? []) if (!now.has(id) && v.live.has(passportRecordId(profile, id))) changes.push(tombOf(profile, id));
    await send(profile, changes, snapshot(r.entries));
  }

  async function apply(records: SyncRecord[]) {
    const byProfile = new Map<string, SyncRecord[]>();
    const profiles = synced();
    for (const rec of records) {
      const id = parsePassportRecordId(rec.id);
      if (id && profiles.has(id.profile)) byProfile.set(id.profile, [...(byProfile.get(id.profile) ?? []), rec]);
    }
    if (!byProfile.size) return;
    const v = await vault();
    if (!v) return;
    for (const [profile, recs] of byProfile) {
      // Others wait in the vault: the reconcile once the file reads installs them.
      if ((await o.files.load(profile)).state !== "ok") continue;
      const seen = lastLocal.get(profile);
      let before: PassportEntry[] = [], after: PassportEntry[] = [], tombs: string[] = [];
      const u = await o.files.update(profile, (entries) => {
        before = entries;
        const list = [...entries];
        for (const rec of recs) {
          const id = parsePassportRecordId(rec.id)!.entryId;
          const i = list.findIndex((e) => e.id === id);
          // The vault's current copy, not the record: a pass ahead in the chain may have put a newer one since.
          if (rec.del) {
            if (v.dead.has(rec.id) && i >= 0) list.splice(i, 1);
            continue;
          }
          const x = v.live.get(rec.id);
          // Not in the vault (invalid, or gone since); or deleted here, its tombstone not sent yet.
          if (!x || (i < 0 && seen?.has(id))) continue;
          const l = list[i], was = l && seen?.get(id);
          // Same, or edited here since the last look (its pass puts it, the engine orders the two); else the engine's version wins.
          if (l && (same(l, x) || (was !== undefined && was !== json(l)))) continue;
          if (i >= 0) list[i] = x;
          else list.push(x);
        }
        tombs = foldAll(list);
        after = validatePassport(list).kept;
        return unchanged(after, entries) ? entries : after;
      });
      if (!u.ok) continue;
      // The new look: what the bridge wrote and removed; a local edit or delete not sent yet keeps its old look.
      // No look yet (before the first reconcile): only what the bridge wrote, so an offline edit keeps its date merge.
      const next = new Map(seen ?? []);
      const was = snapshot(before);
      for (const e of after) if (was.get(e.id) !== json(e)) next.set(e.id, json(e));
      for (const id of was.keys()) if (!after.some((e) => e.id === id)) next.delete(id);
      const changes: Change[] = tombs.map((id) => tombOf(profile, id));
      // A fold's kept entry the vault does not hold as is.
      if (tombs.length)
        for (const e of after) {
          const x = v.live.get(passportRecordId(profile, e.id));
          if (!x || !same(e, x)) changes.push(putOf(profile, e));
        }
      await send(profile, changes, next);
      if (u.written) await o.push(profile);
    }
  }

  o.files.onWritten((profile, aside) => {
    follow();
    if (!aside) return void run(() => out(profile));
    // Set aside: an empty passport, never a delete of what the unreadable file held.
    lastLocal.delete(profile);
    void run(async () => {
      if (!synced().has(profile)) return;
      const v = await vault();
      if (v) await reconcile(v, profile);
    });
  });

  return {
    /** At start, on each `sync.changed`, when the link or the synced profiles change: both sides merged. */
    refresh() {
      follow();
      return run(reconcileAll);
    },
    /** The host's `sync.apply`: other devices' entries written here, re-sealed with this machine's key. */
    arrived(records: SyncRecord[]): Promise<void> {
      follow();
      const mine = records.filter((r) => r.kind === "passport");
      return mine.length ? run(() => apply(mine)) : Promise.resolve();
    },
  };
}
